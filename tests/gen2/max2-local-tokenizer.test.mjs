import test from 'node:test';
import assert from 'node:assert/strict';
import {acquireMax2LocalTokenization as acquire} from '../../src/evolution/max2-local-tokenizer.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';

// Synthetic provider fixtures exercise the boundary, not tokenizer equivalence.
const renderedPrompt='Bonjour, contexte vérifié.';
const request={preflightId:'preflight-1',deviceId:'pc',model:'qwen2.5-coder:7b',
 modelDigest:'a'.repeat(64),templateDigest:'b'.repeat(64),optionsDigest:'c'.repeat(64),
 promptDigest:await planSha256(renderedPrompt),renderedPrompt,
 promptBytes:new TextEncoder().encode(renderedPrompt).length};
const response=({renderedPrompt,signal,...identity})=>({...identity,kind:'EXACT_RENDERED_PROMPT',
 truncated:false,promptTokens:12});
const input={request,tokenize:async args=>response(args),verifyAuthority:async()=>true,
 verifyProvider:async()=>true,now:()=>1700000000000};

test('correlates exact fixture count without leaking rendered prompt in evidence',async()=>{
 const result=await acquire(input);
 assert.equal(result.kind,'EXACT_RENDERED_PROMPT');
 assert.equal(result.phase,'PREFLIGHT');
 assert.equal(result.promptTokens,12);
 assert.equal(result.promptDigest,request.promptDigest);
 assert.equal(result.promptBytes,request.promptBytes);
 assert.equal(result.admissionAuthorized,false);
 assert.equal('renderedPrompt' in result,false);
});

test('rejects mismatched digest, UTF8 byte length and remote model before dispatch',async()=>{
 let calls=0;
 for(const patch of [{promptDigest:'d'.repeat(64)},{promptBytes:renderedPrompt.length},
  {model:'remote-cloud'},{renderedPrompt:'modified'}]){
  const result=await acquire({...input,request:{...request,...patch},tokenize:async()=>{calls++;}});
  assert.equal(result.kind,'WAIT');
 }
 assert.equal(calls,0);
});

test('missing provider or denied authority cannot dispatch',async()=>{
 let calls=0;
 assert.equal((await acquire({...input,tokenize:null})).kind,'WAIT');
 for(const patch of [{verifyAuthority:async()=>false},{verifyProvider:async()=>false}]){
  const result=await acquire({...input,...patch,tokenize:async()=>{calls++;}});
  assert.equal(result.kind,'WAIT');
 }
 assert.equal(calls,0);
});

test('rejects truncated, approximate and mismatched provider results',async()=>{
 for(const patch of [{truncated:true},{truncated:undefined},{kind:'ESTIMATE'},
  {promptTokens:0},{promptTokens:1.5},{deviceId:'other'},{templateDigest:'d'.repeat(64)}]){
  const result=await acquire({...input,tokenize:async args=>({...response(args),...patch})});
  assert.equal(result.kind,'WAIT');
  assert.equal(result.admissionAuthorized,false);
 }
});

test('authority revocation after tokenization invalidates evidence',async()=>{
 let checks=0;
 const result=await acquire({...input,verifyAuthority:async()=>++checks===1});
 assert.equal(checks,2);
 assert.equal(result.kind,'WAIT');
});

test('abort before or during provider work never returns token evidence',async()=>{
 const before=new AbortController();
 before.abort();
 assert.equal((await acquire({...input,signal:before.signal})).kind,'WAIT');
 const during=new AbortController();
 const result=await acquire({...input,signal:during.signal,tokenize:async args=>{
  during.abort();
  assert.equal(args.signal.aborted,true);
  return response(args);
 }});
 assert.equal(result.kind,'WAIT');
});

test('provider exception is a bounded unavailable result',async()=>{
 const result=await acquire({...input,tokenize:async()=>{throw Error('fixture failure');}});
 assert.equal(result.kind,'WAIT');
 assert.equal(result.admissionAuthorized,false);
});

test('abort releases caller during an unresponsive authority check',{timeout:2000},async()=>{
 const controller=new AbortController();let entered,calls=0;
 const started=new Promise(resolve=>{entered=resolve;});
 const pending=acquire({...input,signal:controller.signal,verifyAuthority:()=>{entered();return new Promise(()=>{});},tokenize:async args=>{calls++;return response(args);}});
 await started;controller.abort();
 assert.equal((await pending).kind,'WAIT');assert.equal(calls,0);
});
test('abort releases caller during final provider verification',{timeout:2000},async()=>{
 const controller=new AbortController();let entered,checks=0;
 const started=new Promise(resolve=>{entered=resolve;});
 const pending=acquire({...input,signal:controller.signal,verifyProvider:()=>{if(++checks===1)return true;entered();return new Promise(()=>{});}});
 await started;controller.abort();
 assert.equal((await pending).kind,'WAIT');
});
