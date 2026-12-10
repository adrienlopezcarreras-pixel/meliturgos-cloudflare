import test from 'node:test';
import assert from 'node:assert/strict';
import {proveProductionAnchor} from '../scripts/companion-historical-production-proof.mjs';
const pins={sha:'a'.repeat(40),objectId:'b'.repeat(64),epoch:'c'.repeat(32),ownerPassword:'test'};
const proof={ok:true,schema:'via.companion.historical-active-proof.v1',object_id:pins.objectId,epoch:pins.epoch,
 anchor_verified:true,runtime_binding_required:true,read_only:true,server_replay_fence_installed:false,
 native_quiescence_proven:false,native_replay_fence_installed:false,persistent_effects_reviewed:false,reconciliation_authorized:false};
const version={ok:true,status:'EXACT_DEPLOYMENT_EXPECTATION',deployed_sha:pins.sha};
function fixture(bodies,cache='no-store'){
 const calls=[];
 return {calls,fetchImpl:async(url,init)=>{
   calls.push({url,init});
   assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
   assert.equal(init.cache,'no-store');assert.equal(init.headers.authorization,'Bearer test');
   assert.ok(url.startsWith('https://meliturgos.adrien-lopezcarreras.workers.dev/'));
   const body=bodies.shift();if(body instanceof Error)throw body;
   return new Response(JSON.stringify(body),{status:body===null?503:200,headers:{'cache-control':cache}});
 }};
}
test('exact read-only production acceptance, pinned URL, before and after deployment',async()=>{
 const f=fixture([version,proof,version]);
 assert.deepEqual(await proveProductionAnchor({...pins,fetchImpl:f.fetchImpl}),{...proof,deployed_sha:pins.sha});
 assert.equal(f.calls.length,3);
 assert.ok(f.calls[1].url.endsWith('expected_object_id='+pins.objectId+'&expected_epoch='+pins.epoch));
});
test('reject malformed or missing pins and credentials without requests',async()=>{
 for(const bad of [{sha:''},{sha:'A'.repeat(40)},{objectId:'x'},{epoch:undefined},{ownerPassword:''},{ownerPassword:'x\ny'}]){
  const f=fixture([]);assert.equal((await proveProductionAnchor({...pins,...bad,fetchImpl:f.fetchImpl})).ok,false);
  assert.equal(f.calls.length,0);
 }
});
test('reject every changed proof flag, unexpected property, and mismatched identity',async()=>{
 for(const change of [{object_id:'d'.repeat(64)},{epoch:'d'.repeat(32)},{anchor_verified:false},{read_only:false},
  {runtime_binding_required:false},{reconciliation_authorized:true},{native_quiescence_proven:true},
  {server_replay_fence_installed:true},{native_replay_fence_installed:true},{persistent_effects_reviewed:true},{extra:1}]){
  const f=fixture([version,{...proof,...change},version]);
  assert.equal((await proveProductionAnchor({...pins,fetchImpl:f.fetchImpl})).code,'PRODUCTION_ANCHOR_PROOF_INVALID');
  assert.equal(f.calls.length,2);
 }
});
test('reject deployment drift, cacheable responses and unavailable proof',async()=>{
 const wrong={...version,deployed_sha:'d'.repeat(40)};
 for(const [bodies,cache,code] of [[[wrong],'no-store','PRODUCTION_ANCHOR_SHA_MISMATCH'],
  [[version,proof,wrong],'no-store','PRODUCTION_ANCHOR_SHA_CHANGED'],
  [[version,proof,version],'public','PRODUCTION_ANCHOR_UNAVAILABLE'],
  [[version,null],'no-store','PRODUCTION_ANCHOR_UNAVAILABLE'],
  [[version,new Error('network')],'no-store','PRODUCTION_ANCHOR_UNAVAILABLE']]){
   const f=fixture(bodies,cache);assert.equal((await proveProductionAnchor({...pins,fetchImpl:f.fetchImpl})).code,code);
 }
});
