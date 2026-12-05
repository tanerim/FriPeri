"""Versioned agent API. Bearer credentials are separate from browser sessions."""
from __future__ import annotations
import hashlib
import json
import re
import secrets
import time
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from custom_home import APPEARANCE_FIELDS, BLOCK_TYPES, ICON_BUTTON_NAMES, MAX_DOCUMENT_BYTES, validate_document
from category_design import CHOICES, DEFAULTS
from localization import content_languages
from agent_schema import document_schema

SCOPES = {"read", "validate", "content:write", "content:publish", "audit:read", "website:write", "design:write", "media:read"}
ROLE_SCOPES = {
    "admin": SCOPES, "editor": SCOPES - {"audit:read", "design:write"},
    "cc": SCOPES - {"audit:read", "website:write", "design:write", "media:read"},
}

def install_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS agent_tokens (
        id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        secret_hash TEXT NOT NULL UNIQUE, scopes TEXT NOT NULL, expires_at INTEGER NOT NULL,
        session_epoch INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)""")
    if "label" not in {row[1] for row in conn.execute("PRAGMA table_info(agent_tokens)")}:
        conn.execute("ALTER TABLE agent_tokens ADD COLUMN label TEXT NOT NULL DEFAULT ''")
    conn.execute("""CREATE TABLE IF NOT EXISTS agent_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, token_id TEXT NOT NULL, user_id INTEGER NOT NULL,
        action TEXT NOT NULL, target TEXT NOT NULL, before_revision TEXT NOT NULL,
        after_revision TEXT NOT NULL, created_at INTEGER NOT NULL)""")

def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()

def revision(value):
    return digest(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")))

def issue_token(conn, username, scopes, lifetime=86400, label=''):
    user = conn.execute("SELECT id,role,session_epoch FROM users WHERE username=?", (username,)).fetchone()
    if not user or not scopes or not set(scopes) <= ROLE_SCOPES.get(user["role"], set()):
        raise ValueError("Unknown account or invalid scope")
    if not 60 <= lifetime <= 30 * 86400:
        raise ValueError("Lifetime must be 60 seconds to 30 days")
    if not isinstance(label,str) or len(label)>100:
        raise ValueError("Invalid agent label")
    token_id = secrets.token_hex(16)
    secret = "fp_" + secrets.token_urlsafe(48)
    conn.execute("INSERT INTO agent_tokens(id,user_id,secret_hash,scopes,expires_at,session_epoch,label) VALUES(?,?,?,?,?,?,?)",
                 (token_id, user["id"], digest(secret), json.dumps(sorted(set(scopes))), int(time.time())+lifetime, user["session_epoch"], label.strip()))
    return token_id, secret

def authenticate(conn, request, scope):
    header = request.headers.get("authorization", "")
    scheme, _, credential = header.partition(" ")
    if scheme.lower() != "bearer" or not re.fullmatch(r"fp_[A-Za-z0-9_-]{64}", credential) or len(header) > 200:
        raise HTTPException(401, "Bearer token required", headers={"WWW-Authenticate":"Bearer"})
    row = conn.execute("""SELECT t.*,u.role,u.session_epoch AS current_epoch
        FROM agent_tokens t JOIN users u ON u.id=t.user_id WHERE t.secret_hash=?""", (digest(credential),)).fetchone()
    if not row or row["revoked"] or row["expires_at"] <= time.time() or row["session_epoch"] != row["current_epoch"]:
        raise HTTPException(401, "Expired or invalid token", headers={"WWW-Authenticate":"Bearer error=\"invalid_token\""})
    scopes = set(json.loads(row["scopes"])) & ROLE_SCOPES.get(row["role"], set())
    if scope not in scopes:
        raise HTTPException(403, "Scope not granted")
    return dict(row)

def appearance_schema():
    def rule(value):
        if value == "color": return {"type":"string","pattern":"^#[0-9a-fA-F]{6}$"}
        if isinstance(value[0], int): return {"type":"integer","minimum":value[0],"maximum":value[1]}
        return {"type":"string","enum":list(value)}
    return {kind: {key:rule(value) for key,value in fields.items()} for kind,fields in APPEARANCE_FIELDS.items()}

def create_router(*, db, settings, post_documents, now, allowed_category, render_preview=None):
    router = APIRouter(prefix="/api/agent/v1")
    def response(value):
        return JSONResponse(value, headers={"Cache-Control":"no-store"})
    async def body(request):
        data = bytearray()
        async for chunk in request.stream():
            data.extend(chunk)
            if len(data)>MAX_DOCUMENT_BYTES+16384: raise HTTPException(413,"Request too large")
        try: value=json.loads(data)
        except (ValueError, RecursionError): raise HTTPException(400,"Invalid JSON")
        if not isinstance(value,dict): raise HTTPException(400,"Expected JSON object")
        return value
    def validate(value):
        try: return validate_document(json.dumps(value,ensure_ascii=False,allow_nan=False))
        except ValueError as exc: raise HTTPException(400,{"code":"INVALID_DOCUMENT","message":str(exc)})
        except (TypeError,RecursionError,UnicodeError): raise HTTPException(400,{"code":"INVALID_DOCUMENT","message":"Invalid block document"})
    def target(conn, account, kind, identifier, language):
        langs=content_languages(settings(conn))
        lang=next((x for x in langs if x["code"]==language),None)
        if not lang: raise HTTPException(400,"Unknown configured language")
        if kind=="post":
            row=conn.execute("SELECT * FROM posts WHERE id=?",(identifier,)).fetchone()
            if not row: raise HTTPException(404,"Post not found")
            if account["role"]=="cc" and (row["author_id"]!=account["user_id"] or not allowed_category(conn,{"role":"cc","id":account["user_id"]},str(row["category_id"] or ""))):
                raise HTTPException(403,"Post not permitted")
            docs=post_documents(dict(row),settings(conn))
            return row,docs[lang["suffix"]],lang
        if account["role"]=="cc": raise HTTPException(403,"Page access not permitted")
        if kind=="page":
            row=conn.execute("SELECT * FROM custom_pages WHERE id=?",(identifier,)).fetchone()
            if not row: raise HTTPException(404,"Page not found")
            raw=json.loads(row["documents_json"]).get(language,"[]")
            return row,validate_document(raw),lang
        raise HTTPException(404,"Unknown target kind")
    @router.get("/schema")
    def schema(request: Request):
        with db() as conn: authenticate(conn,request,"read")
        return response({"version":"1","block_types":sorted(BLOCK_TYPES),"appearance":appearance_schema(),
                         "icons":list(ICON_BUTTON_NAMES),"limits":{"blocks":80,"section_depth":3,"utf8_bytes":MAX_DOCUMENT_BYTES},
                         "archive":{"choices":CHOICES,"defaults":DEFAULTS},
                         "common":{"tone":["plain","soft","accent","dark","white","custom","page","navigation","secondary"],
                                   "align":["left","center","right"],"width":["normal","wide"]}})
    @router.get("/schema/document")
    def block_schema(request: Request):
        with db() as conn: authenticate(conn,request,"read")
        return response(document_schema(appearance_schema()))
    @router.get("/context")
    def context(request: Request):
        with db() as conn:
            a=authenticate(conn,request,"read")
            cats=conn.execute("SELECT id,name,slug FROM categories ORDER BY id").fetchall()
            if a["role"]=="cc":
                cats=[r for r in cats if allowed_category(conn,{"role":"cc","id":a["user_id"]},str(r["id"]))]
            return response({"role":a["role"],"scopes":sorted(set(json.loads(a["scopes"])) & ROLE_SCOPES[a["role"]]),
                             "languages":content_languages(settings(conn)),"categories":[dict(r) for r in cats]})
    @router.get("/documents/{kind}")
    def documents(kind: str, request: Request, offset: int=0):
        with db() as conn:
            a=authenticate(conn,request,"read")
            if offset<0: raise HTTPException(400,"Invalid offset")
            if kind=="post":
                sql="SELECT id,title,slug,status,category_id FROM posts"
                params=[]
                if a["role"]=="cc":
                    sql+=" WHERE author_id=? AND category_id IN (SELECT category_id FROM user_categories WHERE user_id=?)"
                    params=[a["user_id"],a["user_id"]]
            elif kind=="page" and a["role"]!="cc":
                sql="SELECT id,title,slug,published FROM custom_pages";params=[]
            else: raise HTTPException(403,"Target not permitted")
            rows=conn.execute(sql+" ORDER BY id LIMIT 101 OFFSET ?",(*params,offset)).fetchall()
            return response({"items":[dict(r) for r in rows[:100]],"next_offset":offset+100 if len(rows)>100 else None})
    @router.get("/documents/{kind}/{identifier}")
    def read(kind: str, identifier: int, language: str, request: Request):
        with db() as conn:
            a=authenticate(conn,request,"read")
            row,doc,_=target(conn,a,kind,identifier,language)
            state={"document":doc,"published":bool(row["published"]) if kind=="page" else row["status"]=="published"}
            return response({**state,"id":identifier,"language":language,"title":row["title"],"revision":revision(state)})
    @router.post("/validate")
    async def check(request: Request):
        with db() as conn: authenticate(conn,request,"validate")
        value=await body(request)
        doc=validate(value.get("document"))
        return response({"valid":True,"document":doc,"revision":revision(doc),"persisted":False})
    @router.post("/documents/{kind}/{identifier}")
    async def write(kind: str, identifier: int, language: str, request: Request):
        value=await body(request)
        dry=value.get("dry_run",True)
        if type(dry) is not bool: raise HTTPException(400,"Invalid dry_run")
        with db() as conn:
            # Serialize revision check and mutation; no document changes on dry run.
            conn.execute("BEGIN IMMEDIATE" if not dry else "BEGIN")
            a=authenticate(conn,request,"content:write")
            row,old,lang=target(conn,a,kind,identifier,language)
            published=bool(row["published"]) if kind=="page" else row["status"]=="published"
            before=revision({"document":old,"published":published})
            if value.get("revision")!=before: raise HTTPException(409,"Revision conflict; reload document")
            if published: authenticate(conn,request,"content:publish")
            doc=validate(value.get("document"))
            after=revision({"document":doc,"published":published})
            if not dry:
                if kind=="post":
                    docs=json.loads(row["post_blocks_json"] or "{}")
                    docs[language]=doc
                    conn.execute("UPDATE posts SET post_blocks_json=?,updated_at=? WHERE id=?",
                                 (json.dumps(docs,ensure_ascii=False),now(),identifier))
                else:
                    docs=json.loads(row["documents_json"])
                    docs[language]=json.dumps(doc,ensure_ascii=False)
                    conn.execute("UPDATE custom_pages SET documents_json=?,updated_at=? WHERE id=?",
                                 (json.dumps(docs,ensure_ascii=False),now(),identifier))
                conn.execute("INSERT INTO agent_audit(token_id,user_id,action,target,before_revision,after_revision,created_at) VALUES(?,?,?,?,?,?,?)",
                             (a["id"],a["user_id"],"replace_document",f"{kind}:{identifier}:{language}",before,after,int(time.time())))
            return response({"valid":True,"persisted":not dry,"published":published,"before_revision":before,"revision":after,"document":doc})
    @router.post("/pages")
    async def create_page(request: Request):
        value=await body(request)
        title,slug=value.get("title"),value.get("slug")
        if not isinstance(title,str) or not title.strip() or len(title)>200 or not isinstance(slug,str) or len(slug)>80 or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*",slug):
            raise HTTPException(400,{"code":"INVALID_PAGE","message":"Provide title and explicit lowercase slug"})
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            a=authenticate(conn,request,"content:write")
            if a["role"]=="cc": raise HTTPException(403,"Page access not permitted")
            existing=conn.execute("SELECT id,title,slug,published FROM custom_pages WHERE slug=?",(slug,)).fetchone()
            if existing:
                raise HTTPException(409,{"code":"SLUG_EXISTS","page":dict(existing),"message":"Do not retry creation; inspect existing page"})
            cursor=conn.execute("INSERT INTO custom_pages(title,slug,created_at,updated_at) VALUES(?,?,?,?)",(title.strip(),slug,now(),now()))
            identifier=cursor.lastrowid
            conn.execute("INSERT INTO agent_audit(token_id,user_id,action,target,before_revision,after_revision,created_at) VALUES(?,?,?,?,?,?,?)",
                         (a["id"],a["user_id"],"create_page",f"page:{identifier}","",revision({"title":title.strip(),"slug":slug}),int(time.time())))
            return response({"id":identifier,"title":title.strip(),"slug":slug,"published":False,"show_in_menu":False})
    @router.post("/pages/{identifier}/publish")
    async def publish_page(identifier: int, request: Request):
        value=await body(request)
        if value.get("confirm") is not True: raise HTTPException(400,"Explicit confirmation required")
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            a=authenticate(conn,request,"content:publish")
            if a["role"]=="cc": raise HTTPException(403,"Page access not permitted")
            row=conn.execute("SELECT * FROM custom_pages WHERE id=?",(identifier,)).fetchone()
            if not row: raise HTTPException(404,"Page not found")
            state={"title":row["title"],"slug":row["slug"],"documents":json.loads(row["documents_json"]),"published":bool(row["published"]),"show_in_menu":bool(row["show_in_menu"])}
            before=revision(state)
            if value.get("revision")!=before: raise HTTPException(409,"Revision conflict; reload page state")
            if not any(validate_document(raw) for raw in state["documents"].values()):
                raise HTTPException(400,"Cannot publish empty page")
            conn.execute("UPDATE custom_pages SET published=1,updated_at=? WHERE id=?",(now(),identifier))
            state["published"]=True
            after=revision(state)
            conn.execute("INSERT INTO agent_audit(token_id,user_id,action,target,before_revision,after_revision,created_at) VALUES(?,?,?,?,?,?,?)",
                         (a["id"],a["user_id"],"publish_page",f"page:{identifier}",before,after,int(time.time())))
            return response({"id":identifier,"published":True,"url":"/pages/"+row["slug"],"revision":after})
    @router.get("/pages/{identifier}")
    def page_state(identifier: int, request: Request):
        with db() as conn:
            a=authenticate(conn,request,"read")
            if a["role"]=="cc": raise HTTPException(403,"Page access not permitted")
            row=conn.execute("SELECT * FROM custom_pages WHERE id=?",(identifier,)).fetchone()
            if not row: raise HTTPException(404,"Page not found")
            state={"title":row["title"],"slug":row["slug"],"documents":json.loads(row["documents_json"]),"published":bool(row["published"]),"show_in_menu":bool(row["show_in_menu"])}
            return response({"id":identifier,**state,"revision":revision(state)})
    @router.post("/pages/{identifier}/preview")
    async def preview_page(identifier: int, language: str, request: Request):
        value=await body(request)
        with db() as conn:
            a=authenticate(conn,request,"validate")
            row,old,_=target(conn,a,"page",identifier,language)
            title=row["title"]
        doc=validate(value.get("document",old))
        if render_preview is None:
            raise HTTPException(503,"Preview renderer unavailable")
        rendered=render_preview(request,title,doc,language)
        rendered.headers["Cache-Control"]="no-store"
        return rendered
    @router.get("/audit")
    def audit(request: Request, offset: int=0):
        with db() as conn:
            authenticate(conn,request,"audit:read")
            if offset<0: raise HTTPException(400,"Invalid offset")
            rows=conn.execute("SELECT * FROM agent_audit ORDER BY id DESC LIMIT 100 OFFSET ?",(offset,)).fetchall()
            return response({"items":[dict(r) for r in rows]})
    return router
