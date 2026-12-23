import test from 'node:test';
import assert from 'node:assert/strict';
import {createMax2ContextDispatchAdapter as create} from '../../src/evolution/max2-context-dispatch-adapter.js';
import {createMax2LocalOperation} from '../../src/evolution/max2-local-step.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
const now=1700000000000;
const inputs={messages:[{role:'user',content:'test'}],max_tokens:64};
const operation=await createMax2LocalOperation({jobId:'job-1',nodeId:'plan-1',candidateSha:'b'.repeat(40),
 ownerControlVersion:1,phase:'PLAN',policy:'LOCAL_ONLY',jobRevision:now,workerSha:'a'.repeat(40),
 teacherRequestId:'teacher-1',deviceId:'pc-1',model:'qwen2.5-coder:7b',modelDigest:'c'.repeat(64),inputs});
const renderedPrompt='fixture rendered prompt';
const rendered={preflightId:operation.operationId,requestDigest:operation.requestDigest,
 deviceId:operation.deviceId,model:operation.model,modelDigest:operation.modelDigest,profile:'light',
 renderedPrompt,promptDigest:await planSha256(renderedPrompt),promptBytes:new TextEncoder().encode(renderedPrompt).length,
 templateDigest:'d'.repeat(64),optionsDigest:'e'.repeat(64),requestedContextTokens:1024};
const args={operation,inputs,profile:'light'};
const options={renderExactRequest:async()=>rendered,verifyRenderedRequest:async()=>true,
 tokenize:async ({renderedPrompt,signal,...identity})=>({...identity,kind:'EXACT_RENDERED_PROMPT',truncated:false,promptTokens:100}),
 readAllocation:async identity=>({...identity,status:'OBSERVED',phase:'PREFLIGHT',observedAt:now,observedContextTokens:1024}),
 verifyAuthority:async()=>true,verifyProvider:async()=>true,verifyAllocation:async()=>true,
 overheadTokens:32,transportLimitBytes:32000,now:()=>now};
test('candidate budget binds exact operation without granting admission',async()=>{
 const result=await create(options)(args);
 assert.equal(result.kind,'FITS');
 assert.equal(result.remainingTokens,828);
 assert.equal(result.operationId,operation.operationId);
 assert.equal(result.requestDigest,operation.requestDigest);
 assert.equal(result.profile,'light');
 assert.equal(result.admissionAuthorized,false);
});
test('mismatched render identity or altered operation inputs never tokenize',async()=>{
 let calls=0;
 for(const patch of [{requestDigest:'f'.repeat(64)},{deviceId:'other'},{profile:'performance'},{preflightId:'other'}]){
  const result=await create({...options,renderExactRequest:async()=>({...rendered,...patch}),tokenize:async()=>{calls++;}})(args);
  assert.equal(result.kind,'WAIT');
 }
 const result=await create({...options,tokenize:async()=>{calls++;}})({...args,inputs:{...inputs,max_tokens:65}});
 assert.equal(result.kind,'WAIT');
 assert.equal(calls,0);
});
test('renderer denial and context overflow remain distinct',async()=>{
 assert.equal((await create({...options,verifyRenderedRequest:async()=>false})(args)).kind,'WAIT');
 const result=await create({...options,tokenize:async ({renderedPrompt,signal,...identity})=>({...identity,kind:'EXACT_RENDERED_PROMPT',truncated:false,promptTokens:1000})})(args);
 assert.equal(result.kind,'DECOMPOSE');
 assert.equal(result.code,'MAX2_ROADMAP_PLAN_CONTEXT');
 assert.equal(result.operationId,operation.operationId);
});
test('abort releases caller during unresponsive renderer',{timeout:2000},async()=>{
 const controller=new AbortController();let entered;
 const started=new Promise(resolve=>{entered=resolve;});
 const pending=create({...options,renderExactRequest:()=>{entered();return new Promise(()=>{});}})({...args,signal:controller.signal});
 await started;controller.abort();
 assert.equal((await pending).kind,'WAIT');
});

test('expired dispatch proof cannot authorize a command',async()=>{
 let clock=now;
 const result=await create({...options,now:()=>clock,verifyAllocation:async()=>{clock=now+15001;return true;}})(args);
 assert.equal(result.kind,'WAIT');
 assert.equal(result.admissionAuthorized,false);
});
