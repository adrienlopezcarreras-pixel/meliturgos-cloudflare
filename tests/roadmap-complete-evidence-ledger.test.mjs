import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenRoadmap } from '../src/roadmap/master-roadmap.js';
import { ROADMAP_PROOF_SOURCES } from '../src/roadmap/roadmap-truth.js';
import { createCompleteEvidenceLedger } from '../scripts/roadmap-complete-evidence-ledger.mjs';
test('every roadmap entry receives a separate evidence row',()=>{
  const items=flattenRoadmap();
  const ledger=createCompleteEvidenceLedger();
  assert.equal(ledger.summary.total,items.length);
  assert.equal(ledger.items.length,items.length);
  assert.equal(new Set(ledger.items.map(x=>x.id)).size,items.length);
  assert.equal(ledger.summary.mapped_not_certified+ledger.summary.without_source,items.length);
});
test('mapping never becomes fake production certification',()=>{
  const ledger=createCompleteEvidenceLedger();
  assert.equal(ledger.summary.verified_live,0);
  assert.equal(ledger.summary.production_not_evaluated,ledger.summary.total);
  assert.ok(ledger.items.every(x=>x.verified_live===false && x.production_receipt===null));
  for(const row of ledger.items){
    if(Object.hasOwn(ROADMAP_PROOF_SOURCES,row.id)){const source=ROADMAP_PROOF_SOURCES[row.id];const hasRuntime=Boolean((source.capabilities?.length||0)+(source.computerActions?.length||0));assert.equal(row.source_mapping,hasRuntime?'MAPPED_NOT_CERTIFIED':'NO_SOURCE');}
  }
});
test('orphan proof sources are highlighted explicitly',()=>{
  const ledger=createCompleteEvidenceLedger([{id:'sample',title:'Sample',status:'DONE_VERIFIED',priority:'P1'}],{orphan:{capabilities:['test']}});
  assert.deepEqual(ledger.orphan_mappings,['orphan']);
  assert.equal(ledger.summary.without_source,1);
  assert.equal(ledger.summary.orphan_mapping_count,1);
});

test('full roadmap includes 133 historic rows and 37 open software contracts',()=>{
  const ledger=createCompleteEvidenceLedger();
  assert.equal(ledger.summary.total,170,'All 170 roadmap objectives must be individually present');
  const historical=ledger.items.filter(x=>x.declared_status==='DONE_VERIFIED');
  const open=ledger.items.filter(x=>x.declared_status!=='DONE_VERIFIED');
  assert.equal(historical.length,133);
  assert.equal(open.length,37);
  assert.equal(ledger.summary.production_not_evaluated,170);
  assert.equal(ledger.summary.verified_live,0);
});

test('computerActions evidence is indexed but never certified without production execution',()=>{
 const ledger=createCompleteEvidenceLedger([{id:'computer-test',title:'Computer action',status:'DONE_VERIFIED',priority:'P1'}],{'computer-test':{computerActions:['screen.capture']}});
 assert.equal(ledger.items[0].source_mapping,'MAPPED_NOT_CERTIFIED');
 assert.deepEqual(ledger.items[0].required_computer_actions,['screen.capture']);
 assert.equal(ledger.items[0].verified_live,false);
 assert.equal(ledger.summary.verified_live,0);
});

test('runtime evidence is joined by exact ID and only VERIFIED_LIVE gets receipts',()=>{
 const items=[{id:'verified',title:'Verified',status:'DONE_VERIFIED',priority:'P1'},{id:'failed',title:'Failed',status:'DONE_VERIFIED',priority:'P1'}];
 const source={verified:{capabilities:['code.read']},failed:{capabilities:['bad.action']}};
 const runtime={available:true,total:2,items:{verified:{truth:'VERIFIED_LIVE',last_proof_at:'2026-11-01T20:00:00.000Z',proofs:[{kind:'capability',id:'code.read',ok:1}]},failed:{truth:'BROKEN',proofs:[{kind:'capability',id:'bad.action',ko:1}]}}};
 const ledger=createCompleteEvidenceLedger(items,source,runtime);
 assert.equal(ledger.summary.verified_live,1);
 assert.equal(ledger.summary.production_not_evaluated,0);
 assert.equal(ledger.items[0].verified_live,true);
 assert.equal(ledger.items[0].production_receipt.proofs[0].id,'code.read');
 assert.equal(ledger.items[1].verified_live,false);
 assert.equal(ledger.items[1].production_receipt,null);
 assert.equal(ledger.items[1].production_verification,'BROKEN');
});
test('runtime proof cannot silently omit any inventory item',()=>{
 const items=[{id:'x',title:'X',status:'DONE_VERIFIED',priority:'P1'}];
 assert.throws(()=>createCompleteEvidenceLedger(items,{}, {available:true,total:1,items:{}}),/ROADMAP_RUNTIME_ITEM_MISSING/);
 assert.throws(()=>createCompleteEvidenceLedger(items,{}, {available:true,total:2,items:{x:{truth:'VERIFIED_LIVE'}}}),/ROADMAP_RUNTIME_TOTAL_MISMATCH/);
 const unavailable=createCompleteEvidenceLedger(items,{}, {available:false});
 assert.equal(unavailable.summary.verified_live,0);
 assert.equal(unavailable.items[0].production_verification,'NOT_EVALUATED');
});

test('VERIFIED_LIVE cannot be forged with missing, failed or mismatched receipts',()=>{
 const items=[{id:'x',title:'X',status:'DONE_VERIFIED',priority:'P1'}];
 const sources={x:{capabilities:['code.read']}};
 const wrap=proofs=>({available:true,total:1,items:{x:{truth:'VERIFIED_LIVE',last_proof_at:'2026-11-02T09:00:00.000Z',proofs}}});
 for(const proofs of [[],[{kind:'capability',id:'code.read',ok:0}],
   [{kind:'capability',id:'wrong.capability',ok:1}],
   [{kind:'capability',id:'code.read',ok:1},{kind:'capability',id:'code.read',ok:1}]])
   assert.throws(()=>createCompleteEvidenceLedger(items,sources,wrap(proofs)),/ROADMAP_/);
 assert.equal(createCompleteEvidenceLedger(items,sources,wrap([{kind:'capability',id:'code.read',ok:1}])).summary.verified_live,1);
});

test('MAX receipt requires exact CI run, full SHA and job identifier',()=>{
 const items=[{id:'x',title:'X',status:'DONE_VERIFIED',priority:'P1'}];
 const wrap=proof=>({available:true,total:1,items:{x:{truth:'VERIFIED_LIVE',last_proof_at:'2026-11-02T09:00:00.000Z',proofs:[proof]}}});
 assert.throws(()=>createCompleteEvidenceLedger(items,{},wrap({kind:'max-delivery',id:'full-candidate-ci#42',ok:1,candidate_sha:'abc',job_id:'job'})),/ROADMAP_DELIVERY_RECEIPT_INVALID/);
 assert.equal(createCompleteEvidenceLedger(items,{},wrap({kind:'max-delivery',id:'full-candidate-ci#42',ok:1,candidate_sha:'f'.repeat(40),job_id:'job'})).summary.verified_live,1);
 const mapped=[{id:'x',title:'X',status:'DONE_VERIFIED',priority:'P1'}];
 assert.throws(()=>createCompleteEvidenceLedger(mapped,{x:{capabilities:['code.read']}},wrap({kind:'max-delivery',id:'full-candidate-ci#42',ok:1,candidate_sha:'f'.repeat(40),job_id:'job'})),/ROADMAP_RECEIPT_SOURCE_MISMATCH/);
});

test('GEN2-22 lists and checks both original capabilities alongside its diagnostic',()=>{
  const items=flattenRoadmap().filter(row=>row.id==='GEN2-22');
  const capabilities=['media.local-voice-roundtrip.verify','media.audio.transcribe','media.audio.synthesize'];
  const build=proofs=>createCompleteEvidenceLedger(items,ROADMAP_PROOF_SOURCES,{
    available:true,total:1,items:{'GEN2-22':{truth:'VERIFIED_LIVE',last_proof_at:new Date().toISOString(),proofs}},
  });
  const proofs=capabilities.map(id=>({kind:'capability',id,ok:1}));
  assert.throws(()=>build(proofs.slice(0,1)),/ROADMAP_RECEIPT_SOURCE_MISMATCH/);
  for(const proof of proofs){
    assert.throws(()=>build(proofs.filter(p=>p!==proof)),/ROADMAP_RECEIPT_SOURCE_MISMATCH/);
  }
  assert.throws(()=>build([proofs[0],proofs[1],proofs[1]]),/ROADMAP_RECEIPT_SOURCE_MISMATCH/);
  const result=build([...proofs].reverse());
  assert.deepEqual(result.items[0].required_runtime_capabilities,capabilities);
  assert.equal(result.summary.verified_live,1);
});

test('declared totals, observed successes and unmet dependencies remain independent',()=>{
 const rows=[{id:'one',status:'DONE_VERIFIED'},{id:'two',status:'PLANNED',depends_on:['one']}];
 const sources={two:{capabilities:['code.read']}};
 const missing=createCompleteEvidenceLedger(rows,sources);
 assert.equal(missing.summary.declared_and_verified,null);
 assert.equal(missing.summary.with_unverified_dependencies,null);
 const live={available:true,total:2,items:{one:{truth:'UNPROVEN'},two:{truth:'VERIFIED_LIVE',
   last_proof_at:'2026-11-02T09:00:00Z',proofs:[{kind:'capability',id:'code.read',ok:1}]}}};
 const ledger=createCompleteEvidenceLedger(rows,sources,live);
 assert.equal(ledger.summary.declared_complete,1);
 assert.equal(ledger.summary.verified_live,1);
 assert.equal(ledger.summary.declared_and_verified,0);
 assert.equal(ledger.summary.with_unverified_dependencies,1);
 assert.deepEqual(ledger.items[1].dependencies,[{id:'one',truth:'UNPROVEN'}]);
 live.items.extra={truth:'DECLARED'};
 assert.throws(()=>createCompleteEvidenceLedger(rows,sources,live),/EXTRA_ITEM/);
 delete live.items.extra;
 live.items.one.truth='DONE_VERIFIED';
 assert.throws(()=>createCompleteEvidenceLedger(rows,sources,live),/UNKNOWN_STATUS/);
});

test('a later or simultaneous failure and a missing external receipt invalidate an asserted success',()=>{
 const rows=[{id:'test'}],sources={test:{capabilities:['tool']}};
 const proof={kind:'capability',id:'tool',ok:1,ko:1,last_ok:100,last_ko:100};
 const live={available:true,total:1,items:{test:{truth:'VERIFIED_LIVE',
   last_proof_at:new Date(100).toISOString(),proofs:[proof]}}};
 const read=()=>createCompleteEvidenceLedger(rows,sources,live);
 assert.throws(read,/WITHOUT_VALID_RECEIPT/);
 proof.last_ko=101;
 assert.throws(read,/WITHOUT_VALID_RECEIPT/);
 proof.last_ko=99;
 assert.equal(read().summary.verified_live,1);
 sources.test.external_receipt_required='external';
 assert.throws(read,/EXTERNAL_RECEIPT_REQUIRED/);
 live.items.test.truth='PARTIAL_LIVE';
 assert.equal(read().items[0].required_external_receipt,'external');
});
