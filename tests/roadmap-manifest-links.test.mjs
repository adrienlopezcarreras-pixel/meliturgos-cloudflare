import test from 'node:test';
import assert from 'node:assert/strict';
import { FOUNDING_MANIFEST, MANIFEST_MISSIONS, manifestCoverage } from '../src/roadmap/founding-manifest.js';
import { getRoadmapPayload, flattenRoadmap } from '../src/roadmap/master-roadmap.js';
import { isRemovedCouncilRoadmapId } from '../src/roadmap/removed-council.js';
import { classifyRoadmapItem } from '../src/roadmap/roadmap-truth.js';
import { proofRecipeContract } from '../src/roadmap/proof-recipe-contracts.js';
import { assertRoadmapCodeChanges } from '../src/roadmap/roadmap-code-contracts.js';
import { cloudPlan } from '../src/max3/cloud-plan.js';

test('manifest links are explicit, reciprocal and confined to current objectives', () => {
  const { phases } = getRoadmapPayload();
  const coverage = manifestCoverage(phases);
  const rows = flattenRoadmap();
  const active = rows.filter(r=>!isRemovedCouncilRoadmapId(r.id));
  assert.deepEqual(new Set(Object.keys(MANIFEST_MISSIONS)),new Set(FOUNDING_MANIFEST.map(r=>r.id)));
  assert.deepEqual(new Set(Object.keys(coverage.by_mission)),new Set(active.map(r=>r.id)));
  assert.deepEqual(coverage.unmapped,[]);
  assert.deepEqual(coverage.uncovered,['heritage']);
  assert.equal(coverage.verified,null);
  for (const rule of coverage.principles) {
    const links=MANIFEST_MISSIONS[rule.id];
    assert.deepEqual(rule.phases,FOUNDING_MANIFEST.find(r=>r.id===rule.id).phases,rule.id);
    assert.equal(new Set(links).size,links.length,rule.id);
    assert.deepEqual(new Set(rule.mission_ids),new Set(links),rule.id);
    assert.equal(rule.verified,null);
    for(const id of links) assert.ok(coverage.by_mission[id].includes(rule.id),id);
  }
  for(const row of rows.filter(r=>isRemovedCouncilRoadmapId(r.id))) {
    assert.match(row.title,/^\[Archive\]/);
    assert.equal(proofRecipeContract('ROADMAP-PROOF-'+row.id),null);
    assert.ok(!cloudPlan().some(t=>t.id===row.id));
    assert.ok(!active.some(r=>r.depends_on?.includes(row.id)));
  }
});

test('same-phase neighbours neither grant coverage nor inherit an unrelated proof',()=>{
  const items = ['MEL-FOUNDER-02','MEL-FOUNDER-03','UNKNOWN'].map(id=>({id,status:'DONE_VERIFIED'}));
  const truth = {available:true,total:3,items:Object.fromEntries(items.map(({id})=>[id,{truth:'VERIFIED_LIVE'}]))};
  items[1].depends_on=['MEL-FOUNDER-02'];
  items[0].status='IN_PROGRESS';
  const coverage=manifestCoverage([{id:'P16',items}],truth);
  assert.deepEqual(coverage.unmapped,['UNKNOWN']);
  assert.deepEqual(coverage.by_mission['MEL-FOUNDER-02'],['autonomy']);
  assert.deepEqual(coverage.by_mission['MEL-FOUNDER-03'],['evolution']);
  assert.ok(coverage.principles.every(p=>p.verified===0));
  assert.deepEqual(coverage.incomplete,['MEL-FOUNDER-02','MEL-FOUNDER-03']);
});

test('current assignments do not send MAX3 to rebuild a retired runtime',()=>{
  const plan=cloudPlan();
  for(const task of plan) {
    assert.doesNotMatch([...task.code,...task.tests].join(' '),/autonomy-(?:runtime|supervisor|job-epoch)|max2/i,task.id);
  }
  for(const id of ['MEL-FOUNDER-02','MEL-FOUNDER-03','MEL-MANIFEST-06','MEL-UI-AUDIT-03','MEL-UI-AUDIT-04','MEL-AUDIT-02']){
    const task=plan.find(t=>t.id===id);
    assert.ok(task,id);
    assert.throws(()=>assertRoadmapCodeChanges({requested_by:'mel-autonomy',optional_context:{
      roadmap_id:id,roadmap_contract_revision:'2026-12-26-council-retired-v1'
    }},[]),{code:'ROADMAP_CODE_CONTRACT_STALE'});
  }
  assert.ok(plan.find(t=>t.id==='MEL-FOUNDER-02').code.includes('src/max3/cloud.js'));
  assert.ok(plan.find(t=>t.id==='MEL-MANIFEST-06').code.includes('src/max3/mission-journal.js'));
});

test('a legacy lease or the activity panel never certifies MAX3 recovery',()=>{
  const id='MEL-FOUNDER-02';
  const evidence={capabilities:new Map([['autonomy.runtime-lease.verify',{ok:1,last_ok:1}]]),computer:new Map()};
  const read=()=>classifyRoadmapItem(id,evidence);
  assert.equal(read().truth,'UNPROVEN');
  evidence.capabilities.set('autonomy.activity',{ok:1,last_ok:2});
  assert.equal(read().truth,'PARTIAL_LIVE');
  assert.equal(read().reason,'BUSINESS_PROOF_REQUIRED');
  assert.match(read().required_outcome,/reprise après interruption et la clôture unique/);
  const recipe=proofRecipeContract('ROADMAP-PROOF-'+id);
  assert.ok(recipe.acceptance.join(' ').includes(read().required_outcome));
  assert.doesNotMatch(recipe.acceptance.join(' '),/runtime-lease/);
  evidence.capabilities.set('autonomy.activity',{ok:1,last_ok:2,ko:1,last_ko:3});
  assert.equal(read().truth,'BROKEN');
});
