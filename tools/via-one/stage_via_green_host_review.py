#!/usr/bin/env python3
"""Bind the qualified green HTML to the exact private VIA 6.0.13/4.2.4 inputs.
No install, signing, release approval, or change to the bundled signed engine.
"""
import argparse, hashlib, json, re, stat
from pathlib import Path
import prepare_via_green_home_review as green

PROOF_SHA="41162b30a741d339654e91709b3c41afbafb7dc16241c337565f1b11cf89da80"
SOURCE_SHA="2a9d89bf22b36a0905d458ddee98897170dbd2bf9f6a9f339a16ffd6c383e2af"
OLD_COMPONENT="3eb1ad29f3a0d9c7"
GREEN_SHA="b57967f5b599e56ebfd359984b7f344edcb6159dd039040242a1107b89315d53"
ENGINE_SHA="c307b4bf00b20fb6f016c22f7357c8f47305666edc45a3fd4f49db6d64dbc3d7"
XPI_SHA="4c70b0f123d55ae40f9df990bccb59d78b15bcd4717a0a6da8d4aff2c761e4b4"
SOURCE="VIA.6013.mimo.review.cs"
HTML="via.VIA-ONE.html"
FLAGS=("host_compiled","host_signed","release_approved","installed")
def sha(b):return hashlib.sha256(b).hexdigest()
def need(c,e):
    if not c:raise ValueError(e)
def read(p,limit=64*1024*1024):
    st=p.lstat()
    need(stat.S_ISREG(st.st_mode) and not p.is_symlink() and 0<st.st_size<=limit,"GREEN_INPUT_FILE")
    b=p.read_bytes()
    need(len(b)==st.st_size,"GREEN_INPUT_RACE")
    return b
def swap(b,old,new,n):
    need(b.count(old)==n,"GREEN_HOST_ANCHOR")
    return b.replace(old,new)
def bind(cs,new_html):
    need(sha(cs)==SOURCE_SHA and sha(new_html)==GREEN_SHA,"GREEN_HOST_INPUT_SHA")
    new=swap(cs,green.BASE_SHA.encode(),GREEN_SHA.encode(),1)
    blank=swap(new,OLD_COMPONENT.encode(),b"0"*16,2)
    component=sha(blank+b"\n"+ENGINE_SHA.encode())[:16]
    need(component!=OLD_COMPONENT and component.encode() not in new,"GREEN_COMPONENT_COLLISION")
    new=swap(new,OLD_COMPONENT.encode(),component.encode(),2)
    inverse=swap(swap(new,component.encode(),OLD_COMPONENT.encode(),2),GREEN_SHA.encode(),green.BASE_SHA.encode(),1)
    need(inverse==cs,"GREEN_HOST_INVERSE")
    return new,component
def stage(root,output):
    need(root.is_dir() and not root.is_symlink() and not output.exists() and not output.is_symlink(),"GREEN_PATH")
    src,out=root.resolve(),output.resolve()
    need(src!=out and src not in out.parents and out not in src.parents,"GREEN_OUTPUT_OVERLAP")
    raw=read(root/"input-proof.json",1024*1024)
    need(sha(raw)==PROOF_SHA,"GREEN_PROOF_SHA")
    proof=json.loads(raw)
    need(proof["source_sha256"]==SOURCE_SHA and proof["component_id"]==OLD_COMPONENT and proof["engine_sha256"]==ENGINE_SHA,"GREEN_PROOF_IDENTITY")
    need(all(proof[k] is False for k in FLAGS),"GREEN_REVIEW_ONLY")
    cs=read(root/SOURCE)
    p=root/"resources"
    need(p.is_dir() and not p.is_symlink(),"GREEN_RESOURCE_DIRECTORY")
    refs=proof["resources"]
    need(len(refs)==33 and set(refs)=={"via."+f.name for f in p.iterdir()},"GREEN_RESOURCE_INVENTORY")
    data={}
    for k,d in sorted(refs.items()):
        need(re.fullmatch(r"via\.[A-Za-z0-9_.-]+",k) is not None and k[4:] not in (".",".."),"GREEN_RESOURCE_NAME")
        v=read(p/k[4:]);need(sha(v)==d,"GREEN_RESOURCE_SHA:"+k);data[k]=v
    need(sha(data["via.MEL-Computer-Companion.ps1"])==ENGINE_SHA and sha(data["via.VIA-Firefox.xpi"])==XPI_SHA,"GREEN_ENGINE_XPI_PIN")
    updated=green.transform(data[HTML])
    changed,component=bind(cs,updated)
    data[HTML]=updated
    proof=dict(proof,source_sha256=sha(changed),component_id=component,resources={k:sha(v) for k,v in data.items()},green_ui_review={"baseline_sha256":green.BASE_SHA,"html_sha256":GREEN_SHA,"isolated_firefox_navigation_pass":True,"native_webview_qualified":False,"engine_unchanged":True,"xpi_unchanged":True})
    output.mkdir()
    (output/"resources").mkdir()
    for k,v in data.items():
        dest=output/"resources"/k[4:];dest.write_bytes(v);need(dest.read_bytes()==v,"GREEN_WRITE_RESOURCE")
    dest=output/SOURCE;dest.write_bytes(changed);need(dest.read_bytes()==changed,"GREEN_WRITE_SOURCE")
    (output/"input-proof.json").write_text(json.dumps(proof,indent=2)+"\n",encoding="utf-8")
    return proof
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("baseline",type=Path);p.add_argument("output",type=Path);a=p.parse_args()
    proof=stage(a.baseline,a.output)
    print(json.dumps({k:proof[k] for k in ("source_sha256","component_id","engine_sha256","green_ui_review",*FLAGS)}))
