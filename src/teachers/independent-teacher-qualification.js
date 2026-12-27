import { inspectIndependentTeacherCandidate } from './independent-review-inspection.js';
import { createTeacherReviewRequest } from './teacher-request.js';
import { requestIndependentTeacherReview } from './independent-teacher-exchange.js';

// Private qualification entry point. Its inputs come from an authenticated
// server job, not an HTTP request; inspection is always reconstructed
// from pinned remote Git blobs. No caller-supplied verdict is consumed.
export async function qualifyIndependentTeacher({env,job,requested,candidate,signal,fetchImpl}={}) {
  signal?.throwIfAborted();
  const verified=await inspectIndependentTeacherCandidate({env,job,requested,candidate,fetchImpl,signal});
  signal?.throwIfAborted();
  const request=createTeacherReviewRequest({
    goal:'Independent technical review of the pinned candidate',
    candidate:verified.candidate,inspection:verified.inspection,
    provenance:{target_sha:verified.candidate.sha},
  });
  return requestIndependentTeacherReview({env,request,signal});
}
