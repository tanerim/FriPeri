"""Minimal MCP stdio bridge for FriPeri agent API v1; no third-party dependencies."""
import json
import os
import sys
from urllib.parse import urlsplit, urlencode
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.error import HTTPError

TOOLS = {
    "friperi_document_schema": ("Read recursive native block JSON Schema", {}),
    "friperi_preview_page": ("Render unpublished page preview without saving; returns HTML", {"identifier":{"type":"integer"},"language":{"type":"string"},"document":{"type":"array","items":{"type":"object"}}}),
    "friperi_schema": ("Read supported blocks and appearance constraints", {}),
    "friperi_context": ("Read account scopes, languages and categories", {}),
    "friperi_list_documents": ("List permitted posts or pages", {"kind":{"enum":["post","page"]},"offset":{"type":"integer","minimum":0}}),
    "friperi_read_document": ("Read document and revision", {"kind":{"enum":["post","page"]},"identifier":{"type":"integer"},"language":{"type":"string"}}),
    "friperi_validate": ("Validate blocks without saving", {"document":{"type":"array","items":{"type":"object"}}}),
    "friperi_replace_document": ("Dry-run or replace existing document; published content requires publish scope", {"kind":{"enum":["post","page"]},"identifier":{"type":"integer"},"language":{"type":"string"},"revision":{"type":"string"},"document":{"type":"array","items":{"type":"object"}},"dry_run":{"type":"boolean","default":True}}),
    "friperi_create_page": ("Create unpublished hidden page with explicit unique slug; on conflict inspect existing page", {"title":{"type":"string"},"slug":{"type":"string"}}),
    "friperi_page_state": ("Read page metadata and whole-page revision", {"identifier":{"type":"integer"}}),
    "friperi_audit": ("Read successful mutation audit entries (admin scope)", {"offset":{"type":"integer","minimum":0}}),
}
OPTIONAL = {"offset","dry_run"}
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
def call(name,args):
    base=os.environ["FRIPERI_URL"].rstrip("/")
    parts=urlsplit(base)
    if parts.scheme!="https" or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment or parts.path:
        raise ValueError("FRIPERI_URL must be an HTTPS origin")
    token=os.environ["FRIPERI_TOKEN"]
    path={"friperi_document_schema":"/schema/document","friperi_schema":"/schema","friperi_context":"/context","friperi_validate":"/validate","friperi_audit":"/audit"}.get(name)
    payload=None
    if name in ("friperi_list_documents","friperi_read_document","friperi_replace_document"):
        if args["kind"] not in ("post","page"): raise ValueError("Invalid kind")
        path="/documents/"+args["kind"]
        if name!="friperi_list_documents":
            if type(args["identifier"]) is not int: raise ValueError("Invalid identifier")
            path+="/"+str(args["identifier"])+"?"+urlencode({"language":args["language"]})
        if name=="friperi_replace_document":
            payload={k:args[k] for k in ("document","revision")}
            payload["dry_run"]=args.get("dry_run",True)
    if name in ("friperi_audit","friperi_list_documents"):
        path+="?"+urlencode({"offset":args.get("offset",0)})
    if name=="friperi_validate": payload={"document":args["document"]}
    if name=="friperi_create_page":
        path="/pages"
        payload={k:args[k] for k in ("title","slug")}
    if name=="friperi_page_state":
        if type(args["identifier"]) is not int: raise ValueError("Invalid identifier")
        path="/pages/"+str(args["identifier"])
    if name=="friperi_preview_page":
        if type(args["identifier"]) is not int: raise ValueError("Invalid identifier")
        path="/pages/"+str(args["identifier"])+"/preview?"+urlencode({"language":args["language"]})
        payload={"document":args["document"]}
    req=Request(base+"/api/agent/v1"+path,data=json.dumps(payload).encode() if payload is not None else None,
                headers={"Authorization":"Bearer "+token,"Content-Type":"application/json","Accept":"application/json"})
    with build_opener(NoRedirect()).open(req,timeout=30) as response:
        raw=response.read(2_000_001)
        if len(raw)>2_000_000: raise ValueError("Response too large")
        if name=="friperi_preview_page": return {"html":raw.decode("utf-8"),"persisted":False}
        return json.loads(raw)
def handle(msg):
    method=msg.get("method");params=msg.get("params") or {}
    if method=="initialize":
        return {"protocolVersion":"2025-03-26","capabilities":{"tools":{"listChanged":False}},"serverInfo":{"name":"friperi","version":"1.0.0"}}
    if method=="ping": return {}
    if method=="tools/list":
        return {"tools":[{"name":name,"description":desc,"inputSchema":{"type":"object","properties":props,
                "required":[key for key in props if key not in OPTIONAL],"additionalProperties":False}} for name,(desc,props) in TOOLS.items()]}
    if method=="tools/call":
        try:
            name=params["name"];args=params.get("arguments",{})
            if name not in TOOLS: raise ValueError("Unknown tool")
            result=call(name,args)
            return {"content":[{"type":"text","text":json.dumps(result,ensure_ascii=False)}]}
        except HTTPError as exc:
            try:
                detail=json.loads(exc.read(16384)).get("detail")
            except (ValueError, AttributeError):
                detail=None
            return {"isError":True,"content":[{"type":"text","text":json.dumps({"status":exc.code,"detail":detail},ensure_ascii=False)}]}
        except Exception:
            return {"isError":True,"content":[{"type":"text","text":"Invalid arguments or connection failure"}]}
    raise KeyError("Unknown method")
def main():
    for line in sys.stdin:
        msg=None
        try:
            msg=json.loads(line)
            if not isinstance(msg,dict) or "id" not in msg: continue
            response={"jsonrpc":"2.0","id":msg["id"],"result":handle(msg)}
        except Exception:
            response={"jsonrpc":"2.0","id":msg.get("id") if isinstance(msg,dict) else None,"error":{"code":-32601,"message":"Invalid request or unsupported method"}}
        print(json.dumps(response,ensure_ascii=False),flush=True)
if __name__=="__main__": main()
