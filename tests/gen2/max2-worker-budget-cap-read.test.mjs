import test from 'node:test';
import assert from 'node:assert/strict';
import {effectiveBackgroundCapFromWorkerVersion,readEffectiveBackgroundCapFromWorkerVersion} from '../../scripts/read-max2-worker-budget-cap.mjs';

const versionId='11111111-2222-3333-4444-555555555555',accountId='a'.repeat(32);
const version=bindings=>({success:true,result:{id:versionId,resources:{bindings}}});

test('reads only the effective plain-text cap from the exact deployed Worker version',()=>{
 const result=effectiveBackgroundCapFromWorkerVersion(version([
  {name:'AI',type:'ai'},
  {name:'PRIVATE_TOKEN',type:'secret_text',text:'MUST_NOT_LEAK'},
  {name:'MEL_AI_DAILY_NEURON_CAP',type:'plain_text',text:'12000'}
 ]),{versionId});
 assert.deepEqual(result,{state:'OBSERVED',runtime_cap_verified:true,cap_context:'BACKGROUND',
  cap_source:'WORKER_VERSION_PLAIN_TEXT',worker_version_id:versionId,effective_daily_cap:12000,
  effective_cap:7200,background_share:0.6});
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE_TOKEN|MUST_NOT_LEAK/);
});
test('uses the code default only when the exact immutable version has no override',()=>{
 const result=effectiveBackgroundCapFromWorkerVersion(version([{name:'AI',type:'ai'}]),{versionId,defaultDailyCap:9000});
 assert.equal(result.cap_source,'WORKER_VERSION_DEFAULT');
 assert.equal(result.effective_daily_cap,9000);
 assert.equal(result.effective_cap,5400);
});
test('refuses secret, ambiguous, malformed and non-positive cap bindings',()=>{
 for(const bindings of [
  [{name:'MEL_AI_DAILY_NEURON_CAP',type:'secret_text',text:'12000'}],
  [{name:'MEL_AI_DAILY_NEURON_CAP',type:'plain_text',text:'12000'},{name:'MEL_AI_DAILY_NEURON_CAP',type:'plain_text',text:'10000'}],
  [{name:'MEL_AI_DAILY_NEURON_CAP',type:'plain_text',text:'NaN'}],
  [{name:'MEL_AI_DAILY_NEURON_CAP',type:'plain_text',text:'0'}],
  [{name:'MEL_AI_DAILY_NEURON_CAP',type:'json',json:12000}]
 ]){
  assert.throws(()=>effectiveBackgroundCapFromWorkerVersion(version(bindings),{versionId}));
 }
});
test('refuses wrong version, missing bindings and malformed API response',()=>{
 assert.throws(()=>effectiveBackgroundCapFromWorkerVersion(version([]),{versionId:'22222222-2222-3333-4444-555555555555'}),/VERSION_ID_MISMATCH/);
 assert.throws(()=>effectiveBackgroundCapFromWorkerVersion({success:true,result:{id:versionId}},{versionId}),/BINDINGS_UNAVAILABLE/);
 assert.throws(()=>effectiveBackgroundCapFromWorkerVersion({success:false,result:{}},{versionId}),/READ_UNPROVEN/);
});
test('fetches only the requested version endpoint by GET and returns only sanitized cap metadata',async()=>{
 const calls=[];
 const result=await readEffectiveBackgroundCapFromWorkerVersion({accountId,apiToken:'private-token',versionId,
  fetchImpl:async(url,options)=>{
   calls.push({url:String(url),method:options.method,authorization:options.headers.authorization});
   return Response.json(version([{name:'MEL_AI_DAILY_NEURON_CAP',type:'plain_text',text:'15000'},{name:'SECRET',type:'secret_text',text:'hidden'}]));
  }});
 assert.deepEqual(calls,[{url:`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/meliturgos/versions/${versionId}`,
  method:'GET',authorization:'Bearer private-token'}]);
 assert.equal(result.effective_cap,9000);
 assert.doesNotMatch(JSON.stringify(result),/private-token|hidden/);
});
test('refuses unavailable read access without a credential fallback',async()=>{
 await assert.rejects(readEffectiveBackgroundCapFromWorkerVersion({accountId,apiToken:'',versionId,fetchImpl:()=>assert.fail()}),
  {code:'MAX2_WORKER_BUDGET_CREDENTIAL_OR_VERSION_INVALID'});
 await assert.rejects(readEffectiveBackgroundCapFromWorkerVersion({accountId,apiToken:'private-token',versionId,
  fetchImpl:async()=>new Response('denied',{status:403})}),{code:'MAX2_WORKER_VERSION_READ_ACCESS_DENIED'});
});
