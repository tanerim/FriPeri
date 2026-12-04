"""Dependency-free FriPeri agent client. No cookies, automatic retries or publication."""
import json
import os
from pathlib import Path
from urllib.parse import urlsplit, urlencode
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.error import HTTPError

class FriPeriError(RuntimeError):
    def __init__(self,status,detail):
        self.status=status
        self.detail=detail
        super().__init__(f"FriPeri HTTP {status}: {detail}")

class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

class FriPeri:
    def __init__(self,url,token,timeout=30):
        parts=urlsplit(url.rstrip("/"))
        if parts.scheme!="https" or not parts.hostname or parts.username or parts.password or parts.path or parts.query or parts.fragment:
            raise ValueError("Expected an HTTPS origin")
        if not token.startswith("fp_") or any(c.isspace() for c in token):
            raise ValueError("Expected a FriPeri bearer token")
        self.url=url.rstrip("/")
        self._token=token
        self.timeout=timeout
        self._opener=build_opener(_NoRedirect())
    @classmethod
    def from_env(cls):
        return cls(os.environ["FRIPERI_URL"],os.environ["FRIPERI_TOKEN"])
    def _request(self,path,payload=None,html=False):
        req=Request(self.url+"/api/agent/v1"+path,
            data=json.dumps(payload,ensure_ascii=False,allow_nan=False).encode("utf-8") if payload is not None else None,
            headers={"Authorization":"Bearer "+self._token,"Content-Type":"application/json","Accept":"text/html" if html else "application/json"})
        try:
            with self._opener.open(req,timeout=self.timeout) as response:
                raw=response.read(8_000_001)
                if len(raw)>8_000_000: raise ValueError("Response too large")
                return raw.decode("utf-8") if html else json.loads(raw)
        except HTTPError as exc:
            try: detail=json.loads(exc.read(16384)).get("detail")
            except (ValueError,AttributeError): detail="Request rejected"
            raise FriPeriError(exc.code,detail) from None
    def context(self): return self._request("/context")
    def get_schema(self): return self._request("/schema/document")
    def get_capabilities(self): return self._request("/schema")
    def create_page(self,title,slug):
        return self._request("/pages",{"title":title,"slug":slug})
    def list_pages(self,offset=0):
        return self._request("/documents/page?"+urlencode({"offset":offset}))
    def get_page(self,page_id):
        return self._request("/pages/"+str(int(page_id)))
    def get_document(self,page_id,language="en"):
        return self._request("/documents/page/"+str(int(page_id))+"?"+urlencode({"language":language}))
    def validate(self,document):
        return self._request("/validate",{"document":document})
    def save_draft(self,page_id,document,language="en",*,revision):
        # Caller must supply the revision observed before authoring.
        current=self.get_document(page_id,language)
        if current["published"]: raise ValueError("Refusing to edit a published page")
        if current["revision"]!=revision: raise FriPeriError(409,"Revision changed; review before saving")
        path="/documents/page/"+str(int(page_id))+"?"+urlencode({"language":language})
        payload={"revision":revision,"document":document,"dry_run":True}
        self._request(path,payload)
        payload["dry_run"]=False
        result=self._request(path,payload)
        if not result.get("persisted") or result.get("published"): raise ValueError("Unexpected save result")
        return result
    def preview(self,page_id,document=None,language="en",*,output=None):
        payload={} if document is None else {"document":document}
        html=self._request("/pages/"+str(int(page_id))+"/preview?"+urlencode({"language":language}),payload,html=True)
        if output is not None: Path(output).write_text(html,encoding="utf-8")
        return html
