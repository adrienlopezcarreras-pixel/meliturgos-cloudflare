// Isolated MAX2 LOCAL_ONLY inference contract. Not wired to the scheduler.
// The caller supplies the authenticated local Companion/Ollama transport.
// No env, cloud binding, generic provider pool, or fallback is accepted.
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
  if (proof.localComputeEnabled !== true || proof.profile !== 'light' ||
      proof.backend !== 'ollama-localhost' || proof.authenticated !== true ||
      proof.activeJobs !== 0 || !Number.isFinite(proof.cpuPercent) ||
      proof.cpuPercent < 0 || proof.cpuPercent >= (proof.observedCpuGuard === 'v2' ? 70 : 15) ||
      !Number.isSafeInteger(proof.observedAt) || !Number.isSafeInteger(now) ||
      proof.observedAt <= 0 || proof.observedAt > now || now-proof.observedAt > 10000 ||
      typeof proof.gpuAuthorized !== 'boolean') return wait('MAX2_LOCAL_COMPUTE_WAIT');
  return {kind:'LOCAL_ADMISSION_VALIDATED',cloudFallbackAllowed:false,
    activationAuthorized:false,cpuTargetPercent:15,gpuAllowed:proof.gpuAuthorized};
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
