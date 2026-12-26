#!/usr/bin/env python3
"""Real Firefox DOM test of the exact 4.2.5 payload; simulated persistence and sends.
Never opens ChatGPT, installs an extension, touches native messaging or sends a real message.
"""
import argparse, hashlib, json, pathlib, subprocess, time, zipfile
from test_firefox_session_lifecycle import Marionette, port
SHA="fbf8b3235676f8c1e18611ebabf87875390b5ee087966b9b671e3cc3f42a0dfa"
def take(s,a,b):
    if s.count(a)!=1 or s.count(b)!=1:raise ValueError("SOURCE_BOUNDARY")
    start=s.index(a);return s[start:s.index(b,start)]
TEST=r"""
const results={};
let clicks=0,mode='ok',stored=null,storeCalls=0,ghostBefore='',eventFailure='';
const fixture=document.querySelector('#fixture');
const reply='Le développement a été réalisé avec un résultat concret et des vérifications techniques reproductibles sur le projet.';
const next='La correction suivante a été intégrée, le test fonctionnel confirme le résultat et les contrôles historiques sont préservés.';
const message='Continuer le travail de test';
const br='<br class="ProseMirror-trailingBreak">';
function newTurn(role,text){const div=document.createElement('div');div.dataset.messageAuthorRole=role;const p=document.createElement('p');p.textContent=text;div.append(p);return div}
function addTurn(role,text){fixture.querySelector('#thread').insertBefore(newTurn(role,text),fixture.querySelector('form'))}
function putGhost(c){
   const p=c.firstElementChild;
   const g=document.createElement('span');g.className='ProseMirror-widget select-none';g.setAttribute('data-cumberbatch','');g.setAttribute('inert','');g.setAttribute('aria-hidden','true');g.setAttribute('contenteditable','false');g.style.pointerEvents='none';
   const body=document.createElement('span');body.className='cumberbatch-content';const para=document.createElement('p');const leaf=document.createElement('span');leaf.textContent='Suggestion synthétique';para.append(leaf);body.append(para);g.append(body);p.prepend(g);ghostBefore=g.outerHTML;
}
function setup(withGhost=true){
 clicks=0;mode='ok';stored=null;storeCalls=0;eventFailure='';
 fixture.innerHTML='<main id="thread"><form><div class="ProseMirror" id="prompt-textarea" contenteditable="true"><p>'+br+'</p></div><button type="button" data-testid="send-button">Envoyer</button></form></main>';
 addTurn('user','Demande de test isolée');addTurn('assistant',reply);
 const c=composer();if(withGhost)putGhost(c);else ghostBefore='';
 const btn=sendButton().el;btn.addEventListener('click',()=>{
   clicks++;
   if(!stored?.cycle||stored.cycle.received||stored.message!==message)eventFailure='click without durable record';
   if(draft(c)!==message)eventFailure='wrong draft clicked';
   if(withGhost&&c.querySelector('.ProseMirror-widget')?.outerHTML!==ghostBefore)eventFailure='ghost changed';
   if(mode==='uncertain')return;
   c.innerHTML='<p>'+br+'</p>';addTurn('user',message);
 });
 Object.assign(st,{active:true,phase:'activé',count:0,attempts:0,max:2,wait:2000,message,conversation:key(),signature:snapshot().sig,stableAt:now()-3000,busySeen:false,lastBusyAt:0,cycle:null,writing:false,retryAt:0,lastSent:0,history:[],lastSaveAt:0,restoring:false});
 return c;
}
async function waitIdle(){for(let i=0;i<80&&st.writing;i++)await delay(60);if(st.writing)throw Error('writing timeout')}
async function run(){
 const c=setup();const initial=inspectDraft(c);
 tick();await waitIdle();
 results.auto_ghost={pass:initial.kind==='empty'&&initial.ghost===true&&clicks===1&&!eventFailure&&!!stored?.cycle&&st.cycle?.received===false,clicks,initial:initial.kind,phase:st.phase,eventFailure};
 tick();results.receipt={pass:st.count===1&&st.cycle?.received===true&&clicks===1,count:st.count};
 addTurn('assistant',next);putGhost(composer());tick();st.stableAt=now()-3000;tick();
 results.new_reply={pass:st.cycle===null&&st.count===1&&clicks===1,phase:st.phase};
 st.stableAt=now()-3000;tick();await waitIdle();tick();
 results.second_cycle={pass:clicks===2&&st.count===2&&!st.active&&!eventFailure,clicks,count:st.count,active:st.active,eventFailure};
 const d=setup();d.firstElementChild.prepend(document.createTextNode('Brouillon utilisateur'));
 const before=d.innerHTML;tick();await waitIdle();
 results.real_draft={pass:clicks===0&&d.innerHTML===before,phase:st.phase};
 const e=setup();mode='deny';const fail=await sendNow();
 results.persistence_denial={pass:!fail.ok&&clicks===0&&e.querySelector('.ProseMirror-widget')?.outerHTML===ghostBefore,clicks};
 const f=setup();mode='draft';const changed=await sendNow();
 results.race_draft={pass:!changed.ok&&clicks===0&&draft(f)==='Texte ajouté pendant la sauvegarde',clicks};
 setup();mode='stop';const stopped=await sendNow();
 results.race_stop={pass:!stopped.ok&&clicks===0&&!st.active,clicks};
 setup();mode='uncertain';const u=await sendNow();const frozen=structuredClone(stored);
 // Simulate reload of the exact saved in-flight record using actual tick.
 const g=setup(false);g.innerHTML='<p>'+br+'</p>';
 Object.assign(st,frozen,{active:true,cycle:structuredClone(frozen.cycle),restoring:false,writing:false,signature:snapshot().sig,stableAt:now()-3000,lastBusyAt:0});
 st.cycle.busySeen=false;st.cycle.recovered=true;st.cycle.sentAt=now()-60000;
 tick();
 results.restart_uncertain={pass:u.ok&&clicks===0&&st.cycle?.received===false&&st.phase==='vérification lente',phase:st.phase};
 setup();const stopBtn=document.createElement('button');stopBtn.setAttribute('aria-label','Stop response');fixture.querySelector('form').append(stopBtn);stopBtn.textContent='Stop';
 tick();await waitIdle();results.generation_guard={pass:clicks===0&&st.phase==='génération',phase:st.phase};
 return results;
}
run().then(r=>globalThis.__proof=r).catch(e=>globalThis.__proof={error:{pass:false,detail:String(e),stack:String(e.stack)}});
"""
MOCK=r"""
const location={origin:'https://chatgpt.com',pathname:'/c/via-isolated-fixture',search:'',href:'https://chatgpt.com/c/via-isolated-fixture'};
let managed=false;
const api={runtime:{sendMessage:async m=>{
 if(m.type!=='relance:write')return {ok:false};
 storeCalls++;
 if(m.saved.cycle&&!m.saved.cycle.received){
   if(mode==='deny')return {ok:false};
   if(mode==='draft'){const c=composer();c.textContent='Texte ajouté pendant la sauvegarde';}
   if(mode==='stop'){st.active=false;st.cycle=null;}
 }
 stored=structuredClone(m.saved);return {ok:true};
}}};
"""
def fixture(raw):
    s=raw.decode()
    func=take(s,"  const norm =","  api.runtime.onMessage.addListener(msg => {")
    progress=take(s,"  function viaInsufficientProgress(text){","  // On the signed-in layout")
    turns=take(s,"  // On the signed-in layout","  const echoOf=")
    return '<!doctype html><meta charset="utf-8"><style>body{font-family:sans-serif}.ProseMirror{min-height:36px;border:1px solid #999}</style><div id="fixture"></div><script>(()=>{'+MOCK+func+progress+turns+TEST+'})();</script>'
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("firefox",type=pathlib.Path);p.add_argument("xpi",type=pathlib.Path);p.add_argument("out",type=pathlib.Path);a=p.parse_args()
    if not a.firefox.is_file() or a.out.exists() or hashlib.sha256(a.xpi.read_bytes()).hexdigest()!=SHA:raise RuntimeError("INPUT_INVALID")
    a.out.mkdir();profile=(a.out/"profile").resolve();profile.mkdir()
    with zipfile.ZipFile(a.xpi) as z:raw=z.read("content.js")
    html=a.out/"fixture.html";html.write_text(fixture(raw),encoding="utf-8")
    mp=port();(profile/"user.js").write_text(f'user_pref("marionette.port", {mp});\n',encoding="utf-8")
    result={"fixture_only":True,"native_bridge":False,"live_send":False,"extension_installed":False,"content_sha256":hashlib.sha256(raw).hexdigest()}
    proc=None;client=None
    try:
        with (a.out/"firefox.log").open("wb") as log:
            proc=subprocess.Popen([str(a.firefox),"-headless","-no-remote","-profile",str(profile),"-marionette","about:blank"],stdout=log,stderr=subprocess.STDOUT)
        client=Marionette(mp,proc)
        client.call("WebDriver:Navigate",{"url":html.resolve().as_uri()})
        for i in range(120):
            proof=client.call("WebDriver:ExecuteScript",{"script":"return globalThis.__proof||null","args":[]})["value"]
            if proof:break
            time.sleep(.25)
        else:raise RuntimeError("NO_DOM_RECEIPT")
        result["results"]=proof
        if len(proof)!=10 or not all(v.get("pass") is True for v in proof.values()):raise RuntimeError("DOM_CYCLE_FAILED")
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
        (a.out/"receipt.json").write_text(json.dumps(result,indent=2,ensure_ascii=False),encoding="utf-8")
        print(json.dumps(result,ensure_ascii=True))
if __name__=="__main__":main()
