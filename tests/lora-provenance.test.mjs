import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoraTrainingPlan, assertAdapterArtifact, assertAdapterActivationEvidence } from '../src/learning/lora-plan.js';
import { runLearningBenchmark } from '../src/learning/benchmark-suite.js';

import { decideAdapterPromotion } from '../src/learning/correction-corpus.js';
import { LearningEngine } from '../src/learning/learning-engine.js';
import { proposeLoraPromotion } from '../src/learning/operator-actions.js';

const digest = (char) => `sha256:${char.repeat(64)}`;
const SUITE_DIGEST = digest('f');

function makePlan(overrides = {}) {
  return createLoraTrainingPlan({
    id: 'mel-lora-provenance-test',
    dataset_digest: digest('1'),
    examples: 50,
    min_measured_gain: 0.02,
    ...overrides,
  });
}

function makeArtifact(plan, overrides = {}) {
  return {
    id: 'adapter-provenance-test',
    digest: digest('a'),
    base_model: plan.base_model,
    runtime_model: plan.runtime_model,
    runtime: plan.runtime,
    size_bytes: 1024,
    rank: plan.rank,
    format: 'safetensors',
    finetune_id: 'mel-test-finetune-provenance',
    dataset_digest: plan.dataset_digest,
    training_manifest_digest: plan.training_manifest_digest,
    ...overrides,
  };
}

function makeApproval(plan, artifact, overrides = {}) {
  return {
    approved: true,
    approval_id: 'approval-provenance-test',
    artifact_id: artifact.id,
    artifact_digest: artifact.digest,
    finetune_id: artifact.finetune_id,
    dataset_digest: plan.dataset_digest,
    training_manifest_digest: plan.training_manifest_digest,
    approved_at: '2026-09-18T08:00:00.000Z',
    ...overrides,
  };
}

function makeEvidence(plan, artifact, overrides = {}) {
  const approval = makeApproval(plan, artifact);
  const baseline = { overall: 0.5, suite_digest: SUITE_DIGEST };
  const candidate = {
    overall: 0.6,
    suite_digest: SUITE_DIGEST,
    artifact_digest: artifact.digest,
    training_manifest_digest: plan.training_manifest_digest,
    dataset_digest: plan.dataset_digest,
    approval_id: approval.approval_id,
    ...overrides,
  };
  return { plan, artifact, approval, baseline, candidate };
}

function hasCode(code) {
  return (error) => error?.code === code;
}

test('generic LoRA artifact validation remains compatible without activation provenance', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  delete artifact.dataset_digest;
  delete artifact.training_manifest_digest;
  const checked = assertAdapterArtifact(artifact);
  assert.equal(checked.dataset_digest, null);
  assert.equal(checked.training_manifest_digest, null);
});

test('LoRA activation fails closed when artifact provenance is missing', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  delete artifact.dataset_digest;
  delete artifact.training_manifest_digest;
  assert.throws(
    () => assertAdapterActivationEvidence(makeEvidence(plan, artifact)),
    hasCode('LORA_ARTIFACT_PROVENANCE_REQUIRED'),
  );
});

test('LoRA activation accepts only exact dataset, manifest, artifact and benchmark provenance', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  const result = assertAdapterActivationEvidence(makeEvidence(plan, artifact));
  assert.equal(result.dataset_digest, plan.dataset_digest);
  assert.equal(result.training_manifest_digest, plan.training_manifest_digest);
  assert.equal(result.benchmark_artifact_digest, artifact.digest);
  assert.equal(result.benchmark_approval_id, 'approval-provenance-test');
  assert.notEqual(plan.training_manifest_digest, plan.dataset_digest);
});

test('LoRA activation fails closed without explicit artifact approval', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  const evidence = makeEvidence(plan, artifact);
  delete evidence.approval;
  assert.throws(
    () => assertAdapterActivationEvidence(evidence),
    hasCode('LORA_ARTIFACT_APPROVAL_REQUIRED'),
  );
});

test('LoRA activation rejects approval for a regenerated artifact', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  const evidence = makeEvidence(plan, artifact);
  evidence.approval.artifact_digest = digest('b');
  assert.throws(
    () => assertAdapterActivationEvidence(evidence),
    hasCode('LORA_ARTIFACT_APPROVAL_ARTIFACT_MISMATCH'),
  );
});

test('LoRA activation rejects a benchmark from another approval', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  assert.throws(
    () => assertAdapterActivationEvidence(makeEvidence(plan, artifact, { approval_id: 'approval-stale' })),
    hasCode('LORA_BENCHMARK_APPROVAL_MISMATCH'),
  );
});

test('LoRA activation rejects a benchmark produced for another artifact', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  assert.throws(
    () => assertAdapterActivationEvidence(makeEvidence(plan, artifact, { artifact_digest: digest('b') })),
    hasCode('LORA_BENCHMARK_ARTIFACT_MISMATCH'),
  );
});

test('LoRA activation rejects stale benchmark manifest provenance', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  assert.throws(
    () => assertAdapterActivationEvidence(makeEvidence(plan, artifact, { training_manifest_digest: digest('c') })),
    hasCode('LORA_BENCHMARK_MANIFEST_MISMATCH'),
  );
});

test('LoRA activation rejects benchmark provenance for another dataset', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  assert.throws(
    () => assertAdapterActivationEvidence(makeEvidence(plan, artifact, { dataset_digest: digest('d') })),
    hasCode('LORA_BENCHMARK_DATASET_MISMATCH'),
  );
});

test('LoRA activation rejects artifact manifest digest confused with dataset digest', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan, { training_manifest_digest: plan.dataset_digest });
  assert.throws(
    () => assertAdapterActivationEvidence(makeEvidence(plan, artifact)),
    hasCode('LORA_TRAINING_MANIFEST_MISMATCH'),
  );
});

test('LoRA activation fails closed when benchmark provenance is missing', () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  const evidence = makeEvidence(plan, artifact);
  delete evidence.candidate.artifact_digest;
  delete evidence.candidate.training_manifest_digest;
  delete evidence.candidate.dataset_digest;
  assert.throws(
    () => assertAdapterActivationEvidence(evidence),
    hasCode('LORA_BENCHMARK_PROVENANCE_REQUIRED'),
  );
});

test('LoRA activation rejects a zero-percent benchmark even when minimum gain is configured to zero', () => {
  const plan = makePlan({ min_measured_gain: 0 });
  const artifact = makeArtifact(plan);
  const evidence = makeEvidence(plan, artifact, { overall: 0 });
  evidence.baseline.overall = 0;
  assert.throws(
    () => assertAdapterActivationEvidence(evidence),
    hasCode('LORA_BENCHMARK_FAILED'),
  );
});

test('learning benchmark emits exact LoRA provenance supplied for the evaluated artifact', async () => {
  const plan = makePlan();
  const artifact = makeArtifact(plan);
  const result = await runLearningBenchmark({
    cases: [{ id: 'provenance-case', domain: 'learning', weight: 1, prompt: 'ok?', rubric: { must_include: ['ok'] } }],
    respond: async () => 'ok',
    metadata: { suite_digest: SUITE_DIGEST, source_sha: 'candidate-test' },
    provenance: {
      artifact_digest: artifact.digest,
      training_manifest_digest: plan.training_manifest_digest,
      dataset_digest: plan.dataset_digest,
      approval_id: 'approval-provenance-test',
    },
  });
  assert.equal(result.overall, 1);
  assert.equal(result.artifact_digest, artifact.digest);
  assert.equal(result.training_manifest_digest, plan.training_manifest_digest);
  assert.equal(result.dataset_digest, plan.dataset_digest);
  assert.equal(result.approval_id, 'approval-provenance-test');
  assert.equal(result.suite_digest, SUITE_DIGEST);
});

function localEvidence() {
  const plan = makePlan();
  return makeEvidence(plan, makeArtifact(plan));
}

async function assertRejectedEverywhere(input) {
  const { baseline, candidate } = input;
  const events = [];
  const engine = new LearningEngine({ memory: { remember: row => events.push(row) } });
  const proposal = proposeLoraPromotion(input);
  assert.equal(proposal.promotable, false);
  assert.equal(proposal.activated, false);
  assert.equal(proposal.receipt, null);
  assert.equal(decideAdapterPromotion({ baseline, candidate, minOverallGain: input.plan.min_measured_gain }).promote, false);
  assert.equal((await engine.evaluateAdapter(input)).promote, false);
  await assert.rejects(engine.activateAdapter(input), error => error.code === proposal.code);
  assert.deepEqual(events.map(row => row.outcome), ['REJECTED']);
}

test('LoRA refuses to propose an overall improvement hiding a domain regression or lost coverage', async () => {
  const input = localEvidence();
  input.baseline.domains = { code: { score: 0.9, cases: 2 }, memory: 0 };
  for (const domains of [
    { code: { score: 0.4, cases: 2 }, memory: 0 },
    { memory: 0.7 }, { code: { score: 0.95, cases: 1 }, memory: 0.3 },
    { code: { score: 0.95, cases: 2 } }, { code: 0.95, memory: 0.3 },
    { code: { score: 0.95, cases: 2 }, memory: 0.3, extra: true },
    undefined, null, [],
  ]) {
    input.candidate.domains = domains;
    await assertRejectedEverywhere(input);
  }
});

test('LoRA rejects non-numeric, out-of-range or ambiguous benchmark fields on either side', async () => {
  for (const value of [true, false, null, '', '0.6', ' ', [], [0.8], {}, -0.01, 1.01, Infinity, NaN]) {
    for (const side of ['baseline', 'candidate']) {
      const input = localEvidence();
      input[side].overall = value;
      await assertRejectedEverywhere(input);
      const fields = localEvidence();
      fields.baseline.domains = { code: 0.6 };
      fields.candidate.domains = { code: 0.7 };
      fields[side].domains.code = { score: value, cases: 1 };
      await assertRejectedEverywhere(fields);
    }
  }
  for (const side of ['baseline', 'candidate']) {
    for (const bad of [{ score: 0.1 }, { passed: 'false' }, { passed: 1 }, { passed: null }, { passed: false }]) {
      const input = localEvidence();
      Object.assign(input[side], bad);
      await assertRejectedEverywhere(input);
    }
  }
});

test('LoRA thresholds cannot be coerced or turn a tie into a measured gain', async () => {
  for (const gain of [-1, 1.01, null, false, '0', [], Infinity, NaN]) {
    assert.throws(() => makePlan({ min_measured_gain: gain }), hasCode('LORA_INVALID_GAIN_THRESHOLD'));
    const input = localEvidence();
    input.plan.min_measured_gain = gain;
    await assertRejectedEverywhere(input);
    assert.equal(decideAdapterPromotion({ ...localEvidence(), maxDomainRegression: gain }).promote, false);
  }
  const tie = localEvidence();
  tie.plan.min_measured_gain = 0;
  tie.candidate.overall = tie.baseline.overall;
  await assertRejectedEverywhere(tie);
});

test('LoRA accepts the same compatible legacy score and inclusive domain threshold at all stages', async () => {
  const input = localEvidence();
  const events = [];
  const engine = new LearningEngine({ memory: { remember: row => events.push(row) } });
  input.baseline.domains = { code: { score: 0.9, cases: 2 }, memory: 0 };
  input.candidate.domains = { memory: 0.2, code: { score: 0.87, cases: 2 } };
  input.baseline.score = input.baseline.overall;
  input.candidate.score = input.candidate.overall;
  delete input.candidate.overall;
  const proposal = proposeLoraPromotion(input);
  assert.equal(proposal.promotable, true);
  assert.equal(proposal.activated, false);
  assert.equal(proposal.receipt.after, 0.6);
  assert.equal((await engine.evaluateAdapter(input)).promote, true);
  assert.equal((await engine.activateAdapter(input)).benchmark.decision.promote, true);
  assert.deepEqual(events.map(row => row.score), [0.6, 0.6]);
});

test('LoRA refuses fixtures, incomplete measurements and a changed benchmark case', async () => {
  const input = localEvidence();
  const measured = async (source, correct) => runLearningBenchmark({
    cases: [{ id: 'a', domain: 'code', prompt: 'two plus two', weight: 1, rubric: { must_include: ['4'] } }],
    measurementSource: source, respond: async () => correct ? '4' : '9',
    metadata: { suite_digest: SUITE_DIGEST },
  });
  const a = await measured('MODEL', false);
  const b = await measured('MODEL', true);
  Object.assign(input.baseline, a);
  const candidate = { ...input.candidate };
  const set = row => { input.candidate = { ...row, ...candidate, overall: row.overall }; };
  assert.ok(b.overall > a.overall);
  set(b);
  assert.equal(proposeLoraPromotion(input).promotable, true);
  set(await measured('FIXTURE', true));
  await assertRejectedEverywhere(input);
  for (const alter of [
    x => { x.chat_measurement.records[0].source = 'UNAVAILABLE'; },
    x => { x.chat_measurement.records.length = 0; },
    x => { x.cases[0].id = 'different'; },
    x => { x.cases[0].error = 'INCOMPLETE'; },
    x => { x.cases[0].score = 0; },
    x => { x.cases[0].weight = 2; },
    x => { x.case_count = 0; },
  ]) {
    const changed = structuredClone(b);
    alter(changed);
    set(changed);
    await assertRejectedEverywhere(input);
  }
});

test('LoRA compares the decimal thresholds in the receipt without a rounding tolerance', () => {
  const baseline = { overall: 0.01, domains: { code: 0.04 } };
  const candidate = { overall: 0.03, domains: { code: 0.01 } };
  const decision = decideAdapterPromotion({ baseline, candidate });
  assert.equal(decision.promote, true);
  assert.equal(decision.overall_gain, 0.02);
  assert.equal(decideAdapterPromotion({ baseline, candidate: { ...candidate, overall: 0.029999999999999995 } }).promote, false);
  assert.equal(decideAdapterPromotion({ baseline, candidate: { ...candidate, domains: { code: 0.009999999999999998 } } }).promote, false);
  assert.equal(decideAdapterPromotion({ baseline: { overall: 1e-10 }, candidate: { overall: 0.02 } }).promote, false);
});
