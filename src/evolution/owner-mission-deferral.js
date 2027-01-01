import { isOwnerAutonomyStop, readAutonomyControl } from './autonomy-control.js';
import { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease } from './autonomy-runtime-lease.js';
import { isMax2ReceiptMission } from './max2-job-identity.js';
import { activeAutonomyMission } from './provider-exhaustion-rotation.js';

export const target = 'mel-autonomy-mel-ui-audit-03-e1798038051925-50';
const roadmap = 'MEL-UI-AUDIT-03';
const schema = 'mel.owner-mission-deferral/v1';
const positive = n => Number.isSafeInteger(n) && n > 0;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const identity = job => job?.id === target && job.requested_by === 'mel-autonomy' &&
  job.optional_context?.roadmap_id === roadmap;

export function deferred(job) {
  return identity(job) && job.status === 'QUEUED' && job.optional_context.priority === 'P2' &&
    job.result_json?.owner_deferral?.schema === schema &&
    job.result_json?.autonomy_queue_pass?.passive === true;
}

export function deferralBlock(job) {
  if (!identity(job)) return 'MISSION_ID_MISMATCH';
  if (deferred(job)) return 'ALREADY_DEFERRED';
  if (job.status !== 'TEACHER_APPROVED' || !positive(job.updated_at)) return 'MISSION_CHANGED';
  const result = job.result_json;
  if (!record(result) || !record(job.plan_json) || !Array.isArray(job.files_json) || !Array.isArray(job.tests_json)) return 'PLAN_UNVERIFIED';
  if (isMax2ReceiptMission(job) || result.work_dag != null) return 'WORK_RECONCILIATION_REQUIRED';
  if (result.dev_bridge != null || result.bridge_preparation != null || job.candidate_branch != null)
    return 'BRIDGE_RECONCILIATION_REQUIRED';
  const teacher = result.teacher_bridge;
  if (teacher?.status !== 'ANSWERED' || teacher.review?.verdict !== 'APPROVE_PLAN' || teacher.review.development_allowed !== true ||
      !teacher.request?.request_id || teacher.review.request_id !== teacher.request.request_id ||
      teacher.review.provenance?.command_id) return 'TEACHER_RECONCILIATION_REQUIRED';
  // Unknown envelopes, previous rounds and pending dispatches require their
  // own recovery procedures. Never manufacture a terminal handoff.
  if (Object.keys(result).some(k => !['teacher_bridge','council','autonomy_proofs'].includes(k)))
    return 'ACTIVITY_UNVERIFIED';
  return null;
}

export function waitingOrder(jobs) {
  return jobs.slice().sort((a,b) => Number(deferred(a)) - Number(deferred(b)));
}

export async function deferHistory(repo, body) {
  const fail = code => ({ok:false, code});
  if (body?.schema !== schema || body.job_id !== target || body.roadmap_id !== roadmap ||
      !positive(body.expected_updated_at) || !positive(body.owner_control_version)) return fail('INVALID_DEFERRAL');
  if (!repo.db?.prepare) return fail('DURABLE_STATE_REQUIRED');
  const current = await repo.get(target);
  const marker = current?.result_json?.owner_deferral;
  if (deferred(current) && marker.expected_updated_at === body.expected_updated_at &&
      marker.owner_control_version === body.owner_control_version)
    return {ok:true, code:'ALREADY_DEFERRED', job_id:target, updated_at:current.updated_at};
  const reason = deferralBlock(current);
  if (reason) return fail(reason === 'ALREADY_DEFERRED' ? 'MISSION_CHANGED' : reason);
  if (current.updated_at !== body.expected_updated_at) return fail('MISSION_CHANGED');
  const control = await readAutonomyControl(repo.db);
  if (control.paused !== false || isOwnerAutonomyStop(control) || control.repair || control.repair_invalid ||
      control.owner_control_version !== body.owner_control_version) return fail('OWNER_CONTROL_CHANGED_OR_STOPPED');
  const lease = await tryAcquireAutonomyRuntimeLease({db:repo.db});
  if (!lease.acquired) return fail('RUNTIME_BUSY');
  try {
    const jobs = await repo.listActiveAutonomyJobs();
    if (activeAutonomyMission(jobs)?.id !== target ||
        jobs.filter(j => j.optional_context?.roadmap_id === roadmap).length !== 1)
      return fail('MISSION_CHANGED');
    const scoped = repo.scopeAutonomyRuntimeWrites({owner:lease.owner, controlVersion:control.owner_control_version});
    const updated = await scoped.update(target, {
      status:'QUEUED', optional_context:{...current.optional_context, priority:'P2'},
      result_json:{...current.result_json, owner_deferral:{
        schema, expected_updated_at:current.updated_at, previous_status:current.status,
        previous_priority:current.optional_context.priority ?? null,
        owner_control_version:control.owner_control_version, deferred_at:Date.now(),
      }},
    }, {expected:current, ownerDeferral:true});
    if (!deferred(updated) || updated.result_json.owner_deferral.expected_updated_at !== current.updated_at)
      return fail('READBACK_UNVERIFIED');
    return {ok:true, code:'MISSION_DEFERRED', job_id:target, updated_at:updated.updated_at};
  } catch (error) {
    if (error?.code === 'JOB_UPDATE_CONFLICT') return fail('MISSION_CHANGED_OR_ACTIVITY_UNVERIFIED');
    throw error;
  } finally {
    await releaseAutonomyRuntimeLease({db:repo.db, owner:lease.owner});
  }
}
