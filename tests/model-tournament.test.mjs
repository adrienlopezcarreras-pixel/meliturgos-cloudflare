import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runModelTournament, rankedStreamModels, resetRankedModelCache, tournamentCandidates } from '../src/models/model-tournament.js';
import { streamModelCandidates } from '../src/api/chat-stream.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const answers = {
  good: m => /prix\(17\)/.test(m) ? 'B 391' : /plan/.test(m) ? '1. a\n2. b\n3. c\n4. d' : 'VIOLETTE-58',
  half: m => /prix\(17\)/.test(m) ? 'B 391' : 'je ne sais pas',
  down: () => { throw Object.assign(new Error('x'), { code: 'MODEL_UNAVAILABLE' }); },
};

test('the weekly tournament ranks models by correctness on MEL tasks, then the chat follows it', async () => {
  resetRankedModelCache();
  const db = sqliteD1();
  const behaviour = { '@cf/a/strong': 'good', '@cf/b/weak': 'half', '@cf/c/dead': 'down' };
  const env = { DB: db, AI: { async run(model, input) { return { response: answers[behaviour[model]](input.messages.at(-1).content) }; } } };
  const result = await runModelTournament(env, { models: Object.keys(behaviour) });
  assert.deepEqual(result.ranking.map(r => [r.model, r.passed]), [['@cf/a/strong', 3], ['@cf/b/weak', 1], ['@cf/c/dead', 0]]);
  const order = await rankedStreamModels(env);
  assert.deepEqual(order.slice(0, 2), ['@cf/a/strong', '@cf/b/weak']);
  assert.equal(order.includes('@cf/c/dead'), false, 'a model that passed nothing is not used');
  assert.equal(streamModelCandidates([{ content: 'hi' }], {}, order)[0], '@cf/a/strong');
});

test('without any tournament yet, the static free-model order applies', async () => {
  resetRankedModelCache();
  const order = await rankedStreamModels({ DB: sqliteD1() });
  assert.equal(order[0], '@cf/openai/gpt-oss-120b');
});

test('extra candidates come from configuration, ids validated', () => {
  const list = tournamentCandidates({ MEL_MODEL_CANDIDATES: '@cf/new/model-x, not a model, @cf/qwen/qwen3.8-27b' });
  assert.ok(list.includes('@cf/new/model-x') && list.includes('@cf/qwen/qwen3.8-27b'));
  assert.equal(list.includes('not a model'), false);
});

test('the daily cron schedules the Monday tournament', async () => {
  const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const i = source.indexOf('const tasks = dailySelfAuditCron');
  assert.ok(source.indexOf('runModelTournament(env)', i) > i);
});

test('debugging requires the correct fix and result, with fresh rankings isolated by database', async () => {
  const DB = sqliteD1();
  const other = { DB: sqliteD1() };
  const env = { DB, AI: { async run(model, { messages }) {
    const question = messages[0].content;
    if (model.endsWith('/good')) return { output_text: answers.good(question) };
    if (model.endsWith('/cut')) return { output_text: answers.good(question), finish_reason:'length' };
    return { response: /prix/.test(question) ? 'A 391' : /plan/.test(question) ? '4. fin' : 'Pas VIOLETTE-58' };
  } } };
  const initial = await rankedStreamModels(env);
  const models = ['@cf/test/good', '@cf/test/wrong', '@cf/test/cut'];
  const { ranking } = await runModelTournament(env, { models });
  assert.deepEqual(ranking.map(row => row.passed), [3,0,0]);
  assert.equal((await rankedStreamModels(env))[0], models[0]);
  assert.deepEqual(await rankedStreamModels(other), initial);
});

test('the metered tournament scores the named model and refuses substituted PC output', async t => {
  const { withNeuronBudget, readNeuronBudget } = await import('../src/augmentio/neuron-budget.js');
  const DB = sqliteD1();
  t.after(() => DB.close());
  let local = 0;
  const env = withNeuronBudget({ DB, AI:{ async run(model, input) {
    assert.equal(input.neuron_reserve, undefined);
    return { response:answers.good(input.messages[0].content), local:model.endsWith('/substituted') };
  } } }, {localRun:async () => { local++; return null; }});
  const result = await runModelTournament(env,{models:['@cf/test/first','@cf/test/substituted']});
  assert.equal(local,0);
  assert.deepEqual(result.ranking.map(r => r.passed),[3,0]);
  assert.equal((await readNeuronBudget(DB)).calls,6);
});
