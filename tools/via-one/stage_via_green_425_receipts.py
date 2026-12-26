#!/usr/bin/env python3
"""Apply the existing narrow ClassicTabs receipt hardening to the pinned green 4.2.5 host.
No executable launch, signing, install, new permissions or release approval.
"""
import argparse
import json
from pathlib import Path
import re
from stage_via_green_host_review import need, read, sha, swap, SOURCE, FLAGS
from rebind_final_companion import harden_classic_receipts

PROOF_SHA='459975c55d42c97f7af79531a23251bffb23f0b753680d61daa2d9880f97e76a'
SOURCE_SHA='407a4e7add31e9985db9df3037f429f83aa5c9e9aaccba946cbf1765fa2e6c3f'
COMPONENT='a343c8c78acbf0ce'
ENGINE='c307b4bf00b20fb6f016c22f7357c8f47305666edc45a3fd4f49db6d64dbc3d7'
XPI='fc7c4a6b5b1172dda19c8c6be7377e2f5affc9f4bbe8327966658ddcce2acfca'


def stage(root, output):
    need(root.is_dir() and not root.is_symlink() and not output.exists() and not output.is_symlink(),'CLASSIC_425_PATH')
    src,out=root.resolve(),output.resolve()
    need(src!=out and src not in out.parents and out not in src.parents,'CLASSIC_425_OVERLAP')
    p_raw=read(root/'input-proof.json',1024*1024)
    need(sha(p_raw)==PROOF_SHA,'CLASSIC_425_INPUT_PROOF')
    p=json.loads(p_raw)
    need(p['source_sha256']==SOURCE_SHA and p['component_id']==COMPONENT and p['engine_sha256']==ENGINE,'CLASSIC_425_IDENTITY')
    need(all(p[k] is False for k in FLAGS),'CLASSIC_425_REVIEW_ONLY')
    need(p['firefox_release']['xpi_sha256']==XPI and p['firefox_release']['normal_restart_verified'] is True,'CLASSIC_425_XPI_QUALIFICATION')
    cs=read(root/SOURCE);need(sha(cs)==SOURCE_SHA,'CLASSIC_425_SOURCE')
    res=root/'resources';need(res.is_dir() and not res.is_symlink(),'CLASSIC_425_RESOURCE_DIRECTORY')
    refs=p['resources'];need(len(refs)==33 and set(refs)=={'via.'+f.name for f in res.iterdir()},'CLASSIC_425_INVENTORY')
    data={}
    for k,d in sorted(refs.items()):
        need(re.fullmatch(r'via\.[A-Za-z0-9_.-]+',k) is not None and k[4:] not in ('.','..'),'CLASSIC_425_RESOURCE_NAME')
        v=read(res/k[4:]);need(sha(v)==d,'CLASSIC_425_RESOURCE_SHA:'+k);data[k]=v
    new=harden_classic_receipts(cs)
    blank=swap(new,COMPONENT.encode(),b'0'*16,2)
    component=sha(blank+b'\n'+ENGINE.encode())[:16]
    need(component!=COMPONENT and component.encode() not in new,'CLASSIC_425_COMPONENT_COLLISION')
    changed=swap(new,COMPONENT.encode(),component.encode(),2)
    need(swap(changed,component.encode(),COMPONENT.encode(),2)==new,'CLASSIC_425_COMPONENT_READBACK')
    q=dict(p, source_sha256=sha(changed),component_id=component,classic_native_receipts_review={
        'baseline_source_sha256':SOURCE_SHA,'delivery_required':True,'exact_target_total_required':True,
        'all_resources_unchanged':True,'native_qualified':False})
    output.mkdir();(output/'resources').mkdir()
    for k,v in data.items():
        dest=output/'resources'/k[4:];dest.write_bytes(v);need(dest.read_bytes()==v,'CLASSIC_425_RESOURCE_WRITE')
    dest=output/SOURCE;dest.write_bytes(changed);need(dest.read_bytes()==changed,'CLASSIC_425_SOURCE_WRITE')
    (output/'input-proof.json').write_text(json.dumps(q,indent=2)+'\n',encoding='utf-8')
    return q

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('root',type=Path);p.add_argument('output',type=Path);a=p.parse_args()
    print(json.dumps(stage(a.root,a.output),indent=2))
