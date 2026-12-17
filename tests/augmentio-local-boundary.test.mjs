import handleAugmentio from '../src/api/augmentio-api.js';
import { Augmentio } from '../src/augmentio/augmentio.js';
import { ProviderPool } from '../src/augmentio/provider-pool.js';
import { ZERO_EURO_POLICY } from '../src/augmentio/zero-euro-governor.js';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultAugmentioPool } from '../src/augmentio/default-pool.js';
import { createWorkersAIAdapter } from '../src/augmentio/workers-ai-adapter.js';
import { createHttpChatAdapter, createGeminiChatAdapter } from '../src/augmentio/http-chat-adapter.js';
import { withNeuronBudget, readNeuronBudget } from '../src/augmentio/neuron-budget.js';
import { withRuntimeNeuronMeter } from '../src/augmentio/neuron-meter-entry.js';
import { requestZeroCostProofRefresh, withStoredZeroCostProofs } from '../src/augmentio/zero-cost-proof-store.js';
import { runAugmentioStateOfPlay } from '../src/teachers/augmentio-council.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const modelId = '@cf/zai-org/glm-4.7-flash';
const input = 'Question';
const messages = [{ role:'user', content:input }];
const denied = { code:'LOCAL_ONLY_CLOUD_INFERENCE_DENIED' };
function fixture() {
  const calls = [];
  const env = {
    AI:{ run:async () => { calls.push('cloud'); return { response:'remote' }; } },
    DB:{ prepare(){ calls.push('db'); throw new Error('test DB unavailable'); } },
    MEL_INFERENCE:'LOCAL_ONLY',
  };
  return { env, calls };
}

test('strict mode does not populate, probe or renew a remote roster even with a valid cloud binding', async () => {
  const { env, calls } = fixture();
  const registry = { list() { calls.push('models'); return [{ id:'id', provider:'workers-ai', model_id:modelId }]; } };
  const pool = createDefaultAugmentioPool(env, { registry });
  await pool.refreshHealth();
  assert.deepEqual(pool.list(), []);
  assert.equal(await withStoredZeroCostProofs(env), env);
  assert.equal((await requestZeroCostProofRefresh(env)).status, 'SKIPPED_LOCAL_ONLY');
  assert.deepEqual(calls, []);
});

test('direct cloud adapters recheck the policy at invocation and cannot leak a prompt or credentials', async () => {
  const { env, calls } = fixture();
  env.MEL_INFERENCE = undefined;
  env.GEMINI_API_KEY = 'test-fixture';
  const fetchImpl = async () => { calls.push('transport'); throw new Error('must never be reached'); };
  const adapters = [
    createWorkersAIAdapter({ env, modelId }),
    createHttpChatAdapter({ env, id:'other', providerId:'test', modelId:'model', endpoint:'https://test.invalid/chat', fetchImpl }),
    createGeminiChatAdapter({ env, fetchImpl }),
  ];
  for (const adapter of adapters) {
    await assert.rejects(adapter.invoke({ input, context:{ execution_policy:'LOCAL_ONLY' } }), denied);
  }
  env.MEL_INFERENCE = 'LOCAL_ONLY';
  for (const adapter of adapters) {
    assert.equal(await adapter.health(), 'UNAVAILABLE');
    await assert.rejects(adapter.invoke({ input }), denied);
  }
  assert.deepEqual(calls, []);
});

test('a strict execution cannot accidentally use an injected cloud Council pool', async () => {
  const { env, calls } = fixture();
  const pool = { refreshHealth:async () => calls.push('health'), list:() => [] };
  await assert.rejects(runAugmentioStateOfPlay({ env, pool, goal:'Review' }), denied);
  assert.deepEqual(calls, []);
});

test('the strict text path uses local inference before the meter, never falls back, and exposes no tracked method', async () => {
  for (const wrap of [withNeuronBudget, withRuntimeNeuronMeter]) {
    const { env, calls } = fixture();
    env.MEL_CLOUD_AI = env.AI;
    let available = true;
    const wrapped = wrap(env, { localRun:async localEnv => {
      calls.push('pc');
      assert.equal(localEnv.MEL_CLOUD_AI, undefined);
      return available ? { response:'local', local:true, model:'pc:test' } : null;
    } });
    assert.equal(wrapped.MEL_CLOUD_AI, undefined);
    assert.equal(wrapped.AI.runMax2Tracked, undefined);
    assert.equal((await wrapped.AI.run(modelId, { messages })).response, 'local');
    available = false;
    await assert.rejects(wrapped.AI.run(modelId, { messages }), { code:'LOCAL_MODEL_UNAVAILABLE' });
    await assert.rejects(wrapped.AI.run(modelId, { messages, neuron_reserve:true }), denied);
    await assert.rejects(wrapped.AI.run(modelId, { messages, lora:'remote' }), denied);
    await assert.rejects(wrapped.AI.run(modelId, { image:[1] }), denied);
    assert.deepEqual(calls, ['pc','pc']);
  }
});

test('strict mode still refuses reserved calls with missing DB or a previously wrapped AI', async () => {
  const { env, calls } = fixture();
  for (const opts of [{ DB:undefined }, { AI:{ ...env.AI, __melNeuronBudget:true } }]) {
    const wrapped = withNeuronBudget({ ...env, ...opts });
    await assert.rejects(wrapped.AI.run(modelId, { messages, neuron_reserve:true }), denied);
  }
  assert.deepEqual(calls, []);
});

test('guest chat is never offered to a private PC and the cloud meter remains in force', async t => {
  const DB = sqliteD1();
  t.after(() => DB.close());
  const calls = [];
  const env = withNeuronBudget({ DB, AI:{ run:async (_, params) => {
    calls.push('cloud');
    assert.equal(Object.hasOwn(params, 'neuron_reserve'), false);
    return { response:'guest', usage:{ prompt_tokens:9, completion_tokens:5 } };
  } } }, { localRun:async () => { calls.push('private'); return { response:'private', local:true }; } });
  const result = await createWorkersAIAdapter({ env, modelId }).invoke({ input, context:{ purpose:'fides-public-chat' } });
  assert.equal(result.text, 'guest');
  assert.deepEqual(calls, ['cloud']);
  assert.equal((await readNeuronBudget(DB)).calls, 1);
});

test('ordinary local output cannot be attributed to an independent cloud model', async () => {
  const env = { AI:{ run:async () => ({ response:'local', local:true, provider:'local-pc', model:'pc:test' }) } };
  const adapter = createWorkersAIAdapter({ env, modelId });
  const answer = await adapter.invoke({ input });
  assert.equal(answer.provenance.provider, 'local-pc');
  assert.equal(answer.provenance.model, 'pc:test');
  await assert.rejects(adapter.invoke({ input, context:{ purpose:'fides-public-chat' } }), { code:'FIDES_LOCAL_SUBSTITUTE_REFUSED' });
});

test('strict comparisons stop before inspecting the roster, a cached response or D1', async () => {
  const { env, calls } = fixture();
  const context = { executionPolicy:'LOCAL_ONLY' };
  const lab = new Augmentio({
    pool:{ refreshHealth:async () => calls.push('health'), list:() => [] },
    cache:{ get:async () => calls.push('cache') },
  });
  await assert.rejects(lab.fanOut({ input, context }), denied);
  const post = (body, config) => handleAugmentio(new Request('https://mel.test/api/gen2/augmentio/fanout',
    { method:'POST', body:JSON.stringify(body) }), config);
  for (const [body, config] of [[{ input }, env], [{ input, context }, { ...env, MEL_INFERENCE:undefined }]]) {
    const response = await post(body, config);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, denied.code);
  }
  assert.equal((await post(null, env)).status, 400);
  assert.deepEqual(calls, []);
});

test('one local PC cannot supply multiple independent votes or a cached tournament', async () => {
  let writes = 0, calls = 0;
  const pool = new ProviderPool(['a', 'b'].map(id => createWorkersAIAdapter({
    id, modelId:id, estimatedCost:0,
    env:{ AI:{ run:async () => { calls++; return { response:'pc', local:true, model:'pc:test' }; } } },
    costProvenance:{ verified:true, addedCost:0, source:'test-fixture-no-external-billing', authorization:{
      approved:true, policy:ZERO_EURO_POLICY, authority:'augmentio-test-suite',
      adapter_id:id, provider:'workers-ai', model:id,
    } },
  })));
  const lab = new Augmentio({ pool, cache:{ get:async () => null, set:async () => { writes++; } } });
  await assert.rejects(lab.fanOut({ input }), error => {
    assert.equal(error.code, 'ALL_PROVIDERS_FAILED');
    assert.deepEqual(error.failures, Array(2).fill('AUGMENTIO_LOCAL_SUBSTITUTE_REFUSED'));
    return true;
  });
  assert.equal(writes, 0);
  assert.equal(calls, 2);
});

test('the Lab script loads, blocks duplicate submits, times out and can submit again', async () => {
  const html = await (await handleAugmentio(new Request('https://mel.test/'), {})).text();
  const elements = {};
  const node = () => ({ value:'4', addEventListener(event, fn) { this[event] = fn; }, appendChild(child) { this.child = child; } });
  const document = { getElementById:id => (elements[id] ??= node()), createElement:node };
  let timeout, calls = 0;
  const fetch = async (url, { signal }) => {
    if (++calls === 1) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    return Response.json({ best:{ text:'A' }, candidates:[{text:'A'},{model:'other',text:'B'}] });
  };
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    document, location:{ pathname:'/lab' }, fetch, AbortController,
    setTimeout:fn => { timeout = fn; }, clearTimeout:() => {},
  });
  const first = elements.go.click();
  assert.equal(elements.go.disabled, true);
  await elements.q.keydown({ key:'Enter', ctrlKey:true, preventDefault(){} });
  assert.equal(calls, 1);
  timeout();
  await first;
  assert.equal(elements.go.disabled, false);
  assert.match(elements.status.textContent, /délai/i);
  await elements.go.click();
  assert.equal(elements.best.textContent, 'A');
  assert.equal(elements.alts.child.textContent, 'other\nB');
});

test('the authenticated Worker actually serves the Lab on both registered paths and rejects strict POSTs', async t => {
  const { default:worker } = await import('../src/index.js');
  const DB = sqliteD1();
  t.after(() => DB.close());
  const env = { DB, MELITURGOS_USER:'test', MELITURGOS_PASSWORD:'test-only', MEL_INFERENCE:'LOCAL_ONLY' };
  const headers = { authorization:'Basic ' + Buffer.from('test:test-only').toString('base64') };
  for (const prefix of ['gen2', 'v1']) {
    const url = 'http://localhost/api/' + prefix + '/augmentio/fanout';
    assert.equal((await worker.fetch(new Request(url),env)).status,401);
    const page = await worker.fetch(new Request(url,{ headers }),env);
    assert.equal(page.status,200);
    assert.match(await page.text(),/MEL Lab/);
    const deniedPost = await worker.fetch(new Request(url,{ method:'POST', headers, body:JSON.stringify({input}) }),env);
    assert.equal(deniedPost.status,409);
    assert.equal((await deniedPost.json()).code,denied.code);
    assert.equal((await worker.fetch(new Request(url,{ method:'PUT', headers }),env)).status,405);
  }
});
