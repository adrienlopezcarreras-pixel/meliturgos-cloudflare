import test from 'node:test';
import assert from 'node:assert/strict';
import {parseOllamaContext, readOllamaContext} from './read-max2-ollama-context.mjs';

const identity = {model:'qwen2.5-coder:7b', digest:'a'.repeat(64), deviceId:'device-test'};
const entry = {name:identity.model, model:identity.model, digest:identity.digest, context_length:4096};
const raw = (...models) => JSON.stringify({models});

test('reports allocated context and preserves identity, independent of CPU', () => {
  const result = parseOllamaContext(raw({...entry, cpu_percent:99}), identity);
  assert.equal(result.contextTokens,4096);
  assert.equal(result.status,'OBSERVED');
  assert.equal(result.digest,identity.digest);
  assert.equal(result.deviceId,identity.deviceId);
  assert.equal(result.source,'ollama-localhost/api/ps');
});

test('missing, ambiguous or mismatched telemetry stays unknown', () => {
  for (const payload of [raw(),raw(entry,entry),raw({...entry,digest:'b'.repeat(64)}),
    raw({...entry,model:'other:7b'}),raw({...entry,context_length:undefined}),
    raw({...entry,context_length:0}),raw({...entry,context_length:1.5}),
    raw({...entry,context_length:'4096'})]) {
    const result = parseOllamaContext(payload,identity);
    assert.equal(result.contextTokens,null);
    assert.equal(result.status,'UNKNOWN');
  }
});

test('rejects invalid identity and malformed response', () => {
  assert.throws(()=>parseOllamaContext(raw(entry),{...identity,deviceId:''}),/IDENTITY_INVALID/);
  assert.throws(()=>parseOllamaContext(raw(entry),{...identity,model:'remote-cloud'}),/IDENTITY_INVALID/);
  assert.throws(()=>parseOllamaContext('{}',identity),/RESPONSE_INVALID/);
  assert.throws(()=>parseOllamaContext('x'.repeat(262145),identity),/TOO_LARGE/);
});

test('reads only bounded localhost endpoint and timestamps observation', async () => {
  const result = await readOllamaContext(identity,{fetchImpl:async(url,options)=>{
    assert.equal(url,'http://127.0.0.1:11434/api/ps');
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.equal(options.method,'GET');
    assert.ok(options.signal);
    return new Response(raw({...entry,digest:'sha256:'+identity.digest}));
  }});
  assert.equal(result.contextTokens,4096);
  assert.ok(Number.isFinite(Date.parse(result.observedAt)));
});

test('rejects oversized transport and unsuccessful HTTP responses', async () => {
  await assert.rejects(readOllamaContext(identity,{fetchImpl:async()=>new Response('x'.repeat(262145))}),/TOO_LARGE/);
  await assert.rejects(readOllamaContext(identity,{fetchImpl:async()=>new Response('',{status:503})}),/UNAVAILABLE/);
});
