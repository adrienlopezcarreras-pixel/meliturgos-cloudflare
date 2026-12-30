#!/usr/bin/env python3
"""Focused native VIA relaunch layout, source-only, on the pinned 4.2.7 HTML.
Reorders original DOM nodes, retains their event handlers and capability checks.
Does not connect, start, stop, send, edit settings, or access the owner's PC.
"""
import argparse,hashlib,json
from pathlib import Path
BASE='4b1453616a25f5f223ebf2b48ee0b2b5cc43389e19b5accdaa8de21ba7700808'
ANCHOR=b"// VIA green shell. Existing route and capability checks remain authoritative."
ROUTE=b" if(i!==0)return;\n const root=document.querySelector('#view');"
JS=r"""
// A dedicated, reversible relaunch workspace. Never replace native handlers.
let via613StopWatcher=null;
function splitClassic613(workspace){
 const list=workspace.querySelector('#chatList'),message=workspace.querySelector('#classicText');
 if(!list||!message)return false;
 let common=list.parentElement;
 while(common&&common!==workspace&&!common.contains(message))common=common.parentElement;
 if(!common||common===workspace)return false;
 let a=list,b=message;
 while(a.parentElement&&a.parentElement!==common)a=a.parentElement;
 while(b.parentElement&&b.parentElement!==common)b=b.parentElement;
 const controls=['classicWait','classicMax','unlimited','activate','deactivate'];
 // A two-column layout is used only when the existing structure already
 // puts all of the settings in their own branch. Otherwise retain its order.
 if(a===b||a.parentElement!==common||b.parentElement!==common||
    controls.some(id=>!b.querySelector('#'+id))||
    [...common.children].indexOf(b)!==[...common.children].indexOf(a)+1)return false;
 common.classList.add('via613-split');a.classList.add('via613-list');b.classList.add('via613-setting');
 return true;
}
function focusedClassic613(i){
 const root=document.querySelector('#view'),body=document.body;
 if(i!==6){body.classList.remove('via613-relance','via613-mel-open');if(via613StopWatcher){via613StopWatcher.disconnect();via613StopWatcher=null}return}
 if(!root)return;
 if(root.querySelector('#via613-workspace'))return;
 body.classList.remove('via613-relance','via613-mel-open');
 if(via613StopWatcher){via613StopWatcher.disconnect();via613StopWatcher=null}
 const ids=['chatList','classicText','classicWait','classicMax','unlimited','activate','deactivate','stopAll','activateAll','manual','retry'];
 const nodes=ids.map(id=>root.querySelector('#'+id));
 if(nodes.some(n=>!n))return; // Fail closed on a different native layout.
 const children=[...root.children];
 const primary=children.filter(ch=>nodes.some(n=>ch===n||ch.contains(n)));
 const title=root.querySelector('h1'),head=title&&children.find(ch=>ch===title||ch.contains(title));
 // Do not move an ancestor that also owns the header or all content.
 if(!primary.length||primary.includes(head)||primary.length===children.length)return;
 body.classList.add('via613-relance');
 if(!document.getElementById('via613-focus-css')){
  const style=document.createElement('style');style.id='via613-focus-css';style.textContent=`
  body.via613-relance:not(.via613-mel-open) #mel608{display:none!important}
  body.via613-relance:not(.via613-mel-open)>main{margin-right:0!important;max-width:none!important}
  #via613-workspace{display:grid;gap:14px;min-width:0;margin:12px 0}
  #via613-workspace .via613-topline{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
  #via613-workspace .via613-topline span{font-size:13px;font-weight:600;color:#42635c}
  #via613-workspace .via613-topline button{background:transparent;border:1px solid #91b6ac;color:#12695d;min-height:40px;padding:8px 13px;border-radius:10px}
  #via613-workspace #classicText{width:100%;max-width:100%;min-height:42px}
  #via613-workspace #chatList{max-height:min(45vh,420px);overflow:auto;scrollbar-gutter:stable}
  #via613-workspace .via613-split{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:18px;align-items:start}
  #via613-workspace .via613-split>*{grid-column:1/-1;min-width:0}
  #via613-workspace .via613-split>.via613-list{grid-column:1}
  #via613-workspace .via613-split>.via613-setting{grid-column:2}
  #via613-workspace .via613-topline .via613-stop{border-color:#d6a4a8;color:#9e2c36;margin-left:auto}
  #via613-workspace .via613-topline button:disabled{opacity:.55;cursor:not-allowed}
  @media(max-width:1100px){#via613-workspace .via613-split{grid-template-columns:minmax(0,1fr)}#via613-workspace .via613-split>.via613-list,#via613-workspace .via613-split>.via613-setting{grid-column:1}}
  #via613-workspace #activate{background:#00675e;color:#fff}
  #via613-workspace #deactivate,#via613-workspace #stopAll{border:1px solid #a34a4a;color:#952c34;background:transparent}
  #via613-workspace button:focus-visible,#via613-other summary:focus-visible{outline:2px solid #168575;outline-offset:3px}
  #via613-other{border:1px solid #c8dcd7;border-radius:12px;padding:12px 16px;margin-top:12px}
  #via613-other summary{font-weight:600;cursor:pointer}
  @media(prefers-color-scheme:dark){#via613-workspace .via613-topline span{color:#abd7ce}#via613-workspace .via613-topline button{color:#a7dfd1}#via613-workspace #deactivate,#via613-workspace #stopAll{color:#ffb8be}}
  `;document.head.append(style);
 }
 const workspace=document.createElement('section');workspace.id='via613-workspace';workspace.setAttribute('aria-label','Relance automatique');
 const bar=document.createElement('div');bar.className='via613-topline';
 const hint=document.createElement('span');hint.textContent='Sélectionne une conversation, règle son message, puis démarre.';
 bar.append(hint);
 const originalStop=root.querySelector('#stopAll');
 if(originalStop&&originalStop.tagName==='BUTTON'){
  const stop=document.createElement('button');stop.type='button';stop.className='via613-stop';stop.textContent='Arrêter toutes les relances';
  const sync=()=>{stop.disabled=!!originalStop.disabled};
  sync();stop.onclick=()=>{if(!originalStop.disabled&&root.contains(originalStop))originalStop.click()};
  if(typeof MutationObserver!=='undefined'){via613StopWatcher=new MutationObserver(sync);via613StopWatcher.observe(originalStop,{attributes:true,attributeFilter:['disabled']})}
  bar.append(stop);
 }
 if(typeof has==='function'&&has('mel')){
  const mel=document.createElement('button');mel.type='button';mel.textContent='Afficher MEL';mel.setAttribute('aria-expanded','false');
  mel.onclick=()=>{const open=body.classList.toggle('via613-mel-open');mel.textContent=open?'Masquer MEL':'Afficher MEL';mel.setAttribute('aria-expanded',String(open))};
  bar.append(mel);
 }
 workspace.append(bar);
 if(head)head.after(workspace);else root.prepend(workspace);
 if(title)title.textContent='Relance automatique';
 primary.forEach(ch=>workspace.append(ch));
 const start=root.querySelector('#activate');
 if(start&&start.tagName==='BUTTON')start.textContent='Appliquer et démarrer';
 splitClassic613(workspace);
 // Keep everything else accessible. No native action or status is deleted.
 const other=children.filter(ch=>ch!==head&&!primary.includes(ch));
 if(other.length){
  const details=document.createElement('details');details.id='via613-other';
  const label=document.createElement('summary');label.textContent='Missions, file MEL et autres réglages';
  details.append(label);other.forEach(ch=>details.append(ch));workspace.after(details);
 }
}
"""
def digest(raw):return hashlib.sha256(raw).hexdigest()
def swap(raw,old,new):
    if raw.count(old)!=1:raise ValueError('FOCUSED_LAYOUT_ANCHOR')
    return raw.replace(old,new,1)
def transform(raw):
    if digest(raw)!=BASE:raise ValueError('FOCUSED_LAYOUT_BASE_PIN')
    x=swap(raw,ANCHOR,JS.encode()+ANCHOR)
    x=swap(x,ROUTE,b" focusedClassic613(i);\n"+ROUTE)
    if swap(swap(x,b" focusedClassic613(i);\n"+ROUTE,ROUTE),JS.encode()+ANCHOR,ANCHOR)!=raw:
        raise ValueError('FOCUSED_LAYOUT_INVERSE')
    return x
if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('base',type=Path);p.add_argument('out',type=Path);a=p.parse_args()
    raw=a.base.read_bytes();x=transform(raw)
    with a.out.open('xb') as f:f.write(x)
    print(json.dumps({'base':digest(raw),'candidate':digest(x),'compiled':False,'installed':False,'native_qualified':False}))
