#!/usr/bin/env python3
"""Stage focused layout on exact signed-XPI 4.2.7 inputs, no release/sign/install."""
import argparse,hashlib,json,re
from pathlib import Path
from prepare_via_focused_relance_613 import BASE as HTML_BASE,transform
from stage_via_green_host_review import need,read,sha,swap,SOURCE,HTML,FLAGS
BASE_SOURCE='738fd5933ad44942bf9349f57164cb94739757b63873ea0ca9927d709c1f829b'
COMPONENT='412ae758175b52ec'
ENGINE='c307b4bf00b20fb6f016c22f7357c8f47305666edc45a3fd4f49db6d64dbc3d7'
XPI='919325050bba1480f9a14156831bc2a8c0129502eae86b177de0ee2ba6eb4aa6'
RECEIPT='20918b50bc6d1d0e6b63c04948713a53433a59eb93afd62931e28d6d32580874'

def stage(root,output):
    need(root.is_dir() and not root.is_symlink() and not output.exists() and not output.is_symlink(),'FOCUSED_HOST_PATH')
    src,out=root.resolve(),output.resolve()
    need(src!=out and src not in out.parents and out not in src.parents,'FOCUSED_HOST_OVERLAP')
    p=json.loads(read(root/'input-proof.json',1024*1024))
    need(p['source_sha256']==BASE_SOURCE and p['component_id']==COMPONENT and p['engine_sha256']==ENGINE,'FOCUSED_HOST_IDENTITY')
    need(all(p[k] is False for k in FLAGS),'FOCUSED_HOST_REVIEW')
    f=p['firefox_release']
    need(f['version']=='4.2.7' and f['xpi_sha256']==XPI and f['qualification_receipt_sha256']==RECEIPT and f['mozilla_signature_verified'] is True and f['live_via_qualified'] is False,'FOCUSED_HOST_FIREFOX')
    cs=read(root/SOURCE);need(sha(cs)==BASE_SOURCE,'FOCUSED_HOST_SOURCE')
    r=root/'resources';need(r.is_dir() and not r.is_symlink(),'FOCUSED_RESOURCE_DIR')
    refs=p['resources'];need(len(refs)==33 and set(refs)=={'via.'+x.name for x in r.iterdir()},'FOCUSED_INVENTORY')
    data={}
    for k,d in sorted(refs.items()):
        need(re.fullmatch(r'via\.[A-Za-z0-9._-]+',k) is not None,'FOCUSED_RESOURCE_NAME')
        v=read(r/k[4:]);need(sha(v)==d,'FOCUSED_RESOURCE_SHA:'+k);data[k]=v
    need(sha(data[HTML])==HTML_BASE and sha(data['via.VIA-Firefox.xpi'])==XPI and sha(data['via.MEL-Computer-Companion.ps1'])==ENGINE,'FOCUSED_RESOURCE_PIN')
    original=data[HTML];data[HTML]=transform(original);new_html=sha(data[HTML])
    need(transform(original)==data[HTML] and new_html!=HTML_BASE,'FOCUSED_DETERMINISM')
    changed=swap(cs,HTML_BASE.encode(),new_html.encode(),1)
    blank=swap(changed,COMPONENT.encode(),b'0'*16,2)
    component=sha(blank+b'\n'+ENGINE.encode())[:16]
    need(component!=COMPONENT and component.encode() not in changed,'FOCUSED_COMPONENT_COLLISION')
    changed=swap(changed,COMPONENT.encode(),component.encode(),2)
    need(swap(swap(changed,component.encode(),COMPONENT.encode(),2),new_html.encode(),HTML_BASE.encode(),1)==cs,'FOCUSED_SOURCE_INVERSE')
    q=dict(p,source_sha256=sha(changed),component_id=component,resources={k:sha(v) for k,v in data.items()},
           green_ui_review=dict(p['green_ui_review'],html_sha256=new_html,native_webview_qualified=False),
           focused_relance_review={'base_html_sha256':HTML_BASE,'html_sha256':new_html,'only_html_resource_changed':True,'native_qualified':False})
    output.mkdir();(output/'resources').mkdir()
    for k,v in data.items():
        dest=output/'resources'/k[4:];dest.write_bytes(v);need(dest.read_bytes()==v,'FOCUSED_WRITE')
    (output/SOURCE).write_bytes(changed);need((output/SOURCE).read_bytes()==changed,'FOCUSED_SOURCE_WRITE')
    (output/'input-proof.json').write_text(json.dumps(q,indent=2)+'\n',encoding='utf-8')
    return q
if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('root',type=Path);p.add_argument('output',type=Path);a=p.parse_args()
    print(json.dumps(stage(a.root,a.output),indent=2))
