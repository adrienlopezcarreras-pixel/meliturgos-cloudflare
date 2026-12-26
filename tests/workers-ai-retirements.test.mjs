import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { isRetiredWorkersAIModel, WORKERS_AI_RETIRED_20261120 as retired } from '../src/models/workers-ai-retirements.js';
import { ALLOWED_MODELS, DEFAULT_CONVERSATION_MODEL } from '../src/core/config.js';
import { ModelRegistry, standardRegistry, preferTopModels, topModelIds } from '../src/models/ModelRegistry.js';
import { streamModelCandidates, STREAM_MODELS, streamChatResponse } from '../src/api/chat-stream.js';
import { resolveProfessorChatInferenceRoute } from '../src/api/native-chat.js';
import { freeCouncilCatalog, runCouncilReview } from '../src/evolution/council-review.js';
import { createLoraTrainingPlan, CLOUDFLARE_LORA_RUNTIME_MODELS } from '../src/learning/lora-plan.js';
import { measureTextNeurons, withNeuronBudget, readNeuronBudget } from '../src/augmentio/neuron-budget.js';
import { tournamentCandidates, rankedStreamModels, runModelTournament } from '../src/models/model-tournament.js';

const old = '@cf/nvidia/nemotron-3-120b-a12b';
const active = '@cf/google/gemma-4-26b-a4b-it';
const config = { MEL_MODEL_CANDIDATES:retired.join(','), MEL_TOP_MODELS:old, MEL_STREAM_MODEL:old };

test('the official removal inventory is excluded from all selectable catalogs, even after configuration overrides', () => {
  const directive = readFileSync('docs/WORKERS_AI_DEPRECATION_20261106.md', 'utf8');
  assert.equal(new Set(retired).size, 24);
  for (const id of retired) assert.ok(directive.includes(id), id);
  const automatic = [
    ...standardRegistry.list().map(row => row.id), ...ALLOWED_MODELS, DEFAULT_CONVERSATION_MODEL,
    ...STREAM_MODELS.map(row => row.id), ...streamModelCandidates([], config, [old, active]),
    ...tournamentCandidates(config), ...topModelIds(config), ...freeCouncilCatalog(config),
    ...CLOUDFLARE_LORA_RUNTIME_MODELS,
  ];
  assert.deepEqual(automatic.filter(isRetiredWorkersAIModel), []);
  assert.deepEqual(streamModelCandidates([], config, [old, active]), [active]);
  assert.deepEqual(preferTopModels([{ id:old }, { id:active }], config), [{ id:active }]);
  assert.equal(freeCouncilCatalog(config).length, 4);
  const stale = new ModelRegistry([{ id:'alias', model_id:old, capabilities:['CODE'], enabled:true }]);
  assert.equal(stale.update('alias', { enabled:true }).enabled, false);
  assert.deepEqual(stale.modelsByCapability('CODE'), []);
});

test('Professor Code stays local while the independent CODE registry retains the current tariff', () => {
  const code = resolveProfessorChatInferenceRoute({ surface:'mel-full', requested_mode:'code', role:'developer' });
  assert.equal(code.model, 'mimo-v2.6:9b-q4_K_M');
  assert.ok(standardRegistry.get(active).capabilities.includes('CODE'));
  const usage = { prompt_tokens:1000, completion_tokens:1000 };
  assert.equal(measureTextNeurons(active, usage), 36.364);
  assert.equal(measureTextNeurons(old, usage), 181.819);
});

test('stale saved tournament results cannot revive a retired model', async t => {
  const DB = sqliteD1();
  t.after(() => DB.close());
  let calls = 0;
  const env = { DB, AI:{ run:async () => { calls++; } } };
  const tournament = await runModelTournament(env, { models:[old], now:() => 100 });
  assert.deepEqual(tournament.ranking, []);
  assert.equal(calls, 0);
  await DB.prepare('INSERT INTO model_tournament VALUES(1,?,9999,3,3,0,?)').bind(old,'[]').run();
  assert.ok(!(await rankedStreamModels(env)).includes(old));
});

test('retired models are stopped before provider dispatch, PC substitution and metering', async t => {
  const DB = sqliteD1();
  t.after(() => DB.close());
  let calls = 0;
  const run = async () => { calls++; return { response: 'unexpected' }; };
  const env = withNeuronBudget({ DB, AI:{ run } }, { localRun:run });
  for (const model of retired) {
    await assert.rejects(env.AI.run(' '+model.toUpperCase()+' ', { messages:[{role:'user', content:'test'}] }),
      { code:'WORKERS_AI_MODEL_RETIRED', status:410 });
  }
  const response = await streamChatResponse({ env:{AI:{run}}, messages:[], model:old }).text();
  assert.match(response, /WORKERS_AI_MODEL_RETIRED/);
  assert.equal(calls, 0);
  assert.equal((await readNeuronBudget(DB)).calls, 0);
});

test('a pinned retired Council seat yields no vote, never a substitute or an approval', async () => {
  const calls = [];
  const env = { AI:{ run:async model => {
    calls.push(model);
    return { response: JSON.stringify({ verdict:'APPROVE', summary:'fixture', blocking:[] }) };
  } } };
  const result = await runCouncilReview(env, { diff:'diff --git a/src/sample.js b/src/sample.js\n+export const n = 1;', models:[old, active] });
  assert.deepEqual(calls, [active]);
  assert.equal(result.decision, 'INSUFFICIENT_REVIEWERS');
  assert.equal(result.reviews.find(r => r.model === old)?.error, 'WORKERS_AI_MODEL_RETIRED');
});

test('the three retired LoRA bases never become trainable or compatible by changing the catalog', () => {
  const python = readFileSync('scripts/create-lora-plan.py','utf8');
  for (const [base_model, runtime_model] of [
    ['google/gemma-7b-it', '@cf/google/gemma-7b-it-lora'],
    ['google/gemma-2b-it', '@cf/google/gemma-2b-it-lora'],
    ['meta-llama/Llama-2-7b-chat-hf', '@cf/meta-llama/llama-2-7b-chat-hf-lora']
  ]) {
    const plan = createLoraTrainingPlan({ base_model, runtime_model, dataset_digest:'sha256:'+'1'.repeat(64), examples:1000 });
    assert.equal(plan.readiness.ready_for_training, false);
    assert.equal(plan.readiness.cloudflare_inference_compatible, false);
    assert.ok(!python.includes(runtime_model));
  }
});

test('retired-model references stay confined to the exclusion list, historical rates and non-executing metadata', async () => {
  const { readdirSync } = await import('node:fs');
  const locations = [];
  for (const root of ['src', 'scripts', 'migrations', '.github/workflows']) {
    for (const path of readdirSync(root, { recursive:true })) {
      if (!/\.(?:[cm]?js|ts|sql|py|ya?ml|ps1)$/.test(path)) continue;
      const body = readFileSync(root + '/' + path,'utf8').toLowerCase();
      if (retired.some(id => body.includes(id.toLowerCase()))) locations.push(root + '/' + path.replaceAll('\\', '/'));
    }
  }
  const permitted = new Set([
    '.github/workflows/deploy-cloudflare-release.yml',
    '.github/workflows/workers-ai-zero-cost-proof-refresh.yml',
    'src/augmentio/neuron-budget.js',
    'src/evolution/max2-neuron-contract-lab.js',
    'src/models/workers-ai-retirements.js',
  ]);
  assert.deepEqual(locations.filter(path => !permitted.has(path)), []);
});

test('the retirement lesson is validated exactly once in the development corpus', async () => {
  const { BOOTSTRAP_CORRECTIONS } = await import('../src/learning/bootstrap-corrections.js');
  const { validateAgentExperience } = await import('../src/learning/agent-xp-protocol.js');
  const rows = BOOTSTRAP_CORRECTIONS.filter(row => row.id === 'codex-retired-model-stale-routing-20261217');
  assert.equal(rows.length, 1);
  assert.equal(validateAgentExperience(rows[0]).ok, true);
});
