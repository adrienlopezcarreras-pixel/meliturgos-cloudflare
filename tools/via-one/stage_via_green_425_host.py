#!/usr/bin/env python3
"""Bind only a Mozilla-qualified 4.2.5 XPI to the pinned green 6.0.13 review.
Never signs, compiles, installs, launches or approves a release.
"""
import argparse
import json
import re
from pathlib import Path
from stage_via_green_host_review import need, read, sha, swap, SOURCE, HTML, FLAGS
from stage_mozilla_firefox import verify_payload, MAX_XPI

PROOF_SHA = '845b08ea521fa8d8464ac456ed44b20d4c5e5f7f165dddecaaa6a2d3b95fc8f7'
SOURCE_SHA = 'be129b6ba382e0a5c2fc0e627c69e42493963cdf2aa779d0f7f3e50294513298'
OLD_COMPONENT = '83d681f43a2691a9'
OLD_XPI = '4c70b0f123d55ae40f9df990bccb59d78b15bcd4717a0a6da8d4aff2c761e4b4'
ENGINE = 'c307b4bf00b20fb6f016c22f7357c8f47305666edc45a3fd4f49db6d64dbc3d7'
GREEN = 'b57967f5b599e56ebfd359984b7f344edcb6159dd039040242a1107b89315d53'
UNSIGNED = 'fbf8b3235676f8c1e18611ebabf87875390b5ee087966b9b671e3cc3f42a0dfa'
XPI = 'via.VIA-Firefox.xpi'

def valid_digest(s):
    return isinstance(s,str) and re.fullmatch(r'[0-9a-f]{64}',s) is not None

def verify_receipt(raw, digest, candidate_digest, metadata):
    need(valid_digest(digest) and sha(raw)==digest,'425_RECEIPT_DIGEST')
    r=json.loads(raw)
    need(r['version']=='4.2.5' and r['xpi_sha256']==candidate_digest and r['unsigned_sha256']==UNSIGNED and r['signature_metadata']==metadata,'425_RECEIPT_IDENTITY')
    need(all(r[k] is True for k in ('pass','payload_matches','normal_install_verified','normal_restart_verified','normal_exit_both')),'425_RECEIPT_INCOMPLETE')
    need(all(r[k] is False for k in ('normal_profile_touched','native_registry_present','live_send')),'425_RECEIPT_ISOLATION')
    for key in ('normal_install','after_restart'):
        row=r[key]
        need(row['version']=='4.2.5' and row['active'] is True and type(row['signedState']) is int and row['signedState']>=2 and row['sha256']==candidate_digest,'425_RECEIPT_SIGNED_STATE')
    return r

def bind_anchors(cs, digest):
    need(valid_digest(digest) and digest not in (OLD_XPI,UNSIGNED),'425_XPI_IDENTITY')
    need(digest.encode() not in cs and b'"4.2.5"' not in cs,'425_ALREADY_BOUND')
    changed=swap(cs,b'"4.2.4"',b'"4.2.5"',5)
    changed=swap(changed,OLD_XPI.encode(),digest.encode(),1)
    blank=swap(changed,OLD_COMPONENT.encode(),b'0'*16,2)
    component=sha(blank+b'\n'+ENGINE.encode())[:16]
    need(component!=OLD_COMPONENT and component.encode() not in changed,'425_COMPONENT_COLLISION')
    changed=swap(changed,OLD_COMPONENT.encode(),component.encode(),2)
    inverse=swap(swap(swap(changed,component.encode(),OLD_COMPONENT.encode(),2),digest.encode(),OLD_XPI.encode(),1),b'"4.2.5"',b'"4.2.4"',5)
    need(inverse==cs,'425_INVERSE')
    return changed,component

def stage(root, unsigned_path, candidate_path, candidate_sha, receipt_path, receipt_sha, output):
    need(root.is_dir() and not root.is_symlink() and not output.exists() and not output.is_symlink(),'425_PATH')
    src,out=root.resolve(),output.resolve()
    need(out!=src and src not in out.parents and out not in src.parents,'425_OUTPUT_OVERLAP')
    raw=read(root/'input-proof.json',1024*1024)
    need(sha(raw)==PROOF_SHA,'425_PROOF_SHA')
    p=json.loads(raw)
    need(p['source_sha256']==SOURCE_SHA and p['component_id']==OLD_COMPONENT and p['engine_sha256']==ENGINE,'425_PROOF_IDENTITY')
    need(all(p[k] is False for k in FLAGS),'425_REVIEW_ONLY')
    cs=read(root/SOURCE);need(sha(cs)==SOURCE_SHA,'425_SOURCE_PIN')
    res=root/'resources';need(res.is_dir() and not res.is_symlink(),'425_RESOURCES_PATH')
    refs=p['resources'];need(len(refs)==33 and set(refs)=={'via.'+f.name for f in res.iterdir()},'425_INVENTORY')
    data={}
    for k,d in sorted(refs.items()):
        need(re.fullmatch(r'via\.[A-Za-z0-9_.-]+',k) is not None and k[4:] not in ('.','..'),'425_RESOURCE_NAME')
        v=read(res/k[4:]);need(sha(v)==d,'425_RESOURCE_PIN:'+k);data[k]=v
    need(sha(data[XPI])==OLD_XPI and sha(data[HTML])==GREEN and sha(data['via.MEL-Computer-Companion.ps1'])==ENGINE,'425_EXACT_BASE')
    base=read(unsigned_path,MAX_XPI);need(sha(base)==UNSIGNED,'425_UNSIGNED_PIN')
    candidate=read(candidate_path,MAX_XPI)
    metadata=verify_payload(base,candidate,candidate_sha)
    verify_receipt(read(receipt_path,1024*1024),receipt_sha,candidate_sha,metadata)
    changed,component=bind_anchors(cs,candidate_sha)
    data[XPI]=candidate
    p=dict(p, source_sha256=sha(changed),component_id=component,resources={k:sha(v) for k,v in data.items()},
           green_ui_review=dict(p["green_ui_review"],xpi_unchanged=False,xpi_updated_after_green_review=True),
           firefox_release={'version':'4.2.5','unsigned_xpi_sha256':UNSIGNED,'xpi_sha256':candidate_sha,
           'payload_matches_review':True,'signature_metadata':metadata,'mozilla_signature_verified':True,'signed':True,
           'normal_install_verified':True,'normal_restart_verified':True,'qualification_receipt_sha256':receipt_sha,
           'live_via_qualified':False,'engine_unchanged':True})
    output.mkdir();(output/'resources').mkdir()
    for k,v in data.items():
        dest=output/'resources'/k[4:];dest.write_bytes(v);need(dest.read_bytes()==v,'425_WRITE_RESOURCE')
    dest=output/SOURCE;dest.write_bytes(changed);need(dest.read_bytes()==changed,'425_WRITE_SOURCE')
    (output/'input-proof.json').write_text(json.dumps(p,indent=2)+'\n',encoding='utf-8')
    return p

if __name__=='__main__':
    a=argparse.ArgumentParser(description=__doc__)
    for name in ('root','unsigned_path','candidate_path'):a.add_argument(name,type=Path)
    a.add_argument('candidate_sha');a.add_argument('receipt_path',type=Path);a.add_argument('receipt_sha');a.add_argument('output',type=Path)
    print(json.dumps(stage(**vars(a.parse_args())),indent=2))
