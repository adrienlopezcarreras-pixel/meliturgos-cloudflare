import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkDag, DevJobWorkDagStore, signWorkDagCheckpoint } from '../../src/work/work-dag.js';
import { runMax2BoundedWorkDag } from '../../src/evolution/max2-bounded-workdag-executor.js';
import { AUTONOMY_RUNTIME_LEASE_KEY } from '../../src/evolution/autonomy-runtime-lease.js';
import { MAINTENANCE_FENCE_ID } from '../../src/maintenance/maintenance-gate.js';

const sha = 'a'.repeat(40);
const env = { DB: { prepare() {} }, AI: { __melNeuronBudget: true, __melTrackedCutover: true, run: async () => ({}) } };
const leaseDb = { prepare(sql) { return { bind(key) { return { first: async () => { const expires = Date.now() + 60_000; return key === AUTONOMY_RUNTIME_LEASE_KEY ? { status: 'LEASED:max2-owner', last_seen: expires, metadata_json: JSON.stringify({ kind: 'AUTONOMY_RUNTIME_LEASE', expires_at: expires }) } : key === MAINTENANCE_FENCE_ID ? { status: 'CLEAR' } : null; } }; } }; } };
const store = dag => ({ atomicCompareAndSwap: true, load: async () => dag, save: async next => next, saveIfUnchanged: async next => next });
const call = overrides => runMax2BoundedWorkDag({
  env, store: store(null), executors: {}, candidateSha: sha,
  jobId: 'mission-1', verifyFence: async () => true, leaseDb, leaseOwner: 'max2-owner', ...overrides
});

test('rejects missing authoritative fence before any durable read', async () => {
  let reads = 0;
  await assert.rejects(call({ verifyFence: null,
    store: { atomicCompareAndSwap: true, load: async () => { reads++; return null; }, save: async () => {}, saveIfUnchanged: async next => next } }),
  { code: 'MAX2_AUTHORITATIVE_FENCE_REQUIRED' });
  assert.equal(reads, 0);
});

test('rejects lost fence before reading or writing a mission', async () => {
  let reads = 0;
  await assert.rejects(call({ verifyFence: async () => false,
    store: { atomicCompareAndSwap: true, load: async () => { reads++; return null; }, save: async () => {}, saveIfUnchanged: async next => next } }),
  { code: 'WORK_DAG_LEASE_LOST' });
  assert.equal(reads, 0);
});

test('rejects mismatched durable mission binding', async () => {
  await assert.rejects(call({ store: store({ job_id: 'other', candidate_sha: sha }) }),
    { code: 'MAX2_WORK_DAG_BINDING_MISMATCH' });
});

test('refuses unmetered AI and multi-node dispatch', async () => {
  await assert.rejects(call({ env: { DB: env.DB, AI: { run() {} } } }),
    { code: 'MAX2_RUNTIME_CLOUD_METER_UNVERIFIED' });
  await assert.rejects(call({ maxSteps: 2 }), { code: 'MAX2_SINGLE_STEP_REQUIRED' });
});

test('refuses a cancelled signal before mission access', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(call({ signal: controller.signal }), { code: 'MAX2_EXECUTION_ABORTED' });
});

test('fences durable writes after ownership changes during execution', async () => {
  const job = { id: 'mission-1', result_json: {} };
  let writes = 0;
  const repository = {
    get: async () => structuredClone(job),
    update: async (_id, patch) => { writes++; Object.assign(job, structuredClone(patch)); return structuredClone(job); },
  };
  const persistent = new DevJobWorkDagStore(repository, job.id);
  const initial = createWorkDag({
    id: 'dag-1', jobId: job.id, goal: 'fenced test',
    candidateBranch: 'candidate/mel-clean-autonomy', candidateSha: sha,
    nodes: [{ id: 'step-1', kind: 'TASK', idempotent: false }],
  });
  await persistent.save(initial);
  const baseline = writes;
  let active = true;
  await assert.rejects(call({
    store: { atomicCompareAndSwap: true, load: () => persistent.load(), save: next => persistent.save(next), saveIfUnchanged: async (next, expected) => {
      assert.equal(expected.job_id, 'mission-1');
      return persistent.save(next); // deterministic test double; D1 CAS is qualified separately
    } },
    verifyFence: async () => active,
    executors: { TASK: async () => { active = false; return { artifacts: [{ type: 'test' }] }; } },
  }), { code: 'WORK_DAG_LEASE_LOST' });
  assert.equal(writes, baseline + 1, 'only the STARTED checkpoint may persist');
  assert.equal(job.result_json.work_dag.nodes[0].status, 'RUNNING');
});

test('rejects legacy WorkDAG store without an atomic CAS guarantee', async () => {
  await assert.rejects(call({
    store: { load: async () => null, save: async () => null },
  }), { code: 'MAX2_ATOMIC_WORK_DAG_STORE_REQUIRED' });
});

test('rejects loss of canonical D1 lease even when caller fence claims success', async () => {
  let reads = 0;
  const lostLeaseDb = { prepare() { return { bind(key) { return { first: async () =>
    key === AUTONOMY_RUNTIME_LEASE_KEY
      ? { status: 'LEASED:someone-else', last_seen: Date.now() + 60_000,
          metadata_json: JSON.stringify({ kind: 'AUTONOMY_RUNTIME_LEASE', expires_at: Date.now() + 60_000 }) }
      : { status: 'CLEAR' }
  }; } }; } };
  await assert.rejects(call({
    leaseDb: lostLeaseDb,
    store: { atomicCompareAndSwap: true, load: async () => { reads++; return null; },
      save: async () => {}, saveIfUnchanged: async next => next },
    verifyFence: async () => true,
  }), { code: 'WORK_DAG_LEASE_LOST' });
  assert.equal(reads, 0);
});

import { Max2D1WorkDagCasStore } from '../../src/evolution/max2-d1-workdag-cas-store.js';
import { D1DevJobRepository } from '../../src/dev/d1-dev-job-repository.js';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';

test('canonical SQL CAS adapter executes exactly once without an unsafe save method', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mission-1', requested_by: 'owner', goal: 'MAX2 SQL integration' });
    const initial = await new DevJobWorkDagStore(repository, job.id).save(createWorkDag({
      id: 'sql-dag', jobId: job.id, goal: job.goal, candidateSha: sha,
      candidateBranch: 'candidate/mel-clean-autonomy',
      nodes: [{ id: 'one', kind: 'TASK', idempotent: false }],
    }));
    const cas = new Max2D1WorkDagCasStore(repository, job.id);
    assert.equal(typeof cas.save, 'undefined');
    let calls = 0;
    const executors = { TASK: async () => { calls++; return { artifacts: [{ type: 'test' }] }; } };
    const completed = await call({ store: cas, executors });
    assert.equal(completed.status, 'COMPLETED');
    assert.equal((await cas.load()).integrity_sha256, completed.integrity_sha256);
    await call({ store: cas, executors });
    assert.equal(calls, 1);
    await assert.rejects(cas.saveIfUnchanged(initial, initial), { code: 'WORK_DAG_LEASE_LOST' });
  } finally { db.close(); }
});

test('interrupted idempotent MAX2 node cannot replay an ambiguous provider action', async () => {
  const dag = createWorkDag({
    id: 'interrupted', jobId: 'mission-1', goal: 'ambiguous', candidateSha: sha,
    candidateBranch: 'candidate/mel-clean-autonomy',
    nodes: [{ id: 'one', kind: 'AUGMENTIO', idempotent: true }],
  });
  dag.nodes[0].status = 'RUNNING';
  dag.nodes[0].attempts = 1;
  const signed = await signWorkDagCheckpoint(dag);
  let writes = 0, calls = 0;
  await assert.rejects(call({
    store: { atomicCompareAndSwap: true, load: async () => signed,
      saveIfUnchanged: async next => { writes++; return next; } },
    executors: { AUGMENTIO: async () => { calls++; } },
  }), { code: 'MAX2_INTERRUPTED_NODE_RECONCILIATION_REQUIRED' });
  assert.equal(writes, 0);
  assert.equal(calls, 0);
});

test('canonical D1 CAS store runs and resumes a bounded DAG without unsafe legacy save', async () => {
  const db = sqliteD1();
  try {
    const repo = new D1DevJobRepository(db);
    const job = await repo.create({id:'max2-cas-integration',goal:'isolated bounded DAG'});
    await repo.update(job.id,{status:'TEACHER_APPROVED',candidate_branch:'candidate/mel-clean-autonomy'});
    const seed = new DevJobWorkDagStore(repo,job.id);
    await seed.save(createWorkDag({id:'dag-cas-integration',jobId:job.id,goal:'two local steps',
      candidateBranch:'candidate/mel-clean-autonomy',candidateSha:sha,
      nodes:[{id:'one',kind:'TASK',idempotent:true},{id:'two',kind:'TASK',depends_on:['one'],idempotent:true}]}));
    const cas = new Max2D1WorkDagCasStore(repo,job.id);
    assert.equal(typeof cas.save,'undefined');
    let executions=0;
    const run=()=>call({jobId:job.id,store:cas,executors:{TASK:async()=>({artifacts:[{type:'test',n:++executions}]})}});
    const first=await run();
    assert.equal(first.nodes[0].status,'COMPLETED');
    assert.equal(first.nodes[1].status,'PENDING');
    const second=await run();
    assert.equal(second.status,'COMPLETED');
    const third=await run();
    assert.equal(third.status,'COMPLETED');
    assert.equal(executions,2);
  } finally { db.close(); }
});

test('bounded runner uses the invocation clock for every canonical lease check',async()=>{
 const acquiredAt=Date.parse('2026-12-03T10:00:00Z');
 let clock=acquiredAt;
 const expires=acquiredAt+90000;
 const db={prepare(){return {bind(key){return {first:async()=>key===AUTONOMY_RUNTIME_LEASE_KEY?
  {status:'LEASED:max2-owner',last_seen:expires,metadata_json:JSON.stringify({kind:'AUTONOMY_RUNTIME_LEASE',expires_at:expires})}:null};}};}};
 let reads=0;
 const s={atomicCompareAndSwap:true,load:async()=>{reads++;return null;},saveIfUnchanged:async()=>{throw Error('unexpected write');}};
 await assert.rejects(call({leaseDb:db,store:s,now:()=>clock}),{code:'MAX2_WORK_DAG_BINDING_MISMATCH'});
 assert.equal(reads,1);
 clock=expires;
 await assert.rejects(call({leaseDb:db,store:s,now:()=>clock}),{code:'WORK_DAG_LEASE_LOST'});
 assert.equal(reads,1);
});
