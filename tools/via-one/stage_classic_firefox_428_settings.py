#!/usr/bin/env python3
"""Unsigned 4.2.8 review: bind manual relaunch to the displayed settings.
No changes to session authority, permissions, actual send or reply detection.
"""
import argparse,json,hashlib,subprocess,tempfile
from pathlib import Path
from stage_classic_firefox_425 import entries,archive,need,swap
BASE="a39645866e0899a4c834aef5bc4f43585d8bdf86668990a01276bbd66ffcbbd8"

def build(raw):
    need(hashlib.sha256(raw).hexdigest()==BASE,"SETTINGS_BASE_PIN")
    f=entries(raw)
    c=f["content.js"]
    anchor=b"  api.runtime.onMessage.addListener(msg => {\n"
    helper="""  // The chosen message is not a live input field. Never send a previous
  // message on behalf of a different (or missing) settings request.
  function readSettings428(o){
    if(!o || typeof o.message!=='string' || !o.message.trim() || o.message.trim().length>300 ||
      !Number.isFinite(Number(o.wait)) || Number(o.wait)<2000 || Number(o.wait)>120000 ||
      !Number.isInteger(Number(o.max)) || Number(o.max)<0 || Number(o.max)>10000) return null;
    return {message:o.message.trim(),wait:Number(o.wait),max:Number(o.max)};
  }
  function sameSettings428(o){return !!o && o.message===st.message && o.wait===st.wait && o.max===st.max;}
  async function pauseSettings428(){
    // Preserve the receipt. An armed/uncertain send must not be replayed.
    st.active=false;st.restoring=false;
    setPhase('réglages à confirmer','Nouveaux réglages non appliqués. Arrête cet onglet, attends la réponse éventuelle, puis active-le avec le nouveau message.');
    if(!await persist())return {ok:false,error:'Ancien suivi suspendu localement, sauvegarde non confirmée. Ne recharge pas sans arrêter cet onglet.'};
    return {ok:false,error:'Nouveaux réglages non appliqués ; ancien suivi suspendu. Arrête puis active cet onglet.'};
  }
""".encode()
    c=swap(c,anchor,helper+anchor)
    c=swap(c,b"count:st.count, attempts:st.attempts, max:st.max, wait:st.wait,\n      url:",b"count:st.count, attempts:st.attempts, max:st.max, wait:st.wait, configuredMessage:st.message,\n      url:")
    start=c.index(b"    if (msg.type==='start') {")
    end=c.index(b"      st.restoring=false;st.active=true;",start)
    old=c[start:end]
    need(b"Relance en cours" in old,"SETTINGS_START_SHAPE")
    new="""    if (msg.type==='start') {
      const o=readSettings428(msg.settings);
      if(!o)return Promise.resolve({ok:false,error:'Réglages invalides.'});
      if(st.writing||st.cycle){
        if(!sameSettings428(o))return Promise.resolve(pauseSettings428());
        return Promise.resolve({ok:false,error:'Relance en cours : attends sa confirmation.'});
      }
""".encode()
    c=c[:start]+new+c[end:]
    c=swap(c,b"    if (msg.type==='sendNow') {\n      if (!st.active)", """    if (msg.type==='sendNow') {
      const o=readSettings428(msg.settings);
      if(!o)return Promise.resolve({ok:false,error:'Réglages non transmis : active cet onglet avec le message voulu.'});
      if(st.active&&!sameSettings428(o))return Promise.resolve(pauseSettings428());
      if (!st.active)""".encode())
    f["content.js"]=c
    l=f["legacy.js"]
    l=swap(l,b"    `G\xc3\xa9n\xc3\xa9ration :",b"    `Message enregistr\xc3\xa9 : ${data.configuredMessage||'inconnu'}`,\n    `G\xc3\xa9n\xc3\xa9ration :")
    l=swap(l,b"kind==='start'?{type:'start',settings:settings()}:{type:kind}",b"['start','sendNow'].includes(kind)?{type:kind,settings:settings()}:{type:kind}")
    f["legacy.js"]=l
    # Native inventory remains local: expose a bounded preview of the chosen
    # relaunch message, not conversation content or the user's draft.
    f["classic.js"]=swap(f["classic.js"],b"phase:(s?.phase||'Actualise cet onglet dans Firefox').slice(0,80)", """phase:((s?.phase||'Actualise cet onglet dans Firefox')+(s?.active&&typeof s.configuredMessage==='string'?' · Message : '+s.configuredMessage:'')).slice(0,80)""".encode())
    p=f["popup.html"]
    p=swap(p,b"4.2.7",b"4.2.8")
    p=swap(p,b"Message automatique</label>",b"Message automatique</label><small>Appliquer avec Activer. Le diagnostic indique le message enregistr\xc3\xa9.</small>")
    f["popup.html"]=p
    m=json.loads(f["manifest.json"]);need(m["version"]=="4.2.7","SETTINGS_VERSION")
    f["manifest.json"]=json.dumps(dict(m,version="4.2.8"),ensure_ascii=False,indent=2).encode()
    return archive(f)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("base",type=Path);p.add_argument("out",type=Path);a=p.parse_args()
    raw=a.base.read_bytes();data=build(raw);need(build(raw)==data,"SETTINGS_NONDETERMINISTIC")
    with tempfile.TemporaryDirectory() as d:
        for name,value in entries(data).items():
            if name.endswith(".js"):
                f=Path(d)/name;f.write_bytes(value);subprocess.run(["node","--check",str(f)],check=True)
    with a.out.open("xb") as f:f.write(data)
    print(json.dumps({"version":"4.2.8","sha256":hashlib.sha256(data).hexdigest(),"signed":False,"installed":False}))
