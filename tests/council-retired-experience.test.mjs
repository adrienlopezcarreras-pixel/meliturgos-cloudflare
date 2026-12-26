import test from 'node:test';
import assert from 'node:assert/strict';
import { BOOTSTRAP_CORRECTIONS } from '../src/learning/bootstrap-corrections.js';
import { LearningEngine } from '../src/learning/learning-engine.js';
import { buildTrainingCorpus } from '../src/learning/correction-corpus.js';
import { canonicalLoraLessons, canonicalLoraRows, CANONICAL_LORA_DATASET_VERSION } from '../src/learning/lora-canonical-dataset.js';
import { selectRelevantOperationalExperience } from '../src/api/native-chat-evidence.js';
import { MentorMemoryRepository } from '../src/learning/mentor-memory.js';
import { RETIRED_COUNCIL_EXPERIENCE_IDS, isRetiredCouncilExperience } from '../src/learning/retired-council-experience.js';
import { loraRequestFromObservation } from '../src/learning/lora-objective-observer.js';
import { buildMelOperatingManualPrompt } from '../src/identity/mel-operating-manual.js';

const obsolete = 'bootstrap-evolution-gap-module-lab-20260916';
const good = 'bootstrap-canonical-cleanup-handoff-20260916';
const byId = id => BOOTSTRAP_CORRECTIONS.find(row => row.id === id);

test('archived Council corrections stay auditable but are excluded from SFT, preference and LoRA', async () => {
  const row = byId(obsolete);
  assert.ok(row.validated);
  const engine = new LearningEngine({ memory: { recent: async () => [{ evidence: row }] } });
  assert.ok((await engine.corrections()).some(x => x.id === obsolete));
  const bundle = await engine.trainingBundle();
  assert.ok(!bundle.sft.some(x => x.id === obsolete));
  assert.ok(!bundle.preference.some(x => x.id === obsolete));
  assert.deepEqual(bundle.rejected_records.find(x => x.id === obsolete), { id: obsolete, reason: 'RETIRED_COUNCIL_EXPERIENCE' });
  assert.ok(!canonicalLoraLessons().some(x => x.id === obsolete));
  assert.ok(!canonicalLoraRows().some(x => x.lesson_id === obsolete));
  assert.ok(canonicalLoraRows().length >= 50);
  assert.notEqual(CANONICAL_LORA_DATASET_VERSION, 'mel-canonical-lora-50-v1');
});

test('retrieval cannot promote a known retired correction through contextual or direct rows', () => {
  const row = byId(obsolete);
  const keep = byId(good);
  assert.ok(keep);
  const result = selectRelevantOperationalExperience('Council Module Lab', [row, keep], [{ id: 'correction:'+obsolete, lesson: row.after }]);
  assert.deepEqual(result.map(x => x.id), [good]);
});

test('stored correction remains readable for audit, but never appears in mentor prompt retrieval', async () => {
  const repo = new MentorMemoryRepository(null);
  await repo.remember({ id: 'correction:'+obsolete, kind: 'TEACHER_CORRECTION', goal: 'Council Module Lab', lesson: byId(obsolete).after, evidence: byId(obsolete), outcome: 'SUCCEEDED' });
  assert.ok((await repo.recent({ kind: 'TEACHER_CORRECTION' })).some(x => x.id === 'correction:'+obsolete));
  assert.ok(!(await repo.context('Council Module Lab')).some(x => x.id === 'correction:'+obsolete));
});

test('historical references alone do not retire useful protections', () => {
  const row = byId('codex-retired-model-stale-routing-20261217');
  assert.ok(row.validated);
  assert.equal(buildTrainingCorpus([row]).accepted, 1);
});


test('all reviewed retired identities are archived, excluded from both training paths, and reject wrapped copies', async () => {
  const engine = new LearningEngine({ memory: { recent: async () => [] } });
  const archive = await engine.corrections();
  const bundle = await engine.trainingBundle();
  const active = new Set(canonicalLoraRows().map(x => x.lesson_id));
  assert.equal(new Set(RETIRED_COUNCIL_EXPERIENCE_IDS).size, RETIRED_COUNCIL_EXPERIENCE_IDS.length);
  for (const id of RETIRED_COUNCIL_EXPERIENCE_IDS) {
    assert.equal(archive.filter(x => x.id === id).length, 1, id);
    assert.ok(!bundle.sft.some(x => x.id === id), id);
    assert.ok(!bundle.preference.some(x => x.id === id), id);
    assert.ok(!active.has(id), id);
    assert.ok(isRetiredCouncilExperience({id:'wrapped',evidence:JSON.stringify({id})}), id);
  }
  assert.ok(!isRetiredCouncilExperience({id:'unrelated',lesson:'Council historique refusé'}));
});

test('old LoRA corpus version cannot be reused for a current training request', () => {
  const rows = canonicalLoraRows();
  const result = loraRequestFromObservation({ decision:'TRAIN_AGENTIC', reason:'gap' }, {
    dataset:{ version:'mel-canonical-lora-50-v1', rows }, example:{ input:'test', expected:'proof' }
  });
  assert.equal(result.code, 'LORA_REQUEST_CORPUS_INCOMPATIBLE');
});


test('priority operating manual rejects retired authority, including direct experience injection', () => {
  const row = byId(obsolete);
  const prompt = buildMelOperatingManualPrompt({ experience: [row, byId(good)] });
  assert.ok(!prompt.includes(row.after));
  assert.ok(prompt.includes(good));
  assert.match(prompt, /Les consultations collégiales automatiques sont retirées/);
  assert.match(prompt, /Conserver les refus et preuves négatives/);
  assert.match(prompt, /STOP, les autorisations du propriétaire/);
});

test('retired Council tuning is neither proposed nor used to claim comparable measured gains', async () => {
  const { sanitizeInferenceSettings, proposeNeighborSettings, chooseBestSettings } = await import('../src/learning/inference-adaptation.js');
  const current = { temperature: 0.4 };
  const old = { temperature: 0.2, council_min_responses: 4 };
  assert.ok(!('council_min_responses' in sanitizeInferenceSettings(old)));
  assert.ok(!('council_min_responses' in proposeNeighborSettings(old, { errors: ['code regression'] })));
  const oldTrials = Array.from({ length: 3 }, () => ({ settings: old, score: 1 }));
  assert.equal(chooseBestSettings(oldTrials, { current }).reason, 'INSUFFICIENT_TRIALS');
  const currentTrials = Array.from({ length: 3 }, () => ({ settings: { temperature: 0.3 }, score: 0.8 }));
  const decision = chooseBestSettings([...oldTrials, ...currentTrials], { current });
  assert.equal(decision.candidate.temperature, 0.3);
});

test('experience retrieval rejects wrapped archived Council records but preserves audit visibility', async () => {
  const repo = new MentorMemoryRepository(null);
  await repo.remember({ id: 'legacy-wrapper', kind: 'EXPERIENCE', goal: 'Council Module Lab', lesson: byId(obsolete).after, evidence: { ...byId(obsolete), validated: true }, outcome: 'SUCCEEDED' });
  assert.ok((await repo.recent({ kind: 'EXPERIENCE' })).some(x => x.id === 'legacy-wrapper'));
  const result = await repo.experienceContext('Council Module Lab');
  assert.ok(![...result.validated, ...result.observations].some(x => x.id === 'legacy-wrapper'));
});
