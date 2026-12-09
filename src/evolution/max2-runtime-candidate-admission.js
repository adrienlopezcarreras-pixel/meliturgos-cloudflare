// Candidate-only MAX2 admission composition. Does not call the legacy MAX
// scheduler, acquire a lease, mutate D1, invoke AI or authorize activation.
import { evaluateMax2RuntimeAdmissionPreflight } from './max2-runtime-admission-preflight-lab.js';
import { isMax2LocalOnly, readMax2LocalReadiness } from './max2-local-only-policy.js';
import { assertMax2MeteredRuntimeBindings } from './max2-runtime-binding-guard.js';

export function evaluateMax2RuntimeCandidateAdmission(env, evidence) {
  if (isMax2LocalOnly(env)) return { kind: 'WAIT', code: 'MAX2_LOCAL_READINESS_REQUIRED',
    providerInvocationAllowed: false, activationAuthorized: false, productionReadiness: false };
  const preflight = evaluateMax2RuntimeAdmissionPreflight(evidence);
  if (preflight.kind !== 'MAX2_ADMISSION_PREFLIGHT_VALIDATED') {
    return { kind: 'WAIT', code: preflight.code, providerInvocationAllowed: false,
      activationAuthorized: false, productionReadiness: false };
  }
  try {
    assertMax2MeteredRuntimeBindings(env);
  } catch (error) {
    return { kind: 'WAIT', code: error?.code || 'MAX2_RUNTIME_BINDING_UNVERIFIED',
      providerInvocationAllowed: false, activationAuthorized: false, productionReadiness: false };
  }
  return { kind: 'MAX2_CANDIDATE_ADMISSION_VALIDATED',
    jobId: preflight.jobId, candidateSha: preflight.candidateSha,
    candidateBranch: preflight.candidateBranch, deployedSha: preflight.deployedSha,
    controlVersion: preflight.controlVersion,
    providerInvocationAllowed: false, activationAuthorized: false,
    productionReadiness: false, next: 'OWNER_FENCED_CANONICAL_RUNTIME_HANDOFF_REQUIRED' };
}

 // Read-only candidate qualification. No cloud binding or quota access.
export async function evaluateMax2LocalCandidateAdmission(env, evidence, dag = null) {
  const wait = code => ({ kind: 'WAIT', code, providerInvocationAllowed: false,
    activationAuthorized: false, productionReadiness: false });
  if (!isMax2LocalOnly(env, dag)) return wait('MAX2_LOCAL_MODE_NOT_SELECTED');
  const preflight = evaluateMax2RuntimeAdmissionPreflight(evidence, { localOnly: true });
  if (preflight.kind !== 'MAX2_ADMISSION_PREFLIGHT_VALIDATED') return wait(preflight.code);
  const local = await readMax2LocalReadiness(env, { requirePinnedModel: true });
  if (!local.ok) return wait(local.code);
  return { kind: 'MAX2_LOCAL_CANDIDATE_ADMISSION_VALIDATED',
    jobId: preflight.jobId, candidateSha: preflight.candidateSha,
    candidateBranch: preflight.candidateBranch, deployedSha: preflight.deployedSha,
    controlVersion: preflight.controlVersion, executionPolicy: 'LOCAL_ONLY',
    deviceId: local.device_id, profile: local.profile, gpuConsent: local.gpu_consent,
    providerInvocationAllowed: false, activationAuthorized: false,
    productionReadiness: false, next: 'OWNER_FENCED_CANONICAL_RUNTIME_HANDOFF_REQUIRED' };
}
