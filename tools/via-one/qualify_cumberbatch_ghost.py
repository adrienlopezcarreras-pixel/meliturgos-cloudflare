#!/usr/bin/env python3
"""Add the observed inert ChatGPT suggestion widget to the narrowly qualified contract.
No change to live browser profile or original review directory.
"""
import argparse
import hashlib
import json
from pathlib import Path

PINS = {
    "bb75733ebd013805540fcb34a4dd744ff3610903251513e72469a3f318538837",
    "60f5eab119135c3b55211b7af21bd6ae25eda92a0461090e554573520b33d0c3",
    "72556fd8b90b61150cd64f169b9f5ef969bd44e4f0e13c370b582705a0c22af1",
}
OLD = """        if(!el.matches('[role=presentation],[role=none]')||getComputedStyle(el).pointerEvents!=='none')return false;"""
NEW = """        // Live Firefox evidence: the composer suggestion is an inert,
        // aria-hidden span.ProseMirror-widget[data-cumberbatch], without a role.
        // Do not generalize to other widgets or user-visible/interactive content.
        const observedGhost=el.matches('span.ProseMirror-widget[data-cumberbatch][inert]:not([role])');
        if(!(observedGhost||el.matches('[role=presentation],[role=none]'))||getComputedStyle(el).pointerEvents!=='none')return false;"""
ATTR_OLD = """        if([...el.attributes].some(a=>!['class','style','contenteditable','aria-hidden','role'].includes(a.name)))return false;"""
ATTR_NEW = """        const rootAttrs=observedGhost?['class','style','contenteditable','aria-hidden','data-cumberbatch','inert']:['class','style','contenteditable','aria-hidden','role'];
        if([...el.attributes].some(a=>!rootAttrs.includes(a.name)))return false;"""

DESC_OLD = """        // Only passive text/formatting, not a clickable suggestion or document node."""
DESC_NEW = """        // Exact live DOM: span[data-cumberbatch][inert] > span.cumberbatch-content > p > span (plain text).
        // The inert root, absence of editable/interactive descendants, and exact
        // attribute-free subtree bound this exception to the observed decoration.
        if(observedGhost&&el.children.length===1){
          const body=el.firstElementChild;
          if(body.matches('span.cumberbatch-content')&&[...body.attributes].every(a=>a.name==='class')&&
             body.children.length>0&&[...body.children].every(p=>p.tagName==='P'&&!p.attributes.length&&
               [...p.children].every(n=>n.tagName==='SPAN'&&!n.attributes.length&&!n.children.length)))return true;
        }
        // Only passive text/formatting, not a clickable suggestion or document node."""
def sha(b): return hashlib.sha256(b).hexdigest()
def swap(s,a,b):
    if s.count(a)!=1: raise ValueError("UNEXPECTED_SOURCE_SHAPE")
    return s.replace(a,b)

def qualify(raw):
    if sha(raw) not in PINS: raise ValueError("SOURCE_IDENTITY_MISMATCH")
    s=raw.decode("utf-8")
    s=swap(s,OLD,NEW)
    s=swap(s,ATTR_OLD,ATTR_NEW)
    s=swap(s,DESC_OLD,DESC_NEW)
    return s.encode("utf-8")

def stage(base,out):
    if out.exists() or out.is_symlink(): raise ValueError("OUTPUT_ALREADY_EXISTS")
    proof=json.loads((base/"review-proof.json").read_text(encoding="utf-8"))
    files={}
    for name,pin in proof["staged_files"].items():
        if Path(name).name!=name: raise ValueError("INVALID_NAME")
        p=base/name
        if not p.is_file() or p.is_symlink(): raise ValueError("NON_REGULAR_FILE")
        b=p.read_bytes()
        if sha(b)!=pin: raise ValueError("FILE_CHANGED: "+name)
        files[name]=b
    if sha(files["content.js"])!="72556fd8b90b61150cd64f169b9f5ef969bd44e4f0e13c370b582705a0c22af1": raise ValueError("BASE_CONTENT_IDENTITY_MISMATCH")
    files["content.js"]=swap(qualify(files["content.js"]).decode("utf-8"),"version:'1.4.8',active:st.active","version:'1.4.10',active:st.active").encode("utf-8")
    manifest=json.loads(files["manifest.json"])
    if manifest["version"]!="1.4.8": raise ValueError("BASE_VERSION_MISMATCH")
    manifest["version"]="1.4.10"
    manifest["name"]="ChatGPT Auto-Relance (revue 1.4.10)"
    manifest["action"]["default_title"]="ChatGPT Auto-Relance 1.4.10 - revue"
    files["manifest.json"]=(json.dumps(manifest,ensure_ascii=False,indent=2)+"\n").encode("utf-8")
    files["popup.html"]=swap(files["popup.html"].decode("utf-8"),"Firefox • v1.4 • chaque conversation est indépendante","Firefox • v1.4.10 • chaque conversation est indépendante").encode("utf-8")
    out.mkdir()
    for name,b in files.items(): (out/name).write_bytes(b)
    result={"staged_files":{name:sha(b) for name,b in files.items()},"manual_start_only":True,"installed":False,"signed":False,"live_markup_observed":True,"live_send_verified":False}
    (out/"review-proof.json").write_text(json.dumps(result,indent=2)+"\n",encoding="utf-8")
    return result

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("baseline",type=Path);p.add_argument("output",type=Path)
    a=p.parse_args()
    print(json.dumps(stage(a.baseline,a.output)))
