"""Local tests for the opt-in OAuth flow; never use live credentials."""
import json
import sqlite3
from contextlib import contextmanager
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from agent_api import install_schema, authenticate, issue_token
from agent_oauth import create_router, pkce_challenge, invalidate_grants

ORIGIN="https://cms.example"
RESOURCE=ORIGIN+"/mcp"
CALLBACK="https://client.example/callback"

@pytest.fixture
def oauth(tmp_path, monkeypatch):
    path=tmp_path/"oauth.sqlite"
    @contextmanager
    def db():
        conn=sqlite3.connect(path)
        conn.row_factory=sqlite3.Row
        try:
            with conn: yield conn
        finally: conn.close()
    with db() as conn:
        conn.execute("CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT, role TEXT, session_epoch INTEGER)")
        conn.execute("INSERT INTO users VALUES(1,'test','editor',0)")
        install_schema(conn)
        conn.execute('UPDATE agent_oauth_settings SET enabled=1,origin=? WHERE id=1',(ORIGIN,))
        conn.execute('INSERT INTO agent_oauth_clients(client_id,name,redirect_uris,scopes) VALUES(?,?,?,?)',('test','Test client',json.dumps([CALLBACK]),json.dumps(['read','validate'])))
    app=FastAPI()
    app.include_router(create_router(db=db,actor=lambda request: {"id":1,"username":"test","role":"editor"},csrf=lambda request,user:"test-csrf"))
    return TestClient(app,base_url=ORIGIN),db

def params():
    return {"client_id":"test","response_type":"code","redirect_uri":CALLBACK,"resource":RESOURCE,
            "code_challenge_method":"S256","code_challenge":pkce_challenge("a"*43),"scope":"read validate","state":"abc"}

def grant(client):
    r=client.post("/oauth/authorize",data={**params(),"csrf":"test-csrf","decision":"allow"},headers={"Origin":ORIGIN},follow_redirects=False)
    assert r.status_code==303
    query=parse_qs(urlsplit(r.headers["location"]).query)
    assert query["state"]==["abc"]
    return {"grant_type":"authorization_code","client_id":"test","code":query["code"][0],"redirect_uri":CALLBACK,"resource":RESOURCE,"code_verifier":"a"*43}

def test_metadata_and_consent(oauth):
    client,_=oauth
    assert client.get("/.well-known/oauth-protected-resource/mcp").json()["resource"]==RESOURCE
    assert client.get("/.well-known/oauth-authorization-server").json()["code_challenge_methods_supported"]==["S256"]
    assert client.get("/oauth/authorize",params=params()).status_code==200
    assert client.get("/oauth/authorize",params={**params(),"redirect_uri":"https://evil.example"}).status_code==400
    assert client.get("/oauth/authorize",params={**params(),"scope":"read content:publish"}).status_code==400
    assert client.post("/oauth/authorize",data={**params(),"csrf":"bad","decision":"allow"},headers={"Origin":ORIGIN}).status_code==403
    assert client.post("/oauth/authorize",data={**params(),"csrf":"test-csrf","decision":"allow"},headers={"Origin":"https://evil.example"}).status_code==403

def test_pkce_single_use_audience_and_revocation(oauth):
    client,db=oauth
    data=grant(client)
    assert client.post("/oauth/token",data={**data,"code_verifier":"b"*43}).status_code==400
    assert client.post("/oauth/token",data={**data,"resource":"https://other.example/mcp"}).status_code==400
    result=client.post("/oauth/token",data=data)
    assert result.status_code==200
    token=result.json()["access_token"]
    assert client.post("/oauth/token",data=data).status_code==400
    req=SimpleNamespace(headers={"authorization":"Bearer "+token},scope={})
    with db() as conn:
        with pytest.raises(HTTPException) as error: authenticate(conn,req,"read")
        assert error.value.status_code==401
        req.scope["friperi_oauth_audience"]=RESOURCE
        row=authenticate(conn,req,"read")
        with pytest.raises(HTTPException) as error: authenticate(conn,req,"content:write")
        assert error.value.status_code==403
        conn.execute("UPDATE agent_tokens SET revoked=1 WHERE id=?",(row["id"],))
        with pytest.raises(HTTPException): authenticate(conn,req,"read")

def test_epoch_invalidates_pending_code(oauth):
    client,db=oauth
    data=grant(client)
    with db() as conn: conn.execute("UPDATE users SET session_epoch=1")
    assert client.post("/oauth/token",data=data).status_code==400

def test_client_revocation_preserves_manual_tokens(oauth):
    client,db=oauth
    data=grant(client)
    result=client.post("/oauth/token",data=data)
    assert result.status_code==200
    token=result.json()["access_token"]
    pending=grant(client)
    with db() as conn:
        _,manual=issue_token(conn,"test",["read"])
        invalidate_grants(conn,"test")
        conn.execute("UPDATE agent_oauth_clients SET enabled=0 WHERE client_id='test'")
        assert authenticate(conn,SimpleNamespace(headers={"authorization":"Bearer "+manual}),"read")
        with pytest.raises(HTTPException):
            authenticate(conn,SimpleNamespace(headers={"authorization":"Bearer "+token},scope={"friperi_oauth_audience":RESOURCE}),"read")
    assert client.post("/oauth/token",data=pending).status_code in (400,401)

def test_configuration_changes_without_restart(oauth):
    client,db=oauth
    with db() as conn:
        invalidate_grants(conn)
        conn.execute("UPDATE agent_oauth_settings SET enabled=0 WHERE id=1")
    assert client.get("/.well-known/oauth-authorization-server").status_code==404
    with db() as conn:
        conn.execute("UPDATE agent_oauth_settings SET enabled=1 WHERE id=1")
    assert client.get("/.well-known/oauth-authorization-server").status_code==200
