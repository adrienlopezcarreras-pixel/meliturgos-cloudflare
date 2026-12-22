// AUTONOMIE MAXIMALE — NE PAS RE-BRIDLER
// Les pauses automatiques et réautorisations forcées sur nouvelle version
// ont été neutralisées. MAX doit pouvoir continuer après un déploiement
// sans intervention manuelle (sauf arrêt propriétaire explicite).

import { normalizeMax2CutoverRequest,normalizeMax2OwnerCutover,sealMax2OwnerCutover,canAuthorizeMax2Pilot,canAuthorizeMax2RepairPilot,max2CutoverClockExpiredOnly } from './max2-owner-cutover.js';
import { migrate } from '../persistence/migrations.js';
import {isMax2LocalTeacherApproval} from './max2-preteacher-admission.js';
import {normalizeMax2OneClickPolicy,makeMax2OneClickIntent,normalizeMax2OneClickIntent,max2OneClickIntentMatches} from './max2-one-click-policy.js';

const storedCas = Symbol('autonomy-control-stored-cas');
export function autonomyControlCasValues(control, {exact = false} = {}) {
  const values = control[storedCas];
  // A grant can span a network read. Bind the original metadata bytes
  // as well, even if a concurrent stop retained the same timestamp.
  if (exact) {
    if (typeof values?.[4] !== 'string') throw new Error('CONTROL_SNAPSHOT_REQUIRED');
    return values.slice();
  }
  return values?.slice(0, 4) || [CONTROL_ID, Number(control.updated_at), control.status, control.source];
}

const CONTROL_ID = 'mel-autonomy-control';
export const AUTONOMY_CONTROL_CAS_PREDICATE = "bridge_id=? AND last_seen=? AND status=? AND json_extract(metadata_json,'$.source') IS ?";

export function isReleaseAutonomyPause(control) {
  // Classify transient deployment records for readback and automatic
  // restoration. This classification never cancels the owner's choice.
  if(control?.paused!==true)return false;
  return (['release-predeploy-binder','release-launch-bootstrap'].includes(control.source) && control.reason==='predeploy-release-safety')
    || (control.source==='release-launch-bootstrap' && control.reason==='NEW_RELEASE_AWAITING_OWNER_LAUNCH');
}

export function postReleaseMax2Pause(control){
  return isReleaseAutonomyPause(control) && control.source==='release-launch-bootstrap' &&
    control.reason==='NEW_RELEASE_AWAITING_OWNER_LAUNCH' && control.max_autonomy===false &&
    !control.repair && !control.repair_invalid && !control.max2_cutover && !control.max2_one_click_intent &&
    (!control.owner_stopped || control.max2_release_reauthorization_required===true);
}

// A rollback MUST stop MAX while the Worker code is swapped under it: the
// release workflow refuses to roll back without proving that paused state.
// What it must not do is destroy the owner's choice. Before 02/11 the rollback
// source was not recognised here, so max_remembered was wiped and MAX could
// only come back by hand — a failed smoke probe left MEL stopped all night.
// The pause stays; only the owner's intent now survives it.
export const ROLLBACK_PAUSE_SOURCE = 'release-rollback-restore';
export const ROLLBACK_PAUSE_REASON = 'restore-predeploy-autonomy-state';
export const AUTOMATIC_AUTONOMY_CONTROL_SOURCES = Object.freeze(['bridge-repair-lane','verified-release-restore','verified-repair-completed','rollback-auto-resume','autonomous-launch-bind','repair-slot-yielded',ROLLBACK_PAUSE_SOURCE]);
// A failed release rolls MAX back; MAX then resumes by itself. The only stop
// that is never auto-resumed is one the OWNER sets by hand — their kill switch
// must always win (MEL-SEC-04). The deploy pipeline (CI + Council review +
// production smoke) already stops bad CODE from sticking, so resuming on the
// restored, previously-good version cannot ship anything the Council refused.
// rollback_count is kept for observability (how many times in a row), not as a
// stop: the owner asked that MAX always come back unless they stop it.

export function isRollbackAutonomyPause(control) {
  return control?.paused === true
    && control?.source === ROLLBACK_PAUSE_SOURCE
    && control?.reason === ROLLBACK_PAUSE_REASON;
}

// An owner stop is the only pause MAX must not undo by itself.
export function isOwnerAutonomyStop(control) {
  return control?.owner_stopped === true
    || control?.source === 'owner-ui'
    || control?.reason === 'owner-emergency-stop'
    || control?.reason === 'owner-stop'
    || control?.reason === 'owner-pause';
}

// Before the owner-stop API fixed its semantics, disabling MAX stored
// max_autonomy=false while leaving paused=false. A legacy owner-ui off
// switch is still an explicit owner stop, not permission to keep ticking.
// Legacy global repair pauses predate the scoped automatic repair lane. A
// release must not silently convert that old fail-closed state into a new
// repair authorization; fresh owner intent is required for that migration.
export function isMissionRepairAutonomyPause(control) {
  return control?.paused === true && control?.source === 'bridge-repair-pause';
}

export function isLegacyOwnerMaxStop(control) {
  return control?.paused !== true
    && control?.source === 'owner-ui'
    && control?.max_autonomy === false
    && control?.max_remembered !== true
    && (control?.reason === null || control?.reason === undefined || control?.reason === 'owner-stop');
}

// A paused MAX2 grant is bound to the previous Worker SHA. A release must
// not restore the generic MAX switch as if it were a new MAX2 grant.
// Keep only the owner's choice of local models over releases. A job,
// Teacher verdict, lease, candidate grant and command are never transferred.
export function continuousLocalPolicy(control) {
  if(!control||control.owner_stopped===true||control.repair||control.repair_invalid||
     control.max2_release_reauthorization_required||!Number.isSafeInteger(control.owner_control_version))return null;
  const preference=control.max2_continuity;
  if(preference?.ownerVersion===control.owner_control_version && preference.schema==='mel.max2.continuity/v1')
    return normalizeMax2OneClickPolicy(preference.policy);
  // Migrate an existing authenticated UI choice at its first transition.
  if(control.source!=='owner-ui-launch-gate'||!control.max_autonomy||control.paused)return null;
  const evidence=control.max2_one_click_intent||control.max2_one_click_review;
  if(!evidence||evidence.workerSha!==control.launch_approved_sha||
     evidence.launchGateDigest!==control.launch_gate_digest||evidence.ownerControlVersion!==control.owner_control_version)return null;
  return normalizeMax2OneClickPolicy(evidence.policy);
}

export function requiresMax2ReleaseReauthorization(control) {
  // Never infer revocation just because the Worker changed. Preserve
  // a pre-existing revoked/invalid control across mixed-version rollbacks.
  return control?.max2_release_reauthorization_required === true;
}

export function shouldResumeAfterRollback(control) {
  return !isOwnerAutonomyStop(control) && !requiresMax2ReleaseReauthorization(control) && isRollbackAutonomyPause(control) && control?.max_remembered === true;
}

// The owner asked for one rule: MAX comes back by itself after any pause that
// is not theirs. The only stop that stays off is one they set by hand. The
// short predeploy pause is left alone so a release can swap the Worker safely.
// A missing source/reason still resumes when max_remembered is set: the public
// control row can hide those labels. A rollback pause also resumes when that
// flag was wiped: a second rollback used to be treated as a protected stop.
export function shouldRestoreOwnerMax(control) {
  if (requiresMax2ReleaseReauthorization(control)) return false;
  if (control?.paused !== true) return false;
  if (control?.reason === 'predeploy-release-safety') return false;
  if (isOwnerAutonomyStop(control) || isMissionRepairAutonomyPause(control)) return false;
  if (control?.max_remembered === true) return true;
  return isRollbackAutonomyPause(control);
}

// The public control row hides an owner pause message, and a rollback used to
// wipe max_remembered. A release write keeps the owner's version and moves
// updated_at forward. An owner stop sets the two equal, and a worker that
// reports owner_stopped is never treated as a technical pause.
export function isTechnicalAutonomyPause(control) {
  if (control?.paused !== true || control?.owner_stopped === true) return false;
  if (isOwnerAutonomyStop(control) || isMissionRepairAutonomyPause(control)) return false;
  const ownerVersion = Number(control?.owner_control_version);
  const updated = Number(control?.updated_at);
  return Number.isSafeInteger(ownerVersion) && ownerVersion > 0
    && Number.isSafeInteger(updated) && updated > ownerVersion;
}

// A release suspends execution, not the owner's choice. Owner/safety stops
// clear that choice; rollback is a safety stop, never an automatic resume.
export function rememberedReleaseMax(control) {
  return (control?.paused !== true && control?.max_autonomy === true)
    || ((isReleaseAutonomyPause(control) || isRollbackAutonomyPause(control)) && control?.max_remembered === true);
}

// Technical release pauses may update the row several times without changing
// the owner's intent. Keep that intent's version separate from the CAS clock.
export function ownerControlVersion(control) {
  const version = Number(control?.owner_control_version ?? control?.updated_at);
  return Number.isSafeInteger(version) && version > 0 ? version : null;
}

export function normalizeRepairLane(value) {
  if (!value || typeof value !== 'object' || value.schema !== 'mel.autonomy-repair/v1'
      || typeof value.job_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,180}$/.test(value.job_id)
      || !Number.isSafeInteger(value.owner_control_version) || value.owner_control_version <= 0
      || !Number.isSafeInteger(value.started_at) || value.started_at <= 0) return null;
  return { schema: value.schema, job_id: value.job_id,
    owner_control_version: value.owner_control_version, started_at: value.started_at };
}

function defaultControl({ paused = false, source = 'default', reason = null } = {}) {
  return {
    paused: paused === true,
    max_autonomy: false,
    max_remembered: false,
    rollback_count: 0,
    repair: null, repair_invalid: false,
    owner_override: false,
    status: paused === true ? 'PAUSED' : 'RUNNING',
    updated_at: null,
    owner_control_version: null,
    source,
    reason,
    launch_approved_sha: null,
    launch_approved_at: null,
    launch_gate_digest: null,
  };
}

function parseMetadata(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return {}; }
}

export function createAutonomyControlMemoryState() {
  return { control: null };
}

function readMemoryControl(memoryState) {
  const value = memoryState?.control;
  const control = value && typeof value === 'object' ? { ...value, owner_control_version: ownerControlVersion(value) } : defaultControl();
  if (control.repair != null) {
    const lane=normalizeRepairLane(control.repair);
    control.repair_invalid=!lane || lane.owner_control_version!==ownerControlVersion(control);
    control.repair=lane;
  }
  if (control.paused === true || control.owner_stopped === true) {
    return { ...control, paused: true, max_autonomy: false, owner_override: false, status: 'PAUSED' };
  }
  return control;
}

// The public getter retains migration behavior; verification uses the separate
// read-only reader below. Each public function has one declaration/export.
export async function getAutonomyControl(db, { memoryState = null } = {}) {
  if (db) await migrate(db);
  return readAutonomyControl(db, { memoryState });
}

export async function readAutonomyControl(db, { memoryState = null } = {}) {
  if (!db) return readMemoryControl(memoryState);
  const row = await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
    .bind(CONTROL_ID)
    .first();
  return autonomyControlFromRow(row);
}

export function autonomyControlFromRow(row) {
  if (!row) return defaultControl({ paused: true, source: 'default-d1-fail-closed', reason: 'OWNER_ENABLE_REQUIRED' });

  const metadata = parseMetadata(row.metadata_json);
  const status = String(row.status || 'RUNNING').toUpperCase();
  const paused = status === 'PAUSED' || metadata.paused === true || metadata.owner_stopped === true;
  const storedMaxAutonomy = metadata.max_autonomy === true || metadata.owner_override === true || status === 'MAX_AUTONOMY';
  const maxAutonomy = paused ? false : storedMaxAutonomy;
  const control = {
    paused,
    ...(metadata.owner_stopped === true ? { owner_stopped: true } : {}),
    repair: normalizeRepairLane(metadata.repair),
    repair_invalid: metadata.repair != null && (!normalizeRepairLane(metadata.repair)
      || normalizeRepairLane(metadata.repair).owner_control_version !== ownerControlVersion({...metadata,updated_at:metadata.updated_at??row.last_seen})),
    max_autonomy: maxAutonomy,
    owner_override: maxAutonomy,
    // MAX chosen by the owner, kept while a pause (e.g. a release) is in force.
    max_remembered: metadata.max_remembered === true || storedMaxAutonomy,
    rollback_count: Number(metadata.rollback_count || 0),
    status: paused ? 'PAUSED' : (maxAutonomy ? 'MAX_AUTONOMY' : 'RUNNING'),
    updated_at: metadata.updated_at ?? row.last_seen ?? null,
    owner_control_version: ownerControlVersion({ ...metadata, updated_at: metadata.updated_at ?? row.last_seen }),
    source: metadata.source || 'runtime',
    reason: metadata.reason || null,
    launch_approved_sha: /^[a-f0-9]{40}$/i.test(String(metadata.launch_approved_sha || '')) ? String(metadata.launch_approved_sha).toLowerCase() : null,
    launch_approved_at: metadata.launch_approved_at || null,
    launch_gate_digest: /^[a-f0-9]{64}$/i.test(String(metadata.launch_gate_digest || '')) ? String(metadata.launch_gate_digest).toLowerCase() : null,
    ...(metadata.max2_continuity?.schema==='mel.max2.continuity/v1' ? {max2_continuity:metadata.max2_continuity} : {}),
    ...(metadata.max2_cutover ? {max2_cutover:normalizeMax2OwnerCutover(metadata.max2_cutover)} : {}),
    ...(metadata.max2_candidate_authorization ? {max2_candidate_authorization:metadata.max2_candidate_authorization} : {}),
    ...(metadata.max2_one_click_intent ? {max2_one_click_intent:normalizeMax2OneClickIntent(metadata.max2_one_click_intent)} : {}),
    ...(metadata.max2_one_click_review?.schema==='mel.max2.one-click-review/v1' ? {max2_one_click_review:metadata.max2_one_click_review} : {}),
    ...(metadata.max2_release_reauthorization_required === true || (paused && (metadata.max2_cutover != null || metadata.max2_one_click_intent != null)) || (metadata.max2_cutover != null && !normalizeMax2OwnerCutover(metadata.max2_cutover)) ? { max2_release_reauthorization_required: true } : {}),
  };
  Object.defineProperty(control, storedCas, { value: [CONTROL_ID, row.last_seen, row.status, metadata.source ?? null, row.metadata_json] });
  return control;
}

export async function setAutonomyControl(db, {
  paused,
  max_autonomy,
  owner_override,
  source = 'owner-ui',
  reason,
  launch_approved_sha,
  launch_approved_at,
  launch_gate_digest,
  memoryState = null,
  expected_updated_at,
  repair,
  max2_cutover_request,
  max2_one_click_policy,
  requireLocalTeacher = false,
} = {}) {
  if (!db && !memoryState) {
    throw Object.assign(new Error('AUTONOMY_CONTROL_DB_REQUIRED'), {
      code: 'AUTONOMY_CONTROL_DB_REQUIRED',
      status: 503,
    });
  }

  const current = await getAutonomyControl(db, { memoryState });
  if (expected_updated_at !== undefined && current.updated_at !== expected_updated_at) {
    throw Object.assign(new Error('AUTONOMY_CONTROL_CHANGED'), { code: 'AUTONOMY_CONTROL_CHANGED', status: 409 });
  }
  const releaseActor = ['release-predeploy-binder', 'release-launch-bootstrap', ROLLBACK_PAUSE_SOURCE].includes(source);
  const releasePause = paused === true && releaseActor;
  const rollbackPause = paused === true && source === ROLLBACK_PAUSE_SOURCE;
  const ownerActor = ['owner-ui', 'owner-ui-launch-gate', 'owner-release-command'].includes(source);
  // The staged rollback belongs to the release workflow, not background writers.
  // Reject before changing any persisted metadata or the remembered owner choice.
  if (isRollbackAutonomyPause(current) && !ownerActor && source !== ROLLBACK_PAUSE_SOURCE) {
    throw Object.assign(new Error('AUTONOMY_ROLLBACK_IN_PROGRESS'), { code: 'AUTONOMY_ROLLBACK_IN_PROGRESS', status: 409 });
  }
  const automatic = AUTOMATIC_AUTONOMY_CONTROL_SOURCES.includes(source);
  // A release must not overwrite an owner stop. A previous rollback is not one:
  // treating it as protected cleared max_remembered on 02/11.
  const ownerStopped = current.owner_stopped === true || isLegacyOwnerMaxStop(current)
    || (current.paused === true && isOwnerAutonomyStop(current));
  const protectedPause = (releaseActor || automatic)
    && ((current.paused === true && (isOwnerAutonomyStop(current) || isMissionRepairAutonomyPause(current))) || isLegacyOwnerMaxStop(current));
  // MAX2 uses owner_stopped as a compatibility latch for a revoked exact-SHA
  // grant. That latch must remain set, but must not freeze a technical release
  // label forever. Only the two canonical release transitions may relabel it;
  // a genuine owner/safety/repair stop keeps its existing provenance.
  const relabelMax2ReleasePause = protectedPause && releasePause
    && current.max2_release_reauthorization_required === true
    && current.owner_stopped === true && !current.repair && !current.repair_invalid
    && current.paused === true
    && ((current.source === 'release-predeploy-binder' && current.reason === 'predeploy-release-safety')
      || (current.source === 'release-launch-bootstrap' && current.reason === 'NEW_RELEASE_AWAITING_OWNER_LAUNCH'))
    && ((source === 'release-predeploy-binder' && reason === 'predeploy-release-safety')
      || (source === 'release-launch-bootstrap' && reason === 'NEW_RELEASE_AWAITING_OWNER_LAUNCH'));
  // Only a fresh explicit owner decision clears this stop. Technical writers may
  // add their own safety pause, but cannot erase the owner's prior shutdown.
  const preserveOwnerStop = !ownerActor && ownerStopped;
  const nextPaused = protectedPause || preserveOwnerStop ? true : (typeof paused === 'boolean' ? paused : current.paused === true);
  const requestedMax = typeof max_autonomy === 'boolean'
    ? max_autonomy
    : (typeof owner_override === 'boolean' ? owner_override : current.max_autonomy === true);
  const nextMax = nextPaused ? false : requestedMax;
  const continuing=continuousLocalPolicy(current);
  const max2Reauth = requiresMax2ReleaseReauthorization(current) || (releasePause && !continuing && (current.max2_cutover != null || current.max2_one_click_intent != null));
  if (max2Reauth && !ownerActor && !nextPaused) {
    throw Object.assign(new Error('MAX2_RELEASE_REAUTHORIZATION_REQUIRED'), {code:'MAX2_RELEASE_REAUTHORIZATION_REQUIRED',status:409});
  }
  // Reuse the explicit-owner latch for compatibility with the older Worker
  // during rollback: it must not auto-resume a generic MAX switch either.
  const retainMax2Reauth = max2Reauth && !(ownerActor && !nextPaused);
  // Initial supervised mode is not an emergency shutdown. Latch a MAX-off
  // decision only when it actually disables a previously enabled/remembered MAX.
  const ownerDisabledMax = (max_autonomy === false || owner_override === false)
    && (current.max_autonomy === true || current.max_remembered === true);
  if (current.repair_invalid && repair === undefined && source !== 'owner-ui')
    throw Object.assign(new Error('AUTONOMY_REPAIR_SCOPE_INVALID'), {code:'AUTONOMY_REPAIR_SCOPE_INVALID',status:409});
  const nextRepair = repair === undefined
    ? (source === 'owner-ui' ? null : normalizeRepairLane(current.repair))
    : (repair === null ? null : normalizeRepairLane(repair));
  if (repair != null && !nextRepair) throw Object.assign(new Error('AUTONOMY_REPAIR_SCOPE_INVALID'), {code:'AUTONOMY_REPAIR_SCOPE_INVALID',status:409});
  if (source === 'bridge-repair-lane' && (!nextRepair || nextRepair.owner_control_version !== ownerControlVersion(current)
      || current.paused === true || current.max_autonomy !== true))
    throw Object.assign(new Error('AUTONOMY_REPAIR_OWNER_AUTH_REQUIRED'), {code:'AUTONOMY_REPAIR_OWNER_AUTH_REQUIRED',status:409});
  const updatedAt = Math.max(Date.now(), Number(current.updated_at || 0) + 1);
  const next = {
    paused: nextPaused,
    ...((retainMax2Reauth || (ownerActor ? nextPaused || ownerDisabledMax : ownerStopped)) ? { owner_stopped: true } : {}),
    ...(retainMax2Reauth ? { max2_release_reauthorization_required: true } : {}),
    repair: nextRepair, repair_invalid: false,
    max_autonomy: nextMax,
    max_remembered: !retainMax2Reauth && (nextMax || (releasePause && !protectedPause && rememberedReleaseMax(current))),
    owner_override: nextMax,
    // Counts consecutive rollbacks so a flaky release probe cannot loop. Any
    // state the owner sets by hand clears it, because they have looked.
    rollback_count: rollbackPause
      ? Number(current.rollback_count || 0) + 1
      : (String(source || '') === 'owner-ui' || nextMax === true ? 0 : Number(current.rollback_count || 0)),
    status: nextPaused ? 'PAUSED' : (nextMax ? 'MAX_AUTONOMY' : 'RUNNING'),
    updated_at: updatedAt,
    owner_control_version: (releasePause || automatic || protectedPause) ? ownerControlVersion(current) : updatedAt,
    source: protectedPause && !relabelMax2ReleasePause ? current.source : String(source || 'owner-ui').slice(0, 100),
    reason: protectedPause && !relabelMax2ReleasePause ? current.reason : reason === undefined ? (current.reason || null) : (reason ? String(reason).slice(0, 500) : null),
    launch_approved_sha: launch_approved_sha === undefined
      ? (current.launch_approved_sha || null)
      : (/^[a-f0-9]{40}$/i.test(String(launch_approved_sha || '')) ? String(launch_approved_sha).toLowerCase() : null),
    launch_approved_at: launch_approved_at === undefined ? (current.launch_approved_at || null) : (launch_approved_at || null),
    launch_gate_digest: launch_gate_digest === undefined
      ? (current.launch_gate_digest || null)
      : (/^[a-f0-9]{64}$/i.test(String(launch_gate_digest || '')) ? String(launch_gate_digest).toLowerCase() : null),
  };

  // Only an authenticated owner launch with a fresh CAS snapshot can
  // authorize one clean MAX2 pilot. Never clear a pause or grant from a
  // background writer. The actual row/lease race is fenced in the UPDATE.
  let pilotFence='',pilotBindings=[];
  if(max2_cutover_request!==undefined){
    const req=normalizeMax2CutoverRequest(max2_cutover_request);
    const reject=()=>{throw Object.assign(Error('MAX2_CUTOVER_AUTHORITY_REQUIRED'),{code:'MAX2_CUTOVER_AUTHORITY_REQUIRED',status:409});};
    const repairGrant=req?.repairRevisionDigest!==undefined;
    const priorAuthorized=repairGrant?(current.paused===true&&current.max_autonomy===false&&ownerStopped):
      (current.paused===false&&current.max_autonomy===true&&current.owner_stopped!==true&&current.launch_approved_sha===req?.workerSha);
    if(!db||!req||source!=='owner-ui-launch-gate'||expected_updated_at===undefined||current.updated_at===null||
       !priorAuthorized||current.repair||current.repair_invalid||next.paused!==false||next.max_autonomy!==true||
       next.launch_approved_sha!==req.workerSha||!next.launch_gate_digest||current.max2_cutover)reject();
    const localInitial=requireLocalTeacher&&!repairGrant;
    if(requireLocalTeacher&&req.executionPolicy!=='LOCAL_ONLY')reject();
    const row=await db.prepare(localInitial?'SELECT id,status,requested_by,updated_at,result_json,plan_json FROM dev_jobs WHERE id=?':'SELECT id,status,requested_by,updated_at,result_json FROM dev_jobs WHERE id=?').bind(req.jobId).first();
    const job=row?{...row,result_json:JSON.parse(row.result_json||'{}'),...(localInitial?{plan_json:JSON.parse(row.plan_json||'null')}:{})}:null;
    if(localInitial&&!isMax2LocalTeacherApproval(job))reject();
    if(repairGrant?!await canAuthorizeMax2RepairPilot(job,req):!canAuthorizeMax2Pilot(job,req))reject();
    // The strictly increasing CAS revision may be ahead of wall time when
    // two control writes occur in one millisecond. It is not the grant clock.
    const grant=sealMax2OwnerCutover(req,next,{approvedAt:Date.now()});if(!grant)reject();
    next.max2_cutover=grant;
    pilotFence=" AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='runtime-lease:autonomy-heartbeat' AND status LIKE 'LEASED:%' AND last_seen>?)"+
      " AND EXISTS (SELECT 1 FROM dev_jobs WHERE id=? AND status='TEACHER_APPROVED' AND updated_at=? AND result_json=?)";
    pilotBindings=[Date.now(),job.id,row.updated_at,row.result_json];
    if(localInitial){pilotFence+=' AND EXISTS (SELECT 1 FROM dev_jobs WHERE id=? AND plan_json IS ?)';pilotBindings.push(job.id,row.plan_json);}
  }else if(current.max2_cutover&&next.paused===false&&next.max_autonomy===true&&next.repair==null&&
      next.owner_control_version===current.max2_cutover.ownerControlVersion&&next.launch_approved_sha===current.max2_cutover.workerSha&&
      next.launch_gate_digest===current.max2_cutover.launchGateDigest){
    next.max2_cutover=current.max2_cutover;
  }

  // An explicit owner action records a bounded pending delegation. Technical
  // writers may preserve it only on the same live control version and SHA.
  if(max2_one_click_policy!==undefined){
    const intent=makeMax2OneClickIntent(max2_one_click_policy,next);
    const explicitLocalRelease=source==='owner-release-command' && /^owner-(?:local-launch|candidate-package)-[1-9][0-9]*$/.test(reason) &&
      postReleaseMax2Pause(current);
    // A valid launch must always record its intent. A dangling conditional
    // previously persisted it only on the invalid path.
    if(intent) next.max2_one_click_intent=intent;
    if(intent&&explicitLocalRelease&&reason.startsWith('owner-candidate-package-')){
      next.max2_candidate_authorization={schema:'mel.max2.owner-candidate-package/v1',run:Number(reason.split('-').at(-1)),
        workerSha:intent.workerSha,ownerControlVersion:intent.ownerControlVersion,launchGateDigest:intent.launchGateDigest};
    }
  }else if(max2OneClickIntentMatches(current.max2_one_click_intent,next,current.max2_one_click_intent?.policy)){
    next.max2_one_click_intent=current.max2_one_click_intent;
  }
  // A separate owner-signed OIDC audience selects ongoing delivery. Never
  // reinterpret a historical draft, a generic MAX switch or a chat message.
  const ownerDelivery=source==='owner-release-command'&&postReleaseMax2Pause(current)&&
    /^owner-delivery-[1-9]\d{0,15}$/.test(reason)?Number(reason.split('-').at(-1)):null;
  const optedIn=(source==='owner-ui-launch-gate'||Number.isSafeInteger(ownerDelivery)) &&
    expected_updated_at!==undefined && next.max2_one_click_intent;
  const keep=optedIn ? next.max2_one_click_intent.policy :
    !ownerActor && (releaseActor || automatic) && next.owner_control_version===current.owner_control_version ? continuing : null;
  if(keep && !next.owner_stopped && !next.repair && (next.max_autonomy || next.max_remembered)){
    // A verified release gets a fresh generation for Teacher. Keep the
    // original owner's decision separately. Old receipts remain historical.
    const decision=current.max2_continuity?.decisionAt || current.owner_control_version;
    if(source==='verified-release-restore' && next.max_autonomy && next.launch_approved_sha &&
       current.launch_approved_sha!==next.launch_approved_sha && !next.max2_cutover)
      next.owner_control_version=next.updated_at;
    const deliveryRun=optedIn?ownerDelivery:current.max2_continuity?.deliveryRun;
    next.max2_continuity={schema:'mel.max2.continuity/v1',ownerVersion:next.owner_control_version,
      decisionAt:optedIn?next.owner_control_version:decision,policy:keep,
      ...(Number.isSafeInteger(deliveryRun)&&deliveryRun>0?{deliveryRun}:{})};
    if(!next.paused && !next.max2_cutover && !next.max2_one_click_intent)
      next.max2_one_click_intent=makeMax2OneClickIntent(keep,next);
  }
  if(current.max2_one_click_review&&next.max2_cutover&&
     current.max2_cutover?.safetyReviewDigest===next.max2_cutover.safetyReviewDigest)
    next.max2_one_click_review=current.max2_one_click_review;

  if (!db) {
    memoryState.control = { ...next };
    return { ...next };
  }

  // A launch from an empty D1 store must claim the absent row atomically.
  // A concurrent first STOP must win instead of being overwritten by UPSERT.
  if (expected_updated_at === null && current.updated_at === null) {
    const result = await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
      VALUES(?,?,?,?) ON CONFLICT(bridge_id) DO NOTHING`)
      .bind(CONTROL_ID, next.updated_at, next.status, JSON.stringify(next)).run();
    if (Number(result?.meta?.changes ?? result?.changes ?? 0) !== 1)
      throw Object.assign(new Error('AUTONOMY_CONTROL_CHANGED'), { code: 'AUTONOMY_CONTROL_CHANGED', status: 409 });
    return next;
  }
  if (expected_updated_at !== undefined || (!ownerActor && current.updated_at !== null)) {
    const result = await db.prepare(`UPDATE dev_bridge_state
      SET last_seen=?,status=?,metadata_json=?
      WHERE ${AUTONOMY_CONTROL_CAS_PREDICATE}${pilotFence}`)
      .bind(next.updated_at, next.status, JSON.stringify(next), ...autonomyControlCasValues(current),...pilotBindings).run();
    if (Number(result?.meta?.changes ?? result?.changes ?? 0) !== 1) {
      throw Object.assign(new Error('AUTONOMY_CONTROL_CHANGED'), { code: 'AUTONOMY_CONTROL_CHANGED', status: 409 });
    }
    return next;
  }

  await db.prepare(`
    INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
    VALUES(?,?,?,?)
    ON CONFLICT(bridge_id) DO UPDATE SET
      last_seen=excluded.last_seen,
      status=excluded.status,
      metadata_json=excluded.metadata_json
  `).bind(CONTROL_ID, next.updated_at, next.status, JSON.stringify(next)).run();
  return next;
}

export async function setOwnerMaxAutonomy(db, {
  enabled = true,
  paused,
  source = 'owner-ui',
  reason = null,
  launch_approved_sha,
  launch_approved_at,
  launch_gate_digest,
  memoryState = null,
  expected_updated_at,
  max2_cutover_request,
  max2_one_click_policy,
  requireLocalTeacher = false,
} = {}) {
  return setAutonomyControl(db, {
    paused,
    max_autonomy: enabled === true,
    source,
    reason: reason ?? (enabled ? 'owner-max-autonomy' : null),
    launch_approved_sha,
    launch_approved_at,
    launch_gate_digest,
    memoryState,
    expected_updated_at,
    max2_cutover_request,
    max2_one_click_policy,
    requireLocalTeacher,
  });
}

export function resetAutonomyControlForTests(memoryState) {
  if (memoryState && typeof memoryState === 'object') memoryState.control = null;
}

