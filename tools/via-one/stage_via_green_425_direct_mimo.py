#!/usr/bin/env python3
"""Keep a direct home question direct, on the pinned receipt-hardened green 4.2.5 host.
No change to the signed engine, Firefox, permission checks or native model validation.
"""
import argparse
import json
from pathlib import Path
import re
from stage_via_green_host_review import need, read, sha, swap, SOURCE, HTML, FLAGS

PROOF_SHA='3473e763f0e2e7ff4dff7f6d2e5dee8b0c38fe66d9195e3aeef1aced52132f63'
SOURCE_SHA='832223624648ace688b2468d048a3e444cbe55ca3e40645841dee9b4499ff65c'
COMPONENT='a0f973ad7c111dfc'
ENGINE='c307b4bf00b20fb6f016c22f7357c8f47305666edc45a3fd4f49db6d64dbc3d7'
XPI='fc7c4a6b5b1172dda19c8c6be7377e2f5affc9f4bbe8327966658ddcce2acfca'
OLD_HTML='b57967f5b599e56ebfd359984b7f344edcb6159dd039040242a1107b89315d53'
ANCHOR=b'function prompt609(i,p,task,context,screen){\n'
DIRECT=b" // Explicit question from Home without project or selected document: no UI guidance in the prompt.\n if(i===0&&!p&&!context&&typeof task==='string'&&task.trim())return task.trim();\n"


def transform_html(raw):
    need(sha(raw)==OLD_HTML,'DIRECT_MIMO_HTML_PIN')
    changed=swap(raw,ANCHOR,ANCHOR+DIRECT,1)
    need(swap(changed,ANCHOR+DIRECT,ANCHOR,1)==raw,'DIRECT_MIMO_HTML_INVERSE')
    return changed


def stage(root, output):
    need(root.is_dir() and not root.is_symlink() and not output.exists() and not output.is_symlink(),'DIRECT_MIMO_PATH')
    src,out=root.resolve(),output.resolve()
    need(src!=out and src not in out.parents and out not in src.parents,'DIRECT_MIMO_OVERLAP')
    raw=read(root/'input-proof.json',1024*1024)
    need(sha(raw)==PROOF_SHA,'DIRECT_MIMO_PROOF')
    p=json.loads(raw)
    need(p['source_sha256']==SOURCE_SHA and p['component_id']==COMPONENT and p['engine_sha256']==ENGINE,'DIRECT_MIMO_IDENTITY')
    need(all(p[k] is False for k in FLAGS),'DIRECT_MIMO_REVIEW_ONLY')
    cs=read(root/SOURCE);need(sha(cs)==SOURCE_SHA,'DIRECT_MIMO_SOURCE')
    res=root/'resources';need(res.is_dir() and not res.is_symlink(),'DIRECT_MIMO_RESOURCE_DIRECTORY')
    refs=p['resources'];need(len(refs)==33 and set(refs)=={'via.'+f.name for f in res.iterdir()},'DIRECT_MIMO_INVENTORY')
    data={}
    for k,d in sorted(refs.items()):
        need(re.fullmatch(r'via\.[A-Za-z0-9_.-]+',k) is not None and k[4:] not in ('.','..'),'DIRECT_MIMO_RESOURCE_NAME')
        v=read(res/k[4:]);need(sha(v)==d,'DIRECT_MIMO_RESOURCE_SHA:'+k);data[k]=v
    need(sha(data['via.VIA-Firefox.xpi'])==XPI and sha(data['via.MEL-Computer-Companion.ps1'])==ENGINE,'DIRECT_MIMO_ENGINE_XPI')
    data[HTML]=transform_html(data[HTML]);html_sha=sha(data[HTML])
    changed=swap(cs,OLD_HTML.encode(),html_sha.encode(),1)
    blank=swap(changed,COMPONENT.encode(),b'0'*16,2)
    component=sha(blank+b'\n'+ENGINE.encode())[:16]
    need(component!=COMPONENT and component.encode() not in changed,'DIRECT_MIMO_COMPONENT_COLLISION')
    changed=swap(changed,COMPONENT.encode(),component.encode(),2)
    need(swap(swap(changed,component.encode(),COMPONENT.encode(),2),html_sha.encode(),OLD_HTML.encode(),1)==cs,'DIRECT_MIMO_SOURCE_INVERSE')
    q=dict(p,source_sha256=sha(changed),component_id=component,resources={k:sha(v) for k,v in data.items()},
           green_ui_review=dict(p['green_ui_review'],html_sha256=html_sha,native_webview_qualified=False),
           direct_mimo_prompt_review={'baseline_html_sha256':OLD_HTML,'html_sha256':html_sha,'home_explicit_no_context_only':True,
                                      'project_and_document_context_preserved':True,'native_qualified':False})
    output.mkdir();(output/'resources').mkdir()
    for k,v in data.items():
        dest=output/'resources'/k[4:];dest.write_bytes(v);need(dest.read_bytes()==v,'DIRECT_MIMO_RESOURCE_WRITE')
    dest=output/SOURCE;dest.write_bytes(changed);need(dest.read_bytes()==changed,'DIRECT_MIMO_SOURCE_WRITE')
    (output/'input-proof.json').write_text(json.dumps(q,indent=2)+'\n',encoding='utf-8')
    return q

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('root',type=Path);p.add_argument('output',type=Path);a=p.parse_args()
    print(json.dumps(stage(a.root,a.output),indent=2))
