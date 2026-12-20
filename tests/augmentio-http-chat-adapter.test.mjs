import test from 'node:test';
import assert from 'node:assert/strict';
import { createHttpChatAdapter, createGeminiChatAdapter, parseHttpChatProviderDescriptors } from '../src/augmentio/http-chat-adapter.js';
import { createDefaultAugmentioPool } from '../src/augmentio/default-pool.js';
import { ProviderPool } from '../src/augmentio/provider-pool.js';
import { ModelRegistry } from '../src/models/ModelRegistry.js';
import { ZeroEuroGovernor, ZERO_EURO_POLICY } from '../src/augmentio/zero-euro-governor.js';

test('provider-neutral HTTP adapter invokes an alternate model without Cloudflare AI binding', async()=>{
  const calls=[];
  const adapter=createHttpChatAdapter({
    env:{ALT_TOKEN:'secret-test-token'},
    id:'alt:test',
    providerId:'alternate-ai',
    modelId:'model-x',
    endpoint:'https://example.invalid/v1/chat/completions',
    secretEnv:'ALT_TOKEN',
    capabilities:['GENERAL','CODE'],
    estimatedCost:0,
    costProvenance:{verified:true,addedCost:0,source:'test',authorization:{approved:true,policy:'ZERO_EURO',authority:'test',adapter_id:'alt:test',provider:'alternate-ai',model:'model-x'}},
    fetchImpl:async(url,init)=>{
      calls.push({url,init});
      return Response.json({choices:[{message:{content:'alternate ok'}}]});
    },
  });
  const result=await adapter.invoke({input:'bonjour'});
  assert.equal(result.text,'alternate ok');
  assert.equal(result.provenance.provider,'alternate-ai');
  assert.equal(calls.length,1);
  assert.match(calls[0].init.headers.authorization,/^Bearer /);
});

test('alternate provider descriptor keeps secrets by env reference instead of embedding secret value',()=>{
  const rows=parseHttpChatProviderDescriptors({
    MEL_ALT_AI_PROVIDERS_JSON:JSON.stringify([{
      id:'alt:one',provider:'alt',model:'m1',endpoint:'https://alt.example/v1/chat/completions',
      secret_env:'ALT_PROVIDER_TOKEN',capabilities:['GENERAL'],estimated_cost:0,
    }]),
  });
  assert.equal(rows.length,1);
  assert.equal(rows[0].secretEnv,'ALT_PROVIDER_TOKEN');
  assert.equal(JSON.stringify(rows).includes('secret-test-token'),false);
});

test('default pool can contain a non-Cloudflare AI provider',()=>{
  const registry=new ModelRegistry([]);
  const pool=createDefaultAugmentioPool({
    MEL_ALT_AI_PROVIDERS_JSON:JSON.stringify([{
      id:'alt:one',provider:'alt',model:'m1',endpoint:'https://alt.example/v1/chat/completions',
      capabilities:['GENERAL'],estimated_cost:0,
    }]),
  },{registry});
  assert.deepEqual(pool.list().map(x=>x.id),['alt:one']);
  assert.equal(pool.get('alt:one').providerId,'alt');
});

test('invalid optional alternate provider cannot break the core pool',()=>{
  const registry=new ModelRegistry([]);
  const pool=createDefaultAugmentioPool({
    MEL_ALT_AI_PROVIDERS_JSON:JSON.stringify([{id:'bad',provider:'alt',model:'m1',endpoint:'file:///tmp/model'}]),
  },{registry});
  assert.equal(pool.list().length,0);
});


test('legacy NinjaChat config is bridged without inventing zero-cost proof',()=>{
  const rows=parseHttpChatProviderDescriptors({
    NINJACHAT_ENDPOINT:'https://ninja.example/v1/chat/completions',
    NINJACHAT_API_KEY:'legacy-secret',
  });
  assert.equal(rows.length,1);
  assert.equal(rows[0].id,'ninjachat:default');
  assert.equal(rows[0].providerId,'ninjachat');
  assert.equal(rows[0].estimatedCost,null);
  assert.equal(rows[0].costProvenance,null);
  assert.equal(rows[0].lowRefusal,false);
  assert.equal(rows[0].secretEnv,'NINJACHAT_API_KEY');
});

test('legacy NinjaChat zero-cost status requires explicit verified flag and authority',()=>{
  const rows=parseHttpChatProviderDescriptors({
    NINJACHAT_ENDPOINT:'https://ninja.example/v1/chat/completions',
    NINJACHAT_TOKEN:'legacy-secret',
    MEL_NINJACHAT_ZERO_COST_VERIFIED:'1',
    MEL_NINJACHAT_ZERO_COST_AUTHORITY:'owner',
    MEL_NINJACHAT_LOW_REFUSAL_CANDIDATE:'1',
    MEL_NINJACHAT_POLICY_PROFILE:'LOW_REFUSAL',
  });
  assert.equal(rows[0].estimatedCost,0);
  assert.equal(rows[0].costProvenance.verified,true);
  assert.equal(rows[0].costProvenance.authorization.approved,true);
  assert.equal(rows[0].lowRefusal,true);
  assert.equal(rows[0].policyProfile,'LOW_REFUSAL');
});

test('explicit alternate provider config wins over legacy NinjaChat duplicate',()=>{
  const rows=parseHttpChatProviderDescriptors({
    MEL_ALT_AI_PROVIDERS_JSON:JSON.stringify([{
      id:'ninjachat:custom',
      provider:'ninjachat',
      model:'custom',
      endpoint:'https://custom.example/v1/chat/completions',
      secret_env:'CUSTOM_NINJA_KEY',
    }]),
    NINJACHAT_ENDPOINT:'https://legacy.example/v1/chat/completions',
    NINJACHAT_API_KEY:'legacy-secret',
  });
  assert.equal(rows.length,1);
  assert.equal(rows[0].id,'ninjachat:custom');
});

test('remote plaintext HTTP cannot receive model prompts or bearer credentials', () => {
  for (const endpoint of [
    'http://public.example/v1/chat/completions',
    'http://192.0.2.1/api/chat',
    'http://localhost.evil.example/api',
    'http://127.0.0.2/api',
  ]) {
    assert.throws(() => createHttpChatAdapter({
      id: 'remote-plaintext', providerId: 'external', modelId: 'model',
      endpoint,
      env: { SECRET_TOKEN: 'private-token' }, secretEnv: 'SECRET_TOKEN',
    }), error => error?.message === 'HTTP_CHAT_ENDPOINT_TLS_REQUIRED', endpoint);
    assert.throws(() => createHttpChatAdapter({
      id: 'remote-plaintext', providerId: 'external', modelId: 'model', endpoint,
    }), error => error?.message === 'HTTP_CHAT_ENDPOINT_TLS_REQUIRED', endpoint);
  }
});

test('loopback AI can use plaintext only without configured credentials', async () => {
  for (const endpoint of ['http://localhost:11434/api/chat',
    'http://127.0.0.1:11434/api/chat', 'http://[::1]:11434/api/chat']) {
    let calls = 0;
    const adapter = createHttpChatAdapter({
      id: 'local-ollama', providerId: 'local', modelId: 'local-model',
      endpoint, fetchImpl: async () => {
        calls += 1;
        return Response.json({choices:[{message:{content:'local output'}}]});
      },
    });
    const result = await adapter.invoke({input:'local input'});
    assert.equal(result.text, 'local output');
    assert.equal(calls, 1);
    assert.throws(() => createHttpChatAdapter({
      id: 'insecure-local-secret', providerId: 'local', modelId: 'local-model',
      endpoint, secretEnv: 'OPTIONAL_TOKEN',
    }), error => error?.message === 'HTTP_CHAT_ENDPOINT_TLS_REQUIRED');
  }
});

test('provider URL rejects embedded Basic Auth and fragments even on HTTPS', () => {
  for (const endpoint of [
    'https://username:password@example.invalid/v1/chat',
    'https://example.invalid/v1/chat#private',
    'file:///tmp/private-model',
  ]) {
    assert.throws(() => createHttpChatAdapter({
      id:'invalid-endpoint', providerId:'external', modelId:'model', endpoint,
    }), error => error?.message === 'HTTP_CHAT_ENDPOINT_INVALID');
  }
});

test('duplicate provider identities are rejected rather than silently overwritten', () => {
  const trusted = { id: 'stable-model', providerId: 'workers-ai', modelId: 'trusted',
    invoke: async () => 'trusted answer' };
  const pool = new ProviderPool([trusted]);
  assert.throws(
    () => pool.register({ id: 'stable-model', providerId: 'external',
      modelId: 'replacement', invoke: async () => 'untrusted' }),
    { name: 'TypeError', message: 'DUPLICATE_PROVIDER_ADAPTER_ID' },
  );
  assert.equal(pool.get('stable-model'), trusted);
  assert.throws(() => new ProviderPool([trusted, { ...trusted }]),
    { name: 'TypeError', message: 'DUPLICATE_PROVIDER_ADAPTER_ID' });
});

test('optional remote providers cannot shadow a core Workers AI adapter', () => {
  const registry = { list: () => [{
    id: 'core-model', provider: 'workers-ai', model_id: '@cf/example/model',
    capabilities: ['GENERAL'], enabled: true, priority: 10, cost: 0,
  }] };
  const pool = createDefaultAugmentioPool({
    AI: { run: async () => ({ response: 'mock core response' }) },
    MEL_ALT_AI_PROVIDERS_JSON: JSON.stringify([
      { id: 'workers-ai:core-model', provider: 'external',
        model: 'spoofed', endpoint: 'https://external.example/api/chat' },
      { id: 'safe-external', provider: 'external', model: 'first',
        endpoint: 'https://external.example/api/chat' },
      { id: 'safe-external', provider: 'external', model: 'second',
        endpoint: 'https://another.example/api/chat' },
    ]),
  }, { registry });
  assert.deepEqual(pool.list().map(x => x.id),
    ['workers-ai:core-model', 'safe-external']);
  assert.equal(pool.get('workers-ai:core-model').providerId, 'workers-ai');
  assert.equal(pool.get('workers-ai:core-model').modelId, '@cf/example/model');
  assert.equal(pool.get('safe-external').modelId, 'first');
});

test('credentialed HTTP chat calls forbid automatic redirects to a different endpoint', async () => {
  let observed;
  const adapter = createHttpChatAdapter({
    env: { ALT_TOKEN: 'test-secret' },
    id: 'secure-redirect', providerId: 'external', modelId: 'model',
    endpoint: 'https://provider.example/api/chat', secretEnv: 'ALT_TOKEN',
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return Response.json({ choices: [{ message: { content: 'valid answer' } }] });
    },
  });
  const result = await adapter.invoke({ input: 'private prompt' });
  assert.equal(result.text, 'valid answer');
  assert.equal(observed.options.redirect, 'manual');
  assert.equal(observed.options.headers.authorization, 'Bearer test-secret');
  assert.match(observed.options.body, /private prompt/);
});

test('Gemini calls forbid redirects even when API key is carried separately', async () => {
  let observed;
  const adapter = createGeminiChatAdapter({
    env: { GEMINI_API_KEY: 'test-gemini-key' },
    fetchImpl: async (url, options) => {
      observed = { url, options };
      return Response.json({ candidates: [{ content: { parts: [{ text: 'Gemini answer' }] } }] });
    },
  });
  const result = await adapter.invoke({ input: 'private Gemini prompt' });
  assert.equal(result.text, 'Gemini answer');
  assert.equal(observed.options.redirect, 'manual');
  assert.equal(observed.options.headers['x-goog-api-key'], 'test-gemini-key');
});

test('HTTP AI adapter fails rather than retrying after a rejected redirect', async () => {
  let calls = 0;
  const adapter = createHttpChatAdapter({
    id: 'redirecting-provider', providerId: 'external', modelId: 'model',
    endpoint: 'https://provider.example/api/chat',
    fetchImpl: async (_url, options) => {
      calls += 1;
      assert.equal(options.redirect, 'manual');
      throw new TypeError('redirect not allowed');
    },
  });
  await assert.rejects(adapter.invoke({ input: 'private payload' }),
    error => error?.message === 'redirect not allowed');
  assert.equal(calls, 1);
});

function configuredCost(estimated, added = 0) {
  const row = {
    id:'alt:test', provider:'external', model:'calculator', endpoint:'https://example.invalid/v1/chat/completions',
    estimated_cost:estimated,
    cost_provenance:{verified:true, source:'fixture', addedCost:added, authorization:{
      approved:true, policy:ZERO_EURO_POLICY, authority:'fixture', adapter_id:'alt:test', provider:'external', model:'calculator',
    }},
  };
  return JSON.stringify([row]);
}

function selectedAdapter(raw) {
  return createDefaultAugmentioPool({MEL_ALT_AI_PROVIDERS_JSON:raw},
    {registry:new ModelRegistry([])}).get('alt:test');
}

test('the configured pool does not turn a missing or mistyped estimate into zero', () => {
  const governor = new ZeroEuroGovernor();
  for (const value of [undefined,null,false,true,[],[0],{},'','  ','0x0','0b0','0o0','-1','1e-400','-1e-400']) {
    const adapter = selectedAdapter(configuredCost(value));
    assert.equal(adapter.estimatedCost, null, JSON.stringify(value));
    assert.equal(governor.evaluate(adapter).code, 'ZERO_EURO_COST_UNKNOWN');
    assert.equal(adapter.stats.calls, 0);
  }
  for (const value of [0,'0','0.00',' 0.0 ','0e-300','-0.0','00.0']) {
    assert.equal(governor.allows(selectedAdapter(configuredCost(value))), true);
  }
  for (const value of [0.001,'1e-7','2']) {
    assert.equal(governor.evaluate(selectedAdapter(configuredCost(value))).code, 'ZERO_EURO_BUDGET_EXCEEDED');
  }
});

test('the shared zero euro governor rejects nonzero amounts rounded to zero in either field', () => {
  const governor = new ZeroEuroGovernor();
  const adapter = selectedAdapter(configuredCost(0));
  for (const amount of ['1e-500','-1E-9999','0.'+'0'.repeat(360)+'2','0x0']) {
    assert.equal(governor.allows({...adapter,estimatedCost:amount}), false);
    assert.equal(governor.allows({...adapter,costProvenance:{...adapter.costProvenance,addedCost:amount}}), false);
  }
  for (const row of [configuredCost('tiny'),configuredCost(0,'tiny')]) {
    assert.equal(governor.allows(selectedAdapter(row.replace('"tiny"','1e-500'))), false);
    assert.equal(governor.allows(selectedAdapter(row.replace('"tiny"','0e-500'))), true);
  }
});

test('HTTP inference options keep the reviewed model and current messages bound to the request', async () => {
  const [descriptor] = parseHttpChatProviderDescriptors({MEL_ALT_AI_PROVIDERS_JSON:configuredCost(0)});
  const requests = [];
  const adapter = createHttpChatAdapter({...descriptor, fetchImpl:async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return Response.json({text:'ok'});
  }});
  const context = {inference_settings:{temperature:0.25,max_tokens:64,model:'other',messages:[]}};
  const result = await adapter.invoke({input:'current',context});
  assert.deepEqual(requests,[{model:'calculator',messages:[{role:'user',content:'current'}],temperature:0.25,max_tokens:64}]);
  assert.equal(result.provenance.model, requests[0].model);
  await assert.rejects(adapter.invoke({input:'local',context:{...context,execution_policy:'LOCAL_ONLY'}}),
    {code:'LOCAL_ONLY_CLOUD_INFERENCE_DENIED'});
  assert.equal(requests.length, 1);
});

test('two spellings of the same cost cannot conceal a disagreement', () => {
  const governor = new ZeroEuroGovernor();
  const adapter = selectedAdapter(configuredCost(0));
  for (const conflicting of [1,'1e-500','',false]) {
    assert.equal(governor.allows({...adapter,cost:conflicting}), false);
    const costProvenance = {...adapter.costProvenance,added_cost:conflicting};
    assert.equal(governor.hasVerifiedZeroCostProvenance({...adapter,costProvenance}), false);
    assert.equal(governor.allows({...adapter,costProvenance}), false);
  }
  const costProvenance = {...adapter.costProvenance,added_cost:'0.00'};
  assert.equal(governor.allows({...adapter,cost:'0',costProvenance}), true);
  delete costProvenance.addedCost;
  assert.equal(governor.allows({...adapter,costProvenance}), true);
});

test('MEL retains one validated lesson about exact costs and the outbound model', async () => {
  const {LearningEngine} = await import('../src/learning/learning-engine.js');
  const {validateAgentExperience} = await import('../src/learning/agent-xp-protocol.js');
  const rows = (await new LearningEngine().corrections()).filter(x => x.id === 'codex-max2-zero-euro-exact-amounts-20261218');
  assert.equal(rows.length, 1);
  assert.deepEqual(validateAgentExperience(rows[0]), {ok:true,issues:[]});
  assert.equal(rows[0].validated, true);
  assert.ok(rows[0].tests.includes('tests/augmentio-http-chat-adapter.test.mjs'));
});
