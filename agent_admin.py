"""Administrator-only agent credential management. Secrets are displayed once."""
import hmac
import re
import json
import time
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from datetime import datetime, timezone
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from agent_api import SCOPES, ROLE_SCOPES, issue_token
from agent_oauth import admin_state, validate_origin, validate_client, invalidate_grants

def create_admin_router(*, db, actor, csrf, render):
    router=APIRouter(prefix="/admin/ai-agents")
    def administrator(request):
        account=actor(request)
        return account if account and account["role"]=="admin" else None
    def permitted(request, account, form):
        return account and hmac.compare_digest(str(form.get("csrf","")).encode(), csrf(request,account["username"]).encode())
    def page(request, account, *, secret=None, error="", status=200):
        with db() as conn:
            oauth=admin_state(conn)
            users=[dict(r) for r in conn.execute("SELECT id,username,role FROM users ORDER BY username")]
            tokens=[dict(r) for r in conn.execute("""SELECT t.id,t.label,t.scopes,t.expires_at,t.revoked,t.session_epoch,
                u.username,u.role,u.session_epoch AS current_epoch FROM agent_tokens t JOIN users u ON u.id=t.user_id
                ORDER BY t.expires_at DESC""")]
            # Count separately; only fetch the selected page of audit rows.
            page_size=25
            raw_page=request.query_params.get("activity_page","1")
            activity_page=int(raw_page) if re.fullmatch(r"[0-9]{1,9}",raw_page) else 1
            activity_total=conn.execute("SELECT COUNT(*) FROM agent_audit").fetchone()[0]
            activity_pages=max(1,(activity_total+page_size-1)//page_size)
            activity_page=max(1,min(activity_page,activity_pages))
            offset=(activity_page-1)*page_size
            activity=[dict(r) for r in conn.execute("""SELECT a.id,a.token_id,a.action,a.target,a.created_at,
                u.username,COALESCE(NULLIF(a.agent_label,''),t.label) AS label
                FROM agent_audit a LEFT JOIN users u ON u.id=a.user_id
                LEFT JOIN agent_tokens t ON t.id=a.token_id ORDER BY a.id DESC LIMIT ? OFFSET ?""",(page_size,offset))]

        for token in tokens:
            token["scope_list"]=sorted(set(json.loads(token["scopes"])) & ROLE_SCOPES.get(token["role"],set()))
            token["state"]="Revoked" if token["revoked"] else "Invalidated" if token["session_epoch"]!=token["current_epoch"] else "Expired" if token["expires_at"]<=time.time() else "Active"
            token["expiry"]=datetime.fromtimestamp(token["expires_at"],timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
        for event in activity:
            event["timestamp"]=datetime.fromtimestamp(event["created_at"],timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
        result=render(request,"admin/ai_agents.html","AI Agents",{"active_admin":"ai_agents","accounts":users,"tokens":tokens,"activity":activity,
            "csrf":csrf(request,account["username"]),"issued_secret":secret,"error":error,
            "oauth":oauth,"oauth_scopes":sorted(SCOPES),
            "activity_total":activity_total,"activity_page":activity_page,"activity_pages":activity_pages,
            "activity_start":offset+1 if activity_total else 0,"activity_end":offset+len(activity)},account["username"],status_code=status)
        result.headers["Cache-Control"]="no-store, private"
        # no-referrer can serialize Origin as null on same-origin HTML form POSTs.
        # Keep same-origin requests verifiable; disclose no referrer to external sites.
        result.headers["Referrer-Policy"]="same-origin"
        return result
    @router.get("",response_class=HTMLResponse)
    def index(request: Request):
        account=administrator(request)
        if not account: return Response(status_code=403)
        return page(request,account)
    @router.post("/oauth/settings")
    async def oauth_settings(request: Request):
        account=administrator(request)
        if not account: return Response(status_code=403)
        form=await request.form()
        if not permitted(request,account,form): return Response(status_code=403)
        try:
            enabled=form.get("enabled")=="1"
            raw=str(form.get("origin",""))
            origin=validate_origin(raw) if raw.strip() or enabled else ""
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                old=admin_state(conn)
                if old["origin"]!=origin or old["enabled"]!=enabled:
                    invalidate_grants(conn)
                conn.execute("UPDATE agent_oauth_settings SET enabled=?,origin=? WHERE id=1",(int(enabled),origin))
        except ValueError as exc:
            return page(request,account,error=str(exc),status=400)
        return RedirectResponse("/admin/ai-agents#oauth-configuration",status_code=303)

    @router.post("/oauth/clients/save")
    async def oauth_client_save(request: Request):
        account=administrator(request)
        if not account: return Response(status_code=403)
        form=await request.form()
        if not permitted(request,account,form): return Response(status_code=403)
        cid=str(form.get("client_id","")).strip()
        original=str(form.get("original_id",""))
        try:
            if original and original!=cid: raise ValueError("Client ID cannot be changed; create a new client")
            client=validate_client(cid,str(form.get("name","")),str(form.get("redirect_uris","")).split(),set(form.getlist("scopes")))
            enabled=form.get("enabled")=="1"
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                old=conn.execute("SELECT * FROM agent_oauth_clients WHERE client_id=?",(cid,)).fetchone()
                if original and not old: raise ValueError("Client not found")
                if not original and old: raise ValueError("Client ID already exists")
                redirects=json.dumps(client["redirect_uris"])
                scopes=json.dumps(client["scopes"])
                if old and (old["redirect_uris"]!=redirects or old["scopes"]!=scopes or bool(old["enabled"])!=enabled):
                    invalidate_grants(conn,cid)
                conn.execute("""INSERT INTO agent_oauth_clients(client_id,name,redirect_uris,scopes,enabled)
                    VALUES(?,?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET name=excluded.name,
                    redirect_uris=excluded.redirect_uris,scopes=excluded.scopes,enabled=excluded.enabled""",
                    (cid,client["name"],redirects,scopes,int(enabled)))
        except ValueError as exc:
            return page(request,account,error=str(exc),status=400)
        return RedirectResponse("/admin/ai-agents#oauth-configuration",status_code=303)

    @router.post("/oauth/clients/delete")
    async def oauth_client_delete(request: Request):
        account=administrator(request)
        if not account: return Response(status_code=403)
        form=await request.form()
        if not permitted(request,account,form): return Response(status_code=403)
        if form.get("confirm")!="delete": return Response(status_code=400)
        cid=str(form.get("client_id",""))
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if not conn.execute("SELECT 1 FROM agent_oauth_clients WHERE client_id=?",(cid,)).fetchone():
                return Response(status_code=404)
            invalidate_grants(conn,cid)
            conn.execute("DELETE FROM agent_oauth_clients WHERE client_id=?",(cid,))
        return RedirectResponse("/admin/ai-agents#oauth-configuration",status_code=303)

    @router.get("/skill/download")
    def download_skill(request: Request):
        if not administrator(request):
            return Response(status_code=403)
        root = Path(__file__).resolve().parent / "skills" / "friperi-designer"
        # Package only explicitly reviewed public skill sources, never runtime files.
        files = ("SKILL.md", "README.md")
        if any(not (root / name).is_file() or (root / name).is_symlink()
               or (root / name).resolve().parent != root.resolve() for name in files):
            return Response("Skill package unavailable", status_code=503)
        archive = BytesIO()
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as z:
            for name in files:
                z.writestr("friperi-designer/" + name, (root / name).read_bytes())
        return Response(archive.getvalue(), media_type="application/zip", headers={
            "Content-Disposition": 'attachment; filename="friperi-designer.zip"',
            "Cache-Control": "no-store, private",
            "X-Content-Type-Options": "nosniff",
        })
    @router.post("/issue")
    async def issue(request: Request):
        account=administrator(request)
        if not account: return Response(status_code=403)
        form=await request.form()
        if not permitted(request,account,form): return Response(status_code=403)
        label=str(form.get("label","")).strip()
        username=str(form.get("username",""))
        scopes=set(form.getlist("scopes"))
        ttl=str(form.get("ttl",""))
        if not label or len(label)>100 or not scopes or not scopes<=SCOPES or ttl not in {"3600","86400","604800","2592000"}:
            return page(request,account,error="Invalid label, scope or lifetime.",status=400)
        try:
            with db() as conn:
                conn.execute("BEGIN IMMEDIATE")
                _,secret=issue_token(conn,username,scopes,int(ttl),label)
        except ValueError as exc:
            return page(request,account,error=str(exc),status=400)
        return page(request,account,secret=secret)
    @router.post("/{token_id}/revoke")
    async def revoke(token_id: str,request: Request):
        account=administrator(request)
        if not account: return Response(status_code=403)
        form=await request.form()
        if not permitted(request,account,form): return Response(status_code=403)
        with db() as conn:
            conn.execute("UPDATE agent_tokens SET revoked=1 WHERE id=?",(token_id,))
        return RedirectResponse("/admin/ai-agents",status_code=303)
    @router.post("/{token_id}/delete")
    async def delete(token_id: str,request: Request):
        account=administrator(request)
        if not account: return Response(status_code=403)
        form=await request.form()
        if not permitted(request,account,form): return Response(status_code=403)
        if form.get("confirm")!="delete": return Response(status_code=400)
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            token=conn.execute("SELECT label FROM agent_tokens WHERE id=?",(token_id,)).fetchone()
            if not token: return Response(status_code=404)
            # Retain the human-readable label in historical audit events.
            conn.execute("UPDATE agent_audit SET agent_label=? WHERE token_id=? AND agent_label=''",(token["label"],token_id))
            conn.execute("DELETE FROM agent_tokens WHERE id=?",(token_id,))
        return RedirectResponse("/admin/ai-agents",status_code=303)
    return router
