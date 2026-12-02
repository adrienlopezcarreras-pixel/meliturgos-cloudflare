import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { setAutonomyControl } from '../src/evolution/autonomy-control.js';
import { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease } from '../src/evolution/autonomy-runtime-lease.js';

async function fixture() {
  const db = sqliteD1();
  const repo = new D1DevJobRepository(db);
  const control = await setAutonomyControl(db, { paused: false, max_autonomy: true });
  const lease = await tryAcquireAutonomyRuntimeLease({ db, owner: 'first' });
  assert.equal(lease.acquired, true);
  const scoped = repo.scopeAutonomyRuntimeWrites({ owner: 'first', controlVersion: control.owner_control_version });
  const job = await repo.create({ id: 'existing', goal: 'fixture', requested_by: 'owner-chat-test' });
  return { db, repo, control, scoped, job };
}

test('D1 scoped writes reject a replaced lease even when the job CAS still matches', async () => {
  const f = await fixture();
  try {
    const updated = await f.scoped.update(f.job.id, { error: 'first' }, { expected: f.job });
    assert.equal(updated.error, 'first');
    assert.equal(await releaseAutonomyRuntimeLease({ db: f.db, owner: 'first' }), true);
    assert.equal((await tryAcquireAutonomyRuntimeLease({ db: f.db, owner: 'second' })).acquired, true);
    await assert.rejects(() => f.scoped.update(f.job.id, { error: 'late' }, { expected: updated }), /JOB_UPDATE_CONFLICT/);
    await assert.rejects(() => f.scoped.create({ id: 'late-job', goal: 'late', requested_by: 'owner-chat-test' }));
    assert.equal(await f.repo.get('late-job'), null);
    assert.equal((await f.repo.get(f.job.id)).error, 'first');
    const next = f.repo.scopeAutonomyRuntimeWrites({ owner: 'second', controlVersion: f.control.owner_control_version });
    assert.equal((await next.update(f.job.id, { error: 'successor' })).error, 'successor');
  } finally { f.db.close(); }
});

test('D1 STOP and STOP-resume both invalidate the old invocation authority', async () => {
  const f = await fixture();
  try {
    await setAutonomyControl(f.db, { paused: true, max_autonomy: false, reason: 'owner-stop' });
    await assert.rejects(() => f.scoped.update(f.job.id, { error: 'after-stop' }), /JOB_UPDATE_CONFLICT/);
    const resumed = await setAutonomyControl(f.db, { paused: false, max_autonomy: true, reason: null });
    assert.notEqual(resumed.owner_control_version, f.control.owner_control_version);
    await assert.rejects(() => f.scoped.update(f.job.id, { error: 'after-resume' }), /JOB_UPDATE_CONFLICT/);
    assert.equal((await f.repo.get(f.job.id)).error, f.job.error);
  } finally { f.db.close(); }
});

test('D1 runtime write authority expires using database time and scope cancellation is local', async () => {
  const f = await fixture();
  try {
    const abort = new AbortController();
    const scoped = f.repo.scopeAutonomyRuntimeWrites({ owner: 'first', controlVersion: f.control.owner_control_version, signal: abort.signal });
    abort.abort(new Error('TICK_CANCELLED'));
    await assert.rejects(() => scoped.update(f.job.id, { error: 'cancelled' }), /TICK_CANCELLED/);
    assert.equal((await f.scoped.update(f.job.id, { error: 'other-scope' })).error, 'other-scope');
    await f.db.prepare('UPDATE dev_bridge_state SET last_seen=0 WHERE bridge_id=?').bind('runtime-lease:autonomy-heartbeat').run();
    await assert.rejects(() => f.scoped.update(f.job.id, { error: 'expired' }), /JOB_UPDATE_CONFLICT/);
    assert.equal((await f.repo.get(f.job.id)).error, 'other-scope');
  } finally { f.db.close(); }
});

test('scoped queued claim cannot start work after its lease was released', async () => {
  const f = await fixture();
  try {
    const job = await f.repo.create({ id: 'queued', goal: 'queued', requested_by: 'mel-autonomy', optional_context: { roadmap_id: 'TEST-FENCE' } });
    await releaseAutonomyRuntimeLease({ db: f.db, owner: 'first' });
    assert.equal(await f.scoped.claimQueuedAutonomy(job.id), null);
    assert.equal((await f.repo.get(job.id)).status, 'QUEUED');
  } finally { f.db.close(); }
});
