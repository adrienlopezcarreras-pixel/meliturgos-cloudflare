import test from 'node:test';
import assert from 'node:assert/strict';
import { creativeMediaCapabilityIds, registerCreativeMediaCapabilities } from '../src/capabilities/creative-media-capabilities.js';
import { runMelMedia02LiveProof } from '../src/media/media-roadmap-proof.js';

function handlers(env) {
  const result = new Map();
  registerCreativeMediaCapabilities({
    discover(definition, execute) { result.set(definition.id, execute); },
  }, { env });
  return result;
}

test('explicit PC media selection never falls back to generic or remote providers', async () => {
  let remoteCalls = 0;
  const remote = async () => { remoteCalls++; throw Error('UNEXPECTED_REMOTE_CALL'); };
  const ids = creativeMediaCapabilityIds();
  const env = {
    MEL_MEDIA_CAPABILITIES: Object.fromEntries(ids.map(id => [id, remote])),
    MEL_MEDIA_COMPANION: { fetch: remote },
    MEL_MEDIA_PROVIDERS: [{ canGenerate: () => true, generate: remote }],
  };
  const execute = handlers(env);
  for (const id of ids) {
    await assert.rejects(execute.get(id)({provider:'pc'}), {code:'MEDIA_LOCAL_PC_ADAPTER_UNAVAILABLE',status:503});
  }
  assert.equal(remoteCalls, 0);
});

test('explicit PC local failure remains local; ordinary routing is unchanged', async () => {
  const id = 'media.audio.synthesize';
  let remoteCalls = 0, localCalls = 0;
  const unavailable = {ok:false,code:'LOCAL_COMPUTE_DISABLED'};
  const execute = handlers({
    MEL_LOCAL_MEDIA: {[id]: async () => { localCalls++; return unavailable; }},
    MEL_MEDIA_CAPABILITIES: {[id]: async () => { remoteCalls++; return {ok:true}; }},
  }).get(id);
  assert.deepEqual(await execute({provider:'pc'}), unavailable);
  assert.equal(localCalls,1);
  assert.equal(remoteCalls,0);
  assert.deepEqual(await execute({}), {ok:true});
  assert.equal(remoteCalls,1);
});

for (const code of ['WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED','WORKERS_AI_NEURON_BUDGET_UNAVAILABLE']) {
  test('MEDIA-02 does not retry budget refusal even with HTTP 429: '+code, async () => {
    let calls = 0, sleeps = 0;
    const ids = creativeMediaCapabilityIds();
    const env = {MEL_MEDIA_CAPABILITIES:Object.fromEntries(ids.map(id=>[id,async()=>{
      calls++;
      throw Object.assign(Error(code+' HTTP 429'), {code,status:429});
    }]))};
    await assert.rejects(runMelMedia02LiveProof(env,{sourceSha:'a'.repeat(40),sleep:async()=>{sleeps++;}}),
      error=>error?.code===code);
    assert.equal(calls,1);
    assert.equal(sleeps,0);
  });
}
