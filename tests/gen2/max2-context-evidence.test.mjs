import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeMax2ContextEvidence as normalize} from '../../src/evolution/max2-local-step.js';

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
