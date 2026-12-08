// Laboratory only. No D1 reads or writes, no migration, no lease acquisition,
// no model invocation. Canonical holder is supplied by the existing selector.
import { decideMax2Step } from './max2-policy.js';
const wait = reason => ({kind:'WAIT',reason});
const uint = n => Number.isSafeInteger(n) && n >= 0;
const quantity = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
const sha = n => typeof n === 'string' && /^[a-f0-9]{40}$/.test(n);
const active = new Set(['QUEUED','PLANNING','CLAIMED','COUNCIL_COMPLETE','TEACHER_APPROVED','REPAIR_REQUIRED','READY_FOR_REVIEW','WAITING_TEACHER']);

// Expected cap is supplied from the existing background-share policy, not
// inferred from a UI counter or the full account budget. Owner grants excluded.
export function normalizeObservedBudget({observed, now, backgroundCap, stepEstimate, completionReserve} = {}) {
  if (!uint(now) || now > 8640000000000000 || !uint(backgroundCap) || backgroundCap === 0 || !observed || observed.cap !== backgroundCap || observed.day !== new Date(now).toISOString().slice(0,10)) return null;
  if (![observed.neurons, stepEstimate, completionReserve].every(quantity) || stepEstimate === 0) return null;
  return {remaining:Math.max(0,backgroundCap-Math.ceil(observed.neurons)),stepEstimate:Math.ceil(stepEstimate),completionReserve:Math.ceil(completionReserve)};
}

// 'canonicalJob' is an already-observed selection from the existing registry;
// this adapter must not select from a partial UI list. The operation must come
// from an inspected, revision-bound plan. State/status alone cannot grant it.
export function proposeFromObservedMax2State(s) {
  const c=s?.control;
  if (c?.paused !== false || c.max_autonomy !== true || c.owner_stopped === true || !uint(c.owner_control_version) || c.owner_control_version === 0) return wait('OWNER_STOP_OR_UNKNOWN');
  if (!sha(s.runningSha) || c.launch_approved_sha !== s.runningSha) return wait('LAUNCH_NOT_QUALIFIED');
  if (c.repair_invalid !== false) return wait('REPAIR_SCOPE_UNKNOWN');
  const lane=c.repair;
  if (lane !== null && (!lane || lane.schema !== 'mel.autonomy-repair/v1' || !/^[A-Za-z0-9_.:-]{1,180}$/.test(lane.job_id) || lane.owner_control_version !== c.owner_control_version || !uint(lane.started_at) || !lane.started_at)) return wait('REPAIR_SCOPE_UNKNOWN');
  const j=s.canonicalJob;
  if (!j || typeof j.id !== 'string' || j.requested_by !== 'mel-autonomy' || !uint(j.updated_at) || j.updated_at === 0) return wait('CANONICAL_JOB_UNKNOWN');
  if (lane && lane.job_id !== j.id) return wait('OUTSIDE_REPAIR_SCOPE');
  if (!active.has(j.status)) return wait('JOB_STATUS_NOT_ACTIONABLE');
  const op=s.operation;
  if (!op || op.jobId !== j.id || op.updatedAt !== j.updated_at || op.status !== j.status || op.authorizedSha !== s.runningSha) return wait('OPERATION_STALE_OR_UNKNOWN');
  if (j.status === 'WAITING_TEACHER' && (op.phase !== 'RECONCILE' || op.execution !== 'deterministic')) return wait('WAITING_TEACHER_NO_NEW_INFERENCE');
  // Inspection of the current status is insufficient to establish whether a
  // repair or a READY package is safe to mutate: callers must use existing
  // gates. Only a proposal is produced here, never a permission or a write.
  return decideMax2Step({ownerStop:false,launchApproved:true,authorizedSha:c.launch_approved_sha,runningSha:s.runningSha,leaseAvailable:s.leaseAvailable,scope:lane?'repair':'normal',repairJobId:lane?.job_id,activeJobId:j.id,job:{id:j.id,revision:j.updated_at,phase:op.phase,execution:op.execution},executionPolicy:s.executionPolicy==='LOCAL_ONLY'||op.executionPolicy==='LOCAL_ONLY'?'LOCAL_ONLY':s.executionPolicy,localAuthorized:s.localAuthorized,localReady:s.localReady,cloudAuthorized:s.cloudAuthorized,budget:normalizeObservedBudget({observed:s.budget,now:s.now,backgroundCap:s.backgroundCap,stepEstimate:op.stepEstimate,completionReserve:op.completionReserve})});
}
