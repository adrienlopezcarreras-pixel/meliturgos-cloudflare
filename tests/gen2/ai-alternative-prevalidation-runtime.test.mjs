import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { runConfiguredAiCandidateValidationRuntime } from '../../src/portability/configured-ai-candidate-validation-runtime.js';
import { SovereigntyCandidateStore } from '../../src/portability/sovereignty-candidate-store.js';
import { D1AlternativeRegistryStore } from '../../src/portability/d1-alternative-registry-store.js';

test('MEL scheduled maintenance includes alternate AI prevalidation runtime',async()=>{
  const source=await readFile(new URL('../../src/index.js',import.meta.url),'utf8');
  assert.match(source,/runConfiguredAiCandidateValidationRuntime/);
  const scheduled=source.slice(source.indexOf('async scheduled'));
  assert.match(scheduled,/runConfiguredAiCandidateValidationRuntime\(env\)/);
});

test('alternate AI runtime persists proofs instead of relying on process memory',async()=>{
  const source=await readFile(new URL('../../src/portability/configured-ai-candidate-validation-runtime.js',import.meta.url),'utf8');
  assert.match(source,/D1AlternativeRegistryStore/);
  assert.match(source,/SovereigntyCandidateStore/);
  assert.match(source,/validateSovereigntyCandidates/);
  assert.match(source,/mel_sovereignty_runtime_state/);
});

test('alternate AI runtime never runs when no provider is configured',async()=>{
  const source=await readFile(new URL('../../src/portability/ai-alternative-prevalidation-runtime.js',import.meta.url),'utf8');
  assert.match(source,/NO_ALTERNATE_AI_CONFIG/);
});

function localDb(t){
  const DB=sqliteD1();
  t.after(()=>DB.close());
  return DB;
}

const descriptor=(id,changes={})=>({
  id,provider:'example',model:'test',endpoint:'https://example.invalid/'+id,
  estimated_cost:0,cost_provenance:{
    verified:true,addedCost:0,source:'test',
    authorization:{approved:true,policy:'MEL_ZERO_EURO_V1',authority:'fixture',adapter_id:id,provider:'example',model:'test'},
  },...changes,
});
const sha='a'.repeat(40);
const ok=()=>Response.json({text:'MEL_AI_ALT_OK'});
const runtime=(DB,rows,options={},env={})=>runConfiguredAiCandidateValidationRuntime({
  DB,MEL_ALT_AI_PROVIDERS_JSON:JSON.stringify(rows),...env,
},{force:true,sourceSha:sha,fetchImpl:ok,...options});

test('scoped AI refresh applies its budget after filtering and touches only the selected provider',async t=>{
  const DB=localDb(t),store=new SovereigntyCandidateStore(DB),calls=[];
  const now=Date.now();
  await store.upsertFromWatch({results:[
    {layer:'storage',candidate_hints:[{id:'one'}]},
    {layer:'ai',candidate_hints:[{id:'obsolete'},{id:'denied'}]},
  ]},{now:now+1000});
  await store.setStatus({layer:'ai',id:'denied',status:'REJECTED'});
  const result=await runtime(DB,[descriptor('one'),descriptor('two'),descriptor('denied')],{
    now,limit:1,fetchImpl:async url=>{calls.push(String(url));return ok();},
  });
  assert.equal(result.prevalidated,1);
  assert.deepEqual(calls,['https://example.invalid/one']);
  const states=Object.fromEntries((await store.list()).map(row=>[row.key,row.status]));
  assert.deepEqual(states,{'storage::one':'UNVERIFIED','ai::obsolete':'UNVERIFIED',
    'ai::denied':'REJECTED','ai::one':'PREVALIDATED','ai::two':'UNVERIFIED'});
  const registry=await new D1AlternativeRegistryStore(DB).load();
  assert.equal(registry.layers.ai.length,1);
  assert.equal(registry.layers.ai[0].proof.source_sha,sha);
});

test('a failed live refresh cannot inherit a valid older proof, including after a SHA change',async t=>{
  const DB=localDb(t),rows=[descriptor('one')],now=Date.now()-2000;
  assert.equal((await runtime(DB,rows,{now})).prevalidated,1);
  let calls=0;
  const fetchImpl=async()=>{calls++;return new Response('private response',{status:503});};
  assert.equal((await runtime(DB,rows,{now:now+1,fetchImpl})).processed,0);
  assert.equal(calls,0);
  const retry=await runtime(DB,rows,{now:now+2,sourceSha:'b'.repeat(40),fetchImpl});
  assert.equal(calls,1);
  assert.equal(retry.status,'AI_SOVEREIGNTY_BLOCKED');
  assert.equal(retry.prevalidated,0);
  assert.equal(retry.results[0].code,'HTTP_CHAT_PROVIDER_ERROR');
  assert.doesNotMatch(JSON.stringify(retry),/private response/);
  const prior=await new D1AlternativeRegistryStore(DB).load();
  assert.equal(prior.layers.ai[0].proof.source_sha,sha);
});

test('expired registry proof can be renewed without manually changing candidate status',async t=>{
  const DB=localDb(t),rows=[descriptor('one')],now=Date.now();
  const first=await runtime(DB,rows,{now:now-31*86400000});
  assert.equal(first.prevalidated,1);
  const retry=await runtime(DB,rows,{now});
  assert.equal(retry.prevalidated,1);
  const registry=await new D1AlternativeRegistryStore(DB).load();
  assert.equal(registry.layers.ai[0].proof.verified_at,new Date(now).toISOString());
});

test('invalid SHA, duplicate identities, missing credentials, unknown cost and local-only mode make no requests',async t=>{
  let calls=0;
  for(const [rows,options,env,expected] of [
    [[descriptor('one')],{sourceSha:'bad'},{},'AI_PROOF_SHA_MISMATCH'],
    [[descriptor('one'),descriptor('one')],{},{},'AI_CANDIDATE_ID_DUPLICATE'],
    [[descriptor('one',{secret_env:'TEST_MISSING'})],{},{},'CREDENTIAL_REQUIRED'],
    [[descriptor('one',{estimated_cost:null})],{},{},'ZERO_COST_PROOF_REQUIRED'],
    [[descriptor('one')],{},{MEL_INFERENCE:'LOCAL_ONLY'},'LOCAL_ONLY_CLOUD_INFERENCE_DENIED'],
  ]){
    const result=await runtime(localDb(t),rows,{...options,fetchImpl:async()=>{calls++;return ok();}},env);
    assert.equal(result.reason||result.results[0].code||result.results[0].reason,expected);
    assert.equal(result.prevalidated||0,0);
  }
  assert.equal(calls,0);
});

test('zero-cost evidence must not transfer between models or accept coerced zero',async t=>{
  const base=descriptor('one').cost_provenance;
  let calls=0;
  for(const cost_provenance of [
    {...base,addedCost:false}, {...base,addedCost:'1e-500'}, {...base,added_cost:1},
    {...base,authorization:{...base.authorization,model:'other'}},
    {...base,authorization:{...base.authorization,adapter_id:'two'}},
    {...base,authorization:{...base.authorization,provider:'other'}},
  ]){
    const row=descriptor('one',{cost_provenance});
    const result=await runtime(localDb(t),[row],{fetchImpl:async()=>{calls++;return ok();}});
    assert.equal(result.blocked,1);
    assert.equal(result.prevalidated,0);
  }
  assert.equal(calls,0);
});
