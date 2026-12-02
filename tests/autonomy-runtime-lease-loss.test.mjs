import test from 'node:test';
import assert from 'node:assert/strict';
import { tryAcquireAutonomyRuntimeLease, keepAutonomyRuntimeLeaseAlive } from '../src/evolution/autonomy-runtime-lease.js';

test('a replaced lease notifies its former invocation exactly once', { timeout: 1000 }, async () => {
  const store = new Map();
  const first = await tryAcquireAutonomyRuntimeLease({ owner: 'first', memoryStore: store, now: 0 });
  assert.equal((await tryAcquireAutonomyRuntimeLease({ owner: 'next', memoryStore: store, now: 90_001 })).acquired, true);
  let count = 0, resolve;
  const lost = new Promise(r => { resolve = r; });
  const stop = keepAutonomyRuntimeLeaseAlive({ owner: 'first', memoryStore: store },
    { everyMs: 5, now: () => 90_001, onLost: reason => { count++; resolve(reason); } });
  try {
    assert.equal(await lost, 'LEASE_RENEWAL_REFUSED');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(count, 1);
    assert.equal(store.get(first.key).owner, 'next');
  } finally { stop(); }
});

test('a hung renewal cannot overlap or conceal the confirmed expiry', { timeout: 1000 }, async () => {
  let clock = 0, calls = 0, resolve, release;
  const pending = new Promise(r => { release = r; });
  const db = { prepare() { return { bind() { return { run() { calls++; return pending; } }; } }; } };
  const lost = new Promise(r => { resolve = r; });
  const stop = keepAutonomyRuntimeLeaseAlive({ db, owner: 'first' },
    { everyMs: 5, now: () => clock, expiresAt: 90_000, onLost: resolve });
  try {
    await new Promise(r => setTimeout(r, 25));
    assert.equal(calls, 1);
    clock = 90_000;
    assert.equal(await lost, 'LEASE_CONFIRMATION_EXPIRED');
    release({ meta: { changes: 1 } });
    await new Promise(r => setTimeout(r, 15));
    assert.equal(calls, 1);
  } finally { release({ meta: { changes: 1 } }); stop(); }
});

test('an uncertain renewal fails closed for an opted-in owner', { timeout: 1000 }, async () => {
  let resolve, calls = 0;
  const lost = new Promise(r => { resolve = r; });
  const db = { prepare() { return { bind() { return { async run() { calls++; throw Error('unavailable'); } }; } }; } };
  const stop = keepAutonomyRuntimeLeaseAlive({ db, owner: 'first' },
    { everyMs: 5, now: () => 0, expiresAt: 90_000, onLost: resolve });
  try {
    assert.equal(await lost, 'LEASE_RENEWAL_UNCONFIRMED');
    assert.equal(calls, 1);
  } finally { stop(); }
});

test('a stopped renewal ignores a delayed rejection without notifying a finished invocation', { timeout: 1000 }, async () => {
  let calls = 0, notifications = 0, reject, entered;
  const started = new Promise(r => { entered = r; });
  const pending = new Promise((_, r) => { reject = r; });
  const db = { prepare() { return { bind() { return { run() { calls++; entered(); return pending; } }; } }; } };
  const stop = keepAutonomyRuntimeLeaseAlive({ db, owner: 'first' },
    { everyMs: 5, onLost: () => { notifications++; } });
  await started;
  stop();
  reject(Error('late failure'));
  await new Promise(r => setTimeout(r, 15));
  assert.equal(calls, 1);
  assert.equal(notifications, 0);
});
