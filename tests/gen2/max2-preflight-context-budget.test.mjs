import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMax2PreflightContextBudget as evaluate} from '../../src/evolution/max2-context-budget.js';

const now=Date.parse('2026-12-23T12:00:00Z');
const expected={model:'qwen2.5-coder:7b',modelDigest:'a'.repeat(64),promptDigest:'b'.repeat(64),
 deviceId:'pc',preflightId:'preflight-1',templateDigest:'c'.repeat(64),
 optionsDigest:'d'.repeat(64),requestedContextTokens:4096};
const allocation={...expected,status:'OBSERVED',phase:'PREFLIGHT',observedAt:now-1000,
 observedContextTokens:4096};
const tokenization={...expected,kind:'EXACT_RENDERED_PROMPT',phase:'PREFLIGHT',
 observedAt:now-500,promptTokens:3000,promptBytes:12000};
const input={expected,allocation,tokenization,now,promptBytes:12000,transportLimitBytes:32000,
 outputTokens:512,overheadTokens:128};

test('fresh correlated preflight computes budget but never grants authority',()=>{
 const result=evaluate(input);
 assert.equal(result.kind,'FITS');
 assert.equal(result.remainingTokens,456);
 assert.equal(result.admissionAuthorized,false);
});

test('rejects stale and future observations on either side',()=>{
 for(const observedAt of [now-15001,now+1,0,NaN]){
  assert.equal(evaluate({...input,allocation:{...allocation,observedAt}}).kind,'WAIT');
  assert.equal(evaluate({...input,tokenization:{...tokenization,observedAt}}).kind,'WAIT');
 }
 assert.equal(evaluate({...input,allocation:{...allocation,observedAt:now-15000}}).kind,'FITS');
});

test('historical or mismatched preflight identity is not reusable',()=>{
 for(const patch of [{phase:'AFTER_INFERENCE'},{preflightId:'other'},{optionsDigest:'e'.repeat(64)}]){
  assert.equal(evaluate({...input,allocation:{...allocation,...patch}}).kind,'WAIT');
  assert.equal(evaluate({...input,tokenization:{...tokenization,...patch}}).kind,'WAIT');
 }
});

test('requires exact template, transport bytes and requested allocation',()=>{
 for(const patch of [{templateDigest:'e'.repeat(64)},{promptBytes:11999}]){
  assert.equal(evaluate({...input,tokenization:{...tokenization,...patch}}).kind,'WAIT');
 }
 for(const patch of [{requestedContextTokens:2048},{observedContextTokens:2048}]){
  assert.equal(evaluate({...input,allocation:{...allocation,...patch}}).kind,'WAIT');
 }
});

test('missing preflight identity or clock fails closed',()=>{
 for(const patch of [{now:undefined},{expected:{...expected,preflightId:''}},
  {expected:{...expected,templateDigest:null}},{expected:{...expected,optionsDigest:null}}]){
  assert.equal(evaluate({...input,...patch}).kind,'WAIT');
 }
});

test('valid preflight still respects context overflow and transport ceiling',()=>{
 assert.equal(evaluate({...input,tokenization:{...tokenization,promptTokens:3457}}).kind,'DECOMPOSE');
 assert.equal(evaluate({...input,transportLimitBytes:11999}).kind,'DECOMPOSE');
});

test('explicitly truncated token evidence is never accepted',()=>{
 const result=evaluate({...input,tokenization:{...tokenization,truncated:true}});
 assert.equal(result.kind,'WAIT');
 assert.equal(result.admissionAuthorized,false);
});
