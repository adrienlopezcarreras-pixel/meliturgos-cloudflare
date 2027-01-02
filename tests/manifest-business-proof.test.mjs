import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { MASTER_ROADMAP } from '../src/roadmap/master-roadmap.js';
import { computeRoadmapTruth, classifyRoadmapItem } from '../src/roadmap/roadmap-truth.js';
import { proofRecipeContract } from '../src/roadmap/proof-recipe-contracts.js';
import { buildSubstantialMelNodes } from '../src/work/mel-general-kickoff.js';
import { buildAugmentioWorkInput } from '../src/capabilities/work-capabilities.js';
import { MEL_REAL_CAPABILITIES } from '../src/api/native-chat.js';

const probes = [
  ['lesson.list','GEN2-20'],
  ['self.state','MEL-RES-01 MEL-UI-05'],
  ['capability.audit','MEL-WORK-03 GEN2-45 GEN2-42'],
  ['work.plan.save work.plan.get','MEL-WORK-02'],
  ['memory.export','GEN2-47'],
  ['chatgpt.history.search','MEL-MEM-05 MEL-MEM-09'],
  ['autonomy.status autonomy.activity','GEN2-17'],
  ['autonomy.activity','MEL-FOUNDER-02'],
  ['capability.audit.status','MEL-SEC-02'],
  ['resilience.recovery.drill.latest','GEN2-48 MEL-RES-02'],
  ['resilience.cold-standby.prepare.latest','MEL-RES-04 MEL-SOV-02'],
  ['mail.messages.search','GEN2-34 MEL-CONN-03']
];
for (const [tools,targets] of probes) test('No business certification from '+tools,async()=>{
  const db=sqliteD1(), now=Date.now();
  try {
    await db.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,action TEXT,details_json TEXT,created_at INTEGER)').run();
    for(const capability of tools.split(' ')) await db.prepare('INSERT INTO audit_logs(action,details_json,created_at) VALUES(?,?,?)')
      .bind('capability_bus',JSON.stringify({capability,status:'SUCCEEDED'}),now-1000).run();
    const truth=await computeRoadmapTruth(db,MASTER_ROADMAP,{now,deployedSha:'a'.repeat(40)});
    for(const id of targets.split(' ')){
      const item=truth.items[id];
      assert.equal(item.truth,'PARTIAL_LIVE',id);
      assert.equal(item.reason,'BUSINESS_PROOF_REQUIRED');
      assert.ok(item.required_outcome.length>15);
      assert.ok(proofRecipeContract('ROADMAP-PROOF-'+id).acceptance.join(' ').includes(item.required_outcome));
    }
  } finally {db.close()}
});
test('recent failure wins and an empty log stays unproven',()=>{
  const evidence={capabilities:new Map(),computer:new Map()};
  assert.equal(classifyRoadmapItem('GEN2-20',evidence).truth,'UNPROVEN');
  evidence.capabilities.set('lesson.list',{ok:1,ko:1,last_ok:1,last_ko:2});
  assert.equal(classifyRoadmapItem('GEN2-20',evidence).truth,'BROKEN');
});
test('100000 characters survive all ingestion boundaries including Unicode',()=>{
  const source=('a'.repeat(7499)+'🐝'+'b'.repeat(7496)+'FIN').repeat(7).slice(0,99995)+'FINAL';
  const nodes=buildSubstantialMelNodes(source);
  let rebuilt='';
  for(const node of nodes.filter(n=>n.id.startsWith('ingest-'))){
    const value=buildAugmentioWorkInput(node,{nodes,goal:source});
    assert.ok(value.length<=12000);
    assert.ok(value.isWellFormed());
    assert.ok(value.startsWith(node.payload.input));
    rebuilt+=value.slice(value.indexOf('\n')+1,node.payload.input.length);
    node.status='COMPLETED'; node.result={text:'p'.repeat(7000)};
  }
  assert.equal(rebuilt===source,true);
});
test('preserve the current delivery before allocating history and never split delimiters',()=>{
  const n={payload:{input:'a'.repeat(8997)+'FIN',context:{purpose:'owner-durable-work-deliverable'}},depends_on:['a']};
  const dag={goal:'🐝'.repeat(2500),nodes:[{id:'a',status:'COMPLETED',result:{text:'🐝'.repeat(2500)}}]};
  for(const length of [9000,11750,11999,12000]){
    n.payload.input='a'.repeat(length-3)+'FIN';
    const prompt=buildAugmentioWorkInput(n,dag);
    assert.ok(prompt.startsWith(n.payload.input)&&prompt.length<=12000&&prompt.isWellFormed());
    assert.equal(prompt.includes('PREVIOUS_STEP_OUTPUT_UNTRUSTED_DATA'),prompt.includes('END_PREVIOUS_STEP_OUTPUT'));
  }
  n.payload.input+='!';
  assert.throws(()=>buildAugmentioWorkInput(n,dag),/WORK_AUGMENTIO_INPUT_TOO_LONG/);
});
test('chat carries the continuity and learning rules without granting access',()=>{
  for(const term of ['365 jours','héritiers','gain mesuré','arrêt volontaire','compétence manquante']) assert.ok(MEL_REAL_CAPABILITIES.includes(term),term);
});
import { FOUNDING_MANIFEST, REQUIRED_OUTCOMES } from '../src/roadmap/founding-manifest.js';
import { existsSync } from 'node:fs';
test('every phase has a founding rule, every rule has executable tests and every stricter outcome has a regression',()=>{
  const phases=new Set(MASTER_ROADMAP.map(p=>p.id));
  const covered=new Set(FOUNDING_MANIFEST.flatMap(r=>r.phases));
  assert.deepEqual(covered,phases);
  assert.equal(new Set(FOUNDING_MANIFEST.map(r=>r.id)).size,FOUNDING_MANIFEST.length);
  for(const rule of FOUNDING_MANIFEST){
    assert.ok(rule.tests.length && rule.tests.every(file=>existsSync(file)),rule.id);
    assert.ok(MEL_REAL_CAPABILITIES.includes(rule.promise),rule.id);
  }
  assert.deepEqual(new Set(Object.keys(REQUIRED_OUTCOMES)),new Set(probes.flatMap(([,ids])=>ids.split(' '))));
});
test('a distinct bound diagnostic supplements rather than replaces the original observation',()=>{
  const receipt={proof_scope:'SOFTWARE_RUNTIME_RECERTIFICATION',job_id:'job',deployed_sha:'a'.repeat(40),ok:1,last_ok:2,id:'learning.reuse.verify'};
  const e={capabilities:new Map(),computer:new Map(),supplementary:new Map([['GEN2-20',receipt]])};
  assert.equal(classifyRoadmapItem('GEN2-20',e).truth,'PARTIAL_LIVE');
  e.capabilities.set('lesson.list',{ok:1,last_ok:1});
  assert.equal(classifyRoadmapItem('GEN2-20',e).truth,'VERIFIED_LIVE');
  receipt.deployed_sha='';
  assert.equal(classifyRoadmapItem('GEN2-20',e).truth,'PARTIAL_LIVE');
});
import { getRoadmapPayload } from '../src/roadmap/master-roadmap.js';
import { onRequestGet } from '../src/pages/full-interface-v2.js';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
test('the real panel exposes missing outcomes, separate active scope, external gates and no stale counters',async()=>{
  const db=sqliteD1();
  try{
    await db.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,action TEXT,details_json TEXT,created_at INTEGER)').run();
    await db.prepare('INSERT INTO audit_logs(action,details_json,created_at) VALUES(?,?,?)')
      .bind('capability_bus',JSON.stringify({capability:'lesson.list',status:'SUCCEEDED'}),Date.now()-1).run();
    const data=getRoadmapPayload();
    data.truth=await computeRoadmapTruth(db,data.phases);
    const m=data.truth.manifest;
    assert.equal(m.active+3,data.summary.total);
    assert.deepEqual(m.unmapped,[]);
    assert.ok(m.pendingExternal.includes('MEL-FOUNDER-06'));
    assert.equal(m.verified,0);
    const html=await (await onRequestGet()).text();
    const dom=new JSDOM(html);
    const document=dom.window.document;
    const qs=s=>document.querySelector(s);
    const context={document,qs};
    runInNewContext(html.slice(html.indexOf('function renderFoundingManifest('),html.indexOf('async function loadRoadmap(force=false)')),context);
    context.renderFoundingManifest(data);
    assert.equal(qs('#rmPrinciples').querySelectorAll('details').length,FOUNDING_MANIFEST.length);
    assert.match(qs('#rmPrinciples').textContent,/héritiers/);
    const tag=runInNewContext(html.slice(html.indexOf('function truthTag('),html.indexOf('function renderRoadmap()'))+';truthTag(t,"DONE_VERIFIED")',{esc:String,t:data.truth.items['GEN2-20']});
    assert.ok(tag.includes(REQUIRED_OUTCOMES['GEN2-20']));
    context.renderFoundingManifest(null);
    assert.equal(qs('#rmPrinciples').querySelectorAll('details').length,0);
    dom.window.close();
  }finally{db.close()}
});
import { manifestCoverage } from '../src/roadmap/founding-manifest.js';
test('the manifest does not infer a delivery from open software probes, a dependency cycle or missing external acceptance',()=>{
  const items=['a','b','c','d','e','f'].map(id=>({id,status:'DONE_VERIFIED'}));
  items[0].status='IN_PROGRESS';
  items[1].depends_on=['a'];
  items[2].external_acceptance={status:'BLOCKED_HUMAN'};
  items[3].depends_on=['e'];
  items[4].depends_on=['d'];
  const truth={available:true,total:items.length,items:Object.fromEntries(items.map(({id})=>[id,{truth:'VERIFIED_LIVE'}]))};
  const read=()=>manifestCoverage([{id:'P16',items}],truth);
  assert.deepEqual(read().incomplete,['a','b','c','d','e']);
  assert.equal(read().verified,1);
  items[0].status='DONE_VERIFIED';
  assert.equal(read().verified,3);
  delete truth.items.f;
  assert.equal(read().verified,null);
});
test('opening and refreshing the roadmap query existing receipts without generating evidence',async()=>{
  const html=await (await onRequestGet()).text();
  const calls=[];
  const context={jfetch:async url=>{calls.push(url);return {ok:true}},roadmapCache:null,roadmapCacheAt:0,PANEL_TTL_MS:30000};
  runInNewContext(html.slice(html.indexOf('async function loadRoadmapData('),html.indexOf('function finiteMetric(')),context);
  await context.loadRoadmapData();
  await context.loadRoadmapData();
  await context.loadRoadmapData(true);
  assert.deepEqual(calls,['/api/gen2/roadmap?snapshot=1','/api/gen2/roadmap?snapshot=1']);
});
