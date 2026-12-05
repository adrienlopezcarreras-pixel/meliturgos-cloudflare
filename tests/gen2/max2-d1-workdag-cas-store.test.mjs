import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkDag, signWorkDagCheckpoint } from '../../src/work/work-dag.js';
import { Max2D1WorkDagCasStore } from '../../src/evolution/max2-d1-workdag-cas-store.js';

const sha = 'a'.repeat(40);
async function fixture() {
  const initial = await signWorkDagCheckpoint(createWorkDag({
    id: 'dag-1', jobId: 'mission-1', goal: 'CAS',
    candidateSha: sha, candidateBranch: 'candidate/mel-clean-autonomy',
    nodes: [{ id: 'step-1', kind: 'TASK', idempotent: false }],
  }));
  let job = { id: 'mission-1', status: 'TEACHER_APPROVED', updated_at: 1,
    result_json: { work_dag: initial }, plan_json: {} };
  const repository = {
    get: async () => structuredClone(job),
    update: async (_id, patch, { expected }) => {
      if (job.updated_at !== expected.updated_at ||
          JSON.stringify(job.result_json) !== JSON.stringify(expected.result_json))
        throw Object.assign(new Error('JOB_UPDATE_CONFLICT'), { code: 'JOB_UPDATE_CONFLICT' });
      job = { ...job, ...structuredClone(patch), updated_at: job.updated_at + 1 };
      return structuredClone(job);
    },
  };
  return { store: new Max2D1WorkDagCasStore(repository, job.id),
    initial, change: () => { job.result_json.work_dag = { ...job.result_json.work_dag, integrity_sha256: 'b'.repeat(64) }; job.updated_at++; }, cancel: () => { job.status = 'CANCELLED'; } };
}

test('CAS store persists signed checkpoint against the exact expected row', async () => {
  const { store, initial } = await fixture();
  const next = structuredClone(initial);
  next.audit.push({ event: 'WORK_NODE_STARTED', at: Date.now() });
  const saved = await store.saveIfUnchanged(next, initial);
  assert.notEqual(saved.integrity_sha256, initial.integrity_sha256);
  assert.equal((await store.load()).integrity_sha256, saved.integrity_sha256);
});

test('CAS store rejects stale row and cancelled mission', async () => {
  const stale = await fixture(); stale.change();
  await assert.rejects(stale.store.saveIfUnchanged(stale.initial, stale.initial),
    { code: 'WORK_DAG_LEASE_LOST' });
  const cancelled = await fixture(); cancelled.cancel();
  await assert.rejects(cancelled.store.saveIfUnchanged(cancelled.initial, cancelled.initial),
    { code: 'MAX2_MISSION_CANCELLED' });
});

test('CAS store refuses a repository response that does not confirm the signed checkpoint', async () => {
  const { initial } = await fixture();
  const repository = {
    get: async () => ({ id: 'mission-1', status: 'TEACHER_APPROVED', updated_at: 1,
      result_json: { work_dag: structuredClone(initial) } }),
    update: async () => ({ status: 'TEACHER_APPROVED', result_json: { work_dag: structuredClone(initial) } }),
  };
  const store = new Max2D1WorkDagCasStore(repository, 'mission-1');
  const next = structuredClone(initial);
  next.audit.push({ event: 'WORK_NODE_STARTED', at: Date.now() });
  await assert.rejects(store.saveIfUnchanged(next, initial),
    { code: 'MAX2_DURABLE_WRITE_UNVERIFIED' });
});
