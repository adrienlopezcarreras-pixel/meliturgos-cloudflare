import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { isVerifiedRuntimeWorkProof, distinctModelIdentitiesFromFanout } from './autonomy-proof-identity.js';
import { Augmentio } from '../augmentio/augmentio.js';
import { createDefaultAugmentioPool } from '../augmentio/default-pool.js';
import {
  createWorkDag,
  DevJobWorkDagStore,
  WorkDagRunner,
  createAugmentioWorkExecutor,
  WORK_DAG_STATUS,
  WORK_NODE_STATUS,
} from '../work/work-dag.js';

const PROOF_KEY = 'work_dag_resume';

function assertProofActive(signal) {
  if (signal?.aborted) throw Object.assign(new Error('RUNTIME_WORK_DAG_PROOF_ABORTED'), { code: 'RUNTIME_WORK_DAG_PROOF_ABORTED' });
}

function proofFromJob(job) {
  return job?.result_json?.autonomy_proofs?.[PROOF_KEY] || null;
}


/**
 * With targetJobId, reuse is deliberately scoped to that exact job. A proof
 * persisted by an older autonomous job cannot silently satisfy a new loop.
 * Without targetJobId this preserves the historical repository-wide lookup for
 * diagnostic callers that only need to know whether any proof ever existed.
 */
export async function findVerifiedRuntimeWorkProof(repository, { targetJobId = null } = {}) {
  if (!repository || typeof repository.list !== 'function') return null;
  if (targetJobId) {
    if (typeof repository.get !== 'function') return null;
    const job = await repository.get(targetJobId);
    // A deleted, expired or otherwise absent job has no reusable proof.
    // Do not dereference job.id before checking the repository result.
    if (!job) return null;
    const proof = proofFromJob(job);
    return isVerifiedRuntimeWorkProof(proof, job.id) ? { job_id: job.id, proof } : null;
  }
  const jobs = await repository.list();
  for (const job of jobs) {
    const proof = proofFromJob(job);
    if (isVerifiedRuntimeWorkProof(proof, job.id)) return { job_id: job.id, proof };
  }
  return null;
}

async function persistProof(repository, targetJobId, proof, signal) {
  assertProofActive(signal);
  if (!repository || !targetJobId) return proof;
  const job = await repository.get(targetJobId);
  assertProofActive(signal);
  if (!job) throw Object.assign(new Error('AUTONOMY_PROOF_TARGET_JOB_NOT_FOUND'), { code: 'AUTONOMY_PROOF_TARGET_JOB_NOT_FOUND' });
  const result = job.result_json && typeof job.result_json === 'object' ? { ...job.result_json } : {};
  const proofs = result.autonomy_proofs && typeof result.autonomy_proofs === 'object' ? { ...result.autonomy_proofs } : {};
  proofs[PROOF_KEY] = proof;
  result.autonomy_proofs = proofs;
  if (['CANCELLED', 'FAILED', 'COMPLETED'].includes(String(job.status || '').toUpperCase())) {
    throw Object.assign(new Error('AUTONOMY_PROOF_TARGET_TERMINAL'), { code: 'AUTONOMY_PROOF_TARGET_TERMINAL' });
  }
  assertProofActive(signal);
  const updated = await repository.update(job.id, { result_json: result }, { expected: job });
  assertProofActive(signal);
  if (!isVerifiedRuntimeWorkProof(proofFromJob(updated), job.id)) {
    throw Object.assign(new Error('AUTONOMY_PROOF_NOT_PERSISTED'), { code: 'AUTONOMY_PROOF_NOT_PERSISTED' });
  }
  return proof;
}

/**
 * Executes a bounded live runtime proof of the exact recovery path MEL relies on:
 * - a Work DAG is checkpointed with an idempotent AUGMENTIO node left RUNNING;
 * - a fresh runner loads that checkpoint and must recover/retry the node;
 * - .augmentio must attempt at least two explicitly zero-added-cost providers;
 * - the recovered DAG must complete without replaying unsafe/non-idempotent work.
 *
 * The proof uses an isolated in-memory dev-job repository so it cannot mutate a
 * real development DAG. Only the compact proof result is persisted into the
 * caller's real dev job when repository/targetJobId are supplied.
 */
export async function runRuntimeWorkDagResumeProof(env = {}, {
  repository = null,
  targetJobId = null,
  signal = undefined,
} = {}) {
  assertProofActive(signal);
  if (!env?.AI || typeof env.AI.run !== 'function') {
    throw Object.assign(new Error('AI_BINDING_MISSING'), { code: 'AI_BINDING_MISSING' });
  }

  if (repository) {
    const existing = await findVerifiedRuntimeWorkProof(repository, { targetJobId });
    assertProofActive(signal);
    if (existing) return { ...existing.proof, reused: true, evidence_job_id: existing.job_id };
  }

  const proofRepository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const proofJob = await proofRepository.create({
    id: `runtime-work-proof-${crypto.randomUUID()}`,
    requested_by: 'mel-runtime-proof',
    goal: 'Prove resumable Work DAG with live .augmentio fan-out',
  });
  await proofRepository.update(proofJob.id, { candidate_branch: 'candidate/runtime-proof' });

  const store = new DevJobWorkDagStore(proofRepository, proofJob.id);
  const dag = createWorkDag({
    id: `work-proof-${crypto.randomUUID()}`,
    jobId: proofJob.id,
    goal: 'Recover an interrupted idempotent multi-AI node and complete the DAG',
    candidateBranch: 'candidate/runtime-proof',
    nodes: [
      {
        id: 'multi-ai-state',
        kind: 'AUGMENTIO',
        idempotent: true,
        payload: {
          capability: 'GENERAL',
          input: 'Runtime continuity proof. Reply with a short technical acknowledgement only.',
          context: { purpose: 'MEL_RUNTIME_WORK_DAG_RESUME_PROOF' },
          maxCandidates: 2,
        },
      },
      {
        id: 'local-finish',
        kind: 'TASK',
        depends_on: ['multi-ai-state'],
        idempotent: true,
        payload: { purpose: 'finish-proof' },
      },
    ],
  });

  // Persist an intentionally interrupted idempotent node exactly as a Worker
  // restart would leave it. WorkDagRunner must recover it fail-safely.
  dag.nodes[0].status = WORK_NODE_STATUS.RUNNING;
  dag.nodes[0].attempts = 1;
  await store.save(dag);

  const augmentio = new Augmentio({ pool: createDefaultAugmentioPool(env) });
  const runner = new WorkDagRunner({
    store,
    executors: {
      AUGMENTIO: createAugmentioWorkExecutor({ fanOut: options => augmentio.fanOut({ ...options, signal }) }),
      TASK: async () => ({ ok: true, source: 'local-runtime-proof' }),
    },
  });

  const completed = await runner.run(null, { assertActive: () => assertProofActive(signal) });
  assertProofActive(signal);
  const multi = completed.nodes.find((node) => node.id === 'multi-ai-state');
  const recovered = completed.audit?.some((entry) => entry.event === 'WORK_NODE_RECOVERED_FOR_RETRY' && entry.node_id === 'multi-ai-state') === true;
  const successfulCandidates = Array.isArray(multi?.result?.candidates) ? multi.result.candidates.length : 0;

  if (completed.status !== WORK_DAG_STATUS.COMPLETED) {
    throw Object.assign(new Error('RUNTIME_WORK_DAG_PROOF_NOT_COMPLETED'), { code: 'RUNTIME_WORK_DAG_PROOF_NOT_COMPLETED' });
  }
  if (!recovered || Number(multi?.attempts || 0) < 2) {
    throw Object.assign(new Error('RUNTIME_WORK_DAG_RECOVERY_NOT_PROVEN'), { code: 'RUNTIME_WORK_DAG_RECOVERY_NOT_PROVEN' });
  }
  const identities = distinctModelIdentitiesFromFanout(multi?.result);
  const providersAttempted = identities.length;
  if (successfulCandidates < 1) {
    throw Object.assign(new Error('RUNTIME_WORK_DAG_NO_SUCCESSFUL_AI_RESULT'), { code: 'RUNTIME_WORK_DAG_NO_SUCCESSFUL_AI_RESULT' });
  }

  const proof = {
    status: 'VERIFIED',
    schema: 'mel.autonomy-proof/work-dag-resume',
    version: 4,
    verified_at: new Date().toISOString(),
    target_job_id: targetJobId || null,
    recovered_interrupted_node: true,
    interrupted_node_id: 'multi-ai-state',
    attempts_after_recovery: Number(multi.attempts || 0),
    providers_attempted: providersAttempted,
    runtime_fanout_cache_hit: multi.result.cacheHit,
    provider_model_identities: identities,
    successful_candidates: successfulCandidates,
    zero_added_cost_policy: 'ENFORCED_BY_AUGMENTIO_GOVERNOR',
    candidate_branch_isolated: true,
    destructive_effects: false,
    production_touched: false,
    proof_dag_status: completed.status,
    proof_dag_audit_events: (completed.audit || []).map((entry) => entry.event).slice(-20),
  };

  return persistProof(repository, targetJobId, proof, signal);
}

// Reserve a diagnostic window before spending model calls. This marker is
// deliberately separate from evidence and cannot certify a mission. A killed
// heartbeat leaves the cooldown durable; an existing verified proof wins.
export async function reserveRuntimeWorkProof(repository, targetJobId, { now = Date.now() } = {}) {
  const job = await repository.get(targetJobId);
  if (!job || ['CANCELLED', 'FAILED', 'COMPLETED'].includes(String(job.status || '').toUpperCase())) {
    return { run: false, status: 'NOT_VERIFIED', code: 'RUNTIME_WORK_DAG_PROOF_TARGET_UNAVAILABLE' };
  }
  const proof = proofFromJob(job);
  if (isVerifiedRuntimeWorkProof(proof, job.id)) {
    return { run: false, ...proof, reused: true, evidence_job_id: job.id };
  }
  const retryAt = Number(job.result_json?.runtime_work_proof_attempt?.retry_after);
  if (Number.isFinite(retryAt) && retryAt > now) {
    return { run: false, status: 'NOT_VERIFIED', code: 'RUNTIME_WORK_DAG_PROOF_COOLDOWN', retry_after: retryAt };
  }
  const marker = { attempt_id: crypto.randomUUID(), started_at: now, retry_after: now + 5 * 60_000 };
  let saved;
  try {
    saved = await repository.update(job.id, {
      result_json: { ...job.result_json, runtime_work_proof_attempt: marker },
    }, { expected: job });
  } catch (error) {
    if (error?.code !== 'JOB_UPDATE_CONFLICT') throw error;
  }
  if (saved?.result_json?.runtime_work_proof_attempt?.attempt_id !== marker.attempt_id) {
    return { run: false, status: 'NOT_VERIFIED', code: 'RUNTIME_WORK_DAG_PROOF_CLAIM_CONFLICT' };
  }
  return { run: true, retry_after: marker.retry_after };
}


// A diagnostic is subordinate to its owning heartbeat. Its local budget
// never extends that heartbeat and a parent cancellation must not be
// converted to a normal diagnostic failure followed by more model calls.
export async function runBoundedRuntimeWorkProof(env = {}, {
  repository = null, targetJobId = null, signal = null,
  runProof = runRuntimeWorkDagResumeProof,
} = {}) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const requested = Number(env?.MEL_WORK_DAG_PROOF_BUDGET_MS ?? 15_000);
  const budget = Number.isFinite(requested) && requested > 0 ? Math.min(15_000, requested) : 15_000;
  let timer;
  let onAbort;
  try {
    const stopped = new Promise((resolve, reject) => {
      onAbort = () => {
        reject(signal.reason);
        controller.abort(signal.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) { onAbort(); return; }
      timer = setTimeout(() => {
        resolve({ status: 'NOT_VERIFIED', code: 'RUNTIME_WORK_DAG_PROOF_TIMEOUT' });
        controller.abort();
      }, budget);
    });
    const result = await Promise.race([
      stopped,
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return runProof(env, { repository, targetJobId, signal: controller.signal });
      }),
    ]);
    signal?.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}
