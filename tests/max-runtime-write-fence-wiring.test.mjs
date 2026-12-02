import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { setAutonomyControl } from '../src/evolution/autonomy-control.js';
import { beginAutomaticRepair } from '../src/evolution/autonomy-repair.js';
import { tryAcquireAutonomyRuntimeLease } from '../src/evolution/autonomy-runtime-lease.js';
import { runAutonomyRuntimeTick } from '../src/evolution/autonomy-runtime.js';

const sha = 'a'.repeat(40);
async function fixture(t) {
  const db = sqliteD1();
  t.after(() => db.close());
  const repository = new D1DevJobRepository(db);
  const control = await setAutonomyControl(db, { paused: false, max_autonomy: true, launch_approved_sha: sha });
  const env = { DB: db, MEL_DEPLOYED_GIT_SHA: sha, MEL_CANONICAL_CANDIDATE_SHA: sha,
    MEL_GITHUB_BRANCH: 'candidate/mel-clean-autonomy', MEL_TEACHER_BRANCH: 'candidate/mel-clean-autonomy' };
  const options = { repository, roadmap: [], ignoreNeuronBudget: true, localPcReady: async () => ({ ok: false }),
    fetchImpl: async () => new Response('', { status: 404 }) };
  return { db, repository, control, env, options };
}

test('real repair tick cannot claim a queued repair while another runtime owns the lease', async t => {
  const f = await fixture(t);
  const job = await f.repository.create({ id: 'repair-fenced', requested_by: 'mel-autonomy', goal: 'repair' });
  await f.repository.update(job.id, { status: 'QUEUED', result_json: { autonomy_queue_pass: { round: 3, passive: true }, repair_cycle: { attempts: 1 } } });
  await beginAutomaticRepair(f.db, await f.repository.get(job.id), f.control);
  const before = await f.repository.get(job.id);
  assert.equal((await tryAcquireAutonomyRuntimeLease({ db: f.db, owner: 'other-cycle' })).acquired, true);
  const result = await runAutonomyRuntimeTick(f.env, f.options);
  assert.equal(result.status, 'SKIPPED_LEASE_BUSY');
  assert.deepEqual(await f.repository.get(job.id), before);
});

test('real D1 tick creates an invocation-scoped repository and closes its authority at timeout', async t => {
  const f = await fixture(t);
  const job = await f.repository.create({ id: 'observed-job', requested_by: 'owner-chat-test', goal: 'fixture' });
  let authority, scoped;
  const original = f.repository.scopeAutonomyRuntimeWrites;
  f.repository.scopeAutonomyRuntimeWrites = function(value) {
    authority = value;
    scoped = original.call(this, value);
    return scoped;
  };
  let release;
  let entered = false;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    const result = await runAutonomyRuntimeTick(f.env, { ...f.options, tickBudgetMs: 100,
      runtimeLeaseOwner: 'test-cycle', fetchImpl: async () => {
        entered = true;
        await gate;
        return new Response('', { status: 404 });
      } });
    assert.equal(result.status, 'TICK_TIMEOUT');
    assert.equal(entered, true);
    assert.equal(authority.owner, 'test-cycle');
    assert.equal(authority.controlVersion, f.control.owner_control_version);
    assert.equal(authority.signal.aborted, true);
    await assert.rejects(() => scoped.update(job.id, { error: 'late' }), /AUTONOMY_TICK_TIMEOUT/);
    assert.notEqual((await f.repository.get(job.id)).error, 'late');
  } finally {
    release();
    // Allow the losing callback to observe the aborted transport and unwind.
    await new Promise(resolve => setImmediate(resolve));
  }
});
