"""Stateless Streamable HTTP MCP adapter; dispatches only explicitly allowed REST routes.
Bearer auth remains enforced by the underlying API on every operation.
"""
import json
import re
from urllib.parse import urlencode
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from agent_api import authenticate, MAX_DOCUMENT_BYTES
from agent_oauth import resource_url

VERSION = "2025-06-18"
S = {"type":"string"}
I = {"type":"integer","minimum":1}
D = {"type":"array","items":{"type":"object"}}
B = {"type":"boolean","default":True}
O = {"type":"object"}
K = {"enum":["home","about"]}
TOOLS = {
    "friperi_upload_media": ("Upload a bounded base64 PNG/JPEG/WebP image; server removes metadata and returns a public media URL", "POST", "/media/upload", {"data_base64":S}),
    "friperi_post_state": ("Read permitted post status and revision", "GET", "/posts/{identifier}", {"identifier":I}),
    "friperi_publish_post": ("Publish permitted draft after explicit user confirmation", "POST", "/posts/{identifier}/publish", {"identifier":I,"revision":S,"confirm":{"type":"boolean"}}),
    "friperi_update_page": ("Update page title and slug; administrator only, revision checked; updates matching menu group URLs", "POST", "/pages/{identifier}/metadata", {"identifier":I,"title":S,"slug":S,"revision":S,"dry_run":B,"confirm":{"type":"boolean","default":False}}),
    "friperi_delete_page": ("Permanently delete a non-policy page; administrator only; repoint menu group links first; dry-run and explicit confirmation required", "POST", "/pages/{identifier}/delete", {"identifier":I,"revision":S,"dry_run":B,"confirm":{"type":"boolean","default":False}}),
    "friperi_read_menu": ("Read existing menu groups, page visibility, hierarchy and revision", "GET", "/menu", {}),
    "friperi_write_menu": ("Patch a menu group and selected published pages; group has label, optional id, sort_order, url_page_id; pages have id, sort_order, visible, parent. Dry-run first; confirm live changes.", "POST", "/menu", {"group":O,"pages":D,"revision":S,"dry_run":B,"confirm":{"type":"boolean","default":False}}),
    "friperi_context": ("Read effective scopes and languages", "GET", "/context", {}),
    "friperi_schema": ("Read native capabilities", "GET", "/schema", {}),
    "friperi_document_schema": ("Read recursive block schema", "GET", "/schema/document", {}),
    "friperi_list_documents": ("List posts or pages", "GET", "/documents/{kind}", {"kind":{"enum":["post","page"]},"offset":{"type":"integer","minimum":0,"default":0}}),
    "friperi_read_document": ("Read document and revision", "GET", "/documents/{kind}/{identifier}", {"kind":{"enum":["post","page"]},"identifier":I,"language":S}),
    "friperi_validate": ("Validate native blocks", "POST", "/validate", {"document":D}),
    "friperi_create_page": ("Create a hidden draft page", "POST", "/pages", {"title":S,"slug":S}),
    "friperi_create_post": ("Create a draft post", "POST", "/posts", {"title":S,"slug":S,"excerpt":{"type":"string","default":""},"category_id":{"type":["integer","null"],"default":None},"document":D,"image_path":{"type":"string","default":""}}),
    "friperi_page_state": ("Read page and whole-page revision", "GET", "/pages/{identifier}", {"identifier":I}),
    "friperi_preview_page": ("Render page without saving", "POST", "/pages/{identifier}/preview", {"identifier":I,"language":S,"document":D}),
    "friperi_replace_document": ("Dry-run or replace document", "POST", "/documents/{kind}/{identifier}", {"kind":{"enum":["post","page"]},"identifier":I,"language":S,"document":D,"revision":S,"dry_run":B}),
    "friperi_publish_page": ("Publish only when explicitly authorized", "POST", "/pages/{identifier}/publish", {"identifier":I,"revision":S,"confirm":{"type":"boolean"}}),
    "friperi_read_website": ("Read Homepage or About", "GET", "/website/{kind}", {"kind":K,"language":S}),
    "friperi_preview_website": ("Preview Homepage or About without saving", "POST", "/website/{kind}/preview", {"kind":K,"language":S,"document":D}),
    "friperi_replace_website": ("Dry-run or explicitly confirmed live website replacement", "POST", "/website/{kind}", {"kind":K,"language":S,"revision":S,"document":D,"dry_run":B,"confirm":{"type":"boolean","default":False}}),
    "friperi_read_design": ("Read global palette and revision", "GET", "/design", {}),
    "friperi_write_design": ("Dry-run or explicitly confirmed global palette change", "POST", "/design", {"colors":O,"revision":S,"dry_run":B,"confirm":{"type":"boolean","default":False}}),
    "friperi_read_cms_design": ("Read category presentation", "GET", "/cms-design/{category_id}", {"category_id":I}),
    "friperi_write_cms_design": ("Dry-run or explicitly confirmed category presentation change", "POST", "/cms-design/{category_id}", {"category_id":I,"design":O,"revision":S,"dry_run":B,"confirm":{"type":"boolean","default":False}}),
    "friperi_media": ("Search reusable uploaded images by title, description, tags, alt text or filename", "GET", "/media", {"offset":{"type":"integer","minimum":0,"default":0},"q":{"type":"string","default":""}}),
}
def arguments(name, args):
    if name not in TOOLS or not isinstance(args,dict): raise ValueError("Invalid tool")
    _,method,path,props=TOOLS[name]
    if set(args)-set(props): raise ValueError("Unexpected argument")
    values={}
    for key,schema in props.items():
        if key not in args:
            if "default" not in schema: raise ValueError("Missing argument")
            values[key]=schema["default"]
        else: values[key]=args[key]
        v=values[key]
        typ=schema.get("type")
        if "enum" in schema and v not in schema["enum"]: raise ValueError("Invalid choice")
        if typ=="integer" and (type(v) is not int or v<schema.get("minimum",0)): raise ValueError("Invalid integer")
        if typ=="string" and not isinstance(v,str): raise ValueError("Invalid string")
        if typ=="boolean" and type(v) is not bool: raise ValueError("Invalid boolean")
        if typ=="array" and not isinstance(v,list): raise ValueError("Invalid array")
        if typ=="object" and not isinstance(v,dict): raise ValueError("Invalid object")
        if typ==["integer","null"] and v is not None and (type(v) is not int or v<1): raise ValueError("Invalid category")
    for key in re.findall(r"\{(\w+)\}",path):
        path=path.replace("{"+key+"}",str(values.pop(key)))
    query={key:values.pop(key) for key in ("language","offset","q") if key in values}
    return method,"/api/agent/v1"+path,urlencode(query),values

async def dispatch(request,method,path,query,values):
    # Direct ASGI dispatch avoids network hops and never forwards a token elsewhere.
    raw=json.dumps(values,ensure_ascii=False,allow_nan=False).encode() if method=="POST" else b""
    scope=dict(request.scope)
    scope.update(method=method,path=path,raw_path=path.encode(),query_string=query.encode(),root_path="",
                 headers=[(b"authorization",request.headers["authorization"].encode("latin-1")),(b"content-type",b"application/json")])
    for k in ("route","endpoint","path_params","router","state"): scope.pop(k,None)
    sent=False
    status=500
    chunks=[]
    size=0
    async def receive():
        nonlocal sent
        if not sent:
            sent=True
            return {"type":"http.request","body":raw,"more_body":False}
        return {"type":"http.disconnect"}
    async def send(message):
        nonlocal status,size
        if message["type"]=="http.response.start": status=message["status"]
        elif message["type"]=="http.response.body":
            chunk=message.get("body",b"")
            size+=len(chunk)
            if size>2_000_000: raise ValueError("Response exceeds MCP limit")
            chunks.append(chunk)
    await request.app(scope,receive,send)
    raw=b"".join(chunks)
    try: value=json.loads(raw)
    except (ValueError,UnicodeError): value={"html":raw.decode("utf-8",errors="replace")} if status==200 else {"detail":"Request failed"}
    return {"content":[{"type":"text","text":json.dumps({"status":status,"result":value},ensure_ascii=False)}],"isError":status>=400}

def create_router(db):
    router=APIRouter()
    @router.api_route("/mcp",methods=["GET","POST","DELETE"],include_in_schema=False)
    async def mcp(request:Request):
        # Origin-bearing browser requests are not supported; native MCP hosts use HTTPS bearer auth.
        if request.headers.get("origin"):
            raise HTTPException(403,"Browser Origin not permitted")
        with db() as conn: resource=resource_url(conn)
        if resource:
            request.scope["friperi_oauth_audience"]=resource
        try:
            with db() as conn: authenticate(conn,request,"read")
        except HTTPException as exc:
            if exc.status_code==401 and resource:
                metadata=resource.removesuffix("/mcp")+"/.well-known/oauth-protected-resource/mcp"
                raise HTTPException(401,"Authentication required",headers={"WWW-Authenticate": 'Bearer resource_metadata="'+metadata+'"'}) from None
            raise
        headers={"Cache-Control":"no-store","MCP-Protocol-Version":VERSION}
        if request.method!="POST":
            return Response(status_code=405,headers={**headers,"Allow":"POST"})
        if request.headers.get("mcp-protocol-version",VERSION) not in (VERSION,"2025-03-26"):
            raise HTTPException(400,"Unsupported MCP protocol version")
        if request.headers.get("content-type","").split(";")[0].strip().lower()!="application/json":
            raise HTTPException(415,"Expected application/json")
        data=bytearray()
        async for chunk in request.stream():
            data.extend(chunk)
            if len(data)>3_032_768: raise HTTPException(413,"Request too large")
        try: msg=json.loads(data)
        except (ValueError,RecursionError): msg=None
        def error(code,message,identifier=None):
            return JSONResponse({"jsonrpc":"2.0","id":identifier,"error":{"code":code,"message":message}},headers=headers)
        if not isinstance(msg,dict) or msg.get("jsonrpc")!="2.0" or not isinstance(msg.get("method"),str):
            return error(-32600,"Invalid request")
        method=msg["method"]
        identifier=msg.get("id")
        if "id" not in msg:
            return Response(status_code=202,headers=headers)
        params=msg.get("params",{})
        if not isinstance(params,dict): return error(-32602,"Invalid params",identifier)
        if method=="initialize":
            version=params.get("protocolVersion")
            result={"protocolVersion":version if version in (VERSION,"2025-03-26") else VERSION,"capabilities":{"tools":{"listChanged":False}},"serverInfo":{"name":"friperi","version":"1.1.0"}}
        elif method=="ping": result={}
        elif method=="tools/list":
            result={"tools":[{"name":n,"description":v[0],"inputSchema":{"type":"object","properties":v[3],"required":[k for k,s in v[3].items() if "default" not in s],"additionalProperties":False}} for n,v in TOOLS.items()]}
        elif method=="tools/call":
            try:
                args=arguments(params.get("name"),params.get("arguments",{}))
                result=await dispatch(request,*args)
            except Exception:
                result={"isError":True,"content":[{"type":"text","text":"Invalid arguments or internal request failed. Check state before retrying any write."}]}
        else: return error(-32601,"Method not found",identifier)
        return JSONResponse({"jsonrpc":"2.0","id":identifier,"result":result},headers=headers)
    return router
