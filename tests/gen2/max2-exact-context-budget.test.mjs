import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMax2ExactContextBudget as evaluate} from '../../src/evolution/max2-context-budget.js';

const expected={model:'qwen2.5-coder:7b',modelDigest:'a'.repeat(64),
 promptDigest:'b'.repeat(64),deviceId:'pc'};
const allocation={status:'OBSERVED',model:expected.model,modelDigest:expected.modelDigest,
 deviceId:expected.deviceId,observedContextTokens:4096};
const tokenization={...expected,kind:'EXACT_RENDERED_PROMPT',promptTokens:3000};
const input={expected,allocation,tokenization,outputTokens:512,overheadTokens:128,
 promptBytes:12000,transportLimitBytes:32000};

test('reserves output and protocol tokens before evaluating fit',()=>{
 const result=evaluate(input);
 assert.equal(result.kind,'FITS');
 assert.equal(result.availablePromptTokens,3456);
 assert.equal(result.remainingTokens,456);
 assert.equal(result.admissionAuthorized,false);
});

test('7B overflow routes to existing decomposition guard',()=>{
 const result=evaluate({...input,tokenization:{...tokenization,promptTokens:3457}});
 assert.equal(result.kind,'DECOMPOSE');
 assert.equal(result.code,'MAX2_ROADMAP_PLAN_CONTEXT');
 assert.equal(result.admissionAuthorized,false);
});

test('exact boundary fits but transport ceiling remains independent',()=>{
 const boundary={...input,tokenization:{...tokenization,promptTokens:3456},promptBytes:32000};
 assert.equal(evaluate(boundary).remainingTokens,0);
 assert.equal(evaluate({...boundary,promptBytes:32001}).kind,'DECOMPOSE');
 assert.equal(evaluate({...input,outputTokens:4096}).kind,'DECOMPOSE');
});

test('missing or mismatched allocation never admits prompt',()=>{
 for(const value of [null,{...allocation,status:'UNKNOWN'},
  {...allocation,modelDigest:'c'.repeat(64)},{...allocation,deviceId:'other'},
  {...allocation,model:'other:7b'}]){
  assert.equal(evaluate({...input,allocation:value}).kind,'WAIT');
 }
});

test('rejects post-inference counts, estimates and mismatched prompt identity',()=>{
 for(const value of [null,{...tokenization,kind:'OLLAMA_POST_INFERENCE_EVAL_COUNT'},
  {...tokenization,kind:'ESTIMATE'},{...tokenization,promptDigest:'c'.repeat(64)},
  {...tokenization,modelDigest:'c'.repeat(64)},{...tokenization,deviceId:'other'},
  {...tokenization,promptTokens:0},{...tokenization,promptTokens:1.5}]){
  const result=evaluate({...input,tokenization:value});
  assert.equal(result.kind,'WAIT');
  assert.equal(result.admissionAuthorized,false);
 }
});

test('invalid reserves and unknown context fail closed',()=>{
 for(const patch of [{outputTokens:0},{overheadTokens:-1},{promptBytes:NaN},
  {transportLimitBytes:0},{allocation:{...allocation,observedContextTokens:null}}]){
  assert.equal(evaluate({...input,...patch}).kind,'WAIT');
 }
});
