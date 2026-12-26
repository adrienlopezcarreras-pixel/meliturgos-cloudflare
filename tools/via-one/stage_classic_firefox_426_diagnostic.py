#!/usr/bin/env python3
"""Unsigned diagnostic candidate only. No signing, installer or deployment."""
import argparse, hashlib, json, pathlib, subprocess, tempfile
from stage_classic_firefox_425 import entries, archive, need, swap

BASE = "fbf8b3235676f8c1e18611ebabf87875390b5ee087966b9b671e3cc3f42a0dfa"

def build(raw):
    need(hashlib.sha256(raw).hexdigest()==BASE,"DIAGNOSTIC_BASE_PIN")
    files=entries(raw)
    bg=files["background.js"]
    # Preserve all original rejection predicates; expose only fixed reason codes.
    for old,new in [
        (b"if(!target)return Promise.resolve({ok:false});", b"if(!target)return Promise.resolve({ok:false,code:'SESSION_SENDER'});"),
        (b"if(previous&&!claim(target.id,previous))return {ok:false};", b"if(previous&&!claim(target.id,previous))return {ok:false,code:'SESSION_OWNER'};"),
        (b"if(!data||typeof data.active!=='boolean')return {ok:false};", b"if(!data||typeof data.active!=='boolean')return {ok:false,code:'SESSION_RECORD'};"),
        (b"if(data.conversation!==target.path&&!stoppingPrevious)return {ok:false};", b"if(data.conversation!==target.path&&!stoppingPrevious)return {ok:false,code:'SESSION_CONVERSATION'};"),
        (b"if(conversation(tab.url)!==target.path||tab.incognito||(tab.cookieStoreId&&tab.cookieStoreId!=='firefox-default'))return {ok:false};", b"if(conversation(tab.url)!==target.path||tab.incognito||(tab.cookieStoreId&&tab.cookieStoreId!=='firefox-default'))return {ok:false,code:'SESSION_TAB_CHANGED'};"),
        (b"}catch{return {ok:false};}", b"}catch{return {ok:false,code:'SESSION_API'};}"),
    ]: bg=swap(bg,old,new)
    files["background.js"]=bg
    c=files["content.js"]
    c=swap(c,b"  function remember() { void persist(); }",b"""  async function persistForSend() {
    try {
      const reply=await api.runtime.sendMessage({type:'relance:write',saved:saved()});
      if(reply?.ok===true){st.lastSaveAt=now();return null;}
      const allowed=['SESSION_SENDER','SESSION_OWNER','SESSION_RECORD','SESSION_CONVERSATION','SESSION_TAB_CHANGED','SESSION_API'];
      return allowed.includes(reply?.code)?reply.code:'SESSION_NO_ACK';
    } catch {return 'SESSION_TRANSPORT';}
  }
  function remember() { void persist(); }""")
    c=swap(c,"""      if(!await persist())throw new Error('État de session non enregistré : aucun envoi.');
      if(!st.active||st.cycle!==cycle||key()!==targetConversation||st.message!==targetMessage||
         !c.isConnected||composer()!==c||draft(c)!==norm(targetMessage)||attached()||busy().value||
         snapshot().assistant!==before.assistant||snapshot().userCount!==before.userCount||sendButton().el!==s.el)
        throw new Error('Contexte modifié pendant la sauvegarde : aucun envoi.');""".encode(),"""      const refusal=await persistForSend();
      if(refusal)throw new Error(refusal+' : session non confirmée, aucun envoi.');
      if(!st.active||st.cycle!==cycle||key()!==targetConversation||st.message!==targetMessage)
        throw new Error('CONTEXT_AUTHORIZATION : contexte modifié, aucun envoi.');
      if(!c.isConnected||composer()!==c||draft(c)!==norm(targetMessage)||attached())
        throw new Error('CONTEXT_EDITOR : champ modifié, aucun envoi.');
      if(busy().value)throw new Error('CONTEXT_BUSY : génération détectée, aucun envoi.');
      if(snapshot().assistant!==before.assistant||snapshot().userCount!==before.userCount)
        throw new Error('CONTEXT_TURN : conversation modifiée, aucun envoi.');
      if(sendButton().el!==s.el)throw new Error('CONTEXT_BUTTON : bouton remplacé, aucun envoi.');""".encode())
    c=swap(c,b"      if(st.active&&key()===targetConversation&&st.message===targetMessage)clearOwnDraft(c);",b"""      if(st.active&&key()===targetConversation&&st.message===targetMessage){
        try{clearOwnDraft(c);}catch{/* Never retry an armed attempt because cleanup failed. */}
      }""")
    c=swap(c,b"      st.retryAt=now()+12000;",b"""      // If the durable arm or final revalidation fails, remain stopped with
      // its exact reason instead of repeatedly writing a draft and masking it.
      if(armed){
        if(st.active)stop(String(err.message||err)+' Reprise manuelle requise.');
        return {ok:false,error:String(err.message||err)};
      }
      st.retryAt=now()+12000;""")
    files["content.js"]=c
    m=json.loads(files["manifest.json"])
    need(m["version"]=="4.2.5","DIAGNOSTIC_VERSION")
    files["manifest.json"]=json.dumps(dict(m,version="4.2.6"),ensure_ascii=False,indent=2).encode()
    files["popup.html"]=swap(files["popup.html"],b"4.2.5",b"4.2.6")
    return archive(files)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("base",type=pathlib.Path);p.add_argument("output",type=pathlib.Path)
    a=p.parse_args()
    raw=a.base.read_bytes();out=build(raw)
    need(out==build(raw),"DIAGNOSTIC_NONDETERMINISTIC")
    with tempfile.TemporaryDirectory() as d:
        for name,raw in entries(out).items():
            if name.endswith(".js"):
                f=pathlib.Path(d)/name;f.write_bytes(raw);subprocess.run(["node","--check",str(f)],check=True)
    with a.output.open("xb") as f:f.write(out)
    print(json.dumps({"unsigned":True,"version":"4.2.6","sha256":hashlib.sha256(out).hexdigest(),"installed":False,"live_send":False}))
