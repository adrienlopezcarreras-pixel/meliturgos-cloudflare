import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';

test('D1 mel.work.v1 permits only one concurrent lease claim for a queued task', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-race-01', requested_by: 'via-test', goal: 'D1 lease race' });
    const claims = await Promise.all([
      repository.claimMelWork(job.id, { agentId: 'via-win-01', idempotencyKey: 'claim:d1-race:via', now: 10_000_000, leaseMs: 60_000 }),
      repository.claimMelWork(job.id, { agentId: 'companion-win-01', idempotencyKey: 'claim:d1-race:companion', now: 10_000_000, leaseMs: 60_000 }),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    const persisted = await repository.get(job.id);
    assert.ok(['via-win-01', 'companion-win-01'].includes(persisted.result_json.mel_work.lease.agent_id));
  } finally {
    db.close();
  }
});

test('D1 mel.work.v1 enforces lease owner, expiry and checkpoint sequence in conditional writes', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-checkpoint-01', requested_by: 'companion-test', goal: 'D1 checkpoint' });
    const lease = await repository.claimMelWork(job.id, {
      agentId: 'companion-win-01', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_000_000, leaseMs: 60_000,
    });
    assert.ok(lease);
    assert.equal(await repository.heartbeatMelWork(job.id, {
      agentId: 'other-agent', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_010_000, leaseMs: 60_000,
    }), null);
    assert.equal(await repository.heartbeatMelWork(job.id, {
      agentId: 'companion-win-01', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_060_000, leaseMs: 60_000,
    }), null, 'expired lease cannot be renewed');
    const checkpoint = await repository.checkpointMelWork(job.id, {
      agentId: 'companion-win-01', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_020_000,
      checkpoint: { sequence: 1, phase: 'compile', progress: 40, source_sha: 'd'.repeat(40) },
    });
    assert.equal(checkpoint.sequence, 1);
    assert.equal(await repository.checkpointMelWork(job.id, {
      agentId: 'companion-win-01', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_030_000,
      checkpoint: { sequence: 1, phase: 'replay', progress: 50, source_sha: 'd'.repeat(40) },
    }), null, 'conditional write rejects stale checkpoint sequence');
  } finally {
    db.close();
  }
});

test('D1 mel.work.v1 can lease a job already claimed by the canonical MEL scheduler', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-scheduler-claimed-01', requested_by: 'mel-autonomy', goal: 'scheduler handoff' });
    await repository.update(job.id, { status: 'CLAIMED' });
    const lease = await repository.claimMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:scheduler-claimed:1', now: 40_000_000, leaseMs: 60_000,
    });
    assert.equal(lease.agent_id, 'via-win-01');
    assert.equal((await repository.get(job.id)).status, 'CLAIMED', 'task lease must not mutate canonical scheduler status');
  } finally {
    db.close();
  }
});

test('D1 mel.work.v1 returns the same lease for concurrent identical idempotency keys', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-idempotent-race-01', requested_by: 'via-test', goal: 'same-key race' });
    const claims = await Promise.all([
      repository.claimMelWork(job.id, { agentId: 'via-win-01', idempotencyKey: 'claim:same-key:1', now: 50_000_000, leaseMs: 60_000 }),
      repository.claimMelWork(job.id, { agentId: 'via-win-01', idempotencyKey: 'claim:same-key:1', now: 50_000_000, leaseMs: 60_000 }),
    ]);
    assert.ok(claims.every(Boolean));
    assert.equal(claims[0].agent_id, claims[1].agent_id);
    assert.equal(claims[0].idempotency_key, claims[1].idempotency_key);
    assert.equal(claims[0].issued_at, claims[1].issued_at);
    assert.equal(claims[0].expires_at, claims[1].expires_at);
  } finally {
    db.close();
  }
});
