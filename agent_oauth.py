"""Opt-in OAuth authorization-code + PKCE for pre-registered public MCP clients.

No dynamic registration, arbitrary redirect URIs, passwords, or refresh grants.
The existing CMS session authorizes a short-lived, audience-bound agent token.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import html
import json
import re
import secrets
import time
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

SCOPE_NAMES = {"read", "validate", "content:write", "content:publish",
               "website:write", "design:write", "media:read", "audit:read", "menu:write", "media:write"}
HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache",
           "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"}
FORM_HEADERS = {**HEADERS, "Referrer-Policy": "same-origin", "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}
PKCE = re.compile(r"[A-Za-z0-9_-]{43}\Z")
VERIFIER = re.compile(r"[A-Za-z0-9._~-]{43,128}\Z")


def install_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS agent_oauth_codes (
        code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL,
        resource TEXT NOT NULL, challenge TEXT NOT NULL, scopes TEXT NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_epoch INTEGER NOT NULL, expires_at INTEGER NOT NULL)""")
    conn.execute("CREATE INDEX IF NOT EXISTS agent_oauth_codes_expiry ON agent_oauth_codes(expires_at)")
    conn.execute("""CREATE TABLE IF NOT EXISTS agent_oauth_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL DEFAULT '')""")
    conn.execute("INSERT OR IGNORE INTO agent_oauth_settings(id) VALUES(1)")
    conn.execute("""CREATE TABLE IF NOT EXISTS agent_oauth_clients (
        client_id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL,
        scopes TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1)""")
    if "oauth_client_id" not in {r[1] for r in conn.execute("PRAGMA table_info(agent_tokens)")}:
        conn.execute("ALTER TABLE agent_tokens ADD COLUMN oauth_client_id TEXT NOT NULL DEFAULT ''")
        # Previous environment-configured OAuth grants have no reliable client binding.
        conn.execute("UPDATE agent_tokens SET revoked=1 WHERE audience!=''")
        conn.execute("DELETE FROM agent_oauth_codes")



def validate_origin(value):
    origin=value.strip().rstrip("/")
    p=urlsplit(origin)
    if (p.scheme!="https" or not p.hostname or p.username or p.password or p.path
            or p.query or p.fragment or any(c.isspace() or ord(c)<32 for c in origin)
            or "\\" in origin or len(origin)>512):
        raise ValueError("Enter a canonical HTTPS origin without a path")
    try: p.port
    except ValueError: raise ValueError("Invalid origin port")
    return origin


def validate_client(cid, name, redirects, scopes):
    if not re.fullmatch(r"[A-Za-z0-9._~-]{1,128}",cid) or not name.strip() or len(name)>100:
        raise ValueError("Invalid client ID or name")
    if not redirects or len(redirects)>10 or not scopes<=SCOPE_NAMES or "read" not in scopes:
        raise ValueError("Exact callback URLs and read scope are required")
    for uri in redirects:
        u=urlsplit(uri)
        if (len(uri)>2048 or any(c.isspace() or ord(c)<32 for c in uri) or "\\" in uri
                or u.scheme!="https" or not u.hostname or u.username or u.password or u.fragment):
            raise ValueError("Only exact HTTPS callback URLs are supported")
        try: u.port
        except ValueError: raise ValueError("Invalid callback port")
    return {"name":name.strip(),"redirect_uris":sorted(set(redirects)),"scopes":sorted(scopes)}


def admin_state(conn):
    row=conn.execute("SELECT enabled,origin FROM agent_oauth_settings WHERE id=1").fetchone()
    clients=[]
    for r in conn.execute("SELECT * FROM agent_oauth_clients ORDER BY name,client_id"):
        clients.append({"client_id":r["client_id"],"name":r["name"],"enabled":bool(r["enabled"]),
                        "redirect_uris":json.loads(r["redirect_uris"]),"scopes":json.loads(r["scopes"])})
    return {"enabled":bool(row["enabled"]),"origin":row["origin"],"clients":clients}


def config(conn):
    state=admin_state(conn)
    if not state["enabled"]:
        return None
    return state["origin"],{r["client_id"]:r for r in state["clients"] if r["enabled"]}


def resource_url(conn):
    cfg=config(conn)
    return cfg[0]+"/mcp" if cfg else None


def invalidate_grants(conn, client_id=None):
    if client_id is None:
        conn.execute("DELETE FROM agent_oauth_codes")
        conn.execute("UPDATE agent_tokens SET revoked=1 WHERE audience!=''")
    else:
        conn.execute("DELETE FROM agent_oauth_codes WHERE client_id=?",(client_id,))
        conn.execute("UPDATE agent_tokens SET revoked=1 WHERE oauth_client_id=?",(client_id,))



def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def pkce_challenge(verifier):
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")


def oauth_error(error, description, status=400):
    return JSONResponse({"error":error,"error_description":description},status_code=status,headers=HEADERS)


def one_each(items):
    result={}
    for k,v in items:
        if k in result:
            raise ValueError("Duplicate parameter")
        result[k]=v
    return result


async def form_data(request):
    if request.headers.get("content-type","").split(";")[0].strip().lower()!="application/x-www-form-urlencoded":
        raise ValueError("Expected form encoding")
    data=bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data)>16384:
            raise ValueError("Form too large")
    return one_each(parse_qsl(data.decode("utf-8"),keep_blank_values=True,max_num_fields=24,strict_parsing=True))


def authorization_params(values, cfg):
    origin, clients=cfg
    client=clients.get(values.get("client_id"))
    redirect=values.get("redirect_uri","")
    if not client or redirect not in client["redirect_uris"]:
        raise ValueError("Unknown client or redirect URI")
    if values.get("response_type")!="code" or values.get("code_challenge_method")!="S256":
        raise ValueError("Authorization code with PKCE S256 required")
    challenge=values.get("code_challenge","")
    if not PKCE.fullmatch(challenge):
        raise ValueError("Invalid PKCE challenge")
    resource=values.get("resource")
    if resource!=origin+"/mcp":
        raise ValueError("Exact MCP resource required")
    scopes=set(values.get("scope","read").split())
    if "read" not in scopes or not scopes<=set(client.get("scopes",["read"])):
        raise ValueError("Requested scopes are not permitted for this client")
    state=values.get("state","")
    if len(state)>2048:
        raise ValueError("Invalid state")
    return client, scopes


def redirect_result(uri, state, **params):
    p=urlsplit(uri)
    query=parse_qsl(p.query,keep_blank_values=True)
    query += list(params.items())
    if state: query.append(("state",state))
    return RedirectResponse(urlunsplit((p.scheme,p.netloc,p.path,urlencode(query),"")),
                            status_code=303,headers=HEADERS)


def create_router(*, db, actor, csrf):
    router=APIRouter()
    def enabled():
        with db() as conn: cfg=config(conn)
        if cfg is None: raise HTTPException(404,"OAuth is not enabled")
        return cfg

    @router.get("/.well-known/oauth-protected-resource")
    @router.get("/.well-known/oauth-protected-resource/mcp")
    def protected_resource():
        origin,_=enabled()
        return JSONResponse({"resource":origin+"/mcp","authorization_servers":[origin],
            "scopes_supported":sorted(SCOPE_NAMES),"bearer_methods_supported":["header"]},headers=HEADERS)

    @router.get("/.well-known/oauth-authorization-server")
    def server_metadata():
        origin,_=enabled()
        return JSONResponse({"issuer":origin,"authorization_endpoint":origin+"/oauth/authorize",
            "token_endpoint":origin+"/oauth/token","response_types_supported":["code"],
            "grant_types_supported":["authorization_code"],"code_challenge_methods_supported":["S256"],
            "token_endpoint_auth_methods_supported":["none"],"scopes_supported":sorted(SCOPE_NAMES)},headers=HEADERS)

    @router.get("/oauth/authorize",response_class=HTMLResponse)
    def authorize(request:Request):
        cfg=enabled()
        try:
            values=one_each(request.query_params.multi_items())
            client,scopes=authorization_params(values,cfg)
        except ValueError as exc:
            return oauth_error("invalid_request",str(exc))
        account=actor(request)
        if not account:
            return HTMLResponse("""<!doctype html><meta charset=utf-8><title>FriPeri authorization</title>
                <h1>Sign in to FriPeri</h1><p>Sign in in a separate tab, then return here and reload this page.</p>
                <a href="/login" target="_blank" rel="noopener noreferrer">Sign in</a>""",
                headers=FORM_HEADERS)
        from agent_api import ROLE_SCOPES
        if not scopes<=ROLE_SCOPES.get(account["role"],set()):
            return redirect_result(values["redirect_uri"],values.get("state",""),error="access_denied")
        keys=("client_id","redirect_uri","response_type","code_challenge","code_challenge_method","resource","scope","state")
        fields={k:values[k] for k in keys if k in values}
        fields["csrf"]=csrf(request,account["username"])
        hidden="".join('<input type="hidden" name="'+html.escape(k,quote=True)+'" value="'+html.escape(v,quote=True)+'">' for k,v in fields.items())
        scope_list="".join("<li>"+html.escape(x)+"</li>" for x in sorted(scopes))
        name=html.escape(str(client.get("name",values["client_id"])))
        account_name=html.escape(account["username"])
        callback=html.escape(values["redirect_uri"])
        warning="<p><strong>Live website or content changes may be authorized by these scopes.</strong></p>" if "content:publish" in scopes else ""
        page=f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>Connect to FriPeri</title><style>body{{font:16px system-ui;background:#f1f5f9;color:#17243a;padding:24px}}main{{max-width:580px;margin:5vh auto;background:white;padding:30px;border:1px solid #dce4ee;border-radius:16px;overflow-wrap:anywhere}}button{{padding:12px 22px;border-radius:8px;border:1px solid #aab5c8;font:inherit;cursor:pointer}}.allow{{background:#5145cb;color:white;border-color:#5145cb}}small{{color:#58677d}}</style>
        <main><small>FRIPERI · SECURE CONNECTION</small><h1>Connect {name}</h1>
        <p>Signed in as <strong>{account_name}</strong>. The client requests these permissions:</p><ul>{scope_list}</ul>{warning}
        <p><small>Return address: {callback}</small></p><p>Access lasts one hour and can be revoked from AI Agents.</p>
        <form method="post" action="/oauth/authorize">{hidden}
        <button class="allow" name="decision" value="allow">Authorize</button>
        <button name="decision" value="deny">Deny</button></form></main></html>"""
        return HTMLResponse(page,headers=FORM_HEADERS)

    @router.post("/oauth/authorize")
    async def consent(request:Request):
        cfg=enabled()
        account=actor(request)
        if not account: return oauth_error("access_denied","Sign in required",403)
        if request.headers.get("origin")!=cfg[0]:
            return oauth_error("access_denied","Same-origin consent required",403)
        try:
            values=await form_data(request)
            _,scopes=authorization_params(values,cfg)
        except (ValueError,UnicodeError) as exc:
            return oauth_error("invalid_request",str(exc))
        if not hmac.compare_digest(values.get("csrf",""),csrf(request,account["username"])):
            return oauth_error("access_denied","Invalid consent token",403)
        from agent_api import ROLE_SCOPES
        if values.get("decision")!="allow" or not scopes<=ROLE_SCOPES.get(account["role"],set()):
            return redirect_result(values["redirect_uri"],values.get("state",""),error="access_denied")
        code=secrets.token_urlsafe(32)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            current=config(conn)
            try:
                if current is None: raise ValueError("OAuth disabled")
                authorization_params(values,current)
            except ValueError: return oauth_error("access_denied","Client configuration changed",403)
            user=conn.execute("SELECT role,session_epoch FROM users WHERE id=?",(account["id"],)).fetchone()
            if not user or not scopes<=ROLE_SCOPES.get(user["role"],set()):
                return oauth_error("access_denied","Account permission changed",403)
            conn.execute("DELETE FROM agent_oauth_codes WHERE expires_at<=?",(int(time.time()),))
            conn.execute("""INSERT INTO agent_oauth_codes
                (code_hash,client_id,redirect_uri,resource,challenge,scopes,user_id,session_epoch,expires_at)
                VALUES(?,?,?,?,?,?,?,?,?)""",(digest(code),values["client_id"],values["redirect_uri"],values["resource"],
                values["code_challenge"],json.dumps(sorted(scopes)),account["id"],user["session_epoch"],int(time.time())+120))
        return redirect_result(values["redirect_uri"],values.get("state",""),code=code)

    @router.post("/oauth/token")
    async def token(request:Request):
        cfg=enabled()
        try: values=await form_data(request)
        except (ValueError,UnicodeError): return oauth_error("invalid_request","Invalid token request")
        if values.get("grant_type")!="authorization_code":
            return oauth_error("unsupported_grant_type","Only authorization_code is supported")
        cid=values.get("client_id","")
        client=cfg[1].get(cid)
        if not client or request.headers.get("authorization") or "client_secret" in values:
            return oauth_error("invalid_client","Registered public client required",401)
        verifier=values.get("code_verifier","")
        code=values.get("code","")
        if not VERIFIER.fullmatch(verifier) or not code or len(code)>128 or values.get("resource")!=cfg[0]+"/mcp":
            return oauth_error("invalid_grant","Invalid code, PKCE verifier or resource")
        from agent_api import ROLE_SCOPES, issue_token
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            current=config(conn)
            if current is None or current[0]!=cfg[0] or cid not in current[1]:
                return oauth_error("invalid_grant","Client configuration changed")
            client=current[1][cid]
            row=conn.execute("""SELECT c.*,u.username,u.role,u.session_epoch AS current_epoch
                FROM agent_oauth_codes c JOIN users u ON u.id=c.user_id WHERE c.code_hash=?""",(digest(code),)).fetchone()
            if (not row or row["expires_at"]<=time.time() or row["session_epoch"]!=row["current_epoch"]
                    or row["client_id"]!=cid or row["redirect_uri"]!=values.get("redirect_uri")
                    or row["redirect_uri"] not in client["redirect_uris"] or row["resource"]!=values["resource"]
                    or not hmac.compare_digest(row["challenge"],pkce_challenge(verifier))):
                return oauth_error("invalid_grant","Invalid or expired authorization code")
            scopes=set(json.loads(row["scopes"]))
            if not scopes<=set(client.get("scopes",["read"])) or not scopes<=ROLE_SCOPES.get(row["role"],set()):
                return oauth_error("invalid_grant","Permissions changed")
            conn.execute("DELETE FROM agent_oauth_codes WHERE code_hash=?",(row["code_hash"],))
            _,secret=issue_token(conn,row["username"],scopes,3600,"OAuth: "+str(client.get("name",cid))[:90],audience=row["resource"],oauth_client_id=cid)
        return JSONResponse({"access_token":secret,"token_type":"Bearer","expires_in":3600,
                             "scope":" ".join(sorted(scopes))},headers=HEADERS)
    return router
