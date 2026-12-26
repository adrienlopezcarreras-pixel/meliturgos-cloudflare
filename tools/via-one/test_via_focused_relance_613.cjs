const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const js=fs.readFileSync(process.argv[2],'utf8');
class E{
 constructor(tag,id=''){this.tag=tag;this.id=id;this.children=[];this.parent=null;this.attrs={};this.textContent='';this.classes=new Set();this.classList={add:(...xs)=>xs.forEach(x=>this.classes.add(x)),remove:(...xs)=>xs.forEach(x=>this.classes.delete(x)),toggle:(x)=>{if(this.classes.has(x)){this.classes.delete(x);return false}this.classes.add(x);return true}}}
 detach(){if(this.parent){const a=this.parent.children;a.splice(a.indexOf(this),1);this.parent=null}}
 append(...xs){for(const x of xs){x.detach();x.parent=this;this.children.push(x)}}
 prepend(x){x.detach();x.parent=this;this.children.unshift(x)}
 after(x){const p=this.parent;x.detach();x.parent=p;p.children.splice(p.children.indexOf(this)+1,0,x)}
 contains(x){return this===x||this.children.some(c=>c.contains(x))}
 querySelector(s){for(const x of this.children){if(s.startsWith('#')?x.id===s.slice(1):x.tag===s)return x;const y=x.querySelector(s);if(y)return y}return null}
 setAttribute(k,v){this.attrs[k]=v}
}
function fixture(missing){const body=new E('body'),head=new E('head'),root=new E('article','view'),header=new E('header'),h1=new E('h1'),queue=new E('section','queue'),nav=new E('nav','oldNav'),card=new E('section','card'),mel=new E('aside','mel608');
 h1.textContent='LITE';header.append(h1);body.append(root,mel);root.append(header,queue,nav,card);
 for(const id of ['chatList','classicText','classicWait','classicMax','unlimited','activate','deactivate','stopAll','activateAll','manual','retry'])if(id!==missing)card.append(new E('div',id));
 const activate=card.querySelector('#activate');let count=0;if(activate)activate.onclick=()=>count++;
 const document={body,head,querySelector:s=>body.querySelector(s),getElementById:id=>head.querySelector('#'+id)||body.querySelector('#'+id),createElement:t=>new E(t)};
 const c={document,has:()=>true};vm.runInNewContext(js+'\nthis.focus=focusedClassic613',c);return {c,body,root,header,h1,queue,nav,card,activate,count:()=>count}}
const f=fixture();f.c.focus(6);
assert.equal(f.h1.textContent,'Relance automatique');
assert.equal(f.root.querySelector('#via613-workspace').contains(f.card),true);
assert.equal(f.root.querySelector('#via613-other').contains(f.queue),true);
assert.equal(f.root.querySelector('#via613-other').contains(f.nav),true);
assert.equal(f.card.querySelector('#activate'),f.activate);
assert.equal(f.count(),0);f.activate.onclick();assert.equal(f.count(),1);
const mel=f.root.querySelector('#via613-workspace').children[0].children[1];mel.onclick();assert.equal(f.body.classes.has('via613-mel-open'),true);mel.onclick();assert.equal(f.body.classes.has('via613-mel-open'),false);
const prev=f.root.querySelector('#via613-workspace');f.c.focus(6);assert.equal(prev,f.root.querySelector('#via613-workspace'));
f.c.focus(2);assert.equal(f.body.classes.has('via613-relance'),false);
const g=fixture('retry');g.c.focus(6);assert.equal(g.root.querySelector('#via613-workspace'),null);assert.equal(g.body.classes.has('via613-relance'),false);
console.log('PASS 13 fixture checks, no browser/native installation');
