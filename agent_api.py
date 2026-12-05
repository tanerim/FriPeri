"""Versioned agent API. Bearer credentials are separate from browser sessions."""
from __future__ import annotations
import base64
import binascii
import io
import hashlib
import json
import re
import secrets
import time
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from custom_home import APPEARANCE_FIELDS, BLOCK_TYPES, ICON_BUTTON_NAMES, MAX_DOCUMENT_BYTES, validate_document
from category_design import CHOICES, DEFAULTS, parse_archive_design
from localization import content_languages
from agent_schema import document_schema

SCOPES = {"read", "validate", "content:write", "content:publish", "audit:read", "website:write", "design:write", "media:read", "menu:write", "media:write"}
ROLE_SCOPES = {
    "admin": SCOPES, "editor": SCOPES - {"audit:read", "design:write", "menu:write"},
    "cc": SCOPES - {"audit:read", "website:write", "design:write", "media:read", "menu:write"},
}

def install_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS agent_tokens (
        id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        secret_hash TEXT NOT NULL UNIQUE, scopes TEXT NOT NULL, expires_at INTEGER NOT NULL,
        session_epoch INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)""")
    if "label" not in {row[1] for row in conn.execute("PRAGMA table_info(agent_tokens)")}:
        conn.execute("ALTER TABLE agent_tokens ADD COLUMN label TEXT NOT NULL DEFAULT ''")
    if "audience" not in {row[1] for row in conn.execute("PRAGMA table_info(agent_tokens)")}:
        conn.execute("ALTER TABLE agent_tokens ADD COLUMN audience TEXT NOT NULL DEFAULT ''")
    from agent_oauth import install_schema as install_oauth_schema
    install_oauth_schema(conn)
    conn.execute("""CREATE TABLE IF NOT EXISTS agent_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, token_id TEXT NOT NULL, user_id INTEGER NOT NULL,
        action TEXT NOT NULL, target TEXT NOT NULL, before_revision TEXT NOT NULL,
        after_revision TEXT NOT NULL, created_at INTEGER NOT NULL)""")
    if "agent_label" not in {row[1] for row in conn.execute("PRAGMA table_info(agent_audit)")}:
        conn.execute("ALTER TABLE agent_audit ADD COLUMN agent_label TEXT NOT NULL DEFAULT ''")
    conn.execute("""UPDATE agent_audit SET agent_label=COALESCE(
        (SELECT label FROM agent_tokens WHERE id=agent_audit.token_id),'')
        WHERE agent_label='' AND EXISTS(SELECT 1 FROM agent_tokens WHERE id=agent_audit.token_id AND label!='')""")


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()

def revision(value):
    return digest(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")))

def issue_token(conn, username, scopes, lifetime=86400, label='', *, audience='', oauth_client_id=''):
    user = conn.execute("SELECT id,role,session_epoch FROM users WHERE username=?", (username,)).fetchone()
    if not user or not scopes or not set(scopes) <= ROLE_SCOPES.get(user["role"], set()):
        raise ValueError("Unknown account or invalid scope")
    if not 60 <= lifetime <= 30 * 86400:
        raise ValueError("Lifetime must be 60 seconds to 30 days")
    if not isinstance(label,str) or len(label)>100:
        raise ValueError("Invalid agent label")
    token_id = secrets.token_hex(16)
    secret = "fp_" + secrets.token_urlsafe(48)
    conn.execute("INSERT INTO agent_tokens(id,user_id,secret_hash,scopes,expires_at,session_epoch,label,audience,oauth_client_id) VALUES(?,?,?,?,?,?,?,?,?)",
                 (token_id, user["id"], digest(secret), json.dumps(sorted(set(scopes))), int(time.time())+lifetime, user["session_epoch"], label.strip(), audience, oauth_client_id))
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
    if row["audience"] and row["audience"] != request.scope.get("friperi_oauth_audience"):
        raise HTTPException(401, "Invalid token audience", headers={"WWW-Authenticate":"Bearer error=\"invalid_token\""})
    scopes = set(json.loads(row["scopes"])) & ROLE_SCOPES.get(row["role"], set())
    if row["audience"]:
        from agent_oauth import config
        cfg=config(conn)
        client=cfg[1].get(row["oauth_client_id"]) if cfg and row["audience"]==cfg[0]+"/mcp" else None
        if not client or not set(json.loads(row["scopes"]))<=set(client["scopes"]):
            raise HTTPException(401,"OAuth grant no longer valid",headers={"WWW-Authenticate":"Bearer error=\"invalid_token\""})
    if scope not in scopes:
        raise HTTPException(403, "Scope not granted")
    return dict(row)

def appearance_schema():
    def rule(value):
        if value == "color": return {"type":"string","pattern":"^#[0-9a-fA-F]{6}$"}
        if isinstance(value[0], int): return {"type":"integer","minimum":value[0],"maximum":value[1]}
        return {"type":"string","enum":list(value)}
    return {kind: {key:rule(value) for key,value in fields.items()} for kind,fields in APPEARANCE_FIELDS.items()}

def create_router(*, db, settings, post_documents, now, allowed_category, render_preview=None, design_keys=(), upload_dir=None):
    router = APIRouter(prefix="/api/agent/v1")
    def response(value):
        return JSONResponse(value, headers={"Cache-Control":"no-store"})
    async def body(request, limit=MAX_DOCUMENT_BYTES+16384):
        data = bytearray()
        async for chunk in request.stream():
            data.extend(chunk)
            if len(data)>limit: raise HTTPException(413,"Request too large")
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
    @router.post("/pages/{identifier}/metadata")
    async def update_page(identifier: int, request: Request):
        return await manage_page(identifier, request, False)

    @router.post("/pages/{identifier}/delete")
    async def delete_page(identifier: int, request: Request):
        return await manage_page(identifier, request, True)

    async def manage_page(identifier, request, deleting):
        from navigation import menu_mapping
        value=await body(request)
        permitted={"revision","dry_run","confirm"} | (set() if deleting else {"title","slug"})
        if set(value)-permitted: raise HTTPException(400,"Unknown page argument")
        dry=value.get("dry_run",True)
        if type(dry) is not bool or (not dry and value.get("confirm") is not True):
            raise HTTPException(400,"Explicit confirmation required for live changes")
        def protected(slug):
            return any(x in slug.casefold() for x in ("privacy","account-deletion","account_deletion"))
        with db() as conn:
            conn.execute("BEGIN" if dry else "BEGIN IMMEDIATE")
            a=authenticate(conn,request,"content:write")
            authenticate(conn,request,"content:publish")
            authenticate(conn,request,"menu:write")
            if a["role"]!="admin": raise HTTPException(403,"Administrator required")
            row=conn.execute("SELECT * FROM custom_pages WHERE id=?",(identifier,)).fetchone()
            if not row: raise HTTPException(404,"Page not found")
            state={"title":row["title"],"slug":row["slug"],"documents":json.loads(row["documents_json"]),"published":bool(row["published"]),"show_in_menu":bool(row["show_in_menu"])}
            before=revision(state)
            if value.get("revision")!=before: raise HTTPException(409,"Revision conflict; reload page state")
            if protected(row["slug"]): raise HTTPException(403,"Protected policy page")
            old_url="/pages/"+row["slug"]
            refs=[dict(r) for r in conn.execute("SELECT id,label_en,url FROM custom_menu_items WHERE url=?",(old_url,))]
            if deleting:
                if refs: raise HTTPException(409,{"message":"Repoint menu group links before deleting this page","groups":refs})
                cfg=settings(conn)
                parents=menu_mapping(cfg,"menu_parents_json")
                orders=menu_mapping(cfg,"menu_page_orders_json")
                parents.pop("page-"+str(identifier),None)
                orders.pop(str(identifier),None)
                if not dry:
                    conn.execute("DELETE FROM custom_pages WHERE id=?",(identifier,))
                    conn.executemany("INSERT INTO site_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",[(k,json.dumps(v,ensure_ascii=False),now()) for k,v in (("menu_parents_json",parents),("menu_page_orders_json",orders))])
                    audit_change(conn,a,"delete_page","page:"+str(identifier),before,"")
                return response({"id":identifier,"deleted":not dry,"persisted":not dry,"revision":before})
            title,slug=value.get("title"),value.get("slug")
            if not isinstance(title,str) or not title.strip() or len(title)>200 or not isinstance(slug,str) or len(slug)>80 or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*",slug):
                raise HTTPException(400,"Provide title and explicit lowercase slug")
            if protected(slug): raise HTTPException(403,"Protected policy slug")
            if conn.execute("SELECT 1 FROM custom_pages WHERE slug=? AND id!=?",(slug,identifier)).fetchone():
                raise HTTPException(409,"SLUG_EXISTS")
            state.update(title=title.strip(),slug=slug)
            after=revision(state)
            if not dry:
                conn.execute("UPDATE custom_pages SET title=?,slug=?,updated_at=? WHERE id=?",(title.strip(),slug,now(),identifier))
                conn.execute("UPDATE custom_menu_items SET url=? WHERE url=?",("/pages/"+slug,old_url))
                audit_change(conn,a,"update_page","page:"+str(identifier),before,after)
            return response({"id":identifier,"title":state["title"],"slug":slug,"url":"/pages/"+slug,"menu_groups":refs,"revision":after,"persisted":not dry})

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
    def audit_change(conn,a,action,target,before,after):
        conn.execute("INSERT INTO agent_audit(token_id,user_id,action,target,before_revision,after_revision,created_at) VALUES(?,?,?,?,?,?,?)",
                     (a["id"],a["user_id"],action,target,before,after,int(time.time())))
    def site_target(conn,a,kind,language):
        if a["role"]=="cc": raise HTTPException(403,"Website access not permitted")
        if kind not in ("home","about"): raise HTTPException(404,"Unknown website document")
        cfg=settings(conn)
        lang=next((x for x in content_languages(cfg) if x["code"]==language),None)
        if lang is None: raise HTTPException(400,"Unknown configured language")
        key=("custom_home_" if kind=="home" else "about_page_")+lang["suffix"]
        raw=cfg.get(key,"") or "[]"
        mode=cfg.get("homepage_mode","feed") if kind=="home" else cfg.get("enable_about_page","0")
        return key,{"document":validate_document(raw),"mode":mode,"language":language}
    @router.get("/website/{kind}")
    def website_read(kind:str,language:str,request:Request):
        with db() as conn:
            a=authenticate(conn,request,"read")
            _,state=site_target(conn,a,kind,language)
            return response({**state,"revision":revision(state)})
    @router.post("/website/{kind}")
    async def website_write(kind:str,language:str,request:Request):
        value=await body(request)
        dry=value.get("dry_run",True)
        if type(dry) is not bool: raise HTTPException(400,"Invalid dry_run")
        with db() as conn:
            conn.execute("BEGIN" if dry else "BEGIN IMMEDIATE")
            a=authenticate(conn,request,"website:write")
            authenticate(conn,request,"content:publish")
            key,state=site_target(conn,a,kind,language)
            before=revision(state)
            if value.get("revision")!=before: raise HTTPException(409,"Revision conflict")
            if kind=="home" and state["mode"]!="custom": raise HTTPException(409,"Homepage is not in Custom Home mode; change mode in admin UI first")
            if kind=="about" and state["mode"]!="1": raise HTTPException(409,"Enable block-based About in admin UI first")
            doc=validate(value.get("document"))
            if not doc: raise HTTPException(400,"Website document cannot be empty")
            after=revision({**state,"document":doc})
            if not dry:
                if value.get("confirm") is not True: raise HTTPException(400,"Explicit confirmation required for live website changes")
                conn.execute("INSERT INTO site_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",(key,json.dumps(doc,ensure_ascii=False)))
                audit_change(conn,a,"replace_website",kind+":"+language,before,after)
            return response({**state,"document":doc,"revision":after,"valid":True,"persisted":not dry,"published":True})
    @router.post("/website/{kind}/preview")
    async def website_preview(kind:str,language:str,request:Request):
        value=await body(request)
        with db() as conn:
            a=authenticate(conn,request,"validate")
            _,state=site_target(conn,a,kind,language)
        doc=validate(value.get("document",state["document"]))
        if render_preview is None: raise HTTPException(503,"Preview unavailable")
        result=render_preview(request,"Homepage" if kind=="home" else "About",doc,language)
        result.headers["Cache-Control"]="no-store"
        return result
    def permitted_post(conn, a, identifier):
        row=conn.execute("SELECT * FROM posts WHERE id=?",(identifier,)).fetchone()
        if not row: raise HTTPException(404,"Post not found")
        if (a["role"]=="cc" and row["author_id"]!=a["user_id"]) or not allowed_category(conn,{"role":a["role"],"id":a["user_id"]},str(row["category_id"] or "")):
            raise HTTPException(403,"Post not permitted")
        return row

    def post_revision(row):
        return revision({k:row[k] for k in ("id","title","slug","excerpt","category_id","status","image_path","post_blocks_json","updated_at","author_id")})

    @router.get("/posts/{identifier}")
    def post_state(identifier:int,request:Request):
        with db() as conn:
            a=authenticate(conn,request,"read")
            row=permitted_post(conn,a,identifier)
            return response({"id":identifier,"status":row["status"],"slug":row["slug"],"revision":post_revision(row),"url":"/posts/"+row["slug"]})

    @router.post("/posts/{identifier}/publish")
    async def publish_post(identifier:int,request:Request):
        value=await body(request)
        if set(value)-{"revision","confirm"} or value.get("confirm") is not True:
            raise HTTPException(400,"Explicit confirmation required")
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            a=authenticate(conn,request,"content:publish")
            authenticate(conn,request,"content:write")
            row=permitted_post(conn,a,identifier)
            before=post_revision(row)
            if before!=value.get("revision"): raise HTTPException(409,"Revision conflict; reload post state")
            if row["status"]=="published":
                return response({"id":identifier,"published":True,"url":"/posts/"+row["slug"],"revision":before})
            if row["status"]!="draft" or not any(post_documents(dict(row),settings(conn)).values()):
                raise HTTPException(400,"Only nonempty drafts can be published")
            conn.execute("UPDATE posts SET status='published',updated_at=? WHERE id=?",(now(),identifier))
            after=post_revision(conn.execute("SELECT * FROM posts WHERE id=?",(identifier,)).fetchone())
            audit_change(conn,a,"publish_post","post:"+str(identifier),before,after)
            return response({"id":identifier,"published":True,"url":"/posts/"+row["slug"],"revision":after})

    @router.post("/media/upload")
    async def upload_media(request:Request):
        from image_uploads import ImageUploadError, store_image_upload, _validate_bytes
        from PIL import Image, ImageOps
        from starlette.concurrency import run_in_threadpool
        with db() as conn: authenticate(conn,request,"media:write")
        if upload_dir is None: raise HTTPException(503,"Media unavailable")
        value=await body(request,limit=3_000_000)
        encoded=value.get("data_base64")
        if set(value)-{"data_base64"} or not isinstance(encoded,str) or len(encoded)>2_800_000:
            raise HTTPException(400,"Invalid image payload")
        try: data=base64.b64decode(encoded,validate=True)
        except (ValueError,binascii.Error): raise HTTPException(400,"Invalid base64")
        if not data or len(data)>2_000_000: raise HTTPException(413,"Image limit is 2 MB")
        def sanitize():
            _validate_bytes(data)
            with Image.open(io.BytesIO(data)) as im:
                if im.width*im.height>16_000_000: raise ValueError("Pixel limit")
                im=ImageOps.exif_transpose(im)
                im.thumbnail((1920,1920))
                rgb=Image.new("RGB",im.size,"white")
                rgba=im.convert("RGBA")
                rgb.paste(rgba,mask=rgba.getchannel("A"))
                out=io.BytesIO()
                rgb.save(out,format="JPEG",quality=85)
                return out.getvalue()
        try: clean=await run_in_threadpool(sanitize)
        except (ImageUploadError,OSError,ValueError) as exc: raise HTTPException(400,"Invalid image") from exc
        class Upload:
            filename="mobile.jpg"
            def __init__(self): self.data=io.BytesIO(clean)
            async def read(self,n): return self.data.read(n)
        with db() as conn:
            a=authenticate(conn,request,"media:write")
            try: url=await store_image_upload(Upload(),upload_dir,prefix="agent-")
            except ImageUploadError as exc: raise HTTPException(exc.status_code,exc.message) from exc
            audit_change(conn,a,"upload_media",url,"",digest(url))
        return response({"url":url,"mime_type":"image/jpeg"})

    @router.post("/posts")
    async def create_post(request:Request):
        value=await body(request)
        title,slug,excerpt=value.get("title"),value.get("slug"),value.get("excerpt","")
        category=value.get("category_id")
        cover=value.get("image_path","")
        if not isinstance(cover,str) or (cover and not re.fullmatch(r"/static/uploads/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:jpg|jpeg|png|webp)",cover)):
            raise HTTPException(400,"Invalid cover path")
        if not isinstance(title,str) or not title.strip() or len(title)>160 or not isinstance(excerpt,str) or len(excerpt)>260 or not isinstance(slug,str) or len(slug)>80 or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*",slug) or (category is not None and (type(category) is not int or category<=0)):
            raise HTTPException(400,"Invalid post metadata")
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            a=authenticate(conn,request,"content:write")
            if not allowed_category(conn,{"role":a["role"],"id":a["user_id"]},str(category or "")): raise HTTPException(403,"Category not permitted")
            if cover:
                authenticate(conn,request,"media:write")
                p=upload_dir / cover.rsplit("/",1)[-1] if upload_dir else None
                if p is None or p.is_symlink() or not p.is_file(): raise HTTPException(400,"Cover not found")
            existing=conn.execute("SELECT * FROM posts WHERE slug=?",(slug,)).fetchone()
            if existing:
                if existing["author_id"]==a["user_id"] and existing["category_id"]==category and existing["title"]==title.strip() and existing["excerpt"]==excerpt and existing["image_path"]==cover and json.loads(existing["post_blocks_json"] or "{}")=={content_languages(settings(conn))[0]["code"]:validate(value.get("document",[]))}:
                    return response({"id":existing["id"],"title":existing["title"],"slug":slug,"published":existing["status"]=="published"})
                raise HTTPException(409,"SLUG_EXISTS")
            language=content_languages(settings(conn))[0]["code"]
            doc=validate(value.get("document",[]))
            cursor=conn.execute("""INSERT INTO posts(title,slug,excerpt,body,body_html,category_id,status,image_path,post_blocks_json,created_at,updated_at,author_id)
                                   VALUES(?,?,?,'','',?,'draft',?,?,?,?,?)""",(title.strip(),slug,excerpt,category,cover,json.dumps({language:doc},ensure_ascii=False),now(),now(),a["user_id"]))
            state={"id":cursor.lastrowid,"title":title.strip(),"slug":slug,"published":False}
            audit_change(conn,a,"create_post","post:"+str(cursor.lastrowid),"",revision(state))
            return response(state)
    @router.get("/design")
    def design_read(request:Request):
        with db() as conn:
            authenticate(conn,request,"design:write")
            state={k:settings(conn).get(k,"") for k in design_keys}
            return response({"colors":state,"revision":revision(state)})
    @router.post("/design")
    async def design_write(request:Request):
        value=await body(request)
        changes=value.get("colors")
        dry=value.get("dry_run",True)
        if type(dry) is not bool or not isinstance(changes,dict) or not changes or not set(changes)<=set(design_keys) or any(not isinstance(v,str) or not re.fullmatch(r"#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?",v) for v in changes.values()): raise HTTPException(400,"Invalid design colors")
        with db() as conn:
            conn.execute("BEGIN" if dry else "BEGIN IMMEDIATE")
            a=authenticate(conn,request,"design:write")
            authenticate(conn,request,"content:publish")
            cfg=settings(conn)
            state={k:cfg.get(k,"") for k in design_keys}
            before=revision(state)
            if value.get("revision")!=before: raise HTTPException(409,"Revision conflict")
            state.update({k:v.lower() for k,v in changes.items()})
            after=revision(state)
            if not dry:
                if value.get("confirm") is not True: raise HTTPException(400,"Explicit confirmation required")
                conn.executemany("INSERT INTO site_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[(k,state[k]) for k in changes])
                audit_change(conn,a,"design_colors","global_design",before,after)
            return response({"colors":state,"revision":after,"persisted":not dry})
    @router.get("/cms-design/{category_id}")
    def archive_read(category_id:int,request:Request):
        with db() as conn:
            authenticate(conn,request,"design:write")
            row=conn.execute("SELECT archive_design_json FROM categories WHERE id=?",(category_id,)).fetchone()
            if not row: raise HTTPException(404,"Category not found")
            state=parse_archive_design(row[0])
            return response({"design":state,"revision":revision(state)})
    @router.post("/cms-design/{category_id}")
    async def archive_write(category_id:int,request:Request):
        value=await body(request)
        changes=value.get("design")
        dry=value.get("dry_run",True)
        if type(dry) is not bool or not isinstance(changes,dict) or not changes or not set(changes)<=set(DEFAULTS): raise HTTPException(400,"Invalid archive design")
        for k,v in changes.items():
            if k in CHOICES:
                if v not in CHOICES[k]: raise HTTPException(400,"Invalid archive choice")
            elif isinstance(DEFAULTS[k],bool):
                if type(v) is not bool: raise HTTPException(400,"Invalid boolean")
            elif not isinstance(v,str) or (v and not re.fullmatch(r"#[0-9a-fA-F]{6}",v)): raise HTTPException(400,"Invalid archive color")
        with db() as conn:
            conn.execute("BEGIN" if dry else "BEGIN IMMEDIATE")
            a=authenticate(conn,request,"design:write")
            authenticate(conn,request,"content:publish")
            row=conn.execute("SELECT archive_design_json FROM categories WHERE id=?",(category_id,)).fetchone()
            if not row: raise HTTPException(404,"Category not found")
            state=parse_archive_design(row[0])
            before=revision(state)
            if value.get("revision")!=before: raise HTTPException(409,"Revision conflict")
            state.update(changes)
            state=parse_archive_design(state)
            after=revision(state)
            if not dry:
                if value.get("confirm") is not True: raise HTTPException(400,"Explicit confirmation required")
                conn.execute("UPDATE categories SET archive_design_json=? WHERE id=?",(json.dumps(state),category_id))
                audit_change(conn,a,"archive_design","category:"+str(category_id),before,after)
            return response({"design":state,"revision":after,"persisted":not dry})
    def menu_state(conn):
        from navigation import menu_mapping
        cfg=settings(conn)
        return {"groups":[dict(r) for r in conn.execute("SELECT id,label_en,label_secondary,url,sort_order,show_in_menu,new_tab FROM custom_menu_items ORDER BY id")],
                "pages":[dict(r) for r in conn.execute("SELECT id,title,slug,published,show_in_menu FROM custom_pages ORDER BY id")],
                "categories":[dict(r) for r in conn.execute("SELECT id,name,slug,sort_order,show_in_menu FROM categories ORDER BY id")],
                "parents":menu_mapping(cfg,"menu_parents_json"),"page_orders":menu_mapping(cfg,"menu_page_orders_json"),
                "builtins":{k:cfg.get(k,"") for k in ("show_about_link","show_contact_link","show_login_link")}}
    @router.get("/menu")
    def read_menu(request:Request):
        with db() as conn:
            authenticate(conn,request,"read")
            state=menu_state(conn)
            return response({"menu":state,"revision":revision(state)})
    @router.post("/menu")
    async def write_menu(request:Request):
        from navigation import validate_parents
        value=await body(request)
        if set(value)-{"revision","group","pages","dry_run","confirm"}: raise HTTPException(400,"Unknown menu argument")
        dry=value.get("dry_run",True)
        group=value.get("group")
        pages=value.get("pages")
        if type(dry) is not bool or not isinstance(group,dict) or set(group)-{"id","label","sort_order","url_page_id"} or not isinstance(pages,list) or not 1<=len(pages)<=100:
            raise HTTPException(400,"Invalid menu patch")
        gid=group.get("id")
        label=group.get("label")
        order=group.get("sort_order",100)
        link=group.get("url_page_id")
        if (gid is not None and (type(gid) is not int or gid<1)) or not isinstance(label,str) or not label.strip() or len(label)>100 or type(order) is not int or not -10000<=order<=10000 or (link is not None and (type(link) is not int or link<1)):
            raise HTTPException(400,"Invalid group")
        if not dry and value.get("confirm") is not True: raise HTTPException(400,"Explicit confirmation required")
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE" if not dry else "BEGIN")
            a=authenticate(conn,request,"menu:write")
            authenticate(conn,request,"content:publish")
            state=menu_state(conn)
            before=revision(state)
            if value.get("revision")!=before: raise HTTPException(409,"Revision conflict")
            existing={r["id"]:r for r in state["groups"]}
            known={r["id"]:r for r in state["pages"]}
            if gid is not None and gid not in existing: raise HTTPException(404,"Menu group not found")
            if gid is None and any(r["label_en"].casefold()==label.strip().casefold() for r in existing.values()):
                raise HTTPException(409,"Group already exists; use its ID")
            def permitted_page(pid):
                r=known.get(pid)
                return r and r["published"] and not any(x in r["slug"].casefold() for x in ("privacy","account-deletion","account_deletion"))
            if link is not None and not permitted_page(link): raise HTTPException(400,"Group link must be a published non-policy page")
            url="/pages/"+known[link]["slug"] if link is not None else ""
            selected={}
            for item in pages:
                if not isinstance(item,dict) or set(item)-{"id","sort_order","visible","parent"}: raise HTTPException(400,"Invalid page patch")
                pid=item.get("id")
                sort=item.get("sort_order",100)
                visible=item.get("visible",True)
                parent=item.get("parent",True)
                if type(pid) is not int or pid in selected or not permitted_page(pid) or type(sort) is not int or not -10000<=sort<=10000 or type(visible) is not bool or type(parent) is not bool:
                    raise HTTPException(400,"Invalid, duplicate, unpublished or protected page")
                selected[pid]=(sort,visible,parent)
            if gid is None:
                # Dry-run uses a temporary key without allocating an ID.
                if dry: key="custom-preview"
                else:
                    cursor=conn.execute("INSERT INTO custom_menu_items(label_en,label_secondary,url,sort_order,show_in_menu,new_tab) VALUES(?,?,?,?,1,0)",(label.strip(),label.strip(),url,order))
                    gid=cursor.lastrowid
                    key="custom-"+str(gid)
            else:
                key="custom-"+str(gid)
            parents=dict(state["parents"])
            orders=dict(state["page_orders"])
            groups={"custom-"+str(i) for i in existing}|{key}
            nodes=groups|{"page-"+str(i) for i in known}|{"category-"+str(r["id"]) for r in state["categories"]}|{"builtin-about","builtin-contact","builtin-login"}
            # Deleted categories/pages/groups can leave stale hierarchy mappings.
            # Remove only references to nonexistent nodes; preserve valid unrelated menus.
            parents={k:v for k,v in parents.items() if k in nodes and (not v or v in groups)}
            orders={k:v for k,v in orders.items() if k in {str(i) for i in known}}
            for pid,(sort,visible,parent) in selected.items():
                pagekey="page-"+str(pid)
                if parent: parents[pagekey]=key
                else: parents.pop(pagekey,None)
                orders[str(pid)]=sort
            try: validate_parents(parents,nodes,groups)
            except ValueError as exc: raise HTTPException(400,str(exc))
            if not dry:
                if gid in existing:
                    conn.execute("UPDATE custom_menu_items SET label_en=?,url=?,sort_order=?,show_in_menu=1 WHERE id=?",(label.strip(),url,order,gid))
                for pid,(sort,visible,parent) in selected.items():
                    conn.execute("UPDATE custom_pages SET show_in_menu=? WHERE id=?",(int(visible),pid))
                conn.executemany("INSERT INTO site_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    [(k,json.dumps(v,ensure_ascii=False),now()) for k,v in (("menu_parents_json",parents),("menu_page_orders_json",orders))])
                after=revision(menu_state(conn))
                audit_change(conn,a,"write_menu",key,before,after)
            else: after=before
            return response({"group_key":key,"pages":pages,"parents":parents,"page_orders":orders,"revision":after,"persisted":not dry})
    @router.get("/media")
    def media(request:Request,offset:int=0):
        with db() as conn: authenticate(conn,request,"media:read")
        if offset<0: raise HTTPException(400,"Invalid offset")
        if upload_dir is None: raise HTTPException(503,"Media unavailable")
        files=sorted(p.name for p in upload_dir.iterdir() if p.is_file() and not p.is_symlink() and re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*",p.name) and p.suffix.lower() in {".png",".jpg",".jpeg",".webp",".gif",".avif"})
        return response({"items":[{"name":n,"url":"/static/uploads/"+n} for n in files[offset:offset+100]],"next_offset":offset+100 if len(files)>offset+100 else None})
    @router.get("/audit")
    def audit(request: Request, offset: int=0):
        with db() as conn:
            authenticate(conn,request,"audit:read")
            if offset<0: raise HTTPException(400,"Invalid offset")
            rows=conn.execute("SELECT * FROM agent_audit ORDER BY id DESC LIMIT 100 OFFSET ?",(offset,)).fetchall()
            return response({"items":[dict(r) for r in rows]})
    return router
