import test from 'node:test';
import assert from 'node:assert/strict';
import { readPinnedCoderIssueStats, readPinnedVerifiedCoderSuccesses } from '../src/learning/max2-coder-feedback.js';
import { LOCAL_PC_MODEL, LOCAL_PC_CODER_MODEL } from '../src/models/local-pc-model.js';

test('persistent coder outcomes cannot pool distinct digests of the same model', async () => {
  const model = LOCAL_PC_CODER_MODEL;
  const pins = ['a', 'b'].map(c => ({ model, modelDigest: c.repeat(64) }));
  const observations = [], successes = [];
  for (const [i, pin] of pins.entries()) {
    const operationId = 'local-' + String(i + 1).repeat(64);
    const common = { ...pin, operationId, resultDigest: 'c'.repeat(64), baseCandidateSha: 'd'.repeat(40) };
    observations.push({ id: 'max2-coder-' + operationId, evidence_json: JSON.stringify({ ...common, schema: 'mel.max2.coder-observation/v1', issue: 'PARSED', validation: { validated: false } }) });
    successes.push({ id: 'max2-verified-' + operationId, evidence_json: JSON.stringify({ ...common, schema: 'mel.max2.verified-coder-outcome/v1', candidateSha: 'e'.repeat(40), candidateBranch: 'candidate/test', runId: i + 1 }) });
  }
  const db = { prepare() { return { bind(kind, outcome) { return { async all() { return { results: outcome === 'OBSERVED' ? observations : successes }; } }; } }; } };
  for (const pin of pins) {
    assert.deepEqual((await readPinnedCoderIssueStats(db, [pin])).get(model), { observations: 1, rejections: 0 });
    assert.equal((await readPinnedVerifiedCoderSuccesses(db, [pin])).get(model), 1);
  }
  for (const ambiguous of [pins, [pins[0], pins[0]]]) {
    assert.equal((await readPinnedCoderIssueStats(db, ambiguous)).size, 0);
    assert.equal((await readPinnedVerifiedCoderSuccesses(db, ambiguous)).size, 0);
  }
});


test('pinned implementation remains on the coder despite poorer observed outcomes', async () => {
  const { recommendPinnedAdaptiveModel } = await import('../src/evolution/max2-adaptive-model-selector.js');
  const modelSpecs = [LOCAL_PC_CODER_MODEL, LOCAL_PC_MODEL].map((model, i) => ({ model, modelDigest: (i ? 'b' : 'a').repeat(64), deviceId: 'pc-1' }));
  const rows = [];
  for (const [i, spec] of modelSpecs.entries()) for (let j = 0; j < 10; j++) {
    const operationId = 'local-' + (i * 10 + j + 1).toString(16).padStart(64, '0');
    rows.push({ id: 'max2-coder-' + operationId, evidence_json: JSON.stringify({ ...spec, operationId, resultDigest: 'c'.repeat(64), schema: 'mel.max2.coder-observation/v1', issue: i === 0 ? 'SYNTAX' : 'PARSED', validation: { validated: false } }) });
  }
  const db = { prepare() { return { bind() { return { async all() { return { results: [...rows, ...rows] }; } }; } }; } };
  const coderIssueStats = await readPinnedCoderIssueStats(db, modelSpecs);
  assert.deepEqual(coderIssueStats.get(LOCAL_PC_CODER_MODEL), { observations: 10, rejections: 10 });
  assert.deepEqual(coderIssueStats.get(LOCAL_PC_MODEL), { observations: 10, rejections: 0 });
  const readiness = { ok: true, execution_policy: 'LOCAL_ONLY', device_id: 'pc-1', profile: 'light', adaptive_telemetry: { cpu_percent: 5, free_ram_mb: 4096, active_jobs: 0, observed_at: Date.now(), gpu_available: false } };
  const args = { readiness, modelSpecs, phase: 'IMPLEMENT' };
  assert.equal((await recommendPinnedAdaptiveModel(args)).model, LOCAL_PC_CODER_MODEL);
  const selected = await recommendPinnedAdaptiveModel({ ...args, coderIssueStats });
  assert.equal(selected.ok, true);
  assert.equal(selected.model, LOCAL_PC_CODER_MODEL);
  assert.equal(selected.modelDigest, modelSpecs[0].modelDigest);
  assert.equal(selected.deviceId, 'pc-1');
  assert.equal(selected.cloudFallbackAllowed, false);
  assert.equal(selected.activationAuthorized, false);
});


test('verified outcome reader deduplicates operations and CI runs', async () => {
  const pin = { model: LOCAL_PC_CODER_MODEL, modelDigest: 'a'.repeat(64) };
  const make = (n, runId) => {
    const operationId = 'local-' + String(n).repeat(64);
    return { id: 'max2-verified-' + operationId, evidence_json: JSON.stringify({ ...pin, operationId, schema: 'mel.max2.verified-coder-outcome/v1', resultDigest: 'c'.repeat(64), baseCandidateSha: 'd'.repeat(40), candidateSha: n.toString(16).padStart(40, '0'), candidateBranch: 'candidate/test', runId }) };
  };
  const first = make(1, 1);
  const malformed = make(5, 3);
  const evidence = JSON.parse(malformed.evidence_json);
  evidence.candidateSha = ['e'.repeat(40)];
  malformed.evidence_json = JSON.stringify(evidence);
  const malformedOperation = make(6, 4);
  const operationEvidence = JSON.parse(malformedOperation.evidence_json);
  operationEvidence.operationId = [operationEvidence.operationId];
  malformedOperation.evidence_json = JSON.stringify(operationEvidence);
  const rows = [first, first, make(2, 1), make(3, 2), make(4, 0), malformed, malformedOperation];
  const db = { prepare() { return { bind() { return { async all() { return { results: rows }; } }; } }; } };
  assert.equal((await readPinnedVerifiedCoderSuccesses(db, [pin])).get(pin.model), 2);
});

test('verified candidate SHA cannot be counted twice across distinct operations and CI runs', async () => {
  const pin = { model: LOCAL_PC_CODER_MODEL, modelDigest: 'a'.repeat(64) };
  const make = (n, candidateSha) => {
    const operationId = 'local-' + n.toString(16).padStart(64, '0');
    return { id: 'max2-verified-' + operationId, evidence_json: JSON.stringify({ ...pin, operationId,
      schema: 'mel.max2.verified-coder-outcome/v1', resultDigest: 'c'.repeat(64), baseCandidateSha: 'd'.repeat(40),
      candidateSha, candidateBranch: 'candidate/test', runId: n }) };
  };
  const rows = [make(1, 'e'.repeat(40)), make(2, 'e'.repeat(40)), make(3, 'f'.repeat(40))];
  const db = { prepare() { return { bind() { return { async all() { return { results: rows }; } }; } }; } };
  assert.equal((await readPinnedVerifiedCoderSuccesses(db, [pin])).get(pin.model), 2);
});

test('verified successes must match the selected observation window', async () => {
  const pin = { model: LOCAL_PC_CODER_MODEL, modelDigest: 'a'.repeat(64) };
  const op = n => 'local-' + n.toString(16).padStart(64, '0');
  const common = n => ({ ...pin, operationId: op(n), resultDigest: 'c'.repeat(64), baseCandidateSha: 'd'.repeat(40) });
  const observation = (n, issue) => ({ id: 'max2-coder-' + op(n), evidence_json: JSON.stringify({ ...common(n), schema: 'mel.max2.coder-observation/v1', issue, validation: { validated: false } }) });
  const success = (n, patch = {}) => ({ id: 'max2-verified-' + op(n), evidence_json: JSON.stringify({ ...common(n), schema: 'mel.max2.verified-coder-outcome/v1', candidateSha: n.toString(16).padStart(40, '0'), candidateBranch: 'candidate/test', runId: n, ...patch }) });
  const observations = [observation(1, 'PARSED'), observation(2, 'SYNTAX'), observation(3, 'PARSED'), observation(4, 'PARSED')];
  const successes = [success(1), success(2), success(3, { resultDigest: 'e'.repeat(64) }), success(4, { modelDigest: 'b'.repeat(64) }), success(5)];
  const db = { prepare() { return { bind(kind, outcome) { return { async all() { return { results: outcome === 'OBSERVED' ? observations : successes }; } }; } }; } };
  const window = new Map();
  assert.deepEqual((await readPinnedCoderIssueStats(db, [pin], window)).get(pin.model), { observations: 4, rejections: 1 });
  assert.deepEqual([...window.keys()], [op(1), op(3), op(4)]);
  assert.equal((await readPinnedVerifiedCoderSuccesses(db, [pin], window)).get(pin.model), 1);
  assert.equal((await readPinnedVerifiedCoderSuccesses(db, [pin], new Map())).size, 0);
});
