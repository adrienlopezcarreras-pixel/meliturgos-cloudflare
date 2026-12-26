#!/usr/bin/env python3
"""Unsigned SPA-aware session-authority candidate. No signing or deployment."""
import argparse, hashlib, json, pathlib, subprocess, tempfile
from stage_classic_firefox_425 import entries, archive, need, swap

BASE="ccefe40b7755f9ae331fd83da761d05373c3b46e5642ce035890501631f686c1"

def build(raw):
    need(hashlib.sha256(raw).hexdigest()==BASE,"SPA_BASE_PIN")
    files=entries(raw)
    bg=files["background.js"]
    bg=swap(bg,b"""function current(sender) {
  const tab=sender?.tab;
  if(sender.id!==api.runtime.id||!Number.isInteger(tab?.id)||sender.frameId!==0||tab.incognito||(tab.cookieStoreId&&tab.cookieStoreId!=='firefox-default'))return null;
  const path=conversation(sender.url), tabPath=conversation(tab.url);
  return path&&path===tabPath?{id:tab.id,path}:null;
}""",b"""function current(sender, documentConversation) {
  const tab=sender?.tab;
  if(sender?.id!==api.runtime.id||!Number.isInteger(tab?.id)||sender.frameId!==0||tab.incognito||(tab.cookieStoreId&&tab.cookieStoreId!=='firefox-default'))return null;
  const initial=conversation(sender.url), path=conversation(tab.url);
  // Firefox keeps MessageSender.url at document creation across pushState.
  // The trusted extension's top-frame script supplies its LIVE location.
  // The reported route must exactly match browser-owned tab metadata;
  // the original sender must still belong to the same permitted origin.
  if(!initial||!path||typeof documentConversation!=='string'||documentConversation!==path)return null;
  const origin=new URL(path).origin;
  if(new URL(initial).origin!==origin||(sender.origin!==undefined&&sender.origin!==origin))return null;
  return {id:tab.id,path};
}
async function stillCurrent(target) {
  const tab=await api.tabs.get(target.id);
  return !!tab&&conversation(tab.url)===target.path&&!tab.incognito&&(!tab.cookieStoreId||tab.cookieStoreId==='firefox-default');
}""")
    bg=swap(bg,b"const target=current(sender);",b"const target=current(sender,msg.documentConversation);")
    bg=swap(bg,b"""    try{
      const previous=await api.sessions.getTabValue(target.id,SESSION_KEY);""",b"""    try{
      // The queue may outlive the sender's active route. Recheck even reads.
      if(!await stillCurrent(target))return {ok:false,code:'SESSION_TAB_CHANGED'};
      const previous=await api.sessions.getTabValue(target.id,SESSION_KEY);
      if(!await stillCurrent(target))return {ok:false,code:'SESSION_TAB_CHANGED'};""")
    bg=swap(bg,b"""          if(data.active)await api.sessions.setTabValue(target.id,SESSION_KEY,
            {token:previous.token,saved:{...data,active:false,updatedAt:Date.now()}});""",b"""          if(data.active){
            if(!await stillCurrent(target))return {ok:false,code:'SESSION_TAB_CHANGED'};
            await api.sessions.setTabValue(target.id,SESSION_KEY,
              {token:previous.token,saved:{...data,active:false,updatedAt:Date.now()}});
          }""")
    bg=swap(bg,b"""      const tab=await api.tabs.get(target.id);
      if(conversation(tab.url)!==target.path||tab.incognito||(tab.cookieStoreId&&tab.cookieStoreId!=='firefox-default'))return {ok:false,code:'SESSION_TAB_CHANGED'};""",b"""      if(!await stillCurrent(target))return {ok:false,code:'SESSION_TAB_CHANGED'};""")
    files["background.js"]=bg
    c=files["content.js"]
    old=b"{type:'relance:write',saved:saved()}"
    need(c.count(old)==2,"SPA_WRITE_SHAPE")
    c=c.replace(old,b"{type:'relance:write',documentConversation:key(),saved:saved()}")
    c=swap(c,b"{type:'relance:read'}",b"{type:'relance:read',documentConversation:key()}")
    files["content.js"]=c
    m=json.loads(files["manifest.json"])
    need(m["version"]=="4.2.6","SPA_VERSION")
    files["manifest.json"]=json.dumps(dict(m,version="4.2.7"),ensure_ascii=False,indent=2).encode()
    files["popup.html"]=swap(files["popup.html"],b"4.2.6",b"4.2.7")
    return archive(files)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("base",type=pathlib.Path);p.add_argument("output",type=pathlib.Path)
    a=p.parse_args();raw=a.base.read_bytes();out=build(raw)
    need(out==build(raw),"SPA_NONDETERMINISTIC")
    with tempfile.TemporaryDirectory() as d:
        for name,raw in entries(out).items():
            if name.endswith(".js"):
                f=pathlib.Path(d)/name;f.write_bytes(raw);subprocess.run(["node","--check",str(f)],check=True)
    with a.output.open("xb") as f:f.write(out)
    print(json.dumps({"unsigned":True,"version":"4.2.7","sha256":hashlib.sha256(out).hexdigest(),"installed":False,"live_send":False}))
