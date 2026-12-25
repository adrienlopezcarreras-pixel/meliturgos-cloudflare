import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCapabilityBus } from '../src/capabilities/default-bus.js';
import { ROADMAP_RECERTIFICATION_PROFILES, executeRuntimeRecertification, withRuntimeRecertification } from '../src/roadmap/runtime-recertification.js';
import { proofRecipeContract, proofRecipeRoadmapItem } from '../src/roadmap/proof-recipe-contracts.js';
import { flattenRoadmap } from '../src/roadmap/master-roadmap.js';

const CAPABILITY='models.council-contract.verify';

test('removed GEN2-05 diagnostic is not registered, invoked, or reintroduced as a proof',async()=>{
  let externalCalls=0;
  const bus=createDefaultCapabilityBus({env:{AI:{async run(){externalCalls++;throw Error('EXTERNAL_AI_MUST_NOT_BE_CALLED');}}}});
  assert.equal(ROADMAP_RECERTIFICATION_PROFILES['GEN2-05'],undefined);
  assert.equal(bus.list().filter(row=>row.id===CAPABILITY).length,0);
  assert.throws(()=>bus.describe(CAPABILITY),{code:'CAPABILITY_NOT_FOUND'});
  for(const requestId of ['gen2-05-repeat-one','gen2-05-repeat-two']){
    await assert.rejects(async()=>bus.execute(CAPABILITY,{}, {owner:'mel-autonomy',permissions:[],requestId}));
  }
  assert.equal(externalCalls,0);
});

test('removed GEN2-05 cannot be restored by a historical contract or missing truth',()=>{
  const item=flattenRoadmap().find(row=>row.id==='GEN2-05');
  assert.ok(item,'historical declaration still exists');
  const forged={...item,code_paths:['src/capabilities/default-bus.js'],test_paths:['tests/roadmap-recertification-gen2-05.test.mjs']};
  assert.equal(proofRecipeContract('ROADMAP-PROOF-GEN2-05',forged),null);
  assert.equal(proofRecipeRoadmapItem(forged),null);
  for(const truth of [{available:false},{available:true,items:{'GEN2-05':{truth:'UNPROVEN'}}},{available:true,items:{'GEN2-05':{truth:'VERIFIED_LIVE'}}}]){
    assert.deepEqual(withRuntimeRecertification([item],truth),[]);
  }
});

test('GEN2-05 runtime cannot certify even from old planning jobs',async()=>{
  const job={id:'gen2-05-test',requested_by:'mel-autonomy',status:'WAITING_DEPENDENCY',optional_context:{roadmap_id:'GEN2-05',work_mode:'VERIFY_RUNTIME'}};
  await assert.rejects(
    () => executeRuntimeRecertification({}, {},job),
    error => error?.code==='ROADMAP_RECERTIFICATION_RECIPE_REQUIRED'
  );
});
