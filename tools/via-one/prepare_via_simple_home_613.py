#!/usr/bin/env python3
"""Simplify the exact green VIA HTML and preserve every native control and route.
Presentation only: no bridge, permissions, sending, or installation changes.
"""
import argparse, hashlib,json
from pathlib import Path
import prepare_via_focused_relance_613 as focused

# Actual status refresh rendered the dashboard again without the view decorator.
REFRESH=b'if(current===0){dashboard();page45(0);page50(0);page60(0);title63();dock608(0)}'
REFRESH_NEW=REFRESH[:-1]+b';green612(0)}'
START=b' focusedClassic613(i);\n if(i!==0)return;\n const root=document.querySelector(\'#view\');'
END=b'\n}\nshow(0);if(port)'
SIMPLE=r'''
// Compact home: existing controls are retained in a collapsed section.
function simpleHome613(i){
 const body=document.body;
 if(i!==0){body.classList.remove('via613-home','via613-home-mel');return}
 const root=document.querySelector('#view');
 if(!root||root.querySelector('#via613-home-actions'))return;
 const head=root.querySelector(':scope>header');
 const banner=root.querySelector(':scope>.banner');
 if(!head||!banner)return;
 body.classList.add('via613-home');
 if(!document.getElementById('via613-home-style')){
  const style=document.createElement('style');style.id='via613-home-style';style.textContent=`
  body.via613-home:not(.via613-home-mel) #mel608{display:none!important}
  body.via613-home:not(.via613-home-mel)>main{margin-right:0!important;max-width:none!important}
  body.via613-home #view{max-width:980px;margin-inline:auto}
  body.via613-home #view>header{margin-bottom:20px}
  body.via613-home #view>header p:empty{display:none}
  #via613-home-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:12px 0 24px}
  #via613-home-actions button{background:#fff;color:#173b35;min-height:110px;text-align:left;justify-content:center;align-items:flex-start;display:flex;flex-direction:column;gap:7px;border:1px solid #bbd4cc;border-radius:16px;padding:20px;font-size:19px;font-weight:650;white-space:normal}
  #via613-home-actions button:first-child{background:#00675e;color:white;border-color:#00675e}
  #via613-home-actions button small{font-size:14px;font-weight:400;line-height:1.4;opacity:.88;white-space:normal}
  #via613-home-actions button:first-child small{color:#fff!important;opacity:1}
  #via613-home-actions button:hover{border-color:#168575;box-shadow:0 2px 9px #0e4b3720}
  #via613-home-actions button:focus-visible,#via613-home-more summary:focus-visible{outline:2px solid #168575;outline-offset:3px}
  #via613-home-more{border:1px solid #c8dcd7;border-radius:14px;background:#fff;margin-top:16px;padding:15px 20px}
  #via613-home-more>summary{cursor:pointer;font-weight:650;color:#23483f}
  #via613-home-more[open]>summary{margin-bottom:16px}
  #via613-home-more:not([open])>:not(summary){display:none!important}
  @media(max-width:900px){#via613-home-actions{grid-template-columns:1fr}#via613-home-actions button{min-height:76px}}
  @media(prefers-color-scheme:dark){#via613-home-actions button,#via613-home-more{background:#1c2a36;color:#edf5f9;border-color:#455563}#via613-home-more>summary{color:#d7e8e8}#via613-home-actions button:first-child{background:#19564e;color:white}}
  `;document.head.append(style);
 }
 const critical=x=>x.matches('[role=alert],[aria-live=assertive]')||!!x.querySelector('[role=alert],[aria-live=assertive]');
 const nodes=[...root.children].filter(x=>x!==head&&!critical(x));
 const grid=document.createElement('section');grid.id='via613-home-actions';grid.setAttribute('aria-label','Actions principales');
 const action=(title,desc,fn)=>{const b=document.createElement('button');b.type='button';const t=document.createElement('strong');t.textContent=title;const sub=document.createElement('small');sub.textContent=desc;b.append(t,sub);b.onclick=fn;grid.append(b)};
 if(has('mel'))action('Parler à MEL','Pose une question ou confie un travail.',()=>{
  body.classList.add('via613-home-mel');const panel=document.querySelector('#mel608');const toggle=panel?.querySelector('#toggle608');
  if(toggle?.getAttribute('aria-expanded')==='false'&&!toggle.disabled)toggle.click();
  const field=panel?.querySelector('textarea');if(field&&!field.disabled&&!field.readOnly){field.scrollIntoView({block:'nearest'});field.focus()}
 });
 if(has('auto-relance'))action('Relancer ChatGPT','Choisis les conversations à poursuivre.',()=>show(6));
 if(has('workbench')&&typeof hub608==='function')action('Mes projets','Retrouve tes travaux et tes fichiers.',()=>hub608());
 else if(has('projects'))action('Mes projets','Retrouve tes travaux.',()=>show(7));
 else if(has('lite'))action('Mes missions','Prépare ou reprends une mission.',()=>show(2));
 action('Mes outils','Accède aux autres fonctions.',()=>show(4));
 head.after(grid);
 const details=document.createElement('details');details.id='via613-home-more';const summary=document.createElement('summary');summary.textContent='Travaux en cours, état du PC et autres options';details.append(summary);nodes.forEach(n=>details.append(n));grid.after(details);
}
'''
# Existing home helper's exact end (same anchored boot line as the green shell).
def digest(raw):return hashlib.sha256(raw).hexdigest()
def swap(raw,a,b):
    if raw.count(a)!=1:raise ValueError('SIMPLE_HOME_ANCHOR:'+str(a[:90]))
    return raw.replace(a,b,1)
def simplify(f):
    if f.count(START)!=1 or f.count(END)!=1:raise ValueError('SIMPLE_HOME_SHAPE')
    start=f.index(START);end=f.index(END,start)
    old=f[start:end]
    if b"const tools=root.querySelector('.tools')" not in old or b"if(banner)banner.after(entry)" not in old:raise ValueError('SIMPLE_HOME_OLD_BLOCK')
    new=b' focusedClassic613(i);\n simpleHome613(i);'
    changes=[(old,new),(b'// VIA green shell. Existing route and capability checks remain authoritative.',SIMPLE.encode()+b'// VIA green shell. Existing route and capability checks remain authoritative.'),(REFRESH,REFRESH_NEW),(b'if(j===3||j===5)b.dataset.via612Advanced=\'true\';',b'if([1,2,3,5].includes(j))b.dataset.via612Advanced=\'true\';'),(b'if(i===3||i===5)nav.closest(\'aside\').classList.add(\'via612-more-open\');',b'if([1,2,3,5].includes(i))nav.closest(\'aside\').classList.add(\'via612-more-open\');'),(b'(j===3||j===5)&&!b.hidden&&!b.disabled',b'[1,2,3,5].includes(j)&&!b.hidden&&!b.disabled'),("more.textContent='Réglages avancés';".encode(),b"more.textContent='Autres fonctions';")]
    out=f
    for a,b in changes:out=swap(out,a,b)
    back=out
    for a,b in reversed(changes):back=swap(back,b,a)
    if back!=f:raise ValueError('SIMPLE_HOME_INVERSE')
    return out

def transform(raw):return simplify(focused.transform(raw))
if __name__=='__main__':
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('base',type=Path);p.add_argument('out',type=Path);a=p.parse_args();raw=a.base.read_bytes();data=transform(raw)
 with a.out.open('xb') as f:f.write(data)
 print(json.dumps({'base':digest(raw),'candidate':digest(data),'compiled':False,'installed':False,'native_qualified':False}))
