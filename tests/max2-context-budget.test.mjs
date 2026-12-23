import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMax2ContextBudget as budget } from '../src/evolution/max2-context-budget.js';
import { evaluateMax2ExactContextBudget as exactBudget } from '../src/evolution/max2-context-budget.js';

const valid = {contextTokens:4096,promptTokens:3000,outputTokens:512,overheadTokens:128,promptBytes:1900,transportLimitBytes:2400};

test('measured local context reserves output and protocol overhead', () => {
  assert.deepEqual(budget(valid), {kind:'FITS',availablePromptTokens:3456,remainingTokens:456});
  assert.equal(budget({...valid,promptTokens:3456}).remainingTokens,0);
  assert.equal(budget({...valid,promptTokens:3457}).kind,'DECOMPOSE');
});

test('transport ceiling remains independent of model capacity', () => {
  assert.equal(budget({...valid,contextTokens:32768,promptBytes:2400}).kind,'FITS');
  assert.equal(budget({...valid,contextTokens:32768,promptBytes:2401}).kind,'DECOMPOSE');
});

test('missing or invalid measurements fail closed', () => {
  assert.equal(budget().kind,'WAIT');
  for(const key of Object.keys(valid)){
    for(const value of [undefined,NaN,Infinity,-1,1.5,'100']){
      assert.equal(budget({...valid,[key]:value}).kind,'WAIT',key);
    }
  }
  for(const key of ['contextTokens','outputTokens','transportLimitBytes']){
    assert.equal(budget({...valid,[key]:0}).kind,'WAIT',key);
  }
});

test('insufficient output reserve triggers decomposition without negative capacity', () => {
  assert.deepEqual(budget({...valid,contextTokens:256}),{kind:'DECOMPOSE',code:'MAX2_ROADMAP_PLAN_CONTEXT',availablePromptTokens:0});
});

test('exact local admission correlates allocation and rendered prompt', () => {
  const model='qwen2.5-coder:7b',modelDigest='a'.repeat(64),promptDigest='b'.repeat(64);
  const expected={model,modelDigest,deviceId:'paired-pc',promptDigest};
  const allocation={status:'OBSERVED',model,modelDigest,deviceId:'paired-pc',observedContextTokens:4096};
  const tokenization={kind:'EXACT_RENDERED_PROMPT',model,modelDigest,deviceId:'paired-pc',promptDigest,promptTokens:3000};
  assert.equal(exactBudget({allocation,tokenization,expected,outputTokens:512,overheadTokens:128,promptBytes:1900,transportLimitBytes:2400}).kind,'FITS');
  assert.equal(exactBudget({allocation:{...allocation,status:'UNKNOWN'},tokenization,expected,outputTokens:512,overheadTokens:128,promptBytes:1900,transportLimitBytes:2400}).code,'MAX2_CONTEXT_ALLOCATION_UNVERIFIED');
  assert.equal(exactBudget({allocation,tokenization:{...tokenization,promptDigest:'c'.repeat(64)},expected,outputTokens:512,overheadTokens:128,promptBytes:1900,transportLimitBytes:2400}).code,'MAX2_CONTEXT_TOKENIZATION_UNVERIFIED');
});
