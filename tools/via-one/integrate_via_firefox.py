#!/usr/bin/env python3
"""Rebuild VIA's bundled Firefox extension from pinned private review inputs.
No signature, installation, browser action, release approval or engine changes.
Used by final-engine rebind as well as an isolated review-only build.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import stat
import zipfile

import prepare_firefox_suggestion_review as review
import qualify_cumberbatch_ghost as ghost

OLD_VERSION = "4.2.2"
NEW_VERSION = "4.2.3"
XPI = "via.VIA-Firefox.xpi"
NAMES = {"background.js","classic.js","content.js","legacy.js","manifest.json",
         "missions.js","popup.html","popup.js","read-test.js","via48.png","via96.png"}
REVIEW_PINS = {
    "content.js":"bb75733ebd013805540fcb34a4dd744ff3610903251513e72469a3f318538837",
    "read-test.js":"5f0c6bd7dbece30ac69250b4a2d61b0c8811762aa0edae8afcf3d8a219420175",
}

def sha(b): return hashlib.sha256(b).hexdigest()

def need(ok, message):
    if not ok: raise ValueError(message)

def swap(s, a, b, count=1):
    need(s.count(a)==count, "VIA_FIREFOX_SOURCE_SHAPE")
    return s.replace(a,b)

def entries(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names=z.namelist()
        need(len(names)==len(NAMES) and set(names)==NAMES,"VIA_FIREFOX_INVENTORY")
        need(all(not e.is_dir() and e.file_size<=1024*1024 for e in z.infolist()),"VIA_FIREFOX_ENTRY_INVALID")
        return {name:z.read(name) for name in sorted(names)}

def build_xpi(raw):
    need(sha(raw)==review.XPI_SHA,"VIA_FIREFOX_BASE_IDENTITY")
    files=entries(raw)
    old=dict(files)
    for name, transform in (("content.js",review.transform_content),("read-test.js",review.transform_draft)):
        staged=transform(files[name].decode("utf-8")).encode("utf-8")
        need(sha(staged)==REVIEW_PINS[name],"VIA_FIREFOX_REVIEW_IDENTITY:"+name)
        # Exact source pins are checked before applying the live-qualified rule.
        s=staged.decode("utf-8")
        for a,b in ((ghost.OLD,ghost.NEW),(ghost.ATTR_OLD,ghost.ATTR_NEW),(ghost.DESC_OLD,ghost.DESC_NEW)):
            s=swap(s,a,b)
        files[name]=s.encode("utf-8")
    manifest=old["manifest.json"]
    need(json.loads(manifest)["version"]==OLD_VERSION,"VIA_FIREFOX_VERSION")
    files["manifest.json"]=swap(manifest,b'"version": "4.2.2"',b'"version": "4.2.3"')
    before=json.loads(manifest); after=json.loads(files["manifest.json"])
    need(after==dict(before,version=NEW_VERSION),"VIA_FIREFOX_PERMISSIONS_CHANGED")
    files["popup.html"]=swap(old["popup.html"],b"4.2.2",b"4.2.3")
    need({k for k in files if files[k]!=old[k]}=={"content.js","read-test.js","manifest.json","popup.html"},"VIA_FIREFOX_UNEXPECTED_CHANGE")
    stream=io.BytesIO()
    # Deterministic stored ZIP with fixed metadata; the input was unsigned too.
    with zipfile.ZipFile(stream,"w",compression=zipfile.ZIP_STORED) as z:
        for name,value in files.items():
            info=zipfile.ZipInfo(name,date_time=(2026,1,1,0,0,0))
            info.create_system=0
            info.external_attr=0x20
            z.writestr(info,value)
    out=stream.getvalue()
    need(entries(out)==files,"VIA_FIREFOX_READBACK")
    return out

def integrate(cs, resources):
    """Update resource and all 5 native version checks in the same transaction."""
    old=resources[XPI]
    new=build_xpi(old)
    changed=swap(cs,sha(old).encode(),sha(new).encode())
    changed=swap(changed,b'"4.2.2"',b'"4.2.3"',5)
    need(sha(old).encode() not in changed and changed.count(sha(new).encode())==1 and b'"4.2.2"' not in changed,
         "VIA_FIREFOX_HOST_READBACK")
    data=dict(resources); data[XPI]=new
    return changed,data

def read_plain(p,limit):
    st=p.lstat()
    need(stat.S_ISREG(st.st_mode) and 0<st.st_size<=limit,"VIA_FIREFOX_INPUT_FILE")
    raw=p.read_bytes()
    need(len(raw)==st.st_size,"VIA_FIREFOX_INPUT_CHANGED")
    return raw

def stage(root, output):
    import rebind_final_companion as rebind
    manifest, cs, resources=rebind.verify_review(root,read_plain)
    changed, data=integrate(cs,resources)
    engine_sha=manifest["engine_sha256"]
    blank=swap(changed,rebind.REVIEW_COMPONENT.encode(),b"0"*16,2)
    component=sha(blank+b"\n"+engine_sha.encode())[:16]
    need(component!=rebind.REVIEW_COMPONENT,"VIA_FIREFOX_COMPONENT_REUSE")
    changed=swap(changed,rebind.REVIEW_COMPONENT.encode(),component.encode(),2)
    need(data["via."+rebind.ENGINE]==resources["via."+rebind.ENGINE],"VIA_FIREFOX_ENGINE_CHANGED")
    need(all(manifest[k] is False for k in ("host_compiled","host_signed","release_approved","installed")),"VIA_FIREFOX_APPROVAL_FLAGS")
    out=output.resolve(); src=root.resolve()
    need(not output.exists() and not output.is_symlink() and out!=src and src not in out.parents and out not in src.parents,"VIA_FIREFOX_OUTPUT_INVALID")
    proof=dict(manifest,source_sha256=sha(changed),component_id=component,resources={k:sha(v) for k,v in data.items()},
               firefox_release={"version":NEW_VERSION,"base_xpi_sha256":review.XPI_SHA,"xpi_sha256":sha(data[XPI]),"signed":False,
                                "engine_unchanged":True,"live_legacy_qualified":True,"live_via_qualified":False})
    output.mkdir()
    (output/"resources").mkdir()
    for name,raw in data.items():
        p=output/"resources"/name[4:];p.write_bytes(raw)
        need(p.read_bytes()==raw,"VIA_FIREFOX_OUTPUT_READBACK")
    (output/rebind.SOURCE).write_bytes(changed)
    (output/"input-proof.json").write_text(json.dumps(proof,indent=2)+"\n",encoding="utf-8")
    need((output/rebind.SOURCE).read_bytes()==changed,"VIA_FIREFOX_OUTPUT_READBACK")
    return proof

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("review",type=Path);p.add_argument("output",type=Path)
    a=p.parse_args();print(json.dumps(stage(a.review,a.output)))
