#!/usr/bin/env python3
"""Source-only green UI refactor of the exact 6.0.13 review HTML.
No native bridge, module permissions, engine, user data or installation changed.
"""
import argparse, hashlib, json
from pathlib import Path
BASE_SHA="bdddc47d18a8ca7574daf516eb1ccfc2d476bc644905320d0e2189a6f90c064e"
CSS=r"""
<style id="via612-green-review">
body{--green:#00675e}
body>aside{background:#102d32}
body>aside .logo{margin-bottom:26px}
body>aside nav{gap:4px}
body>aside nav button{min-height:44px;line-height:1.35}
body>aside nav button[data-via612-advanced]{margin-top:0}
body>aside:not(.via612-more-open) nav button[data-via612-advanced]{display:none}
#via612-side{display:grid;gap:6px;margin:12px 0 0;padding-top:12px;border-top:1px solid #406063}
#via612-side button{width:100%;justify-content:flex-start;background:transparent;color:#d7e8e8;border:0;text-align:left;min-height:44px;padding:10px 14px;font-weight:600}
#via612-side button[hidden]{display:none!important}
#via612-side button:hover{background:#1d4146}
#via612-side button[aria-current="true"]{background:#235254;color:#fff}
#via612-side button[aria-expanded="true"]{color:#99e3d3}
#via612-side button span{margin-left:auto;font-size:13px}
#view .via612-entry{margin:0 0 20px;display:grid;gap:12px}
#view .via612-entry h2{font-size:21px;letter-spacing:-.3px}
#view .via612-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
#view .via612-card{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;text-align:left;gap:5px;padding:17px 18px;min-height:112px;min-width:0;border:1px solid #c6dcd7;border-radius:14px;background:#fff;color:#153a34;box-shadow:0 2px 6px #123b4008}
#view .via612-card:hover{background:#edf8f3;border-color:#08776b}
#view .via612-card:focus-visible,#via612-side button:focus-visible{outline:3px solid #80d7b8;outline-offset:3px}
#view .via612-card strong{font-size:17px;line-height:1.25}
#view .via612-card small{font-size:13px;line-height:1.4;color:#425c55;font-weight:400;overflow-wrap:anywhere;white-space:normal}
#view .via612-card:first-child{background:#00675e;color:white;border-color:#00675e}
#view .via612-card:first-child:hover{background:#07564d}
#view .via612-card:first-child small{color:#e0f6ef}
#view .via612-overview{border:1px solid var(--line);border-radius:14px;padding:4px 16px 15px;background:#fff;margin-top:12px}
#view .via612-overview>summary{padding:14px 0;font-size:16px}
#view .via612-overview[open]>.tools{margin-top:4px}
#view .banner{padding:22px 24px;margin-bottom:18px;border-radius:16px}
#view .banner h2{font-size:26px}
@media(min-width:851px){body>main{padding-top:30px}}
@media(max-width:850px){#via612-side{display:flex;flex-wrap:wrap;margin:5px 0 0;padding-top:5px}#via612-side button{width:auto;padding:7px 10px;min-height:40px}#view .via612-card{min-height:96px}}
@media(max-width:540px){#view .via612-actions{grid-template-columns:1fr}#view .via612-card{min-height:84px}#view .banner{padding:18px}#view .banner h2{font-size:22px}}
@media(prefers-color-scheme:dark){body{--green:#80e1c4}#view .via612-card,#view .via612-overview{background:#1c2a36;color:#edf5f9;border-color:#455563}#view .via612-card small{color:#c0cfda}#view .via612-card:first-child{background:#19564e;color:#fff;border-color:#80e1c4}#view .via612-card:hover{background:#183c3b}}
</style>
"""
JS=r"""
// VIA green shell. Existing route and capability checks remain authoritative.
function setupGreen612(){
 const nav=document.querySelector('body>aside>nav');
 if(!nav||document.getElementById('via612-side'))return;
 const side=document.createElement('div');side.id='via612-side';
 const rel=document.createElement('button');rel.type='button';rel.id='via612-relance';rel.textContent='Relance automatique';
 rel.onclick=()=>{if(has('auto-relance'))show(6)};
 const more=document.createElement('button');more.type='button';more.id='via612-more';more.textContent='Réglages avancés';more.setAttribute('aria-expanded','false');
 more.onclick=()=>{const aside=nav.closest('aside');const open=aside.classList.toggle('via612-more-open');more.setAttribute('aria-expanded',String(open))};
 side.append(rel,more);nav.after(side);
}
function focusMel612(){
 if(!has('mel'))return;
 const panel=document.querySelector('#mel608');
 const field=panel&&[...panel.querySelectorAll('textarea,input:not([type=hidden])')].find(x=>!x.disabled&&!x.readOnly&&x.getClientRects().length);
 if(field){field.scrollIntoView({block:'nearest'});field.focus();return}
 // Existing MEL control handles collapsed/alternate layouts, without sending anything.
 const help=document.querySelector('#ask603');
 if(help&&!help.disabled&&help.getClientRects().length){help.click();return}
 if(panel){panel.tabIndex=-1;panel.scrollIntoView({block:'nearest'});panel.focus()}
}
function green612(i){
 setupGreen612();
 const nav=document.querySelector('body>aside>nav');
 if(!nav)return;
 const items=[...nav.querySelectorAll(':scope>button')];
 const labels=['Accueil','Companion','Missions ChatGPT','PowerShell','Mes outils','Offres clients'];
 items.slice(0,6).forEach((b,j)=>{
  // Preserve the original button, icon, identity and onclick.
  const text=[...b.childNodes].filter(n=>n.nodeType===3&&n.textContent.trim());
  if(text.length===1)text[0].textContent=labels[j];
  if(j===3||j===5)b.dataset.via612Advanced='true';
 });
 const more=document.querySelector('#via612-more'),rel=document.querySelector('#via612-relance');
 if(more){
  if(i===3||i===5)nav.closest('aside').classList.add('via612-more-open');
  more.hidden=!items.some((b,j)=>(j===3||j===5)&&!b.hidden&&!b.disabled);
  more.setAttribute('aria-expanded',String(nav.closest('aside').classList.contains('via612-more-open')));
 }
 if(rel){
  rel.hidden=!has('auto-relance');
  rel.setAttribute('aria-current',String(i===6));
  if(i===6&&items[2])items[2].setAttribute('aria-current','false');
 }
 if(i!==0)return;
 const root=document.querySelector('#view');
 if(!root||root.querySelector('.via612-entry'))return;
 const banner=root.querySelector('.banner'),title=banner?.querySelector('h2');
 if(title)title.textContent='Que veux-tu faire ?';
 const entry=document.createElement('section');entry.className='via612-entry';entry.setAttribute('aria-label','Actions principales');
 const grid=document.createElement('div');grid.className='via612-actions';entry.append(grid);
 const action=(title,desc,fn)=>{
  const b=document.createElement('button');b.type='button';b.className='via612-card';
  const strong=document.createElement('strong');strong.textContent=title;
  const small=document.createElement('small');small.textContent=desc;
  b.append(strong,small);b.onclick=fn;grid.append(b);
 };
 if(has('mel'))action('Parler à MEL','Poser une question ou confier un travail à l’assistant.',focusMel612);
 if(has('auto-relance'))action('Relance automatique','Démarrer, arrêter ou surveiller les onglets ChatGPT.',()=>show(6));
 if(has('projects'))action('Mes projets','Reprendre un travail existant.',()=>show(7));
 else if(has('lite'))action('Missions ChatGPT','Préparer et suivre une mission.',()=>show(2));
 action('Mes outils','Accéder aux modules et à leurs réglages.',()=>show(4));
 if(banner)banner.after(entry);else root.prepend(entry);
 const tools=root.querySelector('.tools'),heading=root.querySelector('.tooltitle');
 if(tools&&heading&&!tools.closest('details')){
  const details=document.createElement('details');details.className='via612-overview';
  const summary=document.createElement('summary');summary.textContent='Tous les outils et réglages';
  details.append(summary);tools.before(details);details.append(tools);heading.hidden=true;
 }
}
"""
ANCHOR_STYLE=b'<main><article id="view"></article></main><div role="status" id="toast"></div>' 
ANCHOR_ROUTE=b"dock608(i);window.scrollTo(0,0);"
ANCHOR_BOOT=b"show(0);if(port){post('status');post('vaultGet',{area:'atelier'});post('draftList')}"
ANCHOR_KEYS=b"const list=[...nav.querySelectorAll('button:not([hidden]):not(:disabled)')],n=list.indexOf(e.target);"
def sha(b):return hashlib.sha256(b).hexdigest()
def swap(raw,old,new):
    if raw.count(old)!=1:raise ValueError("UI_ANCHOR_MISMATCH:"+old[:100].decode(errors="replace"))
    return raw.replace(old,new,1)
def transform(raw):
    if sha(raw)!=BASE_SHA:raise ValueError("UI_BASE_SHA")
    updated=raw
    changes=[(ANCHOR_STYLE,ANCHOR_STYLE+CSS.encode("utf-8")),
             (ANCHOR_ROUTE,b"dock608(i);green612(i);window.scrollTo(0,0);"),
             (ANCHOR_KEYS,b"const list=[...nav.querySelectorAll('button:not([hidden]):not(:disabled)')].filter(b=>b.getClientRects().length),n=list.indexOf(e.target);"),
             (ANCHOR_BOOT,JS.encode("utf-8")+ANCHOR_BOOT)]
    for old,new in changes:updated=swap(updated,old,new)
    # Exact inverse proves no other bytes, scripts, permissions or assets changed.
    inverse=updated
    for old,new in reversed(changes):inverse=swap(inverse,new,old)
    if inverse!=raw:raise ValueError("UI_INVERSE_MISMATCH")
    return updated
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("baseline",type=Path);p.add_argument("out",type=Path);a=p.parse_args()
    raw=a.baseline.read_bytes();data=transform(raw)
    with a.out.open("xb") as f:f.write(data)
    print(json.dumps({"base_sha256":sha(raw),"candidate_sha256":sha(data),"inverse_exact":True,"compiled":False,"installed":False,"runtime_qualified":False}))
