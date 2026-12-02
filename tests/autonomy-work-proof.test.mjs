import test from 'node:test';
import assert from 'node:assert/strict';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { runRuntimeWorkDagResumeProof, findVerifiedRuntimeWorkProof, reserveRuntimeWorkProof, runBoundedRuntimeWorkProof } from '../src/evolution/autonomy-proof.js';

test('runtime proof recovers an interrupted idempotent Work DAG node through live .augmentio plumbing and persists evidence', async () => {
  const aiCalls = [];
  const env = {
    AI: {
      async run(model) {
        aiCalls.push(model);
        return { response: `ack:${model}` };
      },
    },
  };
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const job = await repository.create({ id: 'proof-target', requested_by: 'mel-autonomy', goal: 'target' });

  const proof = await runRuntimeWorkDagResumeProof(env, { repository, targetJobId: job.id });
  assert.equal(proof.status, 'VERIFIED');
  assert.equal(proof.version, 4);
  assert.equal(proof.runtime_fanout_cache_hit, false);
  assert.equal(proof.recovered_interrupted_node, true);
  assert.ok(proof.attempts_after_recovery >= 2);
  assert.ok(proof.providers_attempted >= 2);
  assert.ok(proof.successful_candidates >= 1);
  assert.ok(aiCalls.length >= 2);
  assert.ok(proof.proof_dag_audit_events.includes('WORK_NODE_RECOVERED_FOR_RETRY'));
  assert.ok(proof.proof_dag_audit_events.includes('WORK_DAG_COMPLETED'));

  const stored = await repository.get(job.id);
  assert.equal(stored.result_json.autonomy_proofs.work_dag_resume.status, 'VERIFIED');
  const found = await findVerifiedRuntimeWorkProof(repository);
  assert.equal(found.job_id, job.id);
});

test('runtime proof is idempotently reused once verified instead of consuming more AI calls', async () => {
  let calls = 0;
  const env = { AI: { async run(model) { calls += 1; return { response: `ack:${model}` }; } } };
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const job = await repository.create({ id: 'proof-reuse', requested_by: 'mel-autonomy', goal: 'target' });

  const first = await runRuntimeWorkDagResumeProof(env, { repository, targetJobId: job.id });
  const firstCalls = calls;
  const second = await runRuntimeWorkDagResumeProof(env, { repository, targetJobId: job.id });

  assert.equal(first.status, 'VERIFIED');
  assert.equal(second.status, 'VERIFIED');
  assert.equal(second.reused, true);
  assert.equal(second.evidence_job_id, job.id);
  assert.equal(calls, firstCalls);
});

test('runtime proof fails closed without the AI binding', async () => {
  await assert.rejects(
    () => runRuntimeWorkDagResumeProof({}, {}),
    (error) => error?.code === 'AI_BINDING_MISSING',
  );
});

test('an aborted proof cannot persist a late model response', async () => {
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const env = { AI: { async run(model) { entered(); await held; return { response: 'ack:'+model }; } } };
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const job = await repository.create({ id: 'proof-abort', requested_by: 'mel-autonomy', goal: 'target' });
  const controller = new AbortController();
  const running = runRuntimeWorkDagResumeProof(env, { repository, targetJobId: job.id, signal: controller.signal });
  const rejected = assert.rejects(running, { code: 'RUNTIME_WORK_DAG_PROOF_ABORTED' });
  try {
    await Promise.race([started, running]);
    controller.abort();
    await rejected;
  } finally { release(); }
  assert.equal((await repository.get(job.id)).result_json?.autonomy_proofs, undefined);
});

test('a concurrent checkpoint is not overwritten by proof persistence', async () => {
  const env = { AI: { async run(model) { return { response: 'ack:'+model }; } } };
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const job = await repository.create({ id: 'proof-cas', requested_by: 'mel-autonomy', goal: 'target' });
  const concurrent = Object.create(repository);
  concurrent.update = async (id, patch, options) => {
    assert.equal(options?.expected?.id, id);
    const latest = await repository.get(id);
    await repository.update(id, { result_json: { ...latest.result_json, checkpoint: 'newer' } }, { expected: latest });
    return repository.update(id, patch, options);
  };
  await assert.rejects(() => runRuntimeWorkDagResumeProof(env, { repository: concurrent, targetJobId: job.id }), { code: 'JOB_UPDATE_CONFLICT' });
  assert.equal((await repository.get(job.id)).result_json.checkpoint, 'newer');
  assert.equal((await repository.get(job.id)).result_json.autonomy_proofs, undefined);
});

test('failed or interrupted scheduled diagnostic keeps a durable cooldown without certifying a job', async t => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const db = sqliteD1();
  t.after(() => db.close());
  const repository = new D1DevJobRepository(db);
  const job = await repository.create({ id: 'proof-cooldown', requested_by: 'mel-autonomy', goal: 'target' });
  const first = await reserveRuntimeWorkProof(repository, job.id, { now: 1000000 });
  assert.equal(first.run, true);
  const restarted = new D1DevJobRepository(db);
  const during = await reserveRuntimeWorkProof(restarted, job.id, { now: 1000001 });
  assert.equal(during.run, false);
  assert.equal(during.code, 'RUNTIME_WORK_DAG_PROOF_COOLDOWN');
  assert.equal(during.retry_after, 1300000);
  assert.equal(await findVerifiedRuntimeWorkProof(restarted, { targetJobId: job.id }), null);
  const resumed = await reserveRuntimeWorkProof(restarted, job.id, { now: 1300000 });
  assert.equal(resumed.run, true);
  const env = { AI: { async run(model) { return { response: 'ack:'+model }; } } };
  await runRuntimeWorkDagResumeProof(env, { repository: restarted, targetJobId: job.id });
  const verified = await reserveRuntimeWorkProof(restarted, job.id, { now: 1300001 });
  assert.equal(verified.run, false);
  assert.equal(verified.status, 'VERIFIED');
  assert.equal(verified.reused, true);
});

test('a concurrent proof reservation cannot spend a second diagnostic window', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const job = await repository.create({ id: 'proof-window-race', requested_by: 'mel-autonomy', goal: 'target' });
  const contenders = await Promise.all([
    reserveRuntimeWorkProof(repository, job.id, { now: 1000000 }),
    reserveRuntimeWorkProof(repository, job.id, { now: 1000000 }),
  ]);
  assert.equal(contenders.filter(x => x.run).length, 1);
  assert.equal(await findVerifiedRuntimeWorkProof(repository, { targetJobId: job.id }), null);
});


test('global runtime cancellation aborts the Work DAG proof immediately and discards a late result', async () => {
  const parent = new AbortController();
  let enter, release, child;
  const started = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const running = runBoundedRuntimeWorkProof({}, {
    signal: parent.signal,
    runProof: async (_env, options) => {
      child = options.signal;
      enter();
      await held;
      return { status: 'VERIFIED' };
    },
  });
  const rejected = assert.rejects(running, /PARENT_TICK_EXPIRED/);
  try {
    await started;
    parent.abort(new Error('PARENT_TICK_EXPIRED'));
    await rejected;
    assert.equal(child.aborted, true);
    assert.equal(child.reason, parent.signal.reason);
  } finally { release(); }
});

test('local proof timeout keeps the parent live and cannot certify a delayed diagnostic', async () => {
  const parent = new AbortController();
  let release, child;
  const held = new Promise(resolve => { release = resolve; });
  try {
    const result = await runBoundedRuntimeWorkProof({ MEL_WORK_DAG_PROOF_BUDGET_MS: 10 }, {
      signal: parent.signal,
      runProof: async (_env, options) => {
        child = options.signal;
        await held;
        return { status: 'VERIFIED' };
      },
    });
    assert.deepEqual(result, { status: 'NOT_VERIFIED', code: 'RUNTIME_WORK_DAG_PROOF_TIMEOUT' });
    assert.equal(parent.signal.aborted, false);
    assert.equal(child.aborted, true);
    assert.deepEqual(await runBoundedRuntimeWorkProof({}, { signal: parent.signal,
      runProof: async () => ({ status: 'VERIFIED' }) }), { status: 'VERIFIED' });
  } finally { release(); }
});

test('already-expired parent starts no Work DAG proof', async () => {
  const parent = new AbortController();
  parent.abort(new Error('ALREADY_EXPIRED'));
  let calls = 0;
  await assert.rejects(() => runBoundedRuntimeWorkProof({}, { signal: parent.signal,
    runProof: async () => { calls++; } }), /ALREADY_EXPIRED/);
  assert.equal(calls, 0);
});
