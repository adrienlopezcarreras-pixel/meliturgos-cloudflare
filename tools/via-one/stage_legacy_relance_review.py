#!/usr/bin/env python3
"""Stage an unpacked, manually loaded Auto-Relance review.

No change to the original directory or Firefox profile. No automatic start on
reload; existing uncertain receipts are retained for operator review. The
popup exposes structural booleans only, never the suggested or drafted text.
"""
import argparse
import hashlib
import json
from pathlib import Path

BASE = {
    "background.js":"438c9e925260fb8bdb7832d1a423800fd1e502fb75db570cd3b225378722697e",
    "content.js":"aca596af75bc8b947840672272fa76377a4a15617b97c80321650be88e378094",
    "LISEZ-MOI.txt":"27881fbcb46fb950f2dd9afe63a393d20cf4f430a2e8f6e76e4539dfb32b0fc0",
    "manifest.json":"bf282e2dfb1ed01c328a626c40384968bc35955fd50e92409a687d1e65356e5d",
    "popup.html":"80b29408028dc1360832560e04cc6c89737616fbce0ae1e5cfe9e840a867f5ac",
    "popup.js":"ab47db2d264bbf99864e3c07c3ca23adc2fccc6d6b3912949489307ee3d86d84",
}
PATCHED="60f5eab119135c3b55211b7af21bd6ae25eda92a0461090e554573520b33d0c3"

def sha(raw): return hashlib.sha256(raw).hexdigest()
def need(ok,msg):
    if not ok: raise ValueError(msg)
def read(p,pin):
    need(p.is_file() and not p.is_symlink(),"INPUT_NOT_REGULAR")
    raw=p.read_bytes()
    need(sha(raw)==pin,"IDENTITY_MISMATCH: "+p.name)
    return raw
def swap(s,a,b):
    need(s.count(a)==1,"UNEXPECTED_SOURCE_SHAPE: "+a[:80])
    return s.replace(a,b)

DIAGNOSTIC=r"""  function composerShape(c){
    if(!c)return {editor:false};
    const p=c.querySelector(':scope > p');
    const widgets=[...c.querySelectorAll('[contenteditable=false]')].slice(0,8).map(el=>({
      tag:el.tagName,pmWidget:el.classList.contains('ProseMirror-widget'),
      hidden:el.getAttribute('aria-hidden')==='true',
      presentation:el.matches('[role=presentation],[role=none]'),
      pointerNone:getComputedStyle(el).pointerEvents==='none',
      containsText:!!norm(el.textContent),
      attributeNames:[...el.attributes].map(a=>a.name).slice(0,20),
      interactive:!!el.querySelector('button,a[href],input,textarea,[tabindex],[contenteditable=true]')
    }));
    return {editor:true,tag:c.tagName,proseMirror:c.classList.contains('ProseMirror'),
      placeholder:!!p?.hasAttribute('data-placeholder'),ariaPlaceholder:c.hasAttribute('aria-placeholder'),
      paragraph:!!p,widgets};
  }
"""

def stage(base, source, output):
    need(not output.exists() and not output.is_symlink(),"OUTPUT_EXISTS")
    original={k:read(base/k,v) for k,v in BASE.items()}
    content=read(source,PATCHED).decode("utf-8")
    # Keep the new package stopped after each reload, including old saved active jobs.
    content=swap(content,"        st.active=true;st.count=Number(old.count)||0;","        st.active=false;st.count=Number(old.count)||0;")
    content=swap(content,"        if (st.cycle) setPhase('restauré','Onglet rechargé : relance précédente sous surveillance (sans renvoi).');\n        else setPhase('restauré','Suivi restauré après rechargement ; attente de stabilisation.');",
                 "        if (st.cycle) setPhase('pause','Revue : relance précédente à vérifier avant toute reprise.');\n        else setPhase('arrêté','Revue : démarrage manuel requis après rechargement.');")
    content=swap(content,"if(st.writing||st.cycle)return Promise.resolve({ok:false,error:'Relance précédente à vérifier.'});\n      if (!String(o.message", "if(st.restoring||st.writing||st.cycle)return Promise.resolve({ok:false,error:'Relance précédente à vérifier.'});\n      if (!String(o.message") if "if(st.writing||st.cycle)return Promise.resolve({ok:false,error:'Relance précédente à vérifier.'});\n      if (!String(o.message" in content else swap(content,"    if (msg.type==='start') {\n      if(st.writing||st.cycle)", "    if (msg.type==='start') {\n      if(st.restoring||st.writing||st.cycle)")
    content=swap(content,"  function status() {",DIAGNOSTIC+"  function status() {")
    content=swap(content,"composer:!!c, draftKind:draftKind(c), draftLength:draft(c).length,",
                 "composer:!!c, draftKind:draftKind(c), composerShape:composerShape(c), draftLength:draft(c).length,")
    content=swap(content,"version:'1.4.0',active:st.active","version:'1.4.8',active:st.active")
    popup=original["popup.js"].decode("utf-8")
    popup=swap(popup,"    data.history?.length ?", "    data.composerShape ? 'Diagnostic structure : '+JSON.stringify(data.composerShape) : '',\n    data.draftKind ? 'Type de champ : '+data.draftKind : '',\n    data.history?.length ?")
    manifest=json.loads(original["manifest.json"])
    manifest["version"]="1.4.8"
    manifest["name"]="ChatGPT Auto-Relance (revue 1.4.8)"
    manifest["action"]["default_title"]="ChatGPT Auto-Relance 1.4.8 - revue"
    files=dict(original,**{"manifest.json":(json.dumps(manifest,ensure_ascii=False,indent=2)+"\n").encode("utf-8"),"content.js":content.encode("utf-8"),"popup.js":popup.encode("utf-8")})
    output.mkdir()
    for name,raw in files.items():(output/name).write_bytes(raw)
    proof={"baseline_files":BASE,"reviewed_content_sha256":PATCHED,"staged_files":{name:sha(raw) for name,raw in files.items()},"manual_start_only":True,"installed":False,"signed":False,"live_markup_verified":False,"release_approved":False}
    (output/"review-proof.json").write_text(json.dumps(proof,indent=2)+"\n",encoding="utf-8")
    return proof

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("baseline",type=Path);p.add_argument("reviewed",type=Path);p.add_argument("output",type=Path)
    a=p.parse_args();print(json.dumps(stage(a.baseline,a.reviewed,a.output),indent=2))
