import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { withNeuronBudget, estimateNeurons, readNeuronBudget, measureTextNeurons } from '../src/augmentio/neuron-budget.js';

const model = '@cf/openai/gpt-oss-120b';
function aiFake(calls) {
  return { run: async (m, inputs) => { calls.push(m); return { response: 'ok', usage: { prompt_tokens: 100000, completion_tokens: 10000 } }; }, models: () => 'list' };
}

test('Workers AI calls stop at the daily neuron cap and resume the next UTC day', async () => {
  const db = await sqliteD1();
  const calls = [];
  let now = Date.parse('2026-10-25T10:00:00Z');
  const env = withNeuronBudget({ DB: db, AI: aiFake(calls), MEL_AI_DAILY_NEURON_CAP: '9000' }, { now: () => now });
  // 100k in + 10k out on gpt-oss-120b ≈ 3864 neurons per call.
  await env.AI.run(model, { messages: [] });
  await env.AI.run(model, { messages: [] });
  await env.AI.run(model, { messages: [] });
  await assert.rejects(env.AI.run(model, { messages: [] }), error => error.code === 'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED');
  assert.equal(calls.length, 3);
  const budget = await readNeuronBudget(db, { now });
  assert.ok(budget.neurons > 9000 && budget.refused === 1);
  assert.equal(env.AI.models(), 'list');
  now = Date.parse('2026-10-26T00:01:00Z');
  await env.AI.run(model, { messages: [] });
  assert.equal(calls.length, 4);
});

test('realtime voice bypasses multi-minute PC jobs and never sends internal routing marker to Cloudflare', async () => {
  const db = sqliteD1();
  const cloud = [];
  let pcCalls = 0;
  const env = withNeuronBudget({
    DB: db,
    AI: {run: async (_model, payload) => {
      cloud.push(payload);
      return {response:'Voix disponible',usage:{prompt_tokens:5,completion_tokens:5}};
    }},
  }, {
    localRun: async () => {pcCalls++; return {response:'réponse lente du pc'};},
  });
  const payload = {
    neuron_reserve: true,
    messages: [{role:'user',content:'Bonjour MEL'}],
    max_tokens:120
  };
  const answer = await env.AI.run('@cf/meta/llama-3.1-8b-instruct-fast', payload);
  assert.equal(answer.response, 'Voix disponible');
  assert.equal(pcCalls, 0);
  assert.equal(cloud.length, 1);
  assert.equal(cloud[0].neuron_reserve, undefined);
  assert.deepEqual(cloud[0].messages, payload.messages);
  assert.equal(cloud[0].max_tokens, 120);
  assert.equal(payload.neuron_reserve, true, 'do not mutate caller-owned data');
});

test('an unreadable budget refuses instead of spending', async () => {
  const calls = [];
  const env = withNeuronBudget({ DB: { prepare() { throw new Error('D1 down'); } }, AI: aiFake(calls) });
  await assert.rejects(env.AI.run(model, {}), error => error.code === 'WORKERS_AI_NEURON_BUDGET_UNAVAILABLE');
  assert.equal(calls.length, 0);
});

test('unknown and streamed calls are charged conservatively', () => {
  assert.ok(estimateNeurons('@cf/unknown/model', { prompt: 'x'.repeat(4000) }, new ReadableStream()) > estimateNeurons(model, { prompt: 'x'.repeat(4000) }, { response: 'y' }));
  assert.equal(estimateNeurons('@cf/black-forest-labs/flux-1-schnell', {}, {}), 2000);
});

test('background work stops at its share so the chat keeps a reserve', async () => {
  const db = await sqliteD1();
  const calls = [];
  const now = () => Date.parse('2026-11-02T10:00:00Z');
  const cron = withNeuronBudget({ DB: db, AI: aiFake(calls), MEL_AI_DAILY_NEURON_CAP: '9000' }, { now, background: true });
  const chat = withNeuronBudget({ DB: db, AI: aiFake(calls), MEL_AI_DAILY_NEURON_CAP: '9000' }, { now });
  await cron.AI.run(model, {});
  await cron.AI.run(model, {});
  await assert.rejects(cron.AI.run(model, {}), error => error.code === 'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED');
  await chat.AI.run(model, {});
  assert.equal(calls.length, 3);
});

test('MAX waits for the next UTC day instead of failing missions once its share is spent', async () => {
  const { runAutonomyRuntimeTick } = await import('../src/evolution/autonomy-runtime.js');
  const db = await sqliteD1();
  const env = { DB: db, MEL_AI_DAILY_NEURON_CAP: '9000' };
  const { setAutonomyControl } = await import('../src/evolution/autonomy-control.js');
  await setAutonomyControl(db, { paused: false, actor: 'test', reason: 'test' });
  await readNeuronBudget(db);
  const day = new Date().toISOString().slice(0, 10);
  await db.prepare('INSERT INTO mel_ai_neuron_budget (day, neurons, calls) VALUES (?, 5400, 10)').bind(day).run();
  const result = await runAutonomyRuntimeTick(env);
  assert.equal(result.status, 'AI_BUDGET_EXHAUSTED');
  assert.equal(result.progress.block_reason, 'AI_DAILY_NEURON_BUDGET_EXHAUSTED');
});

test('every Workers AI text model in ModelRegistry has its official neuron rate', async () => {
  const { estimateNeurons } = await import('../src/augmentio/neuron-budget.js');
  const { standardRegistry } = await import('../src/models/ModelRegistry.js');
  const unknownCeiling = estimateNeurons('@cf/unknown/model', { messages: 'x'.repeat(4000) }, { usage: { prompt_tokens: 1000, completion_tokens: 1000 } });
  for (const model of standardRegistry.list().filter(m => String(m.id).startsWith('@cf/'))) {
    const cost = estimateNeurons(model.id, {}, { usage: { prompt_tokens: 1000, completion_tokens: 1000 } });
    assert.ok(cost < unknownCeiling, model.id + ' is charged at the unknown-model ceiling');
  }
  assert.equal(Math.round(estimateNeurons('@cf/zai-org/glm-4.7-flash', {}, { usage: { prompt_tokens: 1e6, completion_tokens: 1e6 } })), 5500 + 36400);
});

test('an owner-granted bonus lets calls through past the cap until spent or expired', async () => {
  const { grantNeuronBonus, readNeuronBonus } = await import('../src/augmentio/neuron-budget.js');
  const db = sqliteD1();
  const t = Date.parse('2026-10-26T10:00:00Z');
  let calls = 0;
  // The initial balance covers one invocation, the grant covers two. Partial grants must never admit a full call.
  const env = withNeuronBudget({ DB: db, MEL_AI_DAILY_NEURON_CAP: '41.9', AI: { run: async () => { calls++; return { response: 'ok', usage: { prompt_tokens: 1000, completion_tokens: 1000 } }; } } }, { now: () => t });
  await env.AI.run('@cf/zai-org/glm-4.7-flash', {});
  await assert.rejects(env.AI.run('@cf/zai-org/glm-4.7-flash', {}), { code: 'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED' });
  await grantNeuronBonus(db, { id: 'owner-2-days', neurons: 83.8, expiresAt: t + 7 * 86_400_000, reason: 'test' });
  await env.AI.run('@cf/zai-org/glm-4.7-flash', {});
  assert.ok(Math.abs((await readNeuronBonus(db, { now: t })).remaining - 41.9) < 1e-8, 'one measured charge remains');
  await env.AI.run('@cf/zai-org/glm-4.7-flash', {});
  assert.equal(await readNeuronBonus(db, { now: t }), null, 'a spent bonus is gone');
  await assert.rejects(env.AI.run('@cf/zai-org/glm-4.7-flash', {}), { code: 'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED' });
  await grantNeuronBonus(db, { id: 'expired', neurons: 50, expiresAt: t - 1 });
  await assert.rejects(env.AI.run('@cf/zai-org/glm-4.7-flash', {}), { code: 'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED' });
  assert.equal(calls, 3);
});

test('text the PC can answer does not spend neurons, and a reserved vote still does', async () => {
  const db = sqliteD1();
  const calls = [];
  const env = withNeuronBudget({
    DB: db,
    AI: aiFake(calls),
    MEL_AI_DAILY_NEURON_CAP: '9000',
  }, {
    now: () => Date.parse('2026-10-26T10:00:00Z'),
    localRun: async () => ({ response: 'réponse du pc', model: 'pc:qwen3:8b', local: true }),
  });
  const local = await env.AI.run(model, { messages: [{ role: 'user', content: 'bonjour' }] });
  assert.equal(local.response, 'réponse du pc');
  assert.equal(calls.length, 0);
  assert.equal((await readNeuronBudget(db, { now: Date.parse('2026-10-26T10:00:00Z') })).neurons, 0);
  await env.AI.run(model, { neuron_reserve: true, messages: [{ role: 'user', content: 'vote' }] });
  await env.AI.run('@cf/bytedance/stable-diffusion-xl-lightning', { prompt: 'cercle' });
  assert.equal(calls.length, 2);
});

test('Moondream vision uses provider token metrics instead of base64 length', () => {
  assert.equal(estimateNeurons('@cf/moondream/moondream3.1-9B-A2B', {
    image: 'data:image/png;base64,' + 'A'.repeat(100_000),
  }, {
    answer: 'Un cercle bleu.',
    metrics: { input_tokens: 1000, output_tokens: 100 },
  }), (1000 * 27273 + 100 * 90909) / 1e6);
});

test('reported zero completion is measured without substituting response length', () => {
  const usage = { prompt_tokens: 1000, completion_tokens: 0, total_tokens: 1000 };
  assert.equal(measureTextNeurons(model, usage), 31.818);
  assert.equal(estimateNeurons(model, { max_tokens: 8192 }, { response: 'x'.repeat(4000), usage }), 31.818);
});

test('strict shared measurement refuses unknown model and malformed usage', () => {
  const valid = { prompt_tokens: 1000, completion_tokens: 500 };
  assert.equal(measureTextNeurons('@cf/unknown/model', valid), null);
  assert.equal(measureTextNeurons('constructor', valid), null);
  for (const usage of [null, [], {}, { ...valid, prompt_tokens: '1000' },
      { ...valid, completion_tokens: -1 }, { ...valid, total_tokens: 1 },
      { ...valid, completion_tokens: 0.1 }, { ...valid, prompt_tokens: Number.MAX_SAFE_INTEGER }]) {
    assert.equal(measureTextNeurons(model, usage), null);
  }
  assert.equal(measureTextNeurons(model, valid), 65.909);
});

test('legacy metered binding uses reported zero output rather than estimating response text', async () => {
  const db = sqliteD1();
  try {
    const t = Date.parse('2026-12-03T10:00:00Z');
    let calls = 0;
    const env = withNeuronBudget({ DB: db, AI: { run: async () => {
      calls++;
      return { response: 'x'.repeat(4000), usage: { prompt_tokens: 1000, completion_tokens: 0 } };
    } } }, { now: () => t });
    await env.AI.run(model, { neuron_reserve: true, messages: [{ role: 'user', content: 'fixture' }] });
    const budget = await readNeuronBudget(db, { now: t });
    assert.equal(budget.neurons, 31.818);
    assert.equal(budget.calls, 1);
    assert.equal(calls, 1);
  } finally { db.close(); }
});

test('strict measurement and historical estimation remain distinct when usage is absent', () => {
  assert.equal(measureTextNeurons(model, undefined), null);
  assert.ok(estimateNeurons(model, { prompt: 'x'.repeat(4000), max_tokens: 100 }) > 0);
});

import {installNeuronCutoverSchema,initializeTrackedNeuronMeter,readNeuronCutover,advanceNeuronCutover,admitTrackedLegacyCall,closeTrackedLegacyCall} from '../src/augmentio/neuron-cutover.js';
const cutoverSha='a'.repeat(40);
async function cutoverFixture(fn) {
 const db=sqliteD1();try{
  await installNeuronCutoverSchema(db);assert.equal((await initializeTrackedNeuronMeter(db,{workerSha:cutoverSha})).kind,'COMMITTED');await fn(db);
 }finally{db.close();}
}
const cutoverEnv=(db,run,sha=cutoverSha)=>withNeuronBudget({DB:db,AI:{run}}, {trackedCutoverSha:sha});
const cloudInput={neuron_reserve:true,messages:[{role:'user',content:'fixture'}]};
const meteredResult={response:'ok',usage:{prompt_tokens:1000,completion_tokens:500}};
const drain=db=>advanceNeuronCutover(db,{workerSha:cutoverSha,expectedRevision:1,target:'DRAINING'});
const ready=db=>advanceNeuronCutover(db,{workerSha:cutoverSha,expectedRevision:2,target:'SHARED_READY'});
test('tracked legacy invocation drains before shared-ready and refuses all new cloud calls',()=>cutoverFixture(async db=>{
 let calls=0,release,entered;
 const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const env=cutoverEnv(db,async()=>{calls++;entered();await gate;return meteredResult;});
 const running=env.AI.run(model,cloudInput);await started;
 assert.equal((await readNeuronCutover(db)).pending,1);
 assert.equal((await drain(db)).kind,'COMMITTED');assert.equal((await ready(db)).kind,'WAIT');
 await assert.rejects(env.AI.run(model,cloudInput),{code:'WORKERS_AI_METER_CUTOVER_BLOCKED'});
 release();await running;assert.equal((await readNeuronCutover(db)).pending,0);
 assert.equal((await ready(db)).phase,'SHARED_READY');assert.equal(calls,1);
 await assert.rejects(env.AI.run(model,cloudInput),{code:'WORKERS_AI_METER_CUTOVER_BLOCKED'});
}));
test('tracked meter rejects wrong worker SHA without calling provider',()=>cutoverFixture(async db=>{
 let calls=0;const env=cutoverEnv(db,async()=>{calls++;return meteredResult;},'b'.repeat(40));
 await assert.rejects(env.AI.run(model,cloudInput),{code:'WORKERS_AI_METER_CUTOVER_BLOCKED'});
 assert.equal(calls,0);assert.equal((await readNeuronCutover(db)).pending,0);
}));
test('ambiguous legacy response prevents shared-ready without auto-expiry',()=>cutoverFixture(async db=>{
 const env=cutoverEnv(db,async()=>{throw Error('transport disconnected');});
 await assert.rejects(env.AI.run(model,cloudInput),/transport disconnected/);
 assert.equal((await drain(db)).kind,'COMMITTED');assert.equal((await ready(db)).kind,'WAIT');assert.equal((await readNeuronCutover(db)).pending,1);
}));
test('legacy estimated-only accounting cannot establish tracked drain',()=>cutoverFixture(async db=>{
 const env=cutoverEnv(db,async()=>({response:'no measured usage'}));await env.AI.run(model,cloudInput);
 assert.equal((await drain(db)).kind,'COMMITTED');assert.equal((await ready(db)).kind,'WAIT');assert.equal((await readNeuronCutover(db)).pending,1);
}));

test('tracked settlement acknowledgement loss cannot duplicate the canonical debit',()=>cutoverFixture(async db=>{
 const t=Date.parse('2026-12-03T10:00:00Z'),day='2026-12-03',id='receipt-1';
 assert.equal((await admitTrackedLegacyCall(db,{workerSha:cutoverSha,id,now:t,day,cap:9000})).kind,'COMMITTED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE mel_neuron_legacy_inflight'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await stmt.run();throw Error('ack lost');}};}};
 const o={workerSha:cutoverSha,id,now:t+1,state:'ACCOUNTED',spent:65.909};
 assert.equal((await closeTrackedLegacyCall(race,o)).kind,'OBSERVED');
 assert.equal((await closeTrackedLegacyCall(db,o)).kind,'OBSERVED');
 assert.equal((await closeTrackedLegacyCall(db,{...o,spent:66})).kind,'WAIT');
 assert.equal((await readNeuronBudget(db,{now:t})).neurons,65.909);
 assert.equal((await readNeuronBudget(db,{now:t})).calls,1);
}));
test('tracked debit and receipt closure roll back together on accounting failure',()=>cutoverFixture(async db=>{
 const t=Date.parse('2026-12-03T10:00:00Z'),day='2026-12-03',id='receipt-2';
 await admitTrackedLegacyCall(db,{workerSha:cutoverSha,id,now:t,day,cap:9000});
 await db.prepare("CREATE TRIGGER deny_debit BEFORE INSERT ON mel_ai_neuron_budget BEGIN SELECT RAISE(ABORT,'test failure'); END").run();
 const o={workerSha:cutoverSha,id,now:t+1,state:'ACCOUNTED',spent:65.909};
 assert.equal((await closeTrackedLegacyCall(db,o)).kind,'WAIT');
 assert.equal((await readNeuronCutover(db)).pending,1);assert.equal((await readNeuronBudget(db,{now:t})).calls,0);
 await db.prepare('DROP TRIGGER deny_debit').run();
 assert.equal((await closeTrackedLegacyCall(db,o)).kind,'COMMITTED');
 assert.equal((await readNeuronBudget(db,{now:t})).calls,1);assert.equal((await readNeuronCutover(db)).pending,0);
}));
test('estimated tracked debit is recorded once but unresolved status prevents cutover',()=>cutoverFixture(async db=>{
 const t=Date.parse('2026-12-03T10:00:00Z'),day='2026-12-03',id='receipt-3';
 await admitTrackedLegacyCall(db,{workerSha:cutoverSha,id,now:t,day,cap:9000});
 const o={workerSha:cutoverSha,id,now:t+1,state:'UNRESOLVED',spent:70};
 assert.equal((await closeTrackedLegacyCall(db,o)).kind,'COMMITTED');
 assert.equal((await closeTrackedLegacyCall(db,o)).kind,'OBSERVED');
 assert.equal((await readNeuronBudget(db,{now:t})).neurons,70);
 assert.equal((await drain(db)).kind,'COMMITTED');assert.equal((await ready(db)).kind,'WAIT');
}));
test('not-sent tracked receipt closes without any debit',()=>cutoverFixture(async db=>{
 const t=Date.parse('2026-12-03T10:00:00Z'),day='2026-12-03',id='receipt-4';
 await admitTrackedLegacyCall(db,{workerSha:cutoverSha,id,now:t,day,cap:9000});
 assert.equal((await closeTrackedLegacyCall(db,{workerSha:cutoverSha,id,now:t+1,state:'NOT_SENT'})).kind,'COMMITTED');
 assert.equal((await readNeuronBudget(db,{now:t})).calls,0);assert.equal((await readNeuronCutover(db)).pending,0);
}));

test('tracked admission serializes competing calls and rechecks daily balance in SQL',()=>cutoverFixture(async db=>{
 const t=Date.parse('2026-12-03T10:00:00Z'),day='2026-12-03',o={workerSha:cutoverSha,now:t,day,cap:100};
 const a=await Promise.all(['one','two'].map(id=>admitTrackedLegacyCall(db,{...o,id})));
 assert.equal(a.filter(x=>x.kind==='COMMITTED').length,1);
 const id=a.find(x=>x.kind==='COMMITTED').id;
 assert.equal((await closeTrackedLegacyCall(db,{workerSha:cutoverSha,id,now:t+1,state:'ACCOUNTED',spent:100})).kind,'COMMITTED');
 assert.equal((await admitTrackedLegacyCall(db,{...o,id:'three'})).kind,'WAIT');
 assert.equal((await readNeuronBudget(db,{now:t})).neurons,100);
}));
test('tracked unresolved debit blocks further admissions across UTC days',()=>cutoverFixture(async db=>{
 const t=Date.parse('2026-12-03T10:00:00Z'),o={workerSha:cutoverSha,now:t,day:'2026-12-03',cap:100,id:'one'};
 assert.equal((await admitTrackedLegacyCall(db,o)).kind,'COMMITTED');
 assert.equal((await closeTrackedLegacyCall(db,{workerSha:cutoverSha,id:'one',now:t+1,state:'UNRESOLVED',spent:50})).kind,'COMMITTED');
 assert.equal((await admitTrackedLegacyCall(db,{...o,id:'two',now:t+86400000,day:'2026-12-04'})).kind,'WAIT');
}));
test('tracked meter never returns success after an unconfirmed accounting write',()=>cutoverFixture(async db=>{
 const env=cutoverEnv(db,async()=>meteredResult);
 await db.prepare("CREATE TRIGGER deny_debit BEFORE INSERT ON mel_ai_neuron_budget BEGIN SELECT RAISE(ABORT,'test failure'); END").run();
 await assert.rejects(env.AI.run(model,cloudInput),{code:'WORKERS_AI_METER_SETTLEMENT_UNCONFIRMED'});
 assert.equal((await readNeuronCutover(db)).pending,1);
 await assert.rejects(env.AI.run(model,cloudInput),{code:'WORKERS_AI_METER_CUTOVER_BLOCKED'});
}));
