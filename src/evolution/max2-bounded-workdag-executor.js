// Dormant MAX2 execution adapter. Reuses WorkDagRunner and its persisted
// receipts. The caller must own the existing autonomy lease and provide a
// fresh, authoritative async fence check; never infer permission from a lab
// preflight, or create a parallel dispatcher.
import { isMax2LocalOnly, readMax2LocalReadiness } from './max2-local-only-policy.js';
import { WorkDagRunner, verifyWorkDag } from '../work/work-dag.js';
import { assertMax2MeteredRuntimeBindings } from './max2-runtime-binding-guard.js';
import { createCompanionSovereigntyExecutor } from '../portability/companion-sovereignty-executor.js';
import { evaluateOptionalAiResultProof } from '../devices/companion-compute-admission.js';
import { LOCAL_PC_CODER_MODEL } from '../models/local-pc-model.js';
import { createMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };
export async function runMax2BoundedWorkDag({
  env, store, executors, candidateSha, jobId, verifyFence, leaseDb, leaseOwner,
  signal, maxSteps = 1,
} = {}) {
  if (!store || typeof store.load !== 'function')
    fail('MAX2_DURABLE_WORK_DAG_STORE_REQUIRED');
  // A generic load/save store cannot guarantee atomic ownership of a row.
  // Require an explicit compare-and-swap contract before any mutation.
  if (store.atomicCompareAndSwap !== true || typeof store.saveIfUnchanged !== 'function') fail('MAX2_ATOMIC_WORK_DAG_STORE_REQUIRED');
  if (typeof verifyFence !== 'function') fail('MAX2_AUTHORITATIVE_FENCE_REQUIRED');
  const verifyCanonicalLease = createMax2AutonomyLeaseFence({ db: leaseDb, owner: leaseOwner });
  if (typeof candidateSha !== 'string' || !/^[a-f0-9]{40}$/i.test(candidateSha))
    fail('MAX2_CANDIDATE_SHA_REQUIRED');
  if (typeof jobId !== 'string' || !jobId.trim()) fail('MAX2_MISSION_ID_REQUIRED');
  if (!Number.isSafeInteger(maxSteps) || maxSteps !== 1) fail('MAX2_SINGLE_STEP_REQUIRED');
  // Reuse the existing MEL runtime mode set by bindLocalPcWorkersAi.
  // Never run its cloud-fallback adapter from this MAX2 lane.
  const selectedLocal = isMax2LocalOnly(env);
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
  let dag = await store.load();
  const localOnly = selectedLocal || isMax2LocalOnly(env, dag);
  if (!localOnly) assertMax2MeteredRuntimeBindings(env);
  else if (!env?.DB?.prepare || leaseDb !== env.DB) fail('MAX2_LOCAL_CANONICAL_DB_REQUIRED');
  if (!dag || dag.job_id !== jobId || dag.candidate_sha !== candidateSha)
    fail('MAX2_WORK_DAG_BINDING_MISMATCH');
  await fence();
  // A generic idempotent Work-DAG node is not proof of provider idempotency.
  // Until durable provider receipts can be joined to this node, never replay
  // a previously started MAX2 invocation on the next supervisor tick.
  if (dag.nodes?.some(node => node.status === 'RUNNING' && node.idempotent === true))
    fail('MAX2_INTERRUPTED_NODE_RECONCILIATION_REQUIRED');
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
  if (localOnly && dag.nodes.some(node => !['AUGMENTIO','TEACHER'].includes(node.kind)))
    fail('MAX2_LOCAL_ONLY_NODE_UNSUPPORTED');
  if (localOnly) {
    await verifyWorkDag(dag);
    // Persist the policy before START, so removing the green marker or
    // restarting a Worker cannot silently convert a mission to cloud.
    if (!dag.max2_execution_policy && dag.status !== 'COMPLETED' && dag.status !== 'BLOCKED') {
      dag = await fencedStore.save({ ...dag, max2_execution_policy: 'LOCAL_ONLY' });
    }
    // A verified terminal checkpoint must remain readable even while offline.
    if (dag.status !== 'COMPLETED' && dag.status !== 'BLOCKED' &&
        !dag.nodes.some(node => node.status === 'WAITING_TEACHER')) {
      const ready = await readMax2LocalReadiness(env);
      if (!ready.ok) fail('MAX2_LOCAL_PC_NOT_READY');
    }
  }
  const localExecutor = async (node, currentDag) => {
    const input = node.payload?.input;
    if (typeof input !== 'string' || !input.trim() || input.length > 12000)
      fail('MAX2_LOCAL_INPUT_INVALID');
    // Recheck the existing PC readiness and pin the same device. The
    // canonical Companion executor additionally checks fresh compute
    // telemetry, local consent, engine version and claim-time admission.
    const ready = await readMax2LocalReadiness(env);
    if (!ready?.ok || !ready.device_id) fail('MAX2_LOCAL_PC_NOT_READY');
    await fence();
    const execute = createCompanionSovereigntyExecutor({ DB: env.DB }, {
      deviceId: ready.device_id,
      timeoutMs: 120000,
      persistReceipt: async receipt => {
        await fence();
        if (node.local_receipt) return false;
        node.local_receipt = { ...receipt, model: LOCAL_PC_CODER_MODEL, added_cost: 0 };
        await fencedStore.save(currentDag);
        return true;
      },
      authorizeDispatch: async () => { await fence(); return true; },
    });
    const payload = { model: LOCAL_PC_CODER_MODEL, messages: [{ role: 'user', content: input }],
      temperature: 0, max_tokens: 512 };
    const result = await execute({ capability: 'sovereignty.ai', action: 'invoke', payload, signal });
    if (result?.ok !== true) fail(result?.code || 'MAX2_LOCAL_INFERENCE_FAILED');
    const proof = evaluateOptionalAiResultProof({
      plan: { schema: 'mel.sovereignty.local-command/v1', steps: [{ action: 'sovereignty.ai.invoke', payload }] },
      result: { outputs: [result] },
    });
    if (!proof.ok || result.command_id !== node.local_receipt?.command_id ||
        result.device_id !== node.local_receipt?.device_id) fail('MAX2_LOCAL_RESULT_UNVERIFIED');
    return { text: result.text, provider: 'local-companion-ai', backend: result.backend,
      model: result.model, command_id: result.command_id, added_cost: 0,
      artifacts: [{ type: 'ollama-result', command_id: result.command_id, model: result.model }] };
  };
  // No arbitrary executor or cloud adapter in the PC-only lane.
  if (localOnly) executors = { AUGMENTIO: localExecutor };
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
  return runner.run(dag, { maxSteps: 1, assertActive: assertSignal });
}
