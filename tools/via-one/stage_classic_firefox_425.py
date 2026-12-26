#!/usr/bin/env python3
"""Deterministic unsigned Firefox 4.2.5 review; no signing or installation."""
import argparse, io, json, zipfile, subprocess, tempfile
from pathlib import Path
import prepare_classic_restart_review as restart
import stage_classic_firefox_424 as previous
import integrate_via_firefox as bundle
import stage_mozilla_firefox as moz

VERSION="4.2.5"
def build(signed424):
    bundle.need(bundle.sha(signed424)==restart.XPI_SHA,"CLASSIC_425_BASE_PIN")
    with zipfile.ZipFile(io.BytesIO(signed424)) as z:
        names=z.namelist()
        bundle.need(len(names)==len(set(names)) and set(names)-bundle.NAMES==moz.JAR|moz.COSE,"CLASSIC_425_BASE_INVENTORY")
        files={k:z.read(k) for k in bundle.NAMES}
    before=dict(files)
    b,c=restart.transform(files["background.js"],files["content.js"])
    files["background.js"]=b.encode("utf-8")
    files["content.js"]=c.encode("utf-8")
    m=json.loads(files["manifest.json"])
    bundle.need(m["version"]=="4.2.4" and "sessions" in m["permissions"],"CLASSIC_425_BASE_MANIFEST")
    files["manifest.json"]=json.dumps(dict(m,version=VERSION),ensure_ascii=False,indent=2).encode("utf-8")
    files["popup.html"]=bundle.swap(files["popup.html"],b"4.2.4",b"4.2.5")
    bundle.need({k for k in files if files[k]!=before[k]}=={"background.js","content.js","manifest.json","popup.html"},"CLASSIC_425_CHANGED_FILES")
    bundle.need(json.loads(files["manifest.json"])==dict(m,version=VERSION),"CLASSIC_425_PERMISSIONS")
    result=previous.archive(files)
    bundle.need(bundle.entries(result)==files,"CLASSIC_425_READBACK")
    return result
def validate(unsigned,tests):
    files=bundle.entries(unsigned)
    with tempfile.TemporaryDirectory() as d:
        path=Path(d)
        for k,b in files.items():
            if k.endswith(".js"):
                f=path/k;f.write_bytes(b);subprocess.run(["node","--check",str(f)],check=True)
        subprocess.run(["node",str(tests),str(path/"background.js"),str(path/"content.js")],check=True)
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("signed424",type=Path);p.add_argument("out",type=Path);p.add_argument("--tests",type=Path,required=True);a=p.parse_args()
    base=a.signed424.read_bytes();raw=build(base)
    bundle.need(raw==build(base),"CLASSIC_425_NONDETERMINISTIC")
    validate(raw,a.tests)
    with a.out.open("xb") as f:f.write(raw)
    print(json.dumps({"version":VERSION,"unsigned_sha256":bundle.sha(raw),"permissions_unchanged":True,"tests_passed":True,"signed":False,"installed":False,"live_send":False}))
if __name__=="__main__":main()
