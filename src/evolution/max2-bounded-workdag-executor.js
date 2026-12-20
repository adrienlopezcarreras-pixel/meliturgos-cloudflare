// Dormant MAX2 execution adapter. Reuses WorkDagRunner and its persisted
// receipts. The caller must own the existing autonomy lease and provide a
// fresh, authoritative async fence check; never infer permission from a lab
// preflight, or create a parallel dispatcher.
import { completedMax2LocalCommand,isMax2LocalOutputComplete } from './max2-local-only-contract.js';
import { isMax2LocalOnly, readMax2LocalReadiness } from './max2-local-only-policy.js';
import { WorkDagRunner, verifyWorkDag } from '../work/work-dag.js';
import { assertMax2MeteredRuntimeBindings } from './max2-runtime-binding-guard.js';
import { createCompanionSovereigntyExecutor } from '../portability/companion-sovereignty-executor.js';
import { evaluateOptionalAiResultProof } from '../devices/companion-compute-admission.js';
import { planSha256 } from '../portability/atomic-dispatch.mjs';
import { createMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const localTokenLimit = 512;
function localResult(result, commandId) {
  // Localhost alone is not a guarantee of local inference for cloud-backed
  // Ollama tags. Never accept a cloud-labelled model as local evidence.
  if (result.network_scope !== 'localhost-only' || result.ollama_cloud_disabled !== true || /cloud/i.test(result.model) ||
      typeof result.text !== 'string' || result.text.length > 12000 ||
      !isMax2LocalOutputComplete(result, localTokenLimit))
    fail('MAX2_LOCAL_RESULT_UNVERIFIED');
  return { text: result.text, provider: 'local-companion-ai', backend: result.backend,
    model: result.model, command_id: commandId, added_cost: 0,
    artifacts: [{ type: 'ollama-result', command_id: commandId, model: result.model }] };
}
export async function runMax2BoundedWorkDag({
  env, store, executors, candidateSha, jobId, verifyFence, leaseDb, leaseOwner,
  signal, maxSteps = 1, executionPolicy = null, deferIdempotent = false, now = Date.now,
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
  const receiptBacked = deferIdempotent === true;
  if (receiptBacked && (!['LOCAL_ONLY','METERED_CLOUD'].includes(executionPolicy) ||
      leaseDb !== env?.DB || !dag?.nodes?.length ||
      !dag.nodes.every(n=>n.kind==='TASK'&&n.idempotent===true&&
        n.payload?.schema==='mel.max2.receipt-step/v1'&&n.payload.policy===executionPolicy)))
    fail('MAX2_RECEIPT_BACKED_DAG_REQUIRED');
  if (!receiptBacked && executionPolicy !== null) fail('MAX2_EXECUTION_POLICY_INVALID');
  const localOnly = selectedLocal || isMax2LocalOnly(env, dag) || executionPolicy === 'LOCAL_ONLY';
  if (localOnly && executionPolicy === 'METERED_CLOUD') fail('MAX2_CLOUD_POLICY_DENIED');
  if (!localOnly) assertMax2MeteredRuntimeBindings(env);
  else if (!env?.DB?.prepare || leaseDb !== env.DB) fail('MAX2_LOCAL_CANONICAL_DB_REQUIRED');
  if (!dag || dag.job_id !== jobId || dag.candidate_sha !== candidateSha)
    fail('MAX2_WORK_DAG_BINDING_MISMATCH');
  await fence();
  // A generic idempotent Work-DAG node is not proof of provider idempotency.
  // Until durable provider receipts can be joined to this node, never replay
  // a previously started MAX2 invocation on the next supervisor tick.
  if (!localOnly && !receiptBacked && dag.nodes?.some(node => node.status === 'RUNNING' && node.idempotent === true))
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
  if (localOnly && !receiptBacked && dag.nodes.some(node => !['AUGMENTIO','TEACHER'].includes(node.kind)))
    fail('MAX2_LOCAL_ONLY_NODE_UNSUPPORTED');
  if (localOnly && !receiptBacked) {
    await verifyWorkDag(dag);
    // Persist the policy before START, so removing the green marker or
    // restarting a Worker cannot silently convert a mission to cloud.
    if (!dag.max2_execution_policy && dag.status !== 'COMPLETED' && dag.status !== 'BLOCKED') {
      dag = await fencedStore.save({ ...dag, max2_execution_policy: 'LOCAL_ONLY' });
    }
    // Recover the exact previously submitted local command before considering
    // new dispatch. Never turn a timeout or unknown state into a new request.
    const interrupted = dag.nodes.filter(node =>
      node.status === 'RUNNING' || (node.status === 'FAILED' && node.local_receipt));
    if (interrupted.length) {
      if (interrupted.length !== 1 || !interrupted[0].local_receipt)
        fail('MAX2_INTERRUPTED_NODE_RECONCILIATION_REQUIRED');
      const node = interrupted[0], receipt = node.local_receipt;
      if (node.kind !== 'AUGMENTIO' || receipt.action !== 'sovereignty.ai.invoke' ||
          !receipt.command_id || !receipt.device_id || !receipt.session_id ||
          !/^[a-f0-9]{64}$/.test(receipt.plan_sha256 || ''))
        fail('MAX2_LOCAL_RECEIPT_UNVERIFIED');
      const row = await env.DB.prepare('SELECT status,session_id,plan_json,result_json,error_code,created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=? LIMIT 1')
        .bind(receipt.command_id,receipt.device_id).first();
      if (!row || row.status !== 'SUCCEEDED')
        fail('MAX2_LOCAL_RECEIPT_PENDING_RECONCILIATION');
      if (row.session_id !== receipt.session_id || typeof row.plan_json !== 'string' ||
          await planSha256(row.plan_json) !== receipt.plan_sha256 ||
          !completedMax2LocalCommand(row,receipt.deadline_at) ||
          !Number.isSafeInteger(receipt.prepared_at) || row.created_at < receipt.prepared_at)
        fail('MAX2_LOCAL_RECEIPT_UNVERIFIED');
      let plan, output;
      try {
        plan = JSON.parse(row.plan_json);
        output = JSON.parse(row.result_json);
      } catch { fail('MAX2_LOCAL_RECEIPT_UNVERIFIED'); }
      const step = plan?.steps?.[0];
      if (plan?.schema !== 'mel.sovereignty.local-command/v1' || plan.internal_executor !== true ||
          plan.owner_authorized !== true || plan.steps?.length !== 1 ||
          step.action !== 'sovereignty.ai.invoke' || step.payload?.local_only !== true || step.payload?.owner_inference_deadline_ms !== receipt.deadline_at ||
          JSON.stringify(step.payload?.messages) !== JSON.stringify([{role:'user',content:node.payload?.input}]) ||
          step.payload.max_tokens !== localTokenLimit || !evaluateOptionalAiResultProof({plan,result:output}).ok)
        fail('MAX2_LOCAL_RESULT_UNVERIFIED');
      const result = localResult(output.outputs[0], receipt.command_id);
      node.result = result;
      node.artifacts = result.artifacts;
      node.status = 'COMPLETED'; node.error = null;
      dag.artifacts = [...(dag.artifacts||[]).filter(item=>item.node_id!==node.id),
        ...result.artifacts.map(artifact=>({node_id:node.id,artifact}))].slice(0,100);
      dag.audit = [...(dag.audit||[]), {event:'WORK_NODE_COMPLETED',at:Date.now(),node_id:node.id,
        kind:node.kind,artifact_count:result.artifacts.length,recovered_local_receipt:true}];
      dag.status = dag.nodes.every(item=>item.status==='COMPLETED')?'COMPLETED':'RUNNING';
      if (dag.status==='COMPLETED') dag.audit.push({event:'WORK_DAG_COMPLETED',at:Date.now()});
      return fencedStore.save(dag); // Recovery itself consumes the bounded tick.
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
      bindReceiptToPlan: true,
      persistReceipt: async receipt => {
        await fence();
        if (node.local_receipt) return false;
        node.local_receipt = { ...receipt, added_cost: 0 };
        await fencedStore.save(currentDag);
        return true;
      },
      authorizeDispatch: async () => { await fence(); return true; },
    });
    // Let the owner-configured Companion select an installed, profile-compatible model.
    const payload = { local_only: true, required_compute_profile: 'light', messages: [{ role: 'user', content: input }],
      temperature: 0, max_tokens: localTokenLimit };
    const result = await execute({ capability: 'sovereignty.ai', action: 'invoke', payload, signal });
    if (result?.ok !== true) fail(result?.code || 'MAX2_LOCAL_INFERENCE_FAILED');
    const proof = evaluateOptionalAiResultProof({
      plan: { schema: 'mel.sovereignty.local-command/v1', steps: [{ action: 'sovereignty.ai.invoke', payload }] },
      result: { outputs: [result] },
    });
    if (!proof.ok || result.command_id !== node.local_receipt?.command_id ||
        result.device_id !== node.local_receipt?.device_id) fail('MAX2_LOCAL_RESULT_UNVERIFIED');
    return localResult(result, result.command_id);
  };
  // No arbitrary executor or cloud adapter in the PC-only lane.
  if (localOnly && !receiptBacked) executors = { AUGMENTIO: localExecutor };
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
  return runner.run(dag, { maxSteps: 1, assertActive: assertSignal, deferIdempotent: receiptBacked });
}
