#!/usr/bin/env python3
"""Stage source-only restart protection from the exact approved 4.2.4 XPI.
No signing, installation, browser profile changes or publication.
"""
import argparse
import hashlib
import pathlib
import subprocess
import tempfile
import zipfile

XPI_SHA="4c70b0f123d55ae40f9df990bccb59d78b15bcd4717a0a6da8d4aff2c761e4b4"
BACKGROUND_SHA="10ae0955bde435cf7ff4cdb8c04175397e45b2a476ed58e02ba640b5c57faba5"
CONTENT_SHA="ce2e742532990b1f59a4d0b5d0faeab5163d0178a21f4f0011bbf6243a1572d9"
def sha(b):return hashlib.sha256(b).hexdigest()
def swap(s,old,new):
    if s.count(old)!=1:raise ValueError("RESTART_SOURCE_SHAPE")
    return s.replace(old,new)

SESSION=r"""/* Restored Firefox tabs can have a new numeric ID; the session value follows
   the actual tab. Legacy numeric-ID records are never used to authorize sends. */
'use strict';
const api = globalThis.browser || globalThis.chrome;
const SESSION_KEY = 'via_classic_session_v2';
let queue = Promise.resolve();
const owners = new Map();

function serial(fn) {
  const next=queue.catch(()=>{}).then(fn);
  queue=next.catch(()=>{});
  return next;
}
function conversation(url) {
  try {
    const u=new URL(url);
    if(u.protocol!=='https:'||!['chatgpt.com','chat.openai.com'].includes(u.hostname)||u.port||u.username||u.password)return null;
    const model=u.searchParams.get('model');
    return u.origin+u.pathname.replace(/\/$/,'')+(model?'?model='+model:'');
  }catch{return null;}
}
function current(sender) {
  const tab=sender?.tab;
  if(sender.id!==api.runtime.id||!Number.isInteger(tab?.id)||sender.frameId!==0||tab.incognito||(tab.cookieStoreId&&tab.cookieStoreId!=='firefox-default'))return null;
  const path=conversation(sender.url), tabPath=conversation(tab.url);
  return path&&path===tabPath?{id:tab.id,path}:null;
}
function claim(id, record) {
  if(!record||typeof record.token!=='string'||!record.token||!record.saved||typeof record.saved.active!=='boolean')return false;
  const owner=owners.get(record.token);
  if(owner!==undefined&&owner!==id)return false;
  owners.set(record.token,id);
  return true;
}
api.runtime.onMessage.addListener((msg,sender)=>{
  if(!msg||!['relance:read','relance:write'].includes(msg.type))return;
  const target=current(sender);
  if(!target)return Promise.resolve({ok:false});
  return serial(async()=>{
    try{
      const previous=await api.sessions.getTabValue(target.id,SESSION_KEY);
      if(previous&&!claim(target.id,previous))return {ok:false};
      if(msg.type==='relance:read'){
        const data=previous?.saved;
        if(data&&data.conversation!==target.path){
          // Visiting another conversation invalidates the old authorization, even
          // when the prior document died before emitting its stop notification.
          if(data.active)await api.sessions.setTabValue(target.id,SESSION_KEY,
            {token:previous.token,saved:{...data,active:false,updatedAt:Date.now()}});
          return {ok:true,saved:null};
        }
        return {ok:true,saved:data||null};
      }
      const data=msg.saved;
      if(!data||typeof data.active!=='boolean')return {ok:false};
      const stoppingPrevious=!data.active&&previous?.saved?.conversation===data.conversation;
      if(data.conversation!==target.path&&!stoppingPrevious)return {ok:false};
      // A navigation during the asynchronous read must not persist for the wrong conversation.
      const tab=await api.tabs.get(target.id);
      if(conversation(tab.url)!==target.path||tab.incognito||(tab.cookieStoreId&&tab.cookieStoreId!=='firefox-default'))return {ok:false};
      const token=previous?.token||crypto.randomUUID();
      const record={token,saved:{...data,updatedAt:Date.now()}};
      await api.sessions.setTabValue(target.id,SESSION_KEY,record);
      owners.set(token,target.id);
      return {ok:true};
    }catch{return {ok:false};}
  });
});
api.tabs.onRemoved.addListener(id=>{void serial(()=>{
  for(const [token,owner] of owners)if(owner===id)owners.delete(token);
});});
"""

def transform(bg,content):
    if sha(bg)!=BACKGROUND_SHA or sha(content)!=CONTENT_SHA:raise ValueError("RESTART_INPUT_SHA")
    b=bg.decode()
    boundary="async function viaNativeProbe()"
    if b.count(boundary)!=1:raise ValueError("RESTART_NATIVE_BOUNDARY")
    # Keep every native/managed RPC byte-for-byte unchanged.
    b=SESSION+"\n"+b[b.index(boundary):]
    c=content.decode()
    c=swap(c,"  async function persist() { try {await api.runtime.sendMessage({type:'relance:write',saved:saved()});st.lastSaveAt=now();} catch {/* background may be suspended */} }",
    "  async function persist() { try {const reply=await api.runtime.sendMessage({type:'relance:write',saved:saved()});if(reply?.ok!==true)return false;st.lastSaveAt=now();return true;} catch {return false;} }")
    c=swap(c,"st.active=false; st.writing=false; st.cycle=null;","st.active=false; st.cycle=null; // An outstanding writer releases its own lock.")
    c=swap(c,"    st.writing=true;\n    const fullBefore=snapshot();","    st.writing=true;\n    let clickAttempted=false, armed=null;\n    const targetConversation=st.conversation, targetMessage=st.message;\n    const fullBefore=snapshot();")
    c=swap(c,"      st.cycle=cycle;\n      st.attempts++;","      st.cycle=cycle;armed=cycle;\n      st.attempts++;")
    c=swap(c,"      remember();\n      s.el.click();","""      // A durable in-flight record must exist before any actual click.
      if(!await persist())throw new Error('État de session non enregistré : aucun envoi.');
      if(!st.active||st.cycle!==cycle||key()!==targetConversation||st.message!==targetMessage||
         !c.isConnected||composer()!==c||draft(c)!==norm(targetMessage)||attached()||busy().value||
         snapshot().assistant!==before.assistant||snapshot().userCount!==before.userCount||sendButton().el!==s.el)
        throw new Error('Contexte modifié pendant la sauvegarde : aucun envoi.');
      clickAttempted=true;
      s.el.click();""")
    c=swap(c,"      if (st.cycle && !st.cycle.received) st.cycle=null;\n      clearOwnDraft(c);","""      if(clickAttempted){
        // A click can throw after dispatch. Keep the durable cycle unresolved.
        setPhase('pause','Résultat de l’envoi incertain : aucun renvoi automatique.');
        return {ok:false,error:'Résultat de l’envoi incertain.'};
      }
      if(armed&&st.cycle===armed&&!armed.received)st.cycle=null;
      if(st.active&&key()===targetConversation&&st.message===targetMessage)clearOwnDraft(c);""")
    c=swap(c,"    if (msg.type==='start') {\n      const o=msg.settings||{};",
    "    if (msg.type==='start') {\n      if(st.writing||st.cycle)return Promise.resolve({ok:false,error:'Relance en cours : attends sa confirmation.'});\n      const o=msg.settings||{};")
    c=swap(c,"      if (!st.active) return Promise.resolve({ok:false,error:'Cet onglet est arrêté.'});",
    "      if (!st.active||st.writing) return Promise.resolve({ok:false,error:'Onglet arrêté ou envoi en préparation.'});")
    c=swap(c,"cleared && (x.busySeen || snap.userCount>x.before.userCount || newReply || n-x.sentAt>1300)","cleared && (x.busySeen || snap.userCount>x.before.userCount || newReply)")
    return b,c

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("signed424",type=pathlib.Path);p.add_argument("--out",type=pathlib.Path)
    a=p.parse_args()
    if sha(a.signed424.read_bytes())!=XPI_SHA:raise SystemExit("RESTART_XPI_SHA")
    with zipfile.ZipFile(a.signed424) as z: b,c=transform(z.read("background.js"),z.read("content.js"))
    with tempfile.TemporaryDirectory() as d:
        for n,s in (("background.js",b),("content.js",c)):
            path=pathlib.Path(d)/n;path.write_text(s,encoding="utf-8")
            subprocess.run(["node","--check",str(path)],check=True)
    if a.out:
        a.out.mkdir()
        (a.out/"background.js").write_text(b,encoding="utf-8")
        (a.out/"content.js").write_text(c,encoding="utf-8")
    print("SOURCE_REVIEW_ONLY",sha(b.encode()),sha(c.encode()))
