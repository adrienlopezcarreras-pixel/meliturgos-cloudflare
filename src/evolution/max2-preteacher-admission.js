// Read-only admission for preparation of a local Teacher request.
// This is NOT a cutover grant, an inference permission, or a release gate.
import { verifyMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';
import { isMax2ReceiptMission } from './max2-owner-cutover.js';

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const STAGES = new Set(['PLANNING', 'COUNCIL_COMPLETE']);
const wait = code => ({ allowed: false, code, executionPolicy: 'LOCAL_ONLY',
  inferenceAllowed: false, developmentAllowed: false, releaseAuthorized: false });
function deployedSha(env) {
  try {
    const sha = String(env?.MEL_DEPLOYED_GIT_SHA ||
      (typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? MEL_DEPLOYED_GIT_SHA : '')).toLowerCase();
    return SHA.test(sha) ? sha : null;
  } catch { return null; }
}
async function controlSnapshot(db, sha) {
  const row = await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
    .bind('mel-autonomy-control').first();
  const raw = JSON.parse(row?.metadata_json || '{}');
  if (!['RUNNING', 'MAX_AUTONOMY'].includes(row?.status) ||
      raw.paused !== false || raw.max_autonomy !== true ||
      (raw.owner_stopped !== undefined && raw.owner_stopped !== false) ||
      raw.repair != null || raw.repair_invalid === true ||
      raw.max2_release_reauthorization_required === true ||
      raw.max2_cutover != null ||
      !Number.isSafeInteger(raw.owner_control_version) || raw.owner_control_version <= 0 ||
      raw.launch_approved_sha !== sha || !DIGEST.test(raw.launch_gate_digest || '')) return null;
  return { version: raw.owner_control_version, lastSeen: row.last_seen,
    status: row.status, metadata: row.metadata_json };
}
function preparable(job) {
  return typeof job?.id === 'string' && job.id.length > 0 &&
    job.requested_by === 'mel-autonomy' && STAGES.has(job.status) &&
    job.optional_context?.work_mode !== 'VERIFY_RUNTIME' &&
    !job.result_json?.teacher_bridge && !isMax2ReceiptMission(job) &&
    !job.result_json?.work_dag && !job.result_json?.implementation_proposal &&
    !job.result_json?.bridge_preparation && !job.result_json?.repair_cycle &&
    !job.result_json?.runtime_retry;
}

// The caller must be the canonical scheduler holding its existing lease,
// pass its canonical repository, and claim QUEUED jobs through its existing
// atomic claim first. Call again immediately before any guarded write;
// use the repository's existing expected-revision CAS. No writes here.
export async function inspectMax2PreTeacherAdmission({
  env, repository, job, runtimeLeaseOwner, signal, now = Date.now
} = {}) {
  if (signal?.aborted) return wait('MAX2_PRETEACHER_ABORTED');
  if (env?.MEL_AUTONOMY_ENGINE !== 'MAX2_ONLY' ||
      env?.MEL_MAX2_RUNTIME_ENABLED !== 'true' ||
      env?.MEL_MAX2_LOCAL_RUNTIME_ENABLED !== 'true')
    return wait('MAX2_PRETEACHER_DISABLED');
  const sha = deployedSha(env);
  if (!sha || !env?.DB?.prepare || !repository?.get || !preparable(job) ||
      job.updated_at == null || typeof runtimeLeaseOwner !== 'string' || !runtimeLeaseOwner.trim())
    return wait('MAX2_PRETEACHER_CANONICAL_INPUT_REQUIRED');
  try {
    const before = await controlSnapshot(env.DB, sha);
    if (!before) return wait('MAX2_PRETEACHER_OWNER_AUTHORITY_REQUIRED');
    if (!await verifyMax2AutonomyLeaseFence({ db: env.DB, owner: runtimeLeaseOwner, now: now() }))
      return wait('MAX2_PRETEACHER_LEASE_REQUIRED');
    const current = await repository.get(job.id);
    if (!preparable(current) || current.id !== job.id ||
        current.updated_at !== job.updated_at || current.status !== job.status)
      return wait('MAX2_PRETEACHER_JOB_CHANGED');
    if (!await verifyMax2AutonomyLeaseFence({ db: env.DB, owner: runtimeLeaseOwner, now: now() }))
      return wait('MAX2_PRETEACHER_LEASE_REQUIRED');
    const after = await controlSnapshot(env.DB, sha);
    if (signal?.aborted) return wait('MAX2_PRETEACHER_ABORTED');
    if (!after || JSON.stringify(after) !== JSON.stringify(before))
      return wait('MAX2_PRETEACHER_OWNER_AUTHORITY_CHANGED');
    if (env.MEL_AUTONOMY_ENGINE !== 'MAX2_ONLY' ||
        env.MEL_MAX2_RUNTIME_ENABLED !== 'true' ||
        env.MEL_MAX2_LOCAL_RUNTIME_ENABLED !== 'true' || deployedSha(env) !== sha)
      return wait('MAX2_PRETEACHER_DISABLED');
    return { allowed: true, code: 'MAX2_PRETEACHER_PREPARATION_ONLY',
      executionPolicy: 'LOCAL_ONLY', jobId: current.id,
      jobRevision: current.updated_at, workerSha: sha, ownerControlVersion: before.version,
      inferenceAllowed: false, developmentAllowed: false, releaseAuthorized: false };
  } catch { return wait('MAX2_PRETEACHER_AUTHORITY_UNAVAILABLE'); }
}
