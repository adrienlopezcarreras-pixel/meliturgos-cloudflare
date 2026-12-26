#!/usr/bin/env python3
"""Real Firefox WebExtension session API test, using fresh isolated profile.
No live accounts, no production prefs, no signature bypass. Temporary add-on
uses Mozilla's supported developer/test install; the signed 4.2.4 is separately
installed permanently in the disposable profile to test its restart survival.
"""
import argparse, hashlib, json, pathlib, secrets, socket, subprocess, threading, time, zipfile
from http.server import HTTPServer,BaseHTTPRequestHandler
SHA="4c70b0f123d55ae40f9df990bccb59d78b15bcd4717a0a6da8d4aff2c761e4b4"
ADDON_ID="via-one-test@local.example"
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
class Marionette:
    def __init__(self,port,proc):
        self.counter=0
        deadline=time.monotonic()+35
        while time.monotonic()<deadline and proc.poll() is None:
            try:self.s=socket.create_connection(("127.0.0.1",port),timeout=1);break
            except OSError:time.sleep(.25)
        else:raise RuntimeError("MARIONETTE_NOT_READY")
        self.s.settimeout(30);self.f=self.s.makefile("rb")
        hello=self.receive()
        if hello.get("marionetteProtocol")!=3:raise RuntimeError("MARIONETTE_PROTOCOL")
        self.call("WebDriver:NewSession",{"capabilities":{"alwaysMatch":{"acceptInsecureCerts":False}}})
    def receive(self):
        n=b""
        while True:
            c=self.f.read(1)
            if c==b":":break
            if not c or len(n)>12 or not c.isdigit():raise RuntimeError("MARIONETTE_FRAME")
            n+=c
        size=int(n)
        if not 0<size<4_000_000:raise RuntimeError("MARIONETTE_SIZE")
        data=self.f.read(size)
        if len(data)!=size:raise RuntimeError("MARIONETTE_SHORT_FRAME")
        return json.loads(data)
    def call(self,name,params):
        self.counter+=1
        data=json.dumps([0,self.counter,name,params],separators=(",",":")).encode()
        self.s.sendall(str(len(data)).encode()+b":"+data)
        reply=self.receive()
        if not isinstance(reply,list) or len(reply)!=4 or reply[:2]!=[1,self.counter]:raise RuntimeError("MARIONETTE_RESPONSE")
        if reply[2]:raise RuntimeError(name+":"+str(reply[2]))
        return reply[3]
    def close(self):
        self.f.close();self.s.close()
def port():
    with socket.socket() as s:s.bind(("127.0.0.1",0));return s.getsockname()[1]
def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument("firefox",type=pathlib.Path);ap.add_argument("signed424",type=pathlib.Path);ap.add_argument("out",type=pathlib.Path);a=ap.parse_args()
    if digest(a.signed424)!=SHA or not a.firefox.is_file() or a.out.exists():raise RuntimeError("INPUT_INVALID")
    a.out.mkdir();profile=a.out/"profile";profile.mkdir()
    profile=profile.resolve()
    # Restrict automation to one local endpoint, on the fresh profile only.
    mp=port()
    (profile/"user.js").write_text(f'user_pref("marionette.port", {mp});\nuser_pref("browser.startup.page", 3);\n',encoding="utf-8")
    secret=secrets.token_hex(16);received=threading.Event();proof={}
    class H(BaseHTTPRequestHandler):
        def log_message(self,*_):pass
        def do_GET(self):
            if self.path!="/fixture":self.send_error(404);return
            self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(b"<!doctype html><title>VIA disposable fixture</title>")
        def do_POST(self):
            n=int(self.headers.get("Content-Length","0"))
            if self.path!="/"+secret or not 0<n<4096 or received.is_set():self.send_error(400);return
            proof.update(json.loads(self.rfile.read(n)));self.send_response(204);self.end_headers();received.set()
    server=HTTPServer(("127.0.0.1",0),H);threading.Thread(target=server.serve_forever,daemon=True).start()
    url=f"http://127.0.0.1:{server.server_port}"
    # A tiny temporary fixture extension, never the production addon or account.
    manifest={"manifest_version":2,"name":"VIA session API fixture","version":"1.0","browser_specific_settings":{"gecko":{"id":"via-session-api-fixture@local.example"}},"permissions":["sessions","tabs","http://127.0.0.1/*"],"background":{"scripts":["test.js"]}}
    js=r"""
(async()=>{
 let r={};
 try{
   const t=await browser.tabs.create({url:BASE+'/fixture'});
   for(let i=0;i<80;i++){if((await browser.tabs.get(t.id)).status==='complete')break;await new Promise(r=>setTimeout(r,100))}
   const value={token:'fixture-only',saved:{active:true,cycle:{received:false},count:3}};
   await browser.sessions.setTabValue(t.id,'via_classic_session_v2',value);
   r.before=JSON.stringify(await browser.sessions.getTabValue(t.id,'via_classic_session_v2'))===JSON.stringify(value);
   await browser.tabs.remove(t.id);
   let closed;
   for(let i=0;i<50;i++){closed=(await browser.sessions.getRecentlyClosed()).find(s=>s.tab?.url===BASE+'/fixture');if(closed)break;await new Promise(r=>setTimeout(r,100))}
   if(!closed)throw Error('closed tab unavailable');
   const restored=await browser.sessions.restore(closed.tab.sessionId);
   r.new_id=restored.tab.id!==t.id;
   const after=await browser.sessions.getTabValue(restored.tab.id,'via_classic_session_v2');
   r.state_preserved=after?.token===value.token&&after.saved.count===3;
   r.unconfirmed_cycle_preserved=after?.saved.cycle.received===false;
   const fresh=await browser.tabs.create({url:BASE+'/fixture'});
   r.new_tab_no_authorization=(await browser.sessions.getTabValue(fresh.id,'via_classic_session_v2'))===undefined;
   await browser.tabs.remove(fresh.id);
   r.closed_id=t.id;r.restored_id=restored.tab.id;
 }catch(e){r.error=String(e)}
 await fetch(BASE+'/'+SECRET,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(r)});
})();
""".replace("BASE",json.dumps(url)).replace("SECRET",json.dumps(secret))
    fixture=a.out/"test-session.xpi"
    with zipfile.ZipFile(fixture,"w") as z:z.writestr("manifest.json",json.dumps(manifest));z.writestr("test.js",js)
    result={"fixture_only":True,"normal_profile_touched":False,"signed_424_tested":False,"candidate_425_installed":False,"live_send":False}
    proc=None;client=None
    def launch(i):
        log=(a.out/f"firefox-{i}.log").open("wb")
        try:return subprocess.Popen([str(a.firefox),"-headless","-no-remote","-profile",str(profile),"-marionette","about:blank"],stdout=log,stderr=subprocess.STDOUT)
        finally:log.close()
    def finish(p,c):
        try:c.call("Marionette:Quit",{"flags":["eAttemptQuit"]})
        except (OSError,RuntimeError):pass
        finally:c.close()
        p.wait(timeout=20)
        if p.returncode!=0:raise RuntimeError("BROWSER_EXIT_NONZERO")
    try:
        proc=launch(1);client=Marionette(mp,proc)
        # Standard non-temporary signed installation, no altered trust policy.
        result["signed_install_response"]=client.call("Addon:Install",{"path":str(a.signed424.resolve()),"temporary":False})
        result["fixture_install_response"]=client.call("Addon:Install",{"path":str(fixture.resolve()),"temporary":True})
        if not received.wait(40):raise RuntimeError("NO_FIXTURE_RECEIPT")
        result["session_api"]=proof
        if not all(proof.get(k) is True for k in ("before","new_id","state_preserved","unconfirmed_cycle_preserved","new_tab_no_authorization")):raise RuntimeError("SESSION_FIXTURE_FAILED")
        finish(proc,client);client=None;proc=None
        proc=launch(2);client=Marionette(mp,proc)
        # Read only this new test profile, never user's app data.
        deadline=time.monotonic()+20
        while time.monotonic()<deadline:
            try:
                addons=json.loads((profile/"extensions.json").read_text(encoding="utf-8"))["addons"]
                matches=[x for x in addons if x.get("id")==ADDON_ID]
                if len(matches)==1 and matches[0].get("active"):break
            except (OSError,ValueError):pass
            time.sleep(.25)
        else:raise RuntimeError("SIGNED_XPI_NOT_ACTIVE_AFTER_RESTART")
        m=matches[0];installed=profile/"extensions"/(ADDON_ID+".xpi")
        result["signed_424_after_restart"]={"version":m.get("version"),"active":m.get("active"),"signedState":m.get("signedState"),"sha256":digest(installed)}
        if m.get("version")!="4.2.4" or m.get("signedState",0)<2 or digest(installed)!=SHA:raise RuntimeError("SIGNED_XPI_MISMATCH")
        result["signed_424_tested"]=True
        finish(proc,client);client=None;proc=None
        result["normal_exit_both"]=True
    except Exception as e:result["error"]=str(e);raise
    finally:
        if client:
            try:client.close()
            except OSError:pass
        if proc and proc.poll() is None:
            proc.terminate();proc.wait(timeout=10)
        server.shutdown();server.server_close()
        (a.out/"receipt.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
        print(json.dumps(result))
if __name__=="__main__":main()
