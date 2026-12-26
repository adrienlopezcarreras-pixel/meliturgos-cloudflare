#!/usr/bin/env python3
"""Create readable Mozilla source submission for the exact unsigned 4.2.8 XPI."""
import argparse, hashlib, io, zipfile
from pathlib import Path
EXPECTED="0d03b86b0e28cb735a86fb4b03bb6512efde824b111e685e2d93e01a17baf1fe"
NAMES={"background.js","classic.js","content.js","legacy.js","manifest.json",
       "missions.js","popup.html","popup.js","read-test.js","via48.png","via96.png"}
BUILD='''#!/usr/bin/env python3
# Reproduce the submitted extension without build dependencies or networking.
import hashlib, pathlib, sys, zipfile
root=pathlib.Path(__file__).resolve().parent
src=root/"extension"
out=pathlib.Path(sys.argv[1])
names={str(p.relative_to(src)).replace("\\\\","/") for p in src.iterdir() if p.is_file()}
assert names==''' + repr(sorted(NAMES)) + ''' or names==set(''' + repr(sorted(NAMES)) + ''')
with zipfile.ZipFile(out,"x",compression=zipfile.ZIP_STORED) as z:
    for name in sorted(names):
        info=zipfile.ZipInfo(name,date_time=(2026,1,1,0,0,0))
        info.create_system=0
        info.external_attr=0x20
        z.writestr(info,(src/name).read_bytes())
assert hashlib.sha256(out.read_bytes()).hexdigest()=="''' + EXPECTED + '''"
print("Exact unsigned XPI SHA-256 verified")
'''
README="""VIA ONE • LITE 4.2.8 — source submission

Readable JavaScript/HTML/JSON and images are in extension/. There is no
transpilation, minification, bundler, dependency installation or network use.
The reviewed payload is packaged as-is. The script below only creates the ZIP
container; it does not generate or transform extension source code.

Requirements: Python 3.10+ standard library, Windows/macOS/Linux.
Extract this source archive to a new directory. From it, run:
    python build.py VIA-Firefox-4.2.8.xpi
The output path must not already exist. The script checks the exact unsigned
submission SHA-256: """+EXPECTED+""" .

Mozilla signature is not included in the unsigned archive. Existing extension
permissions are unchanged. This revision displays the saved relaunch message and requires matching
settings before a manual relaunch. A changed setting during an unresolved
cycle suspends the previous automatic follow-up without discarding its receipt.
The established same-origin and session checks remain unchanged.
Durable pre-send records and protections against uncertain duplicate sends
remain in force.
This archive is solely for Mozilla review, not a signed deployment.
"""
def sha(b):return hashlib.sha256(b).hexdigest()
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("xpi",type=Path);p.add_argument("output",type=Path);a=p.parse_args()
    raw=a.xpi.read_bytes()
    if sha(raw)!=EXPECTED:raise ValueError("XPI_SHA")
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if len(z.namelist())!=len(NAMES) or set(z.namelist())!=NAMES:raise ValueError("XPI_INVENTORY")
        files={n:z.read(n) for n in NAMES}
    with zipfile.ZipFile(a.output,"x",compression=zipfile.ZIP_DEFLATED) as z:
        for n,b in sorted(files.items()):z.writestr("extension/"+n,b)
        z.writestr("README.txt",README.encode("utf-8"));z.writestr("build.py",BUILD.encode("utf-8"))
    import subprocess,tempfile,sys
    with tempfile.TemporaryDirectory() as d:
        with zipfile.ZipFile(a.output) as z:z.extractall(d)
        rebuilt=Path(d)/"rebuilt.xpi"
        subprocess.run([sys.executable,str(Path(d)/"build.py"),str(rebuilt)],check=True)
        if rebuilt.read_bytes()!=raw:raise ValueError("REBUILD_DIFFERS")
    print("SOURCE_ARCHIVE_SHA256",sha(a.output.read_bytes()))
if __name__=="__main__":main()
