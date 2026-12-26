#!/usr/bin/env python3
"""Deterministic unsigned Firefox 4.2.5 review; no signing or installation."""
import argparse, hashlib, io, json, zipfile, subprocess, tempfile
from pathlib import Path
import prepare_classic_restart_review as restart
NAMES={"background.js","classic.js","content.js","legacy.js","manifest.json",
       "missions.js","popup.html","popup.js","read-test.js","via48.png","via96.png"}
JAR={"META-INF/manifest.mf","META-INF/mozilla.sf","META-INF/mozilla.rsa"}
COSE={"META-INF/cose.manifest","META-INF/cose.sig"}
def sha(raw):return hashlib.sha256(raw).hexdigest()
def need(c,e):
    if not c:raise ValueError(e)
def entries(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names=z.namelist()
        need(len(names)==len(NAMES) and set(names)==NAMES,"CLASSIC_425_INVENTORY")
        return {k:z.read(k) for k in sorted(names)}
def archive(files):
    need(set(files)==NAMES,"CLASSIC_425_INVENTORY")
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,"w",compression=zipfile.ZIP_STORED) as z:
        for name,value in sorted(files.items()):
            info=zipfile.ZipInfo(name,date_time=(2026,1,1,0,0,0))
            info.create_system=0
            info.external_attr=0x20
            z.writestr(info,value)
    return stream.getvalue()
def swap(raw,old,new):
    need(raw.count(old)==1,"CLASSIC_425_SHAPE")
    return raw.replace(old,new)

VERSION="4.2.5"
def build(signed424):
    need(sha(signed424)==restart.XPI_SHA,"CLASSIC_425_BASE_PIN")
    with zipfile.ZipFile(io.BytesIO(signed424)) as z:
        names=z.namelist()
        need(len(names)==len(set(names)) and set(names)-NAMES==JAR|COSE,"CLASSIC_425_BASE_INVENTORY")
        files={k:z.read(k) for k in NAMES}
    before=dict(files)
    b,c=restart.transform(files["background.js"],files["content.js"])
    files["background.js"]=b.encode("utf-8")
    files["content.js"]=c.encode("utf-8")
    m=json.loads(files["manifest.json"])
    need(m["version"]=="4.2.4" and "sessions" in m["permissions"],"CLASSIC_425_BASE_MANIFEST")
    files["manifest.json"]=json.dumps(dict(m,version=VERSION),ensure_ascii=False,indent=2).encode("utf-8")
    files["popup.html"]=swap(files["popup.html"],b"4.2.4",b"4.2.5")
    need({k for k in files if files[k]!=before[k]}=={"background.js","content.js","manifest.json","popup.html"},"CLASSIC_425_CHANGED_FILES")
    need(json.loads(files["manifest.json"])==dict(m,version=VERSION),"CLASSIC_425_PERMISSIONS")
    result=archive(files)
    need(entries(result)==files,"CLASSIC_425_READBACK")
    return result
def validate(unsigned,tests):
    files=entries(unsigned)
    with tempfile.TemporaryDirectory() as d:
        path=Path(d)
        for k,b in files.items():
            if k.endswith(".js"):
                f=path/k;f.write_bytes(b);subprocess.run(["node","--check",str(f)],check=True)
        subprocess.run(["node",str(tests),str(path/"background.js"),str(path/"content.js")],check=True)
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("signed424",type=Path);p.add_argument("out",type=Path);p.add_argument("--tests",type=Path,required=True);a=p.parse_args()
    base=a.signed424.read_bytes();raw=build(base)
    need(raw==build(base),"CLASSIC_425_NONDETERMINISTIC")
    validate(raw,a.tests)
    with a.out.open("xb") as f:f.write(raw)
    print(json.dumps({"version":VERSION,"unsigned_sha256":sha(raw),"permissions_unchanged":True,"tests_passed":True,"signed":False,"installed":False,"live_send":False}))
if __name__=="__main__":main()
