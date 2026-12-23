import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareMax2ContextPreflight as prepare} from '../../src/evolution/max2-context-preflight.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';

// Synthetic callbacks verify composition only, not physical tokenizer proof.
const now=1700000000000;
const renderedPrompt='Prompt de test';
const request={preflightId:'preflight-1',deviceId:'pc',model:'qwen2.5-coder:7b',
 modelDigest:'a'.repeat(64),templateDigest:'b'.repeat(64),optionsDigest:'c'.repeat(64),
 promptDigest:await planSha256(renderedPrompt),renderedPrompt,
 promptBytes:new TextEncoder().encode(renderedPrompt).length,requestedContextTokens:4096};
const tokens=({renderedPrompt,signal,...identity})=>({...identity,kind:'EXACT_RENDERED_PROMPT',
 truncated:false,promptTokens:3000});
const allocation=identity=>({...identity,status:'OBSERVED',phase:'PREFLIGHT',
 observedAt:now,observedContextTokens:4096});
const input={request,tokenize:async args=>tokens(args),readAllocation:async identity=>allocation(identity),
 verifyAuthority:async()=>true,verifyProvider:async()=>true,verifyAllocation:async()=>true,
 outputTokens:512,overheadTokens:128,transportLimitBytes:32000,now:()=>now};

test('composes exact count then fresh allocation without granting execution',async()=>{
 const order=[];
 const result=await prepare({...input,tokenize:async args=>{order.push('tokenize');return tokens(args);},
  readAllocation:async identity=>{order.push('allocation');return allocation(identity);}});
 assert.deepEqual(order,['tokenize','allocation']);
 assert.equal(result.kind,'FITS');
 assert.equal(result.remainingTokens,456);
 assert.equal(result.admissionAuthorized,false);
});

test('overflow preserves canonical decomposition code',async()=>{
 const result=await prepare({...input,tokenize:async args=>({...tokens(args),promptTokens:3457})});
 assert.equal(result.kind,'DECOMPOSE');
 assert.equal(result.code,'MAX2_ROADMAP_PLAN_CONTEXT');
 assert.equal(result.admissionAuthorized,false);
});

test('unverified tokenization never reads allocation',async()=>{
 let reads=0;
 const result=await prepare({...input,tokenize:async args=>({...tokens(args),truncated:true}),
  readAllocation:async()=>{reads++;}});
 assert.equal(result.kind,'WAIT');
 assert.equal(reads,0);
});

test('allocation must be authenticated, fresh and correlated',async()=>{
 for(const patch of [{verifyAllocation:async()=>false},
  {readAllocation:async identity=>({...allocation(identity),observedAt:now-15001})},
  {readAllocation:async identity=>({...allocation(identity),deviceId:'other'})}]){
  const result=await prepare({...input,...patch});
  assert.equal(result.kind,'WAIT');
  assert.equal(result.admissionAuthorized,false);
 }
});

test('authority revocation after allocation prevents budget approval',async()=>{
 let authorized=true;
 const result=await prepare({...input,verifyAuthority:async()=>authorized,
  readAllocation:async identity=>{authorized=false;return allocation(identity);}});
 assert.equal(result.kind,'WAIT');
 assert.equal(result.code,'MAX2_CONTEXT_PREFLIGHT_AUTHORITY_REVOKED');
});

test('abort during allocation and unavailable providers fail closed',async()=>{
 const controller=new AbortController();
 const result=await prepare({...input,signal:controller.signal,
  readAllocation:async identity=>{controller.abort();return allocation(identity);}});
 assert.equal(result.kind,'WAIT');
 assert.equal((await prepare({...input,readAllocation:null})).kind,'WAIT');
 assert.equal((await prepare({...input,readAllocation:async()=>{throw Error('offline');}})).kind,'WAIT');
});

test('allocation cancellation releases caller even when provider never responds',{timeout:2000},async()=>{
 const controller=new AbortController();
 let entered,providerSignal;
 const started=new Promise(resolve=>{entered=resolve;});
 const pending=prepare({...input,signal:controller.signal,readAllocation:(_identity,{signal})=>{
  providerSignal=signal;entered();return new Promise(()=>{});
 }});
 await started;
 controller.abort();
 const result=await pending;
 assert.equal(providerSignal.aborted,true);
 assert.equal(result.kind,'WAIT');
 assert.equal(result.code,'MAX2_CONTEXT_PREFLIGHT_ALLOCATION_TIMEOUT_OR_ABORT');
});

test('abort releases caller during unresponsive allocation verification',{timeout:2000},async()=>{
 const controller=new AbortController();let entered;
 const started=new Promise(resolve=>{entered=resolve;});
 const pending=prepare({...input,signal:controller.signal,verifyAllocation:()=>{entered();return new Promise(()=>{});}});
 await started;controller.abort();
 assert.equal((await pending).kind,'WAIT');
});
