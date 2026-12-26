#!/usr/bin/env python3
"""Real Firefox WebExtension + sessions API, in a disposable loopback fixture.

Only the host predicates/matches are changed to the private loopback endpoint.
The native messaging scripts and permission are deliberately excluded; no real
ChatGPT, native host, normal profile, signature bypass, or live send is used.
Test both the exact reviewed 4.2.5 and diagnostic 4.2.6 unsigned inputs.
"""
import argparse, hashlib, json, pathlib, secrets, subprocess, threading, time, zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from test_firefox_session_lifecycle import Marionette, port

PINS={
    "4.2.5":"fbf8b3235676f8c1e18611ebabf87875390b5ee087966b9b671e3cc3f42a0dfa",
    "4.2.6":"ccefe40b7755f9ae331fd83da761d05373c3b46e5642ce035890501631f686c1",
    "4.2.7":"a39645866e0899a4c834aef5bc4f43585d8bdf86668990a01276bbd66ffcbbd8"
}
MESSAGE="Continuer le test synthétique"
DRAFT="Brouillon synthétique à conserver"
ID="via-loopback-session-fixture@local.example"
PAGE="""<!doctype html><meta charset="utf-8"><title>VIA session fixture</title>
<style>.ProseMirror{min-height:40px;border:1px solid #999}</style>
<main id="thread">
<div data-message-author-role="user"><p>Demande synthétique</p></div>
<div data-message-author-role="assistant"><p>Le développement de cette fonctionnalité fictive est vérifié par des tests reproductibles et une preuve technique indépendante.</p></div>
<form><div class="ProseMirror" id="prompt-textarea" contenteditable="true"><p><br class="ProseMirror-trailingBreak"></p></div>
<button type="button" data-testid="send-button">Envoyer</button></form></main>
<script>
const editor=document.querySelector('#prompt-textarea');
const mode=location.pathname.split('/').pop();
const ghost=document.createElement('span');
ghost.className='ProseMirror-widget select-none';ghost.setAttribute('data-cumberbatch','');
ghost.setAttribute('inert','');ghost.setAttribute('aria-hidden','true');
ghost.setAttribute('contenteditable','false');ghost.style.pointerEvents='none';
ghost.innerHTML='<span class="cumberbatch-content"><p><span>Suggestion synthétique</span></p></span>';
editor.firstElementChild.prepend(ghost);
if(mode==='draft')editor.firstElementChild.prepend(document.createTextNode(DRAFT));
document.body.dataset.clicks='0';
document.querySelector('[data-testid="send-button"]').addEventListener('click',()=>{
 document.body.dataset.clicks=String(Number(document.body.dataset.clicks)+1);
 document.body.dataset.correct=String(editor.innerText.includes(MESSAGE));
 document.body.dataset.ghostPreserved=String(ghost.isConnected);
 if(mode==='uncertain')return;
 editor.innerHTML='<p><br class="ProseMirror-trailingBreak"></p>';
 const row=document.createElement('div');row.dataset.messageAuthorRole='user';
 const p=document.createElement('p');p.textContent=MESSAGE;row.append(p);
 document.querySelector('#thread').insertBefore(row,document.querySelector('form'));
});
</script>""".replace("DRAFT",json.dumps(DRAFT,ensure_ascii=False)).replace("MESSAGE",json.dumps(MESSAGE,ensure_ascii=False))
PROBE=r"""
browser.runtime.onMessage.addListener(m=>{
 if(m?.type==='fixture.navigate'){
  // Real same-document navigation; only this fixed loopback route is allowed.
  if(location.pathname!=='/c/spa-old')return Promise.resolve({ok:false});
  history.pushState({},'', '/c/spa-new?model=fixture-model');
  return Promise.resolve({ok:true});
 }
 if(m?.type!=='fixture.probe')return;
 const model=new URLSearchParams(location.search).get('model');
 const live=location.origin+location.pathname.replace(/\/$/,'')+(model?'?model='+model:'');
 return browser.runtime.sendMessage({type:'relance:read',documentConversation:live}).then(r=>({
  readOk:r?.ok===true,code:r?.code||null,hasRecord:!!r?.saved,
  clicks:Number(document.body.dataset.clicks),correct:document.body.dataset.correct==='true',
  ghostPreserved:document.body.dataset.ghostPreserved==='true',
  draftPresent:document.querySelector('#prompt-textarea').innerText.includes(DRAFT)
 }));
});
browser.runtime.onMessage.addListener(m=>{
 if(m?.type==='fixture.sender-probe')return browser.runtime.sendMessage({type:'fixture.sender'});
});
""".replace("DRAFT",json.dumps(DRAFT,ensure_ascii=False))
HARNESS=r"""
browser.runtime.onMessage.addListener((m,s)=>{
 if(m?.type!=='fixture.sender')return;
 // Test-only metadata; return booleans, not browsing data.
 return browser.tabs.get(s.tab.id).then(t=>({
  senderMatches:conversation(s.url)===conversation(t.url),
  senderTabMatches:conversation(s.tab.url)===conversation(t.url),
  frameZero:s.frameId===0,
  senderId:s.id===browser.runtime.id,
  newRoute:conversation(s.url)===BASE+'/c/spa-new?model=fixture-model'
 }));
});
(async()=>{
 const result={}, sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const send=(id,type,extra={})=>browser.tabs.sendMessage(id,{type,...extra},{frameId:0});
 async function eventual(fn,check,ms=12000){
  const limit=Date.now()+ms;let value;
  do{try{value=await fn();if(check(value))return value}catch{}await sleep(250)}while(Date.now()<limit);
  return value;
 }
 const status=id=>send(id,'status');
 async function ready(id){const s=await eventual(()=>status(id),v=>!!v?.composer);if(!s?.composer)throw Error('FIXTURE_NOT_READY');return s;}
 async function start(id){await ready(id);const r=await send(id,'start',{settings:{message:MESSAGE,wait:2000,max:1}});if(!r?.ok)throw Error('START_REFUSED');}
 const probe=id=>send(id,'fixture.probe');
 const saved=id=>browser.sessions.getTabValue(id,'via_classic_session_v2');
 const evidence=(s,p)=>({active:s?.active,phase:s?.phase,reason:s?.reason,count:s?.count,attempts:s?.attempts,inFlight:s?.inFlight,probe:p});
 try{
  const a=await browser.tabs.create({url:BASE+'/c/normal'});
  await ready(a.id);const pa=await probe(a.id);
  result.sender_and_new_session={pass:pa.readOk&&!pa.hasRecord,evidence:pa};
  await start(a.id);
  const sa=await eventual(()=>status(a.id),s=>s?.count===1||(!s?.active&&s?.attempts>0));
  const ea=await probe(a.id),ra=await saved(a.id);
  result.automatic_persist_and_click={pass:sa?.count===1&&!sa.active&&ea.clicks===1&&ea.correct&&ea.ghostPreserved&&ra?.saved.count===1&&!ra.saved.active,...evidence(sa,ea)};
  await send(a.id,'stop');
  const spa=await browser.tabs.create({url:BASE+'/c/spa-old'});
  await ready(spa.id);
  const old=await probe(spa.id);
  const nav=await send(spa.id,'fixture.navigate');
  await eventual(()=>browser.tabs.get(spa.id),t=>t?.url===BASE+'/c/spa-new?model=fixture-model');
  const meta=await send(spa.id,'fixture.sender-probe'),afterNav=await probe(spa.id);
  result.spa_sender_current={pass:old.readOk&&nav.ok&&meta.senderTabMatches&&meta.frameZero&&meta.senderId&&afterNav.readOk,meta,probe:afterNav};
  await start(spa.id);
  const ss=await eventual(()=>status(spa.id),s=>s?.count===1||(!s?.active&&s?.attempts>0));
  const ps=await probe(spa.id),rs=await saved(spa.id);
  result.spa_click_after_navigation={pass:ss?.count===1&&!ss.active&&ps.clicks===1&&ps.correct&&rs?.saved.conversation===BASE+'/c/spa-new?model=fixture-model',...evidence(ss,ps)};
  await send(spa.id,'stop');
  const b=await browser.tabs.create({url:BASE+'/c/draft'});
  await start(b.id);await sleep(5500);
  const sb=await status(b.id),pb=await probe(b.id);
  result.draft_protected={pass:sb.count===0&&pb.clicks===0&&pb.draftPresent,...evidence(sb,pb)};
  await send(b.id,'stop');
  const c=await browser.tabs.create({url:BASE+'/c/uncertain'});
  await start(c.id);
  const pc=await eventual(()=>probe(c.id),p=>p?.clicks===1);
  const sc=await status(c.id),rc=await saved(c.id);
  result.unconfirmed_cycle={pass:pc?.clicks===1&&sc.inFlight&&rc?.saved.cycle?.received===false,...evidence(sc,pc)};
  if(result.unconfirmed_cycle.pass){
   await browser.tabs.remove(c.id);
   const closed=await eventual(()=>browser.sessions.getRecentlyClosed(),list=>list?.some(v=>v.tab?.url===BASE+'/c/uncertain'));
   const item=closed?.find(v=>v.tab?.url===BASE+'/c/uncertain');
   if(!item)throw Error('NO_CLOSED_TAB');
   const restored=await browser.sessions.restore(item.tab.sessionId);
   const id=restored.tab.id;await ready(id);
   const sr=await eventual(()=>status(id),s=>s?.inFlight===true);
   await sleep(3500);
   const pr=await probe(id),after=await status(id);
   result.restored_no_duplicate={pass:id!==c.id&&sr?.inFlight===true&&after.inFlight&&pr.clicks===0&&after.count===0,...evidence(after,pr)};
   await send(id,'stop');
  }else{await send(c.id,'stop');result.restored_no_duplicate={pass:false,reason:'No real unconfirmed cycle to restore'};}
 }catch(e){result.error={pass:false,reason:String(e)}}
 await fetch(BASE+'/'+SECRET,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(result)});
})();
""".replace("MESSAGE",json.dumps(MESSAGE,ensure_ascii=False))

def replace_once(s,old,new):
    if s.count(old)!=1:raise RuntimeError("SOURCE_SHAPE")
    return s.replace(old,new)

def fixture(xpi,base,secret):
    raw=xpi.read_bytes()
    with zipfile.ZipFile(xpi) as z:
        manifest=json.loads(z.read("manifest.json"))
        if hashlib.sha256(raw).hexdigest()!=PINS.get(manifest["version"]):raise RuntimeError("INPUT_PIN")
        bg=z.read("background.js").decode()
        content=z.read("content.js").decode()
    boundary="async function viaNativeProbe()"
    if bg.count(boundary)!=1:raise RuntimeError("BACKGROUND_BOUNDARY")
    bg=bg[:bg.index(boundary)]
    bg=replace_once(bg,"u.protocol!=='https:'||!['chatgpt.com','chat.openai.com'].includes(u.hostname)||u.port||u.username||u.password","u.origin!=="+json.dumps(base)+"||u.username||u.password")
    content=replace_once(content,r"const CHAT_HOST = /^https:\/\/(?:chatgpt\.com|chat\.openai\.com)\//;",f"const CHAT_HOST = {{test:url=>url.startsWith({json.dumps(base+'/')})}};")
    # Retain exact session, sender, authorization, DOM and relay code. Prevent
    # access to any native host, even if a Windows machine has one installed.
    manifest={"manifest_version":3,"name":"VIA disposable session test","version":manifest["version"],
              "permissions":["storage","scripting","alarms","sessions"],
              "host_permissions":["http://127.0.0.1/*"],
              "background":{"scripts":["background.js","harness.js"]},
              "content_scripts":[{"matches":["http://127.0.0.1/*"],"js":["content.js","probe.js"],"run_at":"document_idle"}],
              "browser_specific_settings":{"gecko":{"id":ID,"strict_min_version":"142.0"}},"incognito":"not_allowed"}
    return {"manifest.json":json.dumps(manifest),"background.js":bg,"content.js":content,
            "probe.js":PROBE,"harness.js":HARNESS.replace("BASE",json.dumps(base)).replace("SECRET",json.dumps(secret))}

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("firefox",type=pathlib.Path);p.add_argument("xpi",type=pathlib.Path);p.add_argument("out",type=pathlib.Path);a=p.parse_args()
    if not a.firefox.is_file() or a.out.exists():raise RuntimeError("INPUT_INVALID")
    a.out.mkdir();profile=(a.out/"profile").resolve();profile.mkdir()
    mp=port();(profile/"user.js").write_text(f'user_pref("marionette.port", {mp});\n',encoding="utf-8")
    secret=secrets.token_hex(16);received=threading.Event();proof={}
    class H(BaseHTTPRequestHandler):
        def log_message(self,*_):pass
        def do_GET(self):
            if self.path not in ("/c/normal","/c/draft","/c/uncertain","/c/spa-old"):self.send_error(404);return
            self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.end_headers();self.wfile.write(PAGE.encode())
        def do_POST(self):
            n=int(self.headers.get("Content-Length","0"))
            if self.path!="/"+secret or not 0<n<32768 or received.is_set():self.send_error(400);return
            proof.update(json.loads(self.rfile.read(n)));self.send_response(204);self.end_headers();received.set()
    server=HTTPServer(("127.0.0.1",0),H);threading.Thread(target=server.serve_forever,daemon=True).start()
    base=f"http://127.0.0.1:{server.server_port}"
    proc=None;client=None
    result={"fixture_only":True,"normal_profile_touched":False,"native_bridge":False,"live_send":False,"source_sha256":hashlib.sha256(a.xpi.read_bytes()).hexdigest()}
    try:
        files=fixture(a.xpi,base,secret);addon=a.out/"fixture.xpi"
        with zipfile.ZipFile(addon,"w") as z:
            for name,data in files.items():z.writestr(name,data)
        with (a.out/"firefox.log").open("wb") as log:
            proc=subprocess.Popen([str(a.firefox),"-headless","-no-remote","-profile",str(profile),"-marionette","about:blank"],stdout=log,stderr=subprocess.STDOUT)
        client=Marionette(mp,proc)
        result["install"]=client.call("Addon:Install",{"path":str(addon.resolve()),"temporary":True})
        if not received.wait(100):raise RuntimeError("NO_REAL_EXTENSION_RECEIPT")
        result["results"]=proof
        required={"sender_and_new_session","automatic_persist_and_click","draft_protected","unconfirmed_cycle","restored_no_duplicate","spa_sender_current","spa_click_after_navigation"}
        if set(proof)!=required or not all(v.get("pass") is True for v in proof.values()):raise RuntimeError("REAL_EXTENSION_SESSION_FAILED")
        result["pass"]=True
    except Exception as e:result["error"]=str(e);raise
    finally:
        if client:
            try:client.call("Marionette:Quit",{"flags":["eAttemptQuit"]})
            except (OSError,RuntimeError):pass
            finally:client.close()
        if proc and proc.poll() is None:
            try:proc.wait(timeout=20)
            except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=10)
        server.shutdown();server.server_close()
        (a.out/"receipt.json").write_text(json.dumps(result,indent=2,ensure_ascii=False),encoding="utf-8")
        print(json.dumps(result,ensure_ascii=True))
if __name__=="__main__":main()
