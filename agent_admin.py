"""Administrator-only agent credential management. Secrets are displayed once."""
import hmac
import json
import time
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from datetime import datetime, timezone
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from agent_api import SCOPES, ROLE_SCOPES, issue_token

def create_admin_router(*, db, actor, csrf, render):
    router=APIRouter(prefix="/admin/ai-agents")
    def administrator(request):
        account=actor(request)
        return account if account and account["role"]=="admin" else None
    def permitted(request, account, form):
        return account and hmac.compare_digest(str(form.get("csrf","")).encode(), csrf(request,account["username"]).encode())
    def page(request, account, *, secret=None, error="", status=200):
        with db() as conn:
            users=[dict(r) for r in conn.execute("SELECT id,username,role FROM users ORDER BY username")]
            tokens=[dict(r) for r in conn.execute("""SELECT t.id,t.label,t.scopes,t.expires_at,t.revoked,t.session_epoch,
                u.username,u.role,u.session_epoch AS current_epoch FROM agent_tokens t JOIN users u ON u.id=t.user_id
                ORDER BY t.expires_at DESC""")]
            activity=[dict(r) for r in conn.execute("""SELECT a.id,a.token_id,a.action,a.target,a.created_at,
                u.username,t.label FROM agent_audit a LEFT JOIN users u ON u.id=a.user_id
                LEFT JOIN agent_tokens t ON t.id=a.token_id ORDER BY a.id DESC LIMIT 100""")]
        for token in tokens:
            token["scope_list"]=sorted(set(json.loads(token["scopes"])) & ROLE_SCOPES.get(token["role"],set()))
            token["state"]="Revoked" if token["revoked"] else "Invalidated" if token["session_epoch"]!=token["current_epoch"] else "Expired" if token["expires_at"]<=time.time() else "Active"
            token["expiry"]=datetime.fromtimestamp(token["expires_at"],timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
        for event in activity:
            event["timestamp"]=datetime.fromtimestamp(event["created_at"],timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
        result=render(request,"admin/ai_agents.html","AI Agents",{"active_admin":"ai_agents","accounts":users,"tokens":tokens,"activity":activity,
            "csrf":csrf(request,account["username"]),"issued_secret":secret,"error":error},account["username"],status_code=status)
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
    return router
