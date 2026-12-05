// Candidate-only MAX2 admission composition. Does not call the legacy MAX
// scheduler, acquire a lease, mutate D1, invoke AI or authorize activation.
import { evaluateMax2RuntimeAdmissionPreflight } from './max2-runtime-admission-preflight-lab.js';
import { assertMax2MeteredRuntimeBindings } from './max2-runtime-binding-guard.js';

export function evaluateMax2RuntimeCandidateAdmission(env, evidence) {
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
