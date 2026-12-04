import sqlite3
import time
import json
from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from agent_api import install_schema, issue_token, authenticate, appearance_schema, revision

@pytest.fixture
def db():
    conn=sqlite3.connect(":memory:")
    conn.row_factory=sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,role TEXT,session_epoch INTEGER)")
    conn.execute("INSERT INTO users VALUES(1,'agent','cc',0)")
    install_schema(conn)
    yield conn
    conn.close()

def test_scope_revocation(db):
    key,secret=issue_token(db,"agent",["read"])
    req=SimpleNamespace(headers={"authorization":"Bearer "+secret})
    assert authenticate(db,req,"read")["user_id"]==1
    with pytest.raises(HTTPException) as error: authenticate(db,req,"content:write")
    assert error.value.status_code==403
    assert db.execute("SELECT secret_hash FROM agent_tokens").fetchone()[0]!=secret
    db.execute("UPDATE agent_tokens SET revoked=1 WHERE id=?",(key,))
    with pytest.raises(HTTPException) as error: authenticate(db,req,"read")
    assert error.value.status_code==401

def test_scope_and_epoch(db):
    with pytest.raises(ValueError): issue_token(db,"agent",["audit:read"])
    _,secret=issue_token(db,"agent",["read"])
    db.execute("UPDATE users SET session_epoch=1")
    with pytest.raises(HTTPException): authenticate(db,SimpleNamespace(headers={"authorization":"Bearer "+secret}),"read")

def test_schema_and_revision():
    assert appearance_schema()["section"]["gap"]["maximum"]==100
    assert appearance_schema()["button"]["button_text"]["pattern"]
    assert revision({"a":1,"b":2})==revision({"b":2,"a":1})
