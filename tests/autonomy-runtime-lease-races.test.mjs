import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tryAcquireAutonomyRuntimeLease,
  releaseAutonomyRuntimeLease,
  renewAutonomyRuntimeLease,
} from '../src/evolution/autonomy-runtime-lease.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

test('D1-style SQLite renewal refuses expired leases and old owners', async () => {
  const db = sqliteD1({ maintenanceFence: true });
  try {
    const old = await tryAcquireAutonomyRuntimeLease({ db, owner: 'old', now: 1000, leaseMs: 60000 });
    assert.equal(old.acquired, true);
    assert.equal(await renewAutonomyRuntimeLease({ db, owner: 'old', now: 61000 }), false);
    assert.equal((await tryAcquireAutonomyRuntimeLease({ db, owner: 'new', now: 61000, leaseMs: 60000 })).acquired, true);
    assert.equal(await renewAutonomyRuntimeLease({ db, owner: 'old', now: 62000 }), false);
    assert.equal(await renewAutonomyRuntimeLease({ db, owner: 'new', now: 62000 }), true);
    assert.equal(await releaseAutonomyRuntimeLease({ db, owner: 'old' }), false);
  } finally {
    db.close();
  }
});

test('lease renewal never shortens a valid expiry when the clock moves backward', async () => {
  const memoryStore = new Map();
  const first = await tryAcquireAutonomyRuntimeLease({ owner: 'owner', now: 100_000, leaseMs: 90_000, memoryStore });
  assert.equal(first.expires_at, 190_000);
  assert.equal(await renewAutonomyRuntimeLease({ owner: 'owner', now: 80_000, leaseMs: 60_000, memoryStore }), true);
  assert.equal(memoryStore.get(first.key).expires_at, 190_000);
  const db = sqliteD1({ maintenanceFence: true });
  try {
    const acquired = await tryAcquireAutonomyRuntimeLease({ db, owner: 'owner', now: 100_000, leaseMs: 90_000 });
    assert.equal(acquired.acquired, true);
    assert.equal(await renewAutonomyRuntimeLease({ db, owner: 'owner', now: 80_000, leaseMs: 60_000 }), true);
    const row = await db.prepare('SELECT last_seen FROM dev_bridge_state WHERE bridge_id=?').bind(acquired.key).first();
    assert.equal(row.last_seen, 190_000);
  } finally {
    db.close();
  }
});


for (const backend of ['memory', 'D1']) {
  test('FOUNDER-02 ' + backend + ' admits one writer and fences old results across three ticks', async t => {
    const { beginAutonomyCheckpoint: begin, completeAutonomyCheckpoint: finish, pendingAutonomyCheckpoint: pending,
      AUTONOMY_RUNTIME_LEASE_MS: ttl } = await import('../src/evolution/autonomy-runtime-lease.js');
    const store = backend === 'D1' ? { db: sqliteD1({ maintenanceFence: true }) } : { memoryStore: new Map() };
    t.after(() => store.db?.close());
    const a = { ...store, owner: 'first', jobId: 'job', step: 'verify', now: 1 };
    assert.equal((await begin(a)).run, false, 'no lease');
    assert.equal((await tryAcquireAutonomyRuntimeLease(a)).acquired, true);
    const [first] = await Promise.all(Array.from({ length: 16 }, () => begin(a))).then(rows => {
      assert.equal(rows.filter(row => row.run).length, 1);
      return rows.filter(row => row.run);
    });
    const old = { ...a, attemptId: first.checkpoint.attempt_id };
    assert.equal(await finish(a), false, 'missing attempt');
    assert.equal(await finish({ ...old, now: a.now + ttl }), false, 'expired');
    const b = { ...a, now: a.now + ttl, owner: 'second' };
    assert.equal((await tryAcquireAutonomyRuntimeLease(b)).acquired, true);
    assert.equal((await begin({ ...b, step: 'publish' })).run, false);
    assert.equal((await begin({ ...b, jobId: 'other' })).run, false);
    const retry = await begin(b);
    assert.equal(retry.resumed, true);
    assert.notEqual(retry.checkpoint.attempt_id, old.attemptId);
    assert.equal(await finish({ ...old, now: b.now }), false);
    assert.equal(await finish({ ...b, attemptId: old.attemptId }), false);
    assert.equal(await releaseAutonomyRuntimeLease(b), true);
    const c = { ...b, now: b.now + 1 }; // scheduler reuses the same owner label
    assert.equal((await tryAcquireAutonomyRuntimeLease(c)).acquired, true);
    assert.equal(await finish({ ...c, attemptId: retry.checkpoint.attempt_id }), false);
    const last = await begin(c);
    assert.equal(last.resumed, true);
    assert.deepEqual(await pending(store), { job_id: a.jobId, step: a.step, attempts: 3 });
    const valid = { ...c, attemptId: last.checkpoint.attempt_id };
    assert.equal((await Promise.all([finish(valid), finish(valid)])).filter(Boolean).length, 1);
    assert.equal(await pending(store), null);
    assert.equal((await begin(c)).reason, 'STEP_ALREADY_DONE');
    assert.equal((await begin({ ...c, step: 'next' })).run, true);
    assert.equal(await releaseAutonomyRuntimeLease(c), true);
  });
}

test('FOUNDER-02 D1 rejects maintenance and never overwrites a damaged checkpoint', async t => {
  const db = sqliteD1({ maintenanceFence: true });
  t.after(() => db.close());
  const { MAINTENANCE_FENCE_ID } = await import('../src/maintenance/maintenance-gate.js');
  const { beginAutonomyCheckpoint: begin, completeAutonomyCheckpoint: finish, pendingAutonomyCheckpoint: pending,
    AUTONOMY_RUNTIME_CHECKPOINT_KEY: key } = await import('../src/evolution/autonomy-runtime-lease.js');
  const a = { db, now: 2, owner: 'tick', jobId: 'job', step: 'check' };
  await tryAcquireAutonomyRuntimeLease(a);
  const started = await begin(a);
  await db.prepare("INSERT INTO dev_bridge_state VALUES (?,0,'PAUSED','{}')").bind(MAINTENANCE_FENCE_ID).run();
  assert.equal(await finish({ ...a, attemptId: started.checkpoint.attempt_id }), false);
  assert.equal((await pending(a)).attempts, 1);
  for (const json of ['{', 'null', '{}', JSON.stringify({ ...started.checkpoint, attempts: -1 })]) {
    await db.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?').bind(json, key).run();
    await assert.rejects(() => pending(a), /AUTONOMY_CHECKPOINT_CORRUPT/);
    await assert.rejects(() => begin(a), /AUTONOMY_CHECKPOINT_CORRUPT/);
    assert.equal(await db.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(key).first('metadata_json'), json);
  }
});

test('FOUNDER-02 D1 lease can change after the last read and before the write', async t => {
  const db = sqliteD1({ maintenanceFence: true });
  t.after(() => db.close());
  const { beginAutonomyCheckpoint, completeAutonomyCheckpoint, pendingAutonomyCheckpoint } =
    await import('../src/evolution/autonomy-runtime-lease.js');
  const a = { db, now: 3, owner: 'first', jobId: 'job', step: 'verify' };
  const b = { ...a, now: 4, owner: 'next' };
  await tryAcquireAutonomyRuntimeLease(a);
  const started = await beginAutonomyCheckpoint(a);
  let switched = false;
  const interleaved = { prepare(sql) {
    const statement = db.prepare(sql);
    if (/^\s*UPDATE/i.test(sql)) {
      const run = statement.run.bind(statement);
      statement.run = async () => {
        assert.equal(await releaseAutonomyRuntimeLease(a), true);
        assert.equal((await tryAcquireAutonomyRuntimeLease(b)).acquired, true);
        switched = true;
        return run();
      };
    }
    return statement;
  } };
  assert.equal(await completeAutonomyCheckpoint({ ...a, db: interleaved, attemptId: started.checkpoint.attempt_id }), false);
  assert.equal(switched, true);
  assert.equal((await pendingAutonomyCheckpoint(b)).attempts, 1);
  assert.equal((await beginAutonomyCheckpoint(b)).resumed, true);
});
