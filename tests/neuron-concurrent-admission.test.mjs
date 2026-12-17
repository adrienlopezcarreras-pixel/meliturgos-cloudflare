import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { estimateNeurons, grantNeuronBonus, readNeuronBonus, readNeuronBudget, withNeuronBudget } from '../src/augmentio/neuron-budget.js';
import { withRuntimeNeuronMeter } from '../src/augmentio/neuron-meter-entry.js';

const model = '@cf/openai/gpt-oss-120b';
const request = { prompt: 'one!', max_tokens: 1000, stream: true };
const cost = estimateNeurons(model, request);
const exhausted = { code:'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED' };
const utc = Date.parse('2026-12-17T23:59:58Z');
const day = '2026-12-17';
const now = () => utc;
function fixture(t) {
  const db = sqliteD1();
  t.after(() => db.close());
  return db;
}

test('concurrent Worker requests cannot admit the same remaining estimated neurons', async t => {
  const DB = fixture(t);
  let calls = 0;
  const AI = { run: async () => { calls++; return new ReadableStream(); } };
  const makeRequest = () => withRuntimeNeuronMeter({ DB, AI, MEL_AI_DAILY_NEURON_CAP: 210 }, { now }).AI.run(model, request);
  const responses = await Promise.allSettled(Array.from({ length: 60 }, makeRequest));
  assert.equal(calls, 3);
  assert.equal(responses.filter(r => r.status === 'fulfilled').length, 3);
  assert.equal(responses.filter(r => r.reason?.code === exhausted.code).length, 57);
  const budget = await readNeuronBudget(DB, { now: utc });
  assert.equal(budget.calls, 3);
  assert.equal(budget.refused, 57);
  assert.ok(Math.abs(budget.neurons - cost * 3) < 1e-8);
});

test('in-flight background reservation blocks another cron but keeps room for chat and settles on original UTC day', async t => {
  const DB = fixture(t);
  let resolve, entered, time = utc;
  const open = new Promise(r => entered = r);
  const response = new Promise(r => resolve = r);
  const config = { DB, MEL_AI_DAILY_NEURON_CAP: 150 };
  const cron = withNeuronBudget({ ...config, AI: { run() { entered(); return response; } } }, { background:true, now:() => time });
  const ai = withNeuronBudget({ ...config, AI:{ run:async () => new ReadableStream() } }, { now });
  const running = cron.AI.run(model, { ...request, stream: false });
  await open;
  assert.equal((await readNeuronBudget(DB, { now: utc })).neurons, cost);
  await assert.rejects(cron.AI.run(model, request), exhausted);
  await ai.AI.run(model, request);
  time += 3000;
  resolve({ response:'ok', usage:{ prompt_tokens:1, completion_tokens:1 } });
  await running;
  const budget = await readNeuronBudget(DB, { now: utc });
  assert.equal(budget.calls, 2);
  assert.ok(Math.abs(budget.neurons - cost - 0.1) < 1e-8);
  assert.equal((await readNeuronBudget(DB, { now: time })).neurons, 0);
});

test('one approved reserve cannot pay for two simultaneous requests or be overdrawn', async t => {
  const DB = fixture(t);
  let calls = 0;
  const env = withNeuronBudget({ DB, MEL_AI_DAILY_NEURON_CAP: 100, AI:{ run:async () => { calls++; return new ReadableStream(); } } }, { now });
  await readNeuronBudget(DB, { now: utc });
  await DB.prepare('INSERT INTO mel_ai_neuron_budget(day,neurons) VALUES (?,100)').bind(day).run();
  await grantNeuronBonus(DB, { id:'fixture', neurons:80, expiresAt:utc+10000 });
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => env.AI.run(model, request)));
  assert.equal(calls, 1);
  assert.equal(results.filter(r => r.reason?.code === exhausted.code).length, 11);
  assert.equal((await readNeuronBonus(DB, { now: utc })).remaining, 80 - cost);
  assert.equal((await readNeuronBudget(DB, { now: utc })).neurons, 100 + cost);
});

test('cannot spend a partial balance, including the very first call', async t => {
  const DB = fixture(t);
  let calls = 0;
  const env = withNeuronBudget({ DB, MEL_AI_DAILY_NEURON_CAP: 10, AI:{ run:async () => { calls++; } } }, { now });
  await assert.rejects(env.AI.run(model, request), exhausted);
  const counters = await readNeuronBudget(DB, { now: utc });
  assert.equal(calls, 0);
  assert.deepEqual([counters.neurons, counters.calls, counters.refused], [0, 0, 1]);
});

test('reservation failures and lost acknowledgements never start external inference', async t => {
  for (const committed of [false, true]) {
    const db = fixture(t);
    const DB = { prepare(sql) {
      const stmt = db.prepare(sql);
      if (sql.includes('INSERT INTO mel_ai_neuron_budget(day, neurons, calls)')) {
        const run = stmt.run.bind(stmt);
        stmt.run = async () => { if (committed) await run(); throw Error('lost D1 acknowledgement'); };
      }
      return stmt;
    } };
    let calls = 0;
    const env = withNeuronBudget({ DB, AI:{ run:async () => { calls++; } } }, { now });
    await assert.rejects(env.AI.run(model, request), { code:'WORKERS_AI_NEURON_BUDGET_UNAVAILABLE' });
    assert.equal(calls, 0);
    assert.equal((await readNeuronBudget(db, { now:utc })).neurons, committed ? cost : 0);
  }
});

test('definite cancellation before send returns the exact reservation, including the bonus', async t => {
  const db = fixture(t);
  await readNeuronBudget(db, { now: utc });
  await db.prepare('INSERT INTO mel_ai_neuron_budget(day,neurons) VALUES (?,100)').bind(day).run();
  await grantNeuronBonus(db, { id:'fixture', neurons:80, expiresAt:utc+10000 });
  const ac = new AbortController();
  const DB = { ...db, async batch(stmts) { const result = await db.batch(stmts); ac.abort(); return result; } };
  let calls = 0;
  const env = withNeuronBudget({ DB, MEL_AI_DAILY_NEURON_CAP:100, AI:{ run:async () => { calls++; } } }, { now });
  await assert.rejects(env.AI.run(model, request, { signal:ac.signal }), { name:'AbortError' });
  assert.equal(calls, 0);
  assert.equal((await readNeuronBonus(db, { now:utc })).remaining, 80);
  const counters = await readNeuronBudget(db, { now:utc });
  assert.deepEqual([counters.neurons, counters.calls], [100, 0]);
});

test('ambiguous model failure keeps the debit, failed settlement never returns a success', async t => {
  const DB = fixture(t);
  const config = { DB, AI:{ run:async () => { throw Error('disconnected'); } } };
  await assert.rejects(withNeuronBudget(config, { now }).AI.run(model, request), /disconnected/);
  assert.equal((await readNeuronBudget(DB, { now:utc })).neurons, cost);
  await DB.prepare("CREATE TRIGGER deny_refund BEFORE UPDATE OF neurons ON mel_ai_neuron_budget WHEN NEW.neurons < OLD.neurons BEGIN SELECT RAISE(ABORT,'no refund'); END").run();
  const env = withNeuronBudget({ DB, AI:{ run:async () => ({usage:{prompt_tokens:2, completion_tokens:1}}) } }, { now });
  await assert.rejects(env.AI.run(model, request), { code:'WORKERS_AI_METER_SETTLEMENT_UNCONFIRMED' });
  assert.equal((await readNeuronBudget(DB, { now:utc })).neurons, 2 * cost);
});

test('vision reserves the image allowance irrespective of transport encoding and settles reported usage', async t => {
  const DB = fixture(t);
  const env = withNeuronBudget({ DB, AI:{ run:async () => {
    assert.equal((await readNeuronBudget(DB, { now:utc })).neurons, 2000);
    return { result:{ metrics:{ input_tokens:1000, output_tokens:100 } } };
  } } }, { now });
  await env.AI.run('@cf/moondream/moondream3.1-9B-A2B', { image:'data:image/png;base64,' + 'A'.repeat(1_000_000) });
  assert.equal((await readNeuronBudget(DB, { now:utc })).neurons, (1000 * 27273 + 100 * 90909) / 1e6);
});

test('missing or malformed usage cannot credit the daily balance', async t => {
  const DB = fixture(t);
  for (const usage of [undefined, {prompt_tokens:2, completion_tokens:-1}, {prompt_tokens:1,completion_tokens:1,total_tokens:1}]) {
    const env = withNeuronBudget({ DB, AI:{ run:async () => ({ response:'ok', usage }) } }, { now });
    await env.AI.run(model, { ...request, stream:false });
  }
  assert.ok(Math.abs((await readNeuronBudget(DB, { now:utc })).neurons - 3 * cost) < 1e-8);
});

test('the atomic reservation rule is validated once in the development corpus', async () => {
  const { BOOTSTRAP_CORRECTIONS } = await import('../src/learning/bootstrap-corrections.js');
  const { validateAgentExperience } = await import('../src/learning/agent-xp-protocol.js');
  const rows = BOOTSTRAP_CORRECTIONS.filter(row => row.id === 'codex-atomic-cloud-reservation-20261217');
  assert.equal(rows.length, 1);
  assert.equal(validateAgentExperience(rows[0]).ok, true);
});
