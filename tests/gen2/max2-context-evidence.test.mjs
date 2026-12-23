import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeMax2ContextEvidence as normalize, normalizeMax2ContextSnapshots as snapshots} from '../../src/evolution/max2-local-step.js';

const op={deviceId:'paired-pc',model:'qwen2.5-coder:7b',modelDigest:'a'.repeat(64)};
const at=Date.parse('2026-12-23T12:00:00.000Z');
const row={claimed_at:at-1000,finished_at:at+1000};
const raw={status:'OBSERVED',source:'ollama-localhost/api/ps',model:op.model,
 model_digest:op.modelDigest,requested_context_tokens:1024,observed_context_tokens:2048,
 observed_at:new Date(at).toISOString()};
const read=(value=raw,operation=op,receipt=row,command='command-1',profile='light')=>
 normalize(value,operation,receipt,command,profile);

test('binds evidence to canonical receipt identity, not self-reported device',()=>{
 const result=read({...raw,deviceId:'untrusted',commandId:'other'});
 assert.equal(result.deviceId,'paired-pc');
 assert.equal(result.commandId,'command-1');
 assert.equal(result.modelDigest,op.modelDigest);
 assert.equal(result.requestedContextTokens,1024);
 assert.equal(result.observedContextTokens,2048);
 assert.equal(result.observedAt,at);
 assert.equal(result.status,'OBSERVED');
});

test('rejects mismatched model, digest, source, profile and invalid context',()=>{
 for(const patch of [{model:'other:7b'},{model_digest:'b'.repeat(64)},
  {source:'remote'},{requested_context_tokens:4096},{observed_context_tokens:0},
  {observed_context_tokens:1.5},{observed_context_tokens:'2048'},{status:'UNKNOWN'}]){
  const result=read({...raw,...patch});
  assert.equal(result.status,'UNKNOWN');
  assert.equal(result.observedContextTokens,null);
 }
});

test('rejects observations outside the exact command window',()=>{
 for(const observed_at of [new Date(at-1001).toISOString(),new Date(at+1001).toISOString(),'invalid']){
  assert.equal(read({...raw,observed_at}).status,'UNKNOWN');
 }
 assert.equal(read(raw,op,{claimed_at:null,finished_at:at+1000}).status,'UNKNOWN');
});

test('legacy or unavailable evidence never fabricates context capacity',()=>{
 assert.equal(read(null).observedContextTokens,null);
 assert.equal(read(null).status,'UNKNOWN');
 assert.equal(read(raw,{...op,modelDigest:undefined}),null);
 assert.equal(read(raw,{...op,deviceId:''}),null);
 assert.equal(read(raw,op,row,'','light'),null);
 assert.equal(read(raw,op,row,'command-1','invalid'),null);
});

test('requested context follows canonical profile, not device CPU',()=>{
 for(const [profile,tokens] of [['light',1024],['balanced',2048],['performance',4096]]){
  const result=read({...raw,requested_context_tokens:tokens,cpu_percent:99},op,row,'command-1',profile);
  assert.equal(result.status,'OBSERVED');
  assert.equal(result.requestedContextTokens,tokens);
 }
});

const readSnapshots=(output)=>snapshots(output,op,row,'command-1','light');

test('post-inference observation never substitutes for missing pre-inference context',()=>{
 const result=readSnapshots({context_evidence:raw});
 assert.equal(result.before.status,'UNKNOWN');
 assert.equal(result.before.observedContextTokens,null);
 assert.equal(result.before.phase,'BEFORE_INFERENCE');
 assert.equal(result.after.status,'OBSERVED');
 assert.equal(result.after.observedContextTokens,2048);
 assert.equal(result.after.phase,'AFTER_INFERENCE');
 assert.equal(result.chronologicalOrder,'UNKNOWN');
});

test('pre-inference observation survives missing post-inference residency',()=>{
 const result=readSnapshots({pre_inference_context_evidence:raw});
 assert.equal(result.before.status,'OBSERVED');
 assert.equal(result.after.status,'UNKNOWN');
 assert.equal(result.after.observedContextTokens,null);
});

test('keeps distinct valid allocations and timestamps across inference',()=>{
 const result=readSnapshots({pre_inference_context_evidence:{...raw,observed_context_tokens:1024,
  observed_at:new Date(at-100).toISOString()},context_evidence:raw});
 assert.equal(result.before.observedContextTokens,1024);
 assert.equal(result.after.observedContextTokens,2048);
 assert.equal(result.chronologicalOrder,'CONSISTENT');
 assert.equal(result.before.deviceId,result.after.deviceId);
 assert.equal(result.before.commandId,result.after.commandId);
});

test('invalidates both snapshots when chronological order contradicts phases',()=>{
 const result=readSnapshots({pre_inference_context_evidence:{...raw,
  observed_at:new Date(at+100).toISOString()},context_evidence:raw});
 assert.equal(result.chronologicalOrder,'INVALID');
 for(const phase of [result.before,result.after]){
  assert.equal(phase.status,'UNKNOWN');
  assert.equal(phase.observedContextTokens,null);
  assert.equal(phase.observedAt,null);
 }
});

import {selectMax2PinnedCodeExcerpts} from '../../src/evolution/max2-local-focus.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';

test('C12 selects only relevant pinned excerpts within transport limits', async()=>{
 const code='export function candidate(){ return true; }';
 const test='test("candidate",()=>assert.equal(candidate(),true));';
 const files=[{path:'src/candidate.js',content:code},{path:'tests/candidate.test.mjs',content:test}];
 const ranges=[
  {path:'src/candidate.js',startLine:1,endLine:1,excerptSha256:await planSha256(code)},
  {path:'tests/candidate.test.mjs',startLine:1,endLine:1,excerptSha256:await planSha256(test)},
 ];
 const selected=await selectMax2PinnedCodeExcerpts({goal:'candidate true behavior',files,ranges,transportLimitBytes:1900});
 assert.deepEqual(selected,ranges);
 await assert.rejects(selectMax2PinnedCodeExcerpts({goal:'candidate',files,ranges,transportLimitBytes:20}),
  {code:'MAX2_LOCAL_FOCUS_TRANSPORT_OVERFLOW'});
 await assert.rejects(selectMax2PinnedCodeExcerpts({goal:'candidate',files,ranges:[ranges[0]],transportLimitBytes:1900}),
  {code:'MAX2_LOCAL_FOCUS_CONTRACT_INVALID'});
});
