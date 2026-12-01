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

import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';

test('canonical job repository claims a task once and rejects a different agent', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  await repository.create({ id: 'mel-work-claim-01', requested_by: 'via-test', goal: 'synthetic task' });
  const lease = await repository.claimMelWork('mel-work-claim-01', {
    agentId: 'via-win-01', idempotencyKey: 'claim:mel-work-claim-01:1', now: 1_000_000, leaseMs: 60_000,
  });
  assert.equal(lease.agent_id, 'via-win-01');
  assert.equal(lease.expires_at, 1_060_000);
  assert.equal(await repository.claimMelWork('mel-work-claim-01', {
    agentId: 'companion-win-01', idempotencyKey: 'claim:mel-work-claim-01:2', now: 1_010_000, leaseMs: 60_000,
  }), null);
  const replay = await repository.claimMelWork('mel-work-claim-01', {
    agentId: 'via-win-01', idempotencyKey: 'claim:mel-work-claim-01:1', now: 1_020_000, leaseMs: 60_000,
  });
  assert.equal(replay.expires_at, lease.expires_at, 'same idempotency key returns the existing lease without extending it');
});

test('canonical job repository renews only a live matching lease and persists monotonic checkpoints', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  await repository.create({ id: 'mel-work-checkpoint-01', requested_by: 'companion-test', goal: 'synthetic task' });
  await repository.claimMelWork('mel-work-checkpoint-01', {
    agentId: 'companion-win-01', idempotencyKey: 'claim:checkpoint-01:1', now: 2_000_000, leaseMs: 60_000,
  });
  assert.equal(await repository.heartbeatMelWork('mel-work-checkpoint-01', {
    agentId: 'other-agent', idempotencyKey: 'claim:checkpoint-01:1', now: 2_010_000, leaseMs: 60_000,
  }), null);
  const renewed = await repository.heartbeatMelWork('mel-work-checkpoint-01', {
    agentId: 'companion-win-01', idempotencyKey: 'claim:checkpoint-01:1', now: 2_010_000, leaseMs: 90_000,
  });
  assert.equal(renewed.expires_at, 2_100_000);
  const checkpoint = await repository.checkpointMelWork('mel-work-checkpoint-01', {
    agentId: 'companion-win-01', idempotencyKey: 'claim:checkpoint-01:1', now: 2_020_000,
    checkpoint: { sequence: 1, phase: 'compile', progress: 40, source_sha: 'c'.repeat(40), evidence: { test: 'unit' } },
  });
  assert.equal(checkpoint.sequence, 1);
  await assert.rejects(() => repository.checkpointMelWork('mel-work-checkpoint-01', {
    agentId: 'companion-win-01', idempotencyKey: 'claim:checkpoint-01:1', now: 2_030_000,
    checkpoint: { sequence: 1, phase: 'replay', progress: 50, source_sha: 'c'.repeat(40) },
  }), { code: 'MEL_WORK_CHECKPOINT_NOT_MONOTONIC' });
  assert.equal((await repository.get('mel-work-checkpoint-01')).result_json.mel_work.checkpoint.sequence, 1);
});
