// Dormant MAX2 execution adapter. Reuses WorkDagRunner and its persisted
// receipts. The caller must own the existing autonomy lease and provide a
// fresh, authoritative async fence check; never infer permission from a lab
// preflight, or create a parallel dispatcher.
import { WorkDagRunner } from '../work/work-dag.js';
import { assertMax2MeteredRuntimeBindings } from './max2-runtime-binding-guard.js';
import { createMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };
export async function runMax2BoundedWorkDag({
  env, store, executors, candidateSha, jobId, verifyFence, leaseDb, leaseOwner,
  signal, maxSteps = 1, executionPolicy = 'METERED_CLOUD', deferIdempotent = false, now = Date.now,
} = {}) {
  if (!store || typeof store.load !== 'function')
    fail('MAX2_DURABLE_WORK_DAG_STORE_REQUIRED');
  // A generic load/save store cannot guarantee atomic ownership of a row.
  // Require an explicit compare-and-swap contract before any mutation.
  if (store.atomicCompareAndSwap !== true || typeof store.saveIfUnchanged !== 'function') fail('MAX2_ATOMIC_WORK_DAG_STORE_REQUIRED');
  if (typeof verifyFence !== 'function') fail('MAX2_AUTHORITATIVE_FENCE_REQUIRED');
  const verifyCanonicalLease = createMax2AutonomyLeaseFence({ db: leaseDb, owner: leaseOwner, now });
  if (typeof candidateSha !== 'string' || !/^[a-f0-9]{40}$/i.test(candidateSha))
    fail('MAX2_CANDIDATE_SHA_REQUIRED');
  if (typeof jobId !== 'string' || !jobId.trim()) fail('MAX2_MISSION_ID_REQUIRED');
  if (!Number.isSafeInteger(maxSteps) || maxSteps !== 1) fail('MAX2_SINGLE_STEP_REQUIRED');
  if (executionPolicy === 'METERED_CLOUD') assertMax2MeteredRuntimeBindings(env);
  else if (executionPolicy !== 'LOCAL_ONLY' || !env?.DB?.prepare || leaseDb !== env.DB)
    fail('MAX2_EXECUTION_POLICY_INVALID');
  const assertSignal = () => {
    if (signal?.aborted) fail('MAX2_EXECUTION_ABORTED');
  };
  const fence = async () => {
    assertSignal();
    if (await verifyCanonicalLease() !== true || await verifyFence({ jobId, candidateSha }) !== true)
      fail('WORK_DAG_LEASE_LOST');
    assertSignal();
  };
  await fence();
  const dag = await store.load();
  if (!dag || dag.job_id !== jobId || dag.candidate_sha !== candidateSha)
    fail('MAX2_WORK_DAG_BINDING_MISMATCH');
  await fence();
  let expected = structuredClone(dag);
  const fencedStore = {
    load: async () => { await fence(); return store.load(); },
    save: async next => {
      await fence();
      const saved = await store.saveIfUnchanged(next, expected);
      if (!saved) fail('WORK_DAG_LEASE_LOST');
      expected = structuredClone(saved);
      return saved;
    },
  };
  const wrapped = Object.fromEntries(Object.entries(executors || {}).map(([kind, executor]) => {
    if (typeof executor !== 'function') fail('MAX2_EXECUTOR_INVALID');
    return [kind, async (node, currentDag) => {
      await fence();
      const result = await executor(node, currentDag);
      await fence();
      return result;
    }];
  }));
  const runner = new WorkDagRunner({ store: fencedStore, executors: wrapped, expectedCandidateSha: candidateSha });
  // Runner checks the abort signal synchronously before every persisted
  // transition. The authoritative async fence is re-read around provider
  // actions; one node per tick limits exposure to changing ownership.
  return runner.run(dag, { maxSteps: 1, assertActive: assertSignal, deferIdempotent });
}
