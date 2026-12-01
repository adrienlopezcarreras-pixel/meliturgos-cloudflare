import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEL_WORK_SCHEMA,
  normalizeMelWorkAgentId,
  normalizeMelWorkIdempotencyKey,
  normalizeMelWorkLeaseMs,
  normalizeMelWorkCheckpoint,
  assertMelWorkCheckpointAdvances,
  createMelWorkLease,
  assertMelWorkLeaseOwner,
} from '../src/evolution/mel-work-contract.js';

test('mel.work.v1 validates bounded agent, idempotency and lease inputs', () => {
  assert.equal(MEL_WORK_SCHEMA, 'mel.work.v1');
  assert.equal(normalizeMelWorkAgentId('via-desktop-01'), 'via-desktop-01');
  assert.equal(normalizeMelWorkIdempotencyKey('claim:task-01:attempt-1'), 'claim:task-01:attempt-1');
  assert.equal(normalizeMelWorkLeaseMs(60_000), 60_000);
  for (const value of ['', '*', 'agent with spaces', 'x'.repeat(129)]) {
    assert.throws(() => normalizeMelWorkAgentId(value), { code: 'MEL_WORK_AGENT_ID_INVALID' });
  }
  for (const value of ['', 'bad key', 'x'.repeat(161)]) {
    assert.throws(() => normalizeMelWorkIdempotencyKey(value), { code: 'MEL_WORK_IDEMPOTENCY_KEY_INVALID' });
  }
  for (const value of [0, -1, 14_999, 300_001, 1.5, NaN]) {
    assert.throws(() => normalizeMelWorkLeaseMs(value), { code: 'MEL_WORK_LEASE_INVALID' });
  }
});

test('lease binds a single agent and expires at the exact deadline', () => {
  const lease = createMelWorkLease({
    agentId: 'companion-win-01',
    idempotencyKey: 'claim:job-01:1',
    now: 1_000_000,
    leaseMs: 60_000,
  });
  assert.equal(lease.schema, MEL_WORK_SCHEMA);
  assert.equal(lease.expires_at, 1_060_000);
  assert.equal(assertMelWorkLeaseOwner(lease, { agentId: 'companion-win-01', now: 1_059_999 }), true);
  assert.throws(() => assertMelWorkLeaseOwner(lease, { agentId: 'via-win-02', now: 1_020_000 }), { code: 'MEL_WORK_LEASE_OWNER_MISMATCH' });
  assert.throws(() => assertMelWorkLeaseOwner(lease, { agentId: 'companion-win-01', now: 1_060_000 }), { code: 'MEL_WORK_LEASE_EXPIRED' });
});

test('checkpoint is bounded, SHA-correlated and strictly monotonic', () => {
  const first = normalizeMelWorkCheckpoint({
    sequence: 1, phase: 'build', progress: 35,
    source_sha: 'a'.repeat(40), evidence: { test_id: 'unit-1' },
  });
  assert.equal(first.progress, 35);
  const next = assertMelWorkCheckpointAdvances(first, {
    sequence: 2, phase: 'tests', progress: 60,
    source_sha: 'a'.repeat(40), evidence: { test_id: 'unit-2' },
  });
  assert.equal(next.sequence, 2);
  assert.throws(() => assertMelWorkCheckpointAdvances(next, {
    sequence: 2, phase: 'replay', progress: 70, source_sha: 'a'.repeat(40),
  }), { code: 'MEL_WORK_CHECKPOINT_NOT_MONOTONIC' });
  assert.throws(() => assertMelWorkCheckpointAdvances(next, {
    sequence: 3, phase: 'different-head', progress: 80, source_sha: 'b'.repeat(40),
  }), { code: 'MEL_WORK_CHECKPOINT_SOURCE_SHA_CHANGED' });
  assert.throws(() => normalizeMelWorkCheckpoint({
    sequence: 1, phase: 'oversized', evidence: { blob: 'x'.repeat(20_000) },
  }), { code: 'MEL_WORK_CHECKPOINT_TOO_LARGE' });
});
