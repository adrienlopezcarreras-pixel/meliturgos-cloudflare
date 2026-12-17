import test from 'node:test';
import assert from 'node:assert/strict';
import { markBridgePreparationAttempt, persistBridgePreparationDiagnostic, BRIDGE_ATTEMPT_KILLED_AFTER_MS } from '../src/evolution/autonomy-runtime-core.js';
import { isRotatableProviderExhaustion, providerRetryContext } from '../src/evolution/provider-exhaustion-rotation.js';

function repo(job) {
  let row = structuredClone(job);
  return {
    async get() { return structuredClone(row); },
    async update(id, patch) { row = { ...row, ...structuredClone(patch) }; return structuredClone(row); },
    get row() { return row; },
  };
}

test('a Mentor attempt cut by the platform is counted, and three cuts move MAX to the next mission', async () => {
  const r = repo({ id: 'j', status: 'TEACHER_APPROVED', requested_by: 'mel-autonomy', result_json: {} });
  let now = 1_000_000;
  const first = await markBridgePreparationAttempt(r, 'j', { now });
  assert.equal(first.exhausted, false);
  assert.equal(r.row.result_json.bridge_preparation_attempt.killed, 0);
  for (let cut = 1; cut <= 2; cut += 1) {
    now += BRIDGE_ATTEMPT_KILLED_AFTER_MS + 1;
    const next = await markBridgePreparationAttempt(r, 'j', { now });
    assert.equal(next.killed, cut);
    assert.equal(next.exhausted, false);
  }
  now += BRIDGE_ATTEMPT_KILLED_AFTER_MS + 1;
  const last = await markBridgePreparationAttempt(r, 'j', { now });
  assert.equal(last.exhausted, true);
  assert.equal(r.row.result_json.bridge_preparation_diagnostic.code, 'BRIDGE_PREPARATION_KILLED');
  assert.equal(r.row.result_json.autonomy_deferral.exhausted, true);
  assert.equal(r.row.result_json.autonomy_deferral.context, providerRetryContext(r.row));
  assert.equal(isRotatableProviderExhaustion(r.row), true);
  assert.equal(r.row.result_json.bridge_preparation_attempt, undefined);
});

test('an attempt that finishes clears its marker, even with an unchanged diagnostic', async () => {
  const diagnostic = { status: 'NOT_READY', code: 'MENTOR_NO_VALID_CODE_PROPOSAL', failures: [] };
  const r = repo({ id: 'j', status: 'TEACHER_APPROVED', result_json: {} });
  await persistBridgePreparationDiagnostic(r, 'j', diagnostic);
  const claimed = await markBridgePreparationAttempt(r, 'j', { now: 5 });
  const attemptId = claimed.job.result_json.bridge_preparation_attempt.attempt_id;
  await persistBridgePreparationDiagnostic(r, 'j', diagnostic);
  assert.equal(r.row.result_json.bridge_preparation_attempt?.attempt_id, attemptId, 'missing claim cannot finish a live attempt');
  await persistBridgePreparationDiagnostic(r, 'j', diagnostic, { attemptId });
  assert.equal(r.row.result_json.bridge_preparation_attempt, undefined);
  const again = await markBridgePreparationAttempt(r, 'j', { now: 5 + 10 * BRIDGE_ATTEMPT_KILLED_AFTER_MS });
  assert.equal(again.killed, 0);
});

test('late bridge diagnostics cannot clear a successor claim or change its retry history', async () => {
  const r = repo({ id: 'j', status: 'TEACHER_APPROVED', requested_by: 'mel-autonomy', result_json: {} });
  const a = await markBridgePreparationAttempt(r, 'j', { now: 1_000_000 });
  const b = await markBridgePreparationAttempt(r, 'j', { now: 1_000_001 + BRIDGE_ATTEMPT_KILLED_AFTER_MS });
  const oldId = a.job.result_json.bridge_preparation_attempt.attempt_id;
  const newId = b.job.result_json.bridge_preparation_attempt.attempt_id;
  assert.notEqual(oldId, newId);
  const before = structuredClone(r.row);
  for (const diagnostic of [
    { status: 'READY' },
    { status: 'NOT_READY', code: 'MENTOR_NO_VALID_CODE_PROPOSAL', failures: [{ stage: 'mentor', error: 'MENTOR_UNINSPECTED_EDIT' }] },
  ]) {
    await persistBridgePreparationDiagnostic(r, 'j', diagnostic, { attemptId: oldId });
    assert.deepEqual(r.row, before);
  }
  await persistBridgePreparationDiagnostic(r, 'j', { status: 'READY' }, { attemptId: newId });
  assert.equal(r.row.result_json.bridge_preparation_attempt, undefined);
  const completed = structuredClone(r.row);
  await persistBridgePreparationDiagnostic(r, 'j', { status: 'NOT_READY', code: 'MENTOR_NO_VALID_CODE_PROPOSAL' }, { attemptId: newId });
  assert.deepEqual(r.row, completed);
});

test('a late bridge invocation cannot begin Mentor work under a successor claim', async () => {
  const { prepareApprovedBridgePackage } = await import('../src/evolution/autonomy-bridge-preparer.js');
  const job = { id: 'j', status: 'TEACHER_APPROVED', result_json: { bridge_preparation_attempt: { attempt_id: 'old' } } };
  let reads = 0, writes = 0, fetches = 0, mentorCalls = 0;
  const repository = {
    async get() { reads++; return { ...job, result_json: { bridge_preparation_attempt: { attempt_id: 'new' } } }; },
    async update() { writes++; throw Error('unexpected write'); },
  };
  await assert.rejects(() => prepareApprovedBridgePackage({
    env: {}, repository, job,
    fetchImpl: async () => { fetches++; throw Error('unexpected network call'); },
    mentorEngine: { async propose() { mentorCalls++; throw Error('unexpected Mentor call'); } },
  }), { code: 'BRIDGE_PREPARATION_ATTEMPT_SUPERSEDED' });
  assert.deepEqual({ reads, writes, fetches, mentorCalls }, { reads: 1, writes: 0, fetches: 0, mentorCalls: 0 });
});
