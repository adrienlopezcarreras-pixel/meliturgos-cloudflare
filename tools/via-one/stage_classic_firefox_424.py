#!/usr/bin/env python3
"""Deterministic unsigned review XPI and paired host inputs for classic fix.
Only a source/package staging tool; never signs, installs or runs VIA/Firefox.
The final Companion qualification and real Mozilla acceptance are separate gates.
"""
import argparse
import io
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

import integrate_via_firefox as bundle
import prepare_classic_reply_review as classic
import stage_mozilla_firefox as moz
import rebind_final_companion as rebind

VERSION = "4.2.4"
APPROVED_XPI_SHA = "4c70b0f123d55ae40f9df990bccb59d78b15bcd4717a0a6da8d4aff2c761e4b4"
UNSIGNED_424_SHA = "7c93bde9ea434d4eefd47e535b29c7a56291bf79cfcdfc3aee6ecf917902ed2b"
CONTENT_SHA = "ce2e742532990b1f59a4d0b5d0faeab5163d0178a21f4f0011bbf6243a1572d9"
FLAGS = ("host_compiled", "host_signed", "release_approved", "installed")


def archive(files):
    bundle.need(set(files)==bundle.NAMES,"CLASSIC_424_INVENTORY")
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,"w",compression=zipfile.ZIP_STORED) as z:
        for name,value in sorted(files.items()):
            info=zipfile.ZipInfo(name,date_time=(2026,1,1,0,0,0))
            info.create_system=0
            info.external_attr=0x20
            z.writestr(info,value)
    raw=stream.getvalue()
    bundle.need(bundle.entries(raw)==files,"CLASSIC_424_READBACK")
    return raw


def baseline(signed423):
    bundle.need(bundle.sha(signed423)==classic.XPI_SHA,"CLASSIC_423_IDENTITY")
    with zipfile.ZipFile(io.BytesIO(signed423)) as z:
        bundle.need(len(z.namelist())==len(set(z.namelist())),"CLASSIC_423_DUPLICATE")
        files={name:z.read(name) for name in bundle.NAMES}
    files["manifest.json"]=json.dumps(json.loads(files["manifest.json"]),ensure_ascii=False,indent=2).encode("utf-8")
    raw=archive(files)
    bundle.need(bundle.sha(raw)==moz.UNSIGNED_SHA,"CLASSIC_423_REBUILD")
    moz.verify_payload(raw,signed423,classic.XPI_SHA)
    return raw


def build(signed423):
    return build_from_unsigned(baseline(signed423))


def build_from_unsigned(original):
    bundle.need(bundle.sha(original)==moz.UNSIGNED_SHA,"CLASSIC_424_UNSIGNED_BASE")
    files=bundle.entries(original)
    old=dict(files)
    source=classic.transform(files["content.js"]).encode("utf-8")
    bundle.need(bundle.sha(source)==CONTENT_SHA,"CLASSIC_424_SOURCE_PIN")
    files["content.js"]=source
    files["manifest.json"]=bundle.swap(files["manifest.json"],b'"version": "4.2.3"',b'"version": "4.2.4"')
    files["popup.html"]=bundle.swap(files["popup.html"],b'4.2.3',b'4.2.4')
    bundle.need(json.loads(files["manifest.json"])==dict(json.loads(old["manifest.json"]),version=VERSION),"CLASSIC_424_MANIFEST")
    bundle.need({k for k in files if files[k]!=old[k]}=={"content.js","manifest.json","popup.html"},"CLASSIC_424_CHANGED_FILES")
    result=archive(files)
    bundle.need(bundle.sha(result)==UNSIGNED_424_SHA,"CLASSIC_424_UNSIGNED_PIN")
    return result


def approved_payload(old_unsigned, candidate):
    """Pair only the exact AMO-approved 4.2.4 bytes with the qualified payload."""
    unsigned=build_from_unsigned(old_unsigned)
    meta=moz.verify_payload(unsigned,candidate,APPROVED_XPI_SHA)
    return unsigned,meta


def bind_host(cs, old_xpi, candidate, candidate_sha):
    # Caller validates candidate payload against the deterministic unsigned build.
    # This function refuses unexpected counts and version drift.
    bundle.need(bundle.sha(old_xpi)==moz.UNSIGNED_SHA,"CLASSIC_424_HOST_BASE")
    bundle.need(bundle.sha(candidate)==candidate_sha,"CLASSIC_424_HOST_CANDIDATE")
    changed=bundle.swap(cs,moz.UNSIGNED_SHA.encode(),candidate_sha.encode())
    changed=bundle.swap(changed,b'"4.2.3"',b'"4.2.4"',5)
    bundle.need(changed.count(b'"4.2.4"')==5 and b'"4.2.3"' not in changed and changed.count(candidate_sha.encode())==1,"CLASSIC_424_HOST_READBACK")
    return changed


def stage(review, signed423_path, candidate_path, expected_sha, output):
    oldproof,cs,resources=rebind.verify_review(review,bundle.read_plain)
    changed,data=bundle.integrate(cs,resources)
    original=data[bundle.XPI]
    signed423=bundle.read_plain(signed423_path,moz.MAX_XPI)
    bundle.need(original==baseline(signed423),"CLASSIC_424_REVIEW_BASELINE")
    bundle.need(expected_sha==APPROVED_XPI_SHA,"CLASSIC_424_APPROVED_PIN")
    candidate=bundle.read_plain(candidate_path,moz.MAX_XPI)
    unsigned,meta=approved_payload(original,candidate)
    changed=bind_host(changed,original,candidate,expected_sha)
    data[bundle.XPI]=candidate
    blank=bundle.swap(changed,rebind.REVIEW_COMPONENT.encode(),b"0"*16,2)
    engine_sha=oldproof["engine_sha256"]
    component=bundle.sha(blank+b"\n"+engine_sha.encode())[:16]
    bundle.need(component!=rebind.REVIEW_COMPONENT,"CLASSIC_424_COMPONENT_COLLISION")
    changed=bundle.swap(changed,rebind.REVIEW_COMPONENT.encode(),component.encode(),2)
    bundle.need(all(oldproof[k] is False for k in FLAGS),"CLASSIC_424_REVIEW_ONLY")
    bundle.need(all(data[k]==resources[k] for k in resources if k!=bundle.XPI),"CLASSIC_424_RESOURCE_CHANGED")
    out,src=output.resolve(),review.resolve()
    bundle.need(not output.exists() and not output.is_symlink() and out!=src and src not in out.parents and out not in src.parents,"CLASSIC_424_OUTPUT_INVALID")
    proof=dict(oldproof,source_sha256=bundle.sha(changed),component_id=component,resources={k:bundle.sha(v) for k,v in data.items()},
        firefox_release={"version":VERSION,"unsigned_xpi_sha256":bundle.sha(unsigned),"xpi_sha256":expected_sha,"payload_matches_review":True,
          "signature_metadata":meta,"mozilla_signature_verified":False,"signed":False,"live_via_qualified":False,"engine_unchanged":True})
    output.mkdir()
    (output/"resources").mkdir()
    for key,raw in data.items():
        target=output/"resources"/key[4:]
        target.write_bytes(raw)
        bundle.need(target.read_bytes()==raw,"CLASSIC_424_RESOURCE_READBACK")
    target=output/rebind.SOURCE
    target.write_bytes(changed)
    bundle.need(target.read_bytes()==changed,"CLASSIC_424_HOST_READBACK")
    (output/"input-proof.json").write_text(json.dumps(proof,indent=2)+"\n",encoding="utf-8")
    return proof


def run_tests(raw):
    unsigned=build(raw)
    old=baseline(raw)
    files=bundle.entries(unsigned)
    def synthetic(items):
        buf=io.BytesIO()
        with zipfile.ZipFile(buf,"w") as z:
            for k,v in items.items():z.writestr(k,v)
        return buf.getvalue()
    class Contracts(unittest.TestCase):
        def test_rebuild_423(self): self.assertEqual(bundle.sha(old),moz.UNSIGNED_SHA)
        def test_repeatable(self): self.assertEqual(unsigned,build(raw))
        def test_unsigned_base_equivalent(self): self.assertEqual(unsigned,build_from_unsigned(old))
        def test_unsigned_identity_rejected(self):
            with self.assertRaises(ValueError):build_from_unsigned(old+b"x")
        def test_approval_is_pinned(self):
            with self.assertRaises(ValueError):approved_payload(old,unsigned)
        def test_only_three_changes(self):
            before=bundle.entries(old)
            self.assertEqual({k for k in files if files[k]!=before[k]},{"content.js","manifest.json","popup.html"})
        def test_permissions_exact(self):
            self.assertEqual(json.loads(files["manifest.json"]),dict(json.loads(bundle.entries(old)["manifest.json"]),version=VERSION))
        def test_no_signature_copy(self):
            with zipfile.ZipFile(io.BytesIO(unsigned)) as z:self.assertEqual(set(z.namelist()),bundle.NAMES)
        def test_tamper_old_rejected(self):
            with self.assertRaises(ValueError):build(raw+b"x")
        def test_unsigned_not_accepted_as_mozilla(self):
            with self.assertRaises(ValueError):moz.verify_payload(unsigned,unsigned,bundle.sha(unsigned))
        def test_payload_return_and_host_pin(self):
            # Synthetic records exercise byte comparison only, not a signature.
            candidate=synthetic(dict(files,**{k:b"fixture only" for k in moz.JAR|moz.COSE}))
            sha=bundle.sha(candidate)
            self.assertEqual(set(moz.verify_payload(unsigned,candidate,sha)),moz.JAR|moz.COSE)
            cs=moz.UNSIGNED_SHA.encode()+b" "+b'"4.2.3" '*5+b"keep"
            changed=bind_host(cs,old,candidate,sha)
            self.assertEqual(changed,sha.encode()+b" "+b'"4.2.4" '*5+b"keep")
            with self.assertRaises(ValueError):bind_host(cs+b'"4.2.3"',old,candidate,sha)
        def test_wrong_payload_rejected(self):
            candidate=synthetic(dict(files,**{"content.js":files["content.js"]+b"x",**{k:b"fixture" for k in moz.JAR}}))
            with self.assertRaises(ValueError):moz.verify_payload(unsigned,candidate,bundle.sha(candidate))
        def test_wrong_candidate_digest_rejected(self):
            with self.assertRaises(ValueError):bind_host(b"",old,unsigned,"0"*64)
    result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Contracts))
    if not result.wasSuccessful():raise SystemExit(1)
    classic.test(files["content.js"].decode("utf-8"))
    return unsigned


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("signed423",type=Path)
    p.add_argument("--unsigned-output",type=Path)
    p.add_argument("--review",type=Path)
    p.add_argument("--mozilla-candidate",type=Path)
    p.add_argument("--mozilla-sha")
    p.add_argument("--host-output",type=Path)
    a=p.parse_args()
    if any((a.review,a.mozilla_candidate,a.mozilla_sha,a.host_output)):
        if not all((a.review,a.mozilla_candidate,a.mozilla_sha,a.host_output)):p.error("all host staging arguments required")
        if a.unsigned_output:p.error("choose unsigned output or host staging")
        print(json.dumps(stage(a.review,a.signed423,a.mozilla_candidate,a.mozilla_sha,a.host_output),indent=2))
    else:
        raw=bundle.read_plain(a.signed423,moz.MAX_XPI)
        unsigned=run_tests(raw)
        if a.unsigned_output:
            with a.unsigned_output.open("xb") as f:f.write(unsigned)
        print(json.dumps({"version":VERSION,"unsigned_sha256":bundle.sha(unsigned),"size":len(unsigned),"signed":False,"installed":False}))
