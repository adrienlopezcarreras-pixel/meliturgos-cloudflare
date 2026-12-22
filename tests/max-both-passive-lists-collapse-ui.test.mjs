import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
const start = source.indexOf('function renderActivityPanel(panel,activity){');
const end = source.indexOf('\nasync function showActivity(panel){',start);
assert.ok(start>=0 && end>start);
const renderedTimelines=[];
const render = runInNewContext('('+source.slice(start,end)+')', {
  activityTimelineState:new WeakMap(),
  activityMarkup: activity => {
    renderedTimelines.push(activity?.timeline);
    return '<details class="act-waiting-passive"><summary>À venir (12)</summary><div>12 missions</div></details><details class="act-roadmap-passive"><summary>Objectifs roadmap à venir (23)</summary><div>23 objectifs</div></details>';
  }
});
function panel() {
  let html = '', nodes = {};
  return {
    querySelector(sel) { return nodes[sel] || null; },
    get innerHTML(){return html;},
    set innerHTML(value){
      html = value;
      nodes = Object.fromEntries(['.act-waiting-passive','.act-roadmap-passive'].map(sel=>[sel,{open:false}]));
    },
  };
}
test('both passive lists start collapsed independently and retain their contents',()=>{
  assert.match(source, /<details class="act-waiting-passive"><summary>/);
  assert.match(source, /<details class="act-roadmap-passive"><summary>/);
  const p=panel();render(p,{});
  assert.equal(p.querySelector('.act-waiting-passive').open,false);
  assert.equal(p.querySelector('.act-roadmap-passive').open,false);
  assert.match(p.innerHTML,/12 missions/);
  assert.match(p.innerHTML,/23 objectifs/);
});
test('independent expansion survives polling and new panels start collapsed',()=>{
  const p=panel();render(p,{});
  p.querySelector('.act-waiting-passive').open=true;
  render(p,{});
  assert.equal(p.querySelector('.act-waiting-passive').open,true);
  assert.equal(p.querySelector('.act-roadmap-passive').open,false);
  p.querySelector('.act-roadmap-passive').open=true;
  p.querySelector('.act-waiting-passive').open=false;
  render(p,{});
  assert.equal(p.querySelector('.act-waiting-passive').open,false);
  assert.equal(p.querySelector('.act-roadmap-passive').open,true);
  const fresh=panel();render(fresh,{});
  assert.equal(fresh.querySelector('.act-waiting-passive').open,false);
  assert.equal(fresh.querySelector('.act-roadmap-passive').open,false);
});
test('the activity journal merges refreshes and resets only when its epoch changes',()=>{
  const p=panel();
  const first={evolution_id:'mission-1',stage:'JOB_CREATED',status:'QUEUED',at:30,stage_text:'Création'};
  const updated={evolution_id:'mission-2',stage:'JOB_UPDATED',status:'PLANNING',at:20,stage_text:'Planification'};
  render(p,{ok:true,activity_list_epoch:10,timeline:[first,updated]});
  render(p,{ok:true,activity_list_epoch:10,timeline:[{...updated,repeat:2},{evolution_id:'mission-3',stage:'JOB_UPDATED',status:'RUNNING',at:40,stage_text:'Exécution'}]});
  const merged=renderedTimelines.at(-1);
  assert.deepEqual(Array.from(merged,row=>row.evolution_id),['mission-3','mission-1','mission-2']);
  assert.equal(merged.find(row=>row.evolution_id==='mission-2').repeat,2);
  render(p,{ok:true,activity_list_epoch:11,timeline:[{evolution_id:'fresh',stage:'JOB_CREATED',status:'QUEUED',at:50}]});
  assert.deepEqual(Array.from(renderedTimelines.at(-1),row=>row.evolution_id),['fresh']);
});

function activityList(){
 const doc={activeElement:null};
 const parent={scrollTop:91};
 function details(id,open=false){
  const summary={focus({preventScroll}){
   assert.equal(preventScroll,true);doc.activeElement=summary;
  }};
  const scroll={scrollTop:0};
  return {open,dataset:{activityJob:id},summary,scroll,querySelector:s=>s==='summary'?summary:scroll};
 }
 let jobs=[],roadmap,waiting;
 const p={
  ownerDocument:doc,closest:()=>parent,
  querySelector:s=>s==='.act-roadmap-passive'?roadmap:waiting,
  querySelectorAll:s=>s.includes('act-job')?jobs:[],
  set innerHTML(value){
   doc.activeElement=null;parent.scrollTop=0;
   jobs=p.next.map(id=>details(id,true));roadmap=details();waiting=details();
  },
  load(ids){p.next=ids;render(p,{});return {jobs,roadmap,waiting,doc,parent};},
 };
 return p;
}
test('a collapsed mission keeps its own state, scroll and keyboard focus after a reordered poll',()=>{
 const p=activityList(),first=p.load(['first','other']);
 first.jobs[0].open=false;
 first.doc.activeElement=first.jobs[0].summary;
 first.parent.scrollTop=114;first.roadmap.open=true;first.roadmap.scroll.scrollTop=246;
 const next=p.load(['other','new','first']);
 assert.deepEqual(next.jobs.map(d=>d.open),[true,true,false]);
 assert.equal(next.doc.activeElement,next.jobs[2].summary);
 assert.equal(next.parent.scrollTop,114);
 assert.equal(next.roadmap.scroll.scrollTop,246);
 next.doc.activeElement=next.waiting.summary;
 const fresh=p.load(['other']);
 assert.equal(fresh.doc.activeElement,fresh.waiting.summary);
 fresh.doc.activeElement=fresh.jobs[0].summary;
 const replaced=p.load(['first']);
 assert.equal(replaced.doc.activeElement,null);assert.equal(replaced.jobs[0].open,true);
});
test('ambiguous IDs and independent panels never inherit another job’s disclosure or focus',()=>{
 const p=activityList(),initial=p.load(['one','one','']);
 for(const d of initial.jobs)d.open=false;
 initial.doc.activeElement=initial.jobs[0].summary;
 const fresh=p.load(['one','']);
 assert.equal(fresh.doc.activeElement,null);assert.ok(fresh.jobs.every(d=>d.open));
 fresh.jobs[0].open=false;fresh.doc.activeElement=fresh.jobs[0].summary;
 const repeated=p.load(['one','one']);
 assert.equal(repeated.doc.activeElement,null);assert.ok(repeated.jobs.every(d=>d.open));
 assert.ok(activityList().load(['one']).jobs[0].open);
});
test('the mobile page anchors the focused summary when the progress text shrinks',()=>{
 const doc={scrollingElement:{scrollTop:400}};
 let details;
 const mock={
  ownerDocument:doc,scrollHeight:600,clientHeight:600,
  querySelector:()=>null,querySelectorAll:()=>details?[details]:[],
  contains:node=>!!node&&node===doc.activeElement,
  set innerHTML(value){
   const y=details?220:280;
   const summary={getBoundingClientRect:()=>({top:y}),focus:()=>{doc.activeElement=summary;}};
   doc.activeElement=null;
   details={dataset:{activityJob:'job'},open:true,summary,querySelector:s=>s==='summary'?summary:null};
  }
 };
 render(mock,{});doc.activeElement=details.summary;
 render(mock,{});
 assert.equal(doc.scrollingElement.scrollTop,340);
 assert.equal(doc.activeElement,details.summary);
});
