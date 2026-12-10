import test from 'node:test';
import assert from 'node:assert/strict';
import {readHistoricalOwnerReview} from '../scripts/companion-historical-owner-review.mjs';
const computerId='fixture',commandId='00000000-0000-0000-0000-000000000001';
const args={computerId,commandId,ownerPassword:'synthetic-secret'};
const valid={ok:true,schema:'via.companion.historical-plan-review.v1',read_only:true,computer_id:computerId,command_id:commandId,status:'FAILED',created_at:10,claimed_at:20,finished_at:30,plan_sha256:'a'.repeat(64),classification:'EXACT_LEGACY_OLLAMA_LOOPBACK_TEMPLATE',native_quiescence_proven:false,persistent_effects_reviewed:false,reconciliation_authorized:false,replay_fence_installed:false};
const reply=(body=valid,headers={'cache-control':'no-store'})=>Response.json(body,{headers});
const read=patch=>readHistoricalOwnerReview({...args,fetchImpl:async()=>reply({...valid,...patch})});
test('exact primary owner GET and bounded result never exposes raw output',async()=>{
  const result=await readHistoricalOwnerReview({...args,fetchImpl:async(url,init)=>{
    assert.equal(url.origin,'https://meliturgos.adrien-lopezcarreras.workers.dev');
    assert.equal(url.pathname,'/api/computer/v1/status');
    assert.equal(url.searchParams.get('historical_plan_review'),'1');
    assert.equal(url.searchParams.get('computer_id'),computerId);
    assert.equal(url.searchParams.get('command_id'),commandId);
    assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.headers.authorization,'Bearer synthetic-secret');
    return reply({...valid,plan_json:'private fixture',stdout:'private fixture',password:args.ownerPassword});
  }});
  assert.deepEqual(result,valid);assert.doesNotMatch(JSON.stringify(result),/synthetic-secret|private fixture/);
});
test('invalid IDs and missing credentials do not contact server',async()=>{
  for(const patch of [{commandId:'wrong'},{computerId:'a/b'},{ownerPassword:''},{ownerPassword:'a\nb'}]){
    let called=false;const result=await readHistoricalOwnerReview({...args,...patch,fetchImpl:async()=>{called=true;return reply()}});
    assert.equal(result.ok,false);assert.equal(called,false);
  }
});
test('mismatched identity, chronology, digest, or authority fails closed',async()=>{
  for(const patch of [{computer_id:'other'},{command_id:'wrong'},{claimed_at:40},{plan_sha256:'bad'},{status:'PENDING'},{read_only:false},{reconciliation_authorized:true},{replay_fence_installed:true},{native_quiescence_proven:true},{persistent_effects_reviewed:true}])
    assert.deepEqual(await read(patch),{ok:false,code:'HISTORICAL_OWNER_REVIEW_PROOF_INVALID'});
});
test('unknown plan classification never becomes a recognized review',async()=>assert.deepEqual(await read({classification:'UNRECOGNIZED_HISTORICAL_PLAN'}),{ok:false,code:'HISTORICAL_OWNER_REVIEW_PLAN_UNRECOGNIZED'}));
test('uncached proof required; transport and HTTP errors never expose raw bodies',async()=>{
  const cached=await readHistoricalOwnerReview({...args,fetchImpl:async()=>reply(valid,{'cache-control':'public'})});
  assert.equal(cached.code,'HISTORICAL_OWNER_REVIEW_CACHE_UNSAFE');
  const denied=await readHistoricalOwnerReview({...args,fetchImpl:async()=>new Response('private fixture',{status:403})});
  assert.deepEqual(denied,{ok:false,code:'HISTORICAL_OWNER_REVIEW_HTTP_403'});
  const offline=await readHistoricalOwnerReview({...args,fetchImpl:async()=>{throw Error('private fixture')}});
  assert.deepEqual(offline,{ok:false,code:'HISTORICAL_OWNER_REVIEW_UNAVAILABLE'});
});
