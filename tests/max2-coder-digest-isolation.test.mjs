import test from 'node:test';
import assert from 'node:assert/strict';
import { readPinnedCoderIssueStats, readPinnedVerifiedCoderSuccesses } from '../src/learning/max2-coder-feedback.js';
import { LOCAL_PC_CODER_MODEL } from '../src/models/local-pc-model.js';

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
