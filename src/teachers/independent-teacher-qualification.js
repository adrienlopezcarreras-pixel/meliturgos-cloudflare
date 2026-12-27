import { inspectIndependentTeacherCandidate, captureIndependentInspectionTrust } from './independent-review-inspection.js';
import { createTeacherReviewRequest } from './teacher-request.js';
import { requestIndependentTeacherReview } from './independent-teacher-exchange.js';

const TEACHER_TRUST_FIELDS = ['MEL_INDEPENDENT_TEACHER_SERVICE','MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED',
  'MEL_INDEPENDENT_TEACHER_PUBLIC_JWK','MEL_INDEPENDENT_TEACHER_KEY_SHA256'];

// Private qualification entry point. Its inputs come from an authenticated
// server job, not an HTTP request; inspection is always reconstructed
// from pinned remote Git blobs. No caller-supplied verdict is consumed.
export async function qualifyIndependentTeacher({env={},job,requested,candidate,signal,fetchImpl=fetch}={}) {
  signal?.throwIfAborted();
  const requireGitTrust=captureIndependentInspectionTrust(env);
  const teacherTrust=TEACHER_TRUST_FIELDS.map(field=>env[field]);
  const requireTrust=()=>{
    signal?.throwIfAborted();
    requireGitTrust();
    if(!TEACHER_TRUST_FIELDS.every((field,i)=>env[field]===teacherTrust[i]))
      throw Object.assign(new Error('TEACHER_QUALIFICATION_TRUST_CHANGED'),{code:'TEACHER_QUALIFICATION_TRUST_CHANGED',status:409});
  };
  // The target service and its trust anchor must remain the ones selected
  // before the first Git read, not whatever is configured at dispatch time.
  const verified=await inspectIndependentTeacherCandidate({env,job,requested,candidate,signal,
    fetchImpl:async(url,init)=>{
      requireTrust();
      try {
        const response=await fetchImpl(url,init);
        requireTrust();
        return response;
      } catch(error) { requireTrust(); throw error; }
    }
  }).catch(error=>{requireTrust();throw error;});
  requireTrust();
  const request=createTeacherReviewRequest({
    goal:'Independent technical review of the pinned candidate',
    candidate:verified.candidate,inspection:verified.inspection,
    provenance:{target_sha:verified.candidate.sha},
  });
  requireTrust();
  const result=await requestIndependentTeacherReview({env,request,signal});
  requireTrust();
  return result;
}
