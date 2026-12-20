import {COMPANION_COMPUTE_PROFILES, isMax2Profile, supportsMax2OwnerProfiles} from '../devices/companion-compute-admission.js';
// Isolated MAX2 LOCAL_ONLY inference contract. Not wired to the scheduler.
// The caller supplies the authenticated local Companion/Ollama transport.
// No env, cloud binding, generic provider pool, or fallback is accepted.
export const MAX2_LOCAL_MESSAGE_LIMIT=2400;
const wait = code => ({kind:'WAIT',code,cloudFallbackAllowed:false,activationAuthorized:false});
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[A-Za-z0-9_.:-]{1,180}$/;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
export function validateMax2LocalOperation(op) {
  if (!op || op.policy !== 'LOCAL_ONLY' || !matches(op.jobId, ID) ||
      !matches(op.nodeId, ID) || !matches(op.candidateSha, SHA) ||
      !Number.isSafeInteger(op.ownerControlVersion) || op.ownerControlVersion <= 0 ||
      !['PLAN','IMPLEMENT'].includes(op.phase)) return wait('MAX2_LOCAL_IDENTITY_INVALID');
  return {kind:'LOCAL_CONTRACT_VALIDATED',cloudFallbackAllowed:false,activationAuthorized:false};
}
export function evaluateMax2LocalAdmission(op, proof, now = Date.now()) {
  const identity=validateMax2LocalOperation(op);
  if(identity.kind==='WAIT')return identity;
  if (!proof || proof.ownerPaused !== false || proof.safetyStop !== false ||
      proof.ownerControlVersion !== op.ownerControlVersion ||
      proof.jobId !== op.jobId || proof.candidateSha !== op.candidateSha ||
      proof.canonicalHolder !== true || proof.leaseValid !== true ||
      proof.maintenanceClear !== true) return wait('MAX2_LOCAL_FENCE_BLOCKED');
  const v3=matches(op.modelDigest,/^[a-f0-9]{64}$/)&&supportsMax2OwnerProfiles({
    engine_version:proof.engineVersion,max2_observed_cpu_guard_contract:proof.observedCpuGuard});
  if (proof.localComputeEnabled !== true || !isMax2Profile(proof.profile) || (!v3 && proof.profile !== 'light') ||
      proof.backend !== 'ollama-localhost' || proof.authenticated !== true ||
      proof.activeJobs !== 0 || !Number.isFinite(proof.cpuPercent) ||
      proof.cpuPercent < 0 || proof.cpuPercent >= (v3 ? 80 : proof.observedCpuGuard === 'v2' ? 70 : 15) ||
      !Number.isSafeInteger(proof.observedAt) || !Number.isSafeInteger(now) ||
      proof.observedAt <= 0 || proof.observedAt > now || now-proof.observedAt > 10000 ||
      typeof proof.gpuAuthorized !== 'boolean') return wait('MAX2_LOCAL_COMPUTE_WAIT');
  return {kind:'LOCAL_ADMISSION_VALIDATED',cloudFallbackAllowed:false,
    activationAuthorized:false,cpuTargetPercent:COMPANION_COMPUTE_PROFILES[proof.profile].cpu_percent,gpuAllowed:proof.gpuAuthorized};
}
// A local timeout is not proof of no execution. This function is deliberately
// passive and cannot dispatch, release, or change an owner control.
export function classifyMax2LocalReceipt(op, receipt) {
  const identity=validateMax2LocalOperation(op);
  if(identity.kind==='WAIT')return identity;
  if(receipt == null)return wait('MAX2_LOCAL_RECEIPT_ABSENT');
  if(receipt.jobId!==op.jobId || receipt.nodeId!==op.nodeId ||
     receipt.candidateSha!==op.candidateSha || receipt.phase!==op.phase ||
     receipt.ownerControlVersion!==op.ownerControlVersion ||
     receipt.backend!=='ollama-localhost' ||
     !matches(receipt.operationId, ID))return wait('MAX2_LOCAL_RECEIPT_MISMATCH');
  if(receipt.status==='STARTED')return wait('MAX2_LOCAL_OUTCOME_UNKNOWN');
  if(receipt.status!=='COMPLETED' || !matches(receipt.resultDigest, /^[a-f0-9]{64}$/) ||
     receipt.cloudCalls!==0 || receipt.cloudNeurons!==0)return wait('MAX2_LOCAL_RESULT_UNVERIFIED');
  return {kind:'LOCAL_RECEIPT_SHAPE_VALIDATED',operationId:receipt.operationId,
    cloudFallbackAllowed:false,activationAuthorized:false};
}

// Planning and independent publication must agree on the physical
// command's lifecycle. A missing claim is not permission to submit again.
export function completedMax2LocalCommand(row,deadline,now=Date.now()){
  return row?.status==='SUCCEEDED'&&row.error_code===null&&
    Number.isSafeInteger(row.created_at)&&row.created_at>0&&
    Number.isSafeInteger(row.claimed_at)&&row.claimed_at>=row.created_at&&
    Number.isSafeInteger(row.finished_at)&&row.finished_at>=row.claimed_at&&
    Number.isSafeInteger(now)&&row.finished_at<=now&&
    Number.isSafeInteger(deadline)&&row.finished_at<deadline&&deadline<=row.created_at+120000;
}

// A successful queue entry does not prove the model finished. Older local
// receipts omit completion fields. Once supplied, every field must agree.
// The caller independently checks transport, text, model and provenance.
export function isMax2LocalOutputComplete(output, maxTokens) {
  if (!output || typeof output !== 'object' || Array.isArray(output) ||
      !Number.isSafeInteger(maxTokens) || maxTokens < 1) return false;
  for (const key of ['ok', 'success', 'done']) {
    if (Object.hasOwn(output, key) && output[key] !== true) return false;
  }
  if (Object.hasOwn(output, 'truncated') && output.truncated !== false) return false;
  let hasStop = false;
  for (const key of ['done_reason', 'finish_reason', 'stop_reason']) {
    if (!Object.hasOwn(output, key)) continue;
    if (typeof output[key] !== 'string' || output[key].trim().toLowerCase() !== 'stop') return false;
    hasStop = true;
  }
  if (Object.hasOwn(output, 'eval_count')) {
    const count = output.eval_count;
    if (!Number.isSafeInteger(count) || count < 1 || count > maxTokens) return false;
    if (count === maxTokens && !hasStop) return false;
  }
  return true;
}
