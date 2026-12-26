#!/usr/bin/env python3
"""Stage exact Mozilla-qualified 4.2.8 and focused layout in the pinned green VIA 6.0.13 review.
This is source preparation only; cannot sign, install, run, or approve a host.
The approved XPI and receipt bind the exact Mozilla-approved payload and
the real isolated Firefox installation/restart qualification.
"""
import argparse, json, re, shutil
from pathlib import Path
from stage_via_green_host_review import need, read, sha, swap, SOURCE, HTML, FLAGS
from stage_mozilla_firefox import verify_payload, MAX_XPI
from prepare_via_simple_home_613 import transform

UNSIGNED="0d03b86b0e28cb735a86fb4b03bb6512efde824b111e685e2d93e01a17baf1fe"
BASE_SOURCE="4e13874a9631b99391560655c8b1e3ebbfc4fabd1c1ac57a5912252598d25788"
BASE_MANIFEST="0af7b6695767f064b0615a06087b63d8fe2467ec411a86ed830e7f741809756b"
OLD_COMPONENT="210557182fd5ad2f"
OLD_XPI="fc7c4a6b5b1172dda19c8c6be7377e2f5affc9f4bbe8327966658ddcce2acfca"
ENGINE="c307b4bf00b20fb6f016c22f7357c8f47305666edc45a3fd4f49db6d64dbc3d7"
GREEN="4b1453616a25f5f223ebf2b48ee0b2b5cc43389e19b5accdaa8de21ba7700808"
XPI="via.VIA-Firefox.xpi"
# These are release-specific independently observed identities, NOT CLI inputs.
PREVIOUS_SIGNED="919325050bba1480f9a14156831bc2a8c0129502eae86b177de0ee2ba6eb4aa6"
APPROVED_SIGNED_SHA="b24dcf1c2cdd7f20053d7b4f76d0e096fd94c29d0047ec516c8e2ee69e49f37e"
APPROVED_RECEIPT_SHA="473ce806fd38f94b352050530a9f2df399ee18063bbafa07fd396f4ee7adb875"

def valid_digest(s):return isinstance(s,str) and re.fullmatch(r"[0-9a-f]{64}",s) is not None
def unique(pairs):
    out={}
    for k,v in pairs:
        need(k not in out,"428_RECEIPT_DUPLICATE_KEY");out[k]=v
    return out
def pins_ready():
    return valid_digest(APPROVED_SIGNED_SHA) and valid_digest(APPROVED_RECEIPT_SHA) and APPROVED_SIGNED_SHA not in (UNSIGNED,OLD_XPI,PREVIOUS_SIGNED)

def verify_receipt(raw,digest,candidate_digest,metadata):
    need(valid_digest(digest) and sha(raw)==digest,"428_RECEIPT_DIGEST")
    r=json.loads(raw,object_pairs_hook=unique)
    need(r["version"]=="4.2.8" and r["xpi_sha256"]==candidate_digest and r["unsigned_sha256"]==UNSIGNED and r["signature_metadata"]==metadata,"428_RECEIPT_IDENTITY")
    need(all(r[k] is True for k in ("pass","payload_matches","normal_install_verified","normal_restart_verified","normal_exit_both","firefox_authenticode_valid","defender_active")),"428_RECEIPT_INCOMPLETE")
    need(all(r[k] is False for k in ("normal_profile_touched","native_registry_present","live_send")),"428_RECEIPT_ISOLATION")
    for key in ("normal_install","after_restart_live_index","after_restart"):
        row=r[key]
        need(row["version"]=="4.2.8" and row["active"] is True and type(row["signedState"]) is int and row["signedState"]>=2 and row["sha256"]==candidate_digest,"428_RECEIPT_SIGNED_STATE")
    return r

def bind_anchors(cs,digest,layout_digest):
    need(valid_digest(layout_digest) and layout_digest!=GREEN and layout_digest.encode() not in cs,"428_LAYOUT_IDENTITY")
    need(valid_digest(digest) and digest not in (OLD_XPI,UNSIGNED,PREVIOUS_SIGNED),"428_XPI_IDENTITY")
    need(digest.encode() not in cs and b'"4.2.8"' not in cs,"428_ALREADY_BOUND")
    changed=swap(cs,b'"4.2.5"',b'"4.2.8"',5)
    changed=swap(changed,OLD_XPI.encode(),digest.encode(),1)
    changed=swap(changed,GREEN.encode(),layout_digest.encode(),1)
    blank=swap(changed,OLD_COMPONENT.encode(),b"0"*16,2)
    component=sha(blank+b"\n"+ENGINE.encode())[:16]
    need(component!=OLD_COMPONENT and component.encode() not in changed,"428_COMPONENT_COLLISION")
    changed=swap(changed,OLD_COMPONENT.encode(),component.encode(),2)
    inverse=swap(swap(swap(swap(changed,component.encode(),OLD_COMPONENT.encode(),2),digest.encode(),OLD_XPI.encode(),1),layout_digest.encode(),GREEN.encode(),1),b'"4.2.8"',b'"4.2.5"',5)
    need(inverse==cs,"428_INVERSE")
    return changed,component

def bind_verified(manifest,cs,resources,unsigned,candidate,receipt):
    # No caller-supplied digest can substitute for independently qualified pins.
    need(pins_ready(),"428_MOZILLA_QUALIFICATION_NOT_PINNED")
    from rebind_final_companion import canonical
    need(sha(canonical(manifest))==BASE_MANIFEST and sha(cs)==BASE_SOURCE,"428_BASE_PIN")
    need(manifest["component_id"]==OLD_COMPONENT and manifest["engine_sha256"]==ENGINE and all(manifest[k] is False for k in FLAGS),"428_REVIEW_ONLY")
    need(len(resources)==33 and set(resources)==set(manifest["resources"]) and all(sha(v)==manifest["resources"][k] for k,v in resources.items()),"428_RESOURCE_INVENTORY")
    need(sha(resources[XPI])==OLD_XPI and sha(resources[HTML])==GREEN and sha(resources["via.MEL-Computer-Companion.ps1"])==ENGINE,"428_BASE_RESOURCE_PIN")
    need(sha(unsigned)==UNSIGNED and sha(candidate)==APPROVED_SIGNED_SHA,"428_PAYLOAD_PIN")
    metadata=verify_payload(unsigned,candidate,APPROVED_SIGNED_SHA)
    verify_receipt(receipt,APPROVED_RECEIPT_SHA,APPROVED_SIGNED_SHA,metadata)
    data=dict(resources);data[XPI]=candidate;data[HTML]=transform(resources[HTML])
    layout_digest=sha(data[HTML])
    need(transform(resources[HTML])==data[HTML] and layout_digest!=GREEN,"428_LAYOUT_DETERMINISM")
    changed,component=bind_anchors(cs,APPROVED_SIGNED_SHA,layout_digest)
    need({k for k,v in resources.items() if data[k]!=v}=={XPI,HTML},"428_UNRELATED_RESOURCE_CHANGED")
    q=dict(manifest,source_sha256=sha(changed),component_id=component,resources={k:sha(v) for k,v in data.items()},
           firefox_release={"version":"4.2.8","unsigned_xpi_sha256":UNSIGNED,"xpi_sha256":APPROVED_SIGNED_SHA,
             "payload_matches_review":True,"signature_metadata":metadata,"mozilla_signature_verified":True,"signed":True,
             "normal_install_verified":True,"normal_restart_verified":True,"qualification_receipt_sha256":APPROVED_RECEIPT_SHA,
             "live_via_qualified":False,"engine_unchanged":True},
           green_ui_review=dict(manifest["green_ui_review"],xpi_unchanged=False,html_sha256=layout_digest,native_webview_qualified=False),
           focused_relance_review={"base_html_sha256":GREEN,"html_sha256":layout_digest,"only_html_and_xpi_resources_changed":True,"native_qualified":False},
           simple_home_review={"refresh_hook":True,"compact_actions":True,"native_qualified":False},
           classic_native_receipts_review=dict(manifest["classic_native_receipts_review"],all_resources_unchanged=False,native_qualified=False),
           direct_mimo_prompt_review=dict(manifest["direct_mimo_prompt_review"],native_qualified=False))
    return q,changed,data

def stage(root,unsigned_path,candidate_path,receipt_path,output):
    need(pins_ready(),"428_MOZILLA_QUALIFICATION_NOT_PINNED")
    need(not output.exists() and not output.is_symlink(),"428_OUTPUT_EXISTS")
    src,out=root.resolve(),output.resolve()
    need(src!=out and src not in out.parents and out not in src.parents,"428_OUTPUT_OVERLAP")
    from rebind_final_companion import verify_green_review
    manifest,cs,data=verify_green_review(root,read)
    q,changed,resources=bind_verified(manifest,cs,data,read(unsigned_path,MAX_XPI),read(candidate_path,MAX_XPI),read(receipt_path,1024*1024))
    output.mkdir()
    try:
        (output/"resources").mkdir()
        for key,value in resources.items():
            dest=output/"resources"/key[4:];dest.write_bytes(value);need(dest.read_bytes()==value,"428_WRITE_RESOURCE")
        dest=output/SOURCE;dest.write_bytes(changed);need(dest.read_bytes()==changed,"428_WRITE_SOURCE")
        (output/"input-proof.json").write_text(json.dumps(q,indent=2)+"\n",encoding="utf-8")
    except Exception:
        shutil.rmtree(output);raise
    return q

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    for name in ("root","unsigned_path","candidate_path","receipt_path","output"):p.add_argument(name,type=Path)
    print(json.dumps(stage(**vars(p.parse_args())),indent=2))
