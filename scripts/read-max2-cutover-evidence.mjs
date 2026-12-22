import {isMax2Profile} from '../src/devices/companion-compute-admission.js';
// Operator diagnostic only: no DDL, mutation, provider invocation or launch grant.
import {key as readerKey,projectReaderSample} from '../src/diagnostics/core-reader-sample.js';
import {exactUnsubmittedTeacher} from '../src/evolution/max2-teacher-reservation.js';
import {completedMax2LocalCommand} from '../src/evolution/max2-local-only-contract.js';
import {pathToFileURL} from 'node:url';
import {planSha256} from '../src/portability/atomic-dispatch.mjs';
import {inspectCompanionSovereigntyReceipt} from '../src/portability/companion-sovereignty-executor.js';
import {observeProductionProvenance} from './read-production-provenance.mjs';
import {readAutonomyD1Evidence} from './read-autonomy-d1-evidence.mjs';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from '../src/evolution/provider-exhaustion-rotation.js';
import {AUTONOMY_RUNTIME_LEASE_KEY,AUTONOMY_RUNTIME_CHECKPOINT_KEY} from '../src/evolution/autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../src/maintenance/maintenance-gate.js';
import {DEFAULT_DAILY_NEURON_CAP,BACKGROUND_NEURON_SHARE} from '../src/augmentio/neuron-budget.js';
import {readMax2BridgeHandoffContractLab} from '../src/evolution/max2-bridge-handoff-contract-lab.js';
import {evaluateMax2RuntimeAdmissionPreflight,max2RuntimeBlockersForPolicy} from '../src/evolution/max2-runtime-admission-preflight-lab.js';
import {readEffectiveBackgroundCapFromWorkerVersion} from './read-max2-worker-budget-cap.mjs';
const schema='mel.max2.cutover-readonly.v1';
const wait=code=>({ok:false,schema,code,activation_authorized:false});
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const uint=x=>Number.isSafeInteger(x)&&x>=0;
const quantity=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=Number.MAX_SAFE_INTEGER;
const ownerSnapshot=x=>({paused:x.paused,max_autonomy:x.max_autonomy,pause_class:x.pause_class,control_version:x.control_version,owner_control_version:x.owner_control_version,launch_approved_sha:x.launch_approved_sha});
const CATALOG_SQL="SELECT name FROM sqlite_master WHERE type='table' AND name IN ('mel_neuron_meter_cutover','mel_neuron_legacy_inflight') ORDER BY name";
const STATE_SQL="SELECT phase,revision,worker_sha,(SELECT COUNT(*) FROM mel_neuron_legacy_inflight WHERE state='OPEN') AS open_count,(SELECT COUNT(*) FROM mel_neuron_legacy_inflight WHERE state='UNRESOLVED') AS unresolved_count FROM mel_neuron_meter_cutover WHERE id=1";
// Reuse the exact single-flight selector used by the autonomy runtime. Only a
// small allowlisted projection leaves D1; goal, plan, files, patch and results stay private.
export const ACTIVE_MISSION_SQL=`SELECT id,created_at,updated_at,status,requested_by,candidate_branch,result_json,files_json,tests_json
 FROM dev_jobs WHERE id=(${SINGLE_FLIGHT_AUTONOMY_JOB_SQL}) LIMIT 1`;

const LEASE_SQL=`SELECT status,last_seen,
 (CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)) AS observed_now
 FROM dev_bridge_state WHERE bridge_id='${AUTONOMY_RUNTIME_LEASE_KEY}' LIMIT 1`;
const MAINTENANCE_SQL=`SELECT status,metadata_json,
 (CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)) AS observed_now
 FROM dev_bridge_state WHERE bridge_id='${MAINTENANCE_FENCE_ID}' LIMIT 1`;
export const CODE_SAMPLE_SQL="SELECT last_seen,status,metadata_json FROM dev_bridge_state WHERE bridge_id=? LIMIT 1";
const CHECKPOINT_SQL=`SELECT status,metadata_json,last_seen FROM dev_bridge_state WHERE bridge_id='${AUTONOMY_RUNTIME_CHECKPOINT_KEY}' LIMIT 1`;
// Read only the three shared admission slots. Never export command IDs, plans,
// payloads, device identities, or arbitrary state_json.
const RECEIPT_TABLE_SQL="SELECT name FROM sqlite_master WHERE type='table' AND name='mel_sovereignty_runtime_state'";
const RECEIPT_SLOTS=['source-control','infrastructure','ai'].map(x=>'companion-'+x+'-prevalidation:remote-receipt');
const RECEIPT_SLOT_SQL=`SELECT id,
 CASE WHEN json_valid(state_json) THEN CASE json_extract(state_json,'$.status') WHEN 'PREPARED' THEN 'PREPARED' WHEN 'SETTLED' THEN 'SETTLED' ELSE 'UNKNOWN' END ELSE 'INVALID' END AS state,
 CASE WHEN json_valid(state_json) THEN CASE json_extract(state_json,'$.dispatch_phase') WHEN 'RESERVED' THEN 'RESERVED' WHEN 'DISPATCHING' THEN 'DISPATCHING' ELSE 'UNKNOWN' END ELSE 'UNKNOWN' END AS dispatch_phase,
 CASE WHEN json_valid(state_json) THEN CASE WHEN json_type(state_json,'$.receipt.deadline_at')='integer' THEN CASE WHEN json_extract(state_json,'$.receipt.deadline_at')<=CAST(strftime('%s','now') AS INTEGER)*1000 THEN 'EXPIRED' ELSE 'LIVE' END ELSE 'UNKNOWN' END ELSE 'UNKNOWN' END AS deadline_state
 FROM mel_sovereignty_runtime_state WHERE id IN ('companion-source-control-prevalidation:remote-receipt','companion-infrastructure-prevalidation:remote-receipt','companion-ai-prevalidation:remote-receipt') ORDER BY id`;
// Reuse the production receipt verifier with a SELECT-only adapter. Raw
// identity, session, plan and output are used only in memory and never logged.
const AI_RECEIPT_SQL="SELECT state_json FROM mel_sovereignty_runtime_state WHERE id='companion-ai-prevalidation:remote-receipt' LIMIT 1";
// A subsequent successful command proves that the same device worked again.
// It is neither the missing result nor a grant to repeat an inference.
export const CLAIM_SQL=`SELECT status,plan_json,result_json,error_code,session_id,created_at,claimed_at,finished_at,
 EXISTS(SELECT 1 FROM computer_commands later WHERE later.device_id=computer_commands.device_id
   AND later.id<>computer_commands.id AND later.status='SUCCEEDED'
   AND later.created_at>? AND later.claimed_at>=later.created_at
   AND later.finished_at>=later.claimed_at AND later.finished_at<=unixepoch('now')*1000
   AND later.result_json IS NOT NULL AND later.error_code IS NULL) AS later_success
 FROM computer_commands WHERE id=? AND device_id=? LIMIT 1`;
function claimObservation(row,state,deployedSha){
 const r=state.receipt,p=JSON.parse(row.plan_json).steps[0].payload;
 return {
  kind:r.action==='sovereignty.ai.invoke'?'INFERENCE':'OTHER',
  local_only:p?.local_only===true,light_profile:p?.required_compute_profile==='light',
  pinned_model:sha64(p?.model_digest),deadline_matches:uint(r.deadline_at)&&p?.owner_inference_deadline_ms===r.deadline_at,
  claim_in_window:uint(r.prepared_at)&&row.created_at===r.prepared_at&&uint(row.claimed_at)&&
   row.claimed_at>=r.prepared_at&&uint(r.deadline_at)&&row.claimed_at<r.deadline_at,
  empty_result:row.finished_at===null&&row.error_code===null&&row.result_json===null,
  later_success:row.later_success===1?true:row.later_success===0?false:null,
  previous_revision:sha(state.source_sha)&&sha(deployedSha)?state.source_sha!==deployedSha:null,
 };
}
async function inspectExpiredAiSlot(select,deployedSha){
 const unavailable=reason=>({status:'UNKNOWN',outcome:'UNKNOWN',reason,replay_safe:false});
 const rows=await select(AI_RECEIPT_SQL);
 if(rows.length!==1)return unavailable('RECEIPT_STATE_CHANGED');
 let state;try{state=JSON.parse(rows[0].state_json);}catch{return unavailable('RECEIPT_STATE_INVALID');}
 const r=state?.receipt;
 if(state?.schema!=='mel.ai.remote-receipt/v1'||state.status!=='PREPARED'||state.dispatch_phase!=='DISPATCHING')return unavailable('RECEIPT_STATE_CHANGED');
 const valid=v=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v;
 if(!valid(r?.command_id)||!valid(r?.device_id)||!valid(r?.action)||!r.action.startsWith('sovereignty.ai.'))return unavailable('RECEIPT_STATE_INVALID');
 if(!valid(state.session_id)||!sha64(state.plan_sha256))return unavailable('RECEIPT_CORRELATION_MISSING');
 let observed;
 const db={prepare(sql){
  if(!/^SELECT status,plan_json,result_json,error_code,session_id\s+FROM computer_commands WHERE id=\? AND device_id=\? LIMIT 1$/.test(sql))throw Error('READONLY_RECEIPT_QUERY_REFUSED');
  return {bind(...params){return {async first(){const result=await select(CLAIM_SQL,[uint(r.deadline_at)?r.deadline_at:null,...params]);
    if(result.length>1)throw Error('RECEIPT_AMBIGUOUS');
    observed=result[0]??null;return observed;}}}};
 }};
 const d=await inspectCompanionSovereigntyReceipt(db,{commandId:r.command_id,deviceId:r.device_id,expectedAction:r.action,expectedSessionId:state.session_id,expectedPlanSha256:state.plan_sha256});
 const after=await select(AI_RECEIPT_SQL);
 if(after.length!==1||after[0].state_json!==rows[0].state_json)return unavailable('RECEIPT_STATE_CHANGED');
 // The digest is an opaque correlation handle for an owner-local journal
 // inspection. It is not a replay token or a terminal execution proof.
 const command_fingerprint=await sha256Json([r.device_id,r.command_id]);
 return {status:['UNKNOWN','PENDING','CLAIMED','RUNNING','FAILED','SUCCEEDED'].includes(d.status)?d.status:'UNKNOWN',outcome:d.outcome,reason:d.reason,replay_safe:false,
  command_fingerprint,deadline_at:uint(r.deadline_at)?r.deadline_at:null,
  ...(d.reason==='COMMAND_NOT_TERMINAL'&&['RUNNING','CLAIMED'].includes(d.status)
    ?{claim_observation:claimObservation(observed,state,deployedSha)}:{})};
}
const sha64=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
async function receiptSlotSnapshot(select,deployedSha){
 const tables=await select(RECEIPT_TABLE_SQL);
 if(tables.length===0)return {state:'SCHEMA_ABSENT',slots:[]};
 if(tables.length!==1||tables[0]?.name!=='mel_sovereignty_runtime_state')throw Error('MAX2_RECEIPT_SLOT_EVIDENCE_INVALID');
 const rows=await select(RECEIPT_SLOT_SQL);
 if(rows.length>3||new Set(rows.map(r=>r.id)).size!==rows.length||rows.some(r=>!RECEIPT_SLOTS.includes(r.id)||!['PREPARED','SETTLED','UNKNOWN','INVALID'].includes(r.state)||!['RESERVED','DISPATCHING','UNKNOWN'].includes(r.dispatch_phase)||!['EXPIRED','LIVE','UNKNOWN'].includes(r.deadline_state)))throw Error('MAX2_RECEIPT_SLOT_EVIDENCE_INVALID');
 const ai=rows.find(r=>r.id===RECEIPT_SLOTS[2]);
 const ai_receipt_diagnosis=ai?.state==='PREPARED'&&ai.dispatch_phase==='DISPATCHING'&&ai.deadline_state==='EXPIRED'?await inspectExpiredAiSlot(select,deployedSha):null;
 return {state:'OBSERVED',ai_receipt_diagnosis,slots:RECEIPT_SLOTS.map(id=>{
  const r=rows.find(x=>x.id===id);
  return {authority:id.split(':')[0].replace('companion-','').replace('-prevalidation',''),state:r?.state??'ABSENT',dispatch_phase:r?.dispatch_phase??'UNKNOWN',deadline_state:r?.deadline_state??'UNKNOWN'};
 })};
}
const BUDGET_TABLE_SQL="SELECT name FROM sqlite_master WHERE type='table' AND name='mel_ai_neuron_budget'";
const BUDGET_SQL="SELECT day,neurons,calls,refused FROM mel_ai_neuron_budget WHERE day=strftime('%Y-%m-%d','now') LIMIT 1";
function sanitizeLease(rows){
 if(!Array.isArray(rows)||rows.length>1)throw Error('MAX2_LEASE_INVALID');
 if(!rows.length)return {state:'ABSENT'};
 const r=rows[0];
 if(typeof r.status!=='string'||!uint(r.last_seen)||!uint(r.observed_now))throw Error('MAX2_LEASE_INVALID');
 if(r.status==='RELEASED')return {state:'RELEASED'};
 if(!r.status.startsWith('LEASED:'))return {state:'UNKNOWN'};
 return {state:r.last_seen>r.observed_now?'ACTIVE':'EXPIRED',expires_at:r.last_seen};
}

function sanitizeCheckpoint(rows){
 if(!Array.isArray(rows)||rows.length>1)throw Error('MAX2_CHECKPOINT_INVALID');
 if(!rows.length)return {state:'ABSENT'};
 const r=rows[0];
 if(typeof r.status!=='string'||typeof r.metadata_json!=='string'||!uint(r.last_seen))throw Error('MAX2_CHECKPOINT_INVALID');
 let m;try{m=JSON.parse(r.metadata_json);}catch{throw Error('MAX2_CHECKPOINT_INVALID');}
 if(!m||typeof m!=='object'||Array.isArray(m)||m.status!==r.status||!['STARTED','DONE'].includes(r.status)
  ||typeof m.job_id!=='string'||!/^[A-Za-z0-9_.:-]{1,180}$/.test(m.job_id)
  ||typeof m.step!=='string'||!/^[A-Za-z0-9_.:-]{1,120}$/.test(m.step)
  ||!uint(m.started_at)||!Number.isSafeInteger(m.attempts)||m.attempts<1||m.attempts>100000
  ||(r.status==='DONE'&&!uint(m.done_at)))throw Error('MAX2_CHECKPOINT_INVALID');
 return {state:r.status,job_id:m.job_id,step:m.step,attempts:m.attempts,last_seen:r.last_seen,
  ...(r.status==='DONE'?{done_at:m.done_at}:{})};
}
function sanitizeMaintenance(rows){
 if(!Array.isArray(rows)||rows.length>1)throw Error('MAX2_MAINTENANCE_INVALID');
 if(!rows.length)return {state:'CLEAR'};
 const r=rows[0];
 if(typeof r.status!=='string'||!uint(r.observed_now))throw Error('MAX2_MAINTENANCE_INVALID');
 const status=r.status.toUpperCase();
 if(status==='RUNNING')return {state:'CLEAR'};
 // Match the runtime's case normalization; unknown persisted states are not proof of release.
 if(status!=='PAUSED')return {state:'UNVERIFIED'};
 let meta;try{meta=JSON.parse(r.metadata_json||'{}');}catch{return {state:'UNVERIFIED'};}
 if(!uint(meta.expires_at)||typeof meta.lease_id!=='string'||!meta.lease_id)return {state:'UNVERIFIED'};
 return {state:r.observed_now>=meta.expires_at?'EXPIRED_REQUIRES_RECOVERY':'IN_PROGRESS',expires_at:meta.expires_at};
}
async function budgetSnapshot(select,effectiveCapEvidence){
 const tables=await select(BUDGET_TABLE_SQL);
 if(!Array.isArray(tables)||tables.length>1)throw Error('MAX2_BUDGET_SCHEMA_INVALID');
 if(!tables.length)return {state:'SCHEMA_ABSENT'};
 const rows=await select(BUDGET_SQL);
 if(!Array.isArray(rows)||rows.length>1)throw Error('MAX2_BUDGET_INVALID');
 if(!rows.length)return {state:'NO_TODAY_ROW'};
 const r=rows[0];
 if(typeof r.day!=='string'||r.day.length!==10||r.day[4]!=='-'||r.day[7]!=='-'||!/^\d{4}$/.test(r.day.slice(0,4))||!/^\d{2}$/.test(r.day.slice(5,7))||!/^\d{2}$/.test(r.day.slice(8,10))||!quantity(r.neurons)||!uint(r.calls)||!uint(r.refused))throw Error('MAX2_BUDGET_INVALID');
 const defaultCap=DEFAULT_DAILY_NEURON_CAP;
 const verified=effectiveCapEvidence?.state==='OBSERVED'&&effectiveCapEvidence.runtime_cap_verified===true
  &&effectiveCapEvidence.cap_context==='BACKGROUND'&&Number.isSafeInteger(effectiveCapEvidence.effective_cap)
  &&effectiveCapEvidence.effective_cap>0;
 return {state:'OBSERVED',day:r.day,neurons:r.neurons,calls:r.calls,refused:r.refused,
  default_daily_cap:defaultCap,default_background_cap:Math.floor(defaultCap*BACKGROUND_NEURON_SHARE),
  above_default_background_share:r.neurons>=Math.floor(defaultCap*BACKGROUND_NEURON_SHARE),
  runtime_cap_verified:verified,cap_context:effectiveCapEvidence?.cap_context??null,
  cap_source:effectiveCapEvidence?.cap_source??null,worker_version_id:effectiveCapEvidence?.worker_version_id??null,
  effective_daily_cap:effectiveCapEvidence?.effective_daily_cap??null,effective_cap:verified?effectiveCapEvidence.effective_cap:null,
  background_share:effectiveCapEvidence?.background_share??null,
  above_effective_background_cap:verified?r.neurons>=effectiveCapEvidence.effective_cap:null};
}

const MISSION_STATUSES=new Set(['QUEUED','PLANNING','CLAIMED','COUNCIL_COMPLETE','TEACHER_APPROVED','REPAIR_REQUIRED','READY_FOR_REVIEW','WAITING_TEACHER']);
async function sha256Json(value){
 const bytes=new TextEncoder().encode(JSON.stringify(value));
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
}
function parseMissionColumn(value,fallback,kind){
 if(value==null||value==='')return fallback;
 if(typeof value==='string'&&value.length>2500000)throw Error('MAX2_HANDOFF_STORED_JSON_TOO_LARGE');
 let parsed=value;
 if(typeof value==='string'){try{parsed=JSON.parse(value);}catch{throw Error('MAX2_HANDOFF_STORED_JSON_INVALID');}}
 if(kind==='object'&&(!parsed||typeof parsed!=='object'||Array.isArray(parsed)))throw Error('MAX2_HANDOFF_STORED_JSON_INVALID');
 if(kind==='array'&&!Array.isArray(parsed))throw Error('MAX2_HANDOFF_STORED_JSON_INVALID');
 return parsed;
}
async function sanitizeActiveMission(rows){
 if(!Array.isArray(rows)||rows.length>1)throw Error('MAX2_MISSION_AMBIGUOUS');
 if(rows.length===0)return null;
 const row=rows[0];
 const id=typeof row.id==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(row.id)?row.id:null;
 if(!id||row.requested_by!=='mel-autonomy'||!MISSION_STATUSES.has(row.status)||!uint(row.created_at)||!uint(row.updated_at))throw Error('MAX2_MISSION_INVALID');
 let handoff={state:'NOT_READY',code:'MAX2_HANDOFF_STORED_JSON_INVALID'},payloadDigest=null;
 try{
  const result_json=parseMissionColumn(row.result_json,{},'object');
  const files_json=parseMissionColumn(row.files_json,[],'array');
  const tests_json=parseMissionColumn(row.tests_json,[],'array');
  const inspected=readMax2BridgeHandoffContractLab({...row,result_json,files_json,tests_json});
  payloadDigest=await sha256Json({result_json,files_json,tests_json});
  handoff=inspected.kind==='HANDOFF_CONTRACT_VALIDATED'
   ? {state:'SHAPE_VALIDATED',file_count:inspected.fileCount,test_count:inspected.testCount,
      candidate_branch:inspected.candidateBranch,candidate_sha:inspected.candidateSha,
      lab_only:true,production_readiness:false}
   : {state:'NOT_READY',code:inspected.code||'MAX2_HANDOFF_NOT_VALIDATED',lab_only:true,production_readiness:false};
 }catch(error){handoff={state:'NOT_READY',code:error?.message==='MAX2_HANDOFF_STORED_JSON_TOO_LARGE'
  ? error.message:'MAX2_HANDOFF_STORED_JSON_INVALID',lab_only:true,production_readiness:false};}
 return {id,status:row.status,created_at:row.created_at,updated_at:row.updated_at,
  candidate_branch_is_canonical:row.candidate_branch==='candidate/mel-clean-autonomy',
  handoff_contract:handoff,handoff_payload_digest:payloadDigest};
}

// The watchdog is independent of the command journal. A successful command
// does not prove that the planner accepted it. Only read an observation for
// the same holder, status and revision interval between the two snapshots.
const progressReasons=new Set([
 'AUTONOMY_TICK_TIMEOUT',
 'MAX2_LOCAL_CONTROL_INTERRUPTED','MAX2_LOCAL_CODE_DEFERRED','MAX2_LOCAL_CODE_RETRY_LIMIT','MAX2_LOCAL_BRIDGE_VALIDATION_PENDING',
 'MAX2_LOCAL_PENDING_CLAIM','MAX2_IMPLEMENTATION_INTENT_CHANGED','MAX2_IMPLEMENTATION_PREPARATION_UNCONFIRMED',
 'MAX2_IMPLEMENTATION_RECONCILIATION_REQUIRED','MAX2_BRIDGE_FENCE_LOST','MAX2_BRIDGE_PREPARATION_UNCONFIRMED',
 'MAX2_TEACHER_PROOF_TURN_RESERVED','MAX2_TEACHER_PROOF_TURN_RETURNED','MAX2_TEACHER_PROOF_TURN_DEVICE_BUSY','MAX2_LOCAL_TEACHER_PARK_UNVERIFIED',
 'ROADMAP_RECERTIFICATION_PROOF_RECHECK_REQUIRED','ORIGINAL_RUNTIME_RECEIPTS_REQUIRED',
 'MAX2_PRETEACHER_JOB_CHANGED','MAX2_PRETEACHER_MISSION_STATE_REQUIRED','MAX2_PRETEACHER_LEASE_REQUIRED',
 'MAX2_PRETEACHER_OWNER_AUTHORITY_REQUIRED','MAX2_PRETEACHER_OWNER_AUTHORITY_CHANGED','MAX2_PRETEACHER_RECEIPT_RECOVERY_REQUIRED',
 'MAX2_LOCAL_TEACHER_INSPECTION_REQUIRED','MAX2_LOCAL_TEACHER_ARCHIVE_INVALID','MAX2_LOCAL_TEACHER_STALE_WRITE_UNVERIFIED',
 'MAX2_LOCAL_TEACHER_AUTHORITY_REQUIRED','MAX2_LOCAL_TEACHER_HISTORY_FULL','MAX2_LOCAL_TEACHER_IDENTITY_INVALID',
 'MAX2_LOCAL_TEACHER_PERSISTENCE_UNVERIFIED','MAX2_LOCAL_TEACHER_RECEIPT_RECONCILIATION_REQUIRED',
 'MAX2_LOCAL_TEACHER_JOURNAL_CONFLICT','MAX2_LOCAL_TEACHER_JOURNAL_FULL','MAX2_LOCAL_TEACHER_JOURNAL_INVALID',
 'MAX2_LOCAL_TEACHER_RECEIPT_ABSENT','MAX2_LOCAL_TEACHER_RESULT_UNVERIFIED','MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED',
 'TEACHER_APPROVAL_OWNER_GRANT_ROTATED','TEACHER_CODE_EVIDENCE_INCOMPLETE','TEACHER_PLAN_TRANSPORT_CHANGED','TEACHER_REQUEST_STALE_SHA',
 'MAX2_LOCAL_TEACHER_NOT_SUBMITTED_ARCHIVED','MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN',
 'MAX2_LOCAL_TEACHER_COMMAND_PENDING','MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED','MAX2_LOCAL_TEACHER_DEVICE_MISMATCH',
 'MAX2_LOCAL_TEACHER_OWNER_INTENT_REQUIRED','MAX2_LOCAL_TEACHER_AUTHORITY_CHANGED','MAX2_LOCAL_TEACHER_RETRY_READY',
 'MAX2_LOCAL_TEACHER_RELEASE_PENDING','MAX2_LOCAL_APPROVED_RELEASE_PENDING','MAX2_LOCAL_APPROVED_HEAD_UNCONFIRMED',
 'MAX2_LOCAL_TEACHER_CPU_COOLDOWN','MAX2_LOCAL_TEACHER_CPU_PARKED','MAX2_TEACHER_CPU_REINSPECTION_QUEUED',
 'MAX2_PARKED_TEACHER_REINSPECTION_QUEUED',
 'MAX2_LOCAL_TEACHER_CANDIDATE_UNVERIFIED','MAX2_LOCAL_TEACHER_ARCHIVE_UNVERIFIED',
 'MAX2_LOCAL_TEACHER_DISPATCH_UNCONFIRMED',
 'PC_PRIORITY','LOCAL_AI_PC_PRIORITY','INSUFFICIENT_FREE_RAM','LOCAL_AI_INSUFFICIENT_FREE_RAM',
 'PC_CPU_BUSY','LOCAL_AI_PC_CPU_BUSY','COMPUTE_BUSY','LOCAL_AI_COMPUTE_BUSY','LOCAL_AI_ENGINE_OFFLINE',
 'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE','COMPANION_OFFLINE_OR_NOT_AUTHORIZED','LOCAL_COMPUTE_DISABLED',
 'COMPUTE_TELEMETRY_STALE','COMPUTE_TELEMETRY_MISSING','COMPUTE_TELEMETRY_INVALID',
 'LOCAL_AI_COMPUTE_TELEMETRY_STALE','LOCAL_AI_COMPUTE_TELEMETRY_MISSING','LOCAL_AI_COMPUTE_TELEMETRY_INVALID',
 'ROADMAP_PRIORITY_ABSOLUTE','ROADMAP_PREREQUISITES_PENDING','AUTONOMY_SINGLE_FLIGHT_BUSY',
 'MAX2_ROADMAP_PLAN_FORMAT','MAX2_ROADMAP_PLAN_FIELDS','MAX2_ROADMAP_PLAN_CONTENT','MAX2_ROADMAP_PLAN_CONTEXT','MAX2_ROADMAP_PLAN_SCOPE',
 'MAX_STALL_REASON_UNREPORTED','MAX2_CONTENTION_RETRY_EXHAUSTED','MAX2_PLANNING_QUALITY_NOT_PROVEN',
 'MAX2_PLANNING_PUBLICATION_FENCE_REQUIRED','MAX2_PLANNING_PUBLICATION_CONFLICT',
 'MAX2_PLANNING_PUBLICATION_UNCONFIRMED','MAX2_PLANNING_INSPECTION_UNCONFIRMED',
 'MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE','MAX2_LOCAL_PLANNING_ONLY_COMPLETE',
    'MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE',
    'MAX2_PROOF_SCOPE_INVALID','MAX2_PROOF_EDITS_INVALID','MAX2_PROOF_TEMPLATE_COPIED',
 'MAX2_LOCAL_PUBLICATION_DISABLED','MAX2_LOCAL_PUBLICATION_PROOF_INVALID','MAX2_LOCAL_PACKAGE_HEAD_UNCONFIRMED',
 'MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED','MAX2_LOCAL_BRIDGE_PUBLICATION_NOT_QUALIFIED',
 'MAX2_LOCAL_COMPUTE_WAIT','MAX2_LOCAL_TEACHER_COMPUTE_WAIT','MAX2_LOCAL_TEACHER_RETRY_LIMIT',
 'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED',
 'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED','MAX2_LOCAL_TEACHER_RECONCILIATION_REQUIRED',
 'TEACHER_APPROVAL_CANDIDATE_SHA_STALE','MAX2_REPAIR_REAUTHORIZATION_REQUIRED',
 'MAX2_LOCAL_RESULT_UNVERIFIED','MAX2_LOCAL_TERMINAL_FAILURE','MAX2_LOCAL_PLAN_RESULT_INCOMPLETE','MAX2_LOCAL_PLAN_DEFERRED','MAX2_LOCAL_OUTCOME_UNKNOWN','MAX2_LOCAL_CLAIM_OVERDUE',
 'MAX2_LOCAL_COMMAND_IN_PROGRESS','MAX2_LOCAL_RECEIPT_SLOT_PENDING','MAX2_LOCAL_INFERENCE_ISOLATED',
 'MAX2_LOCAL_INFERENCE_REPLAY_BLOCKED','MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED',
 'MAX2_INCIDENT_PLAN_TEMPLATE','MAX2_INCIDENT_PLAN_DECISION','MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE','MAX2_INCIDENT_PLAN_PATH','MAX2_INCIDENT_PLAN_CONTENT',
 'MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY','MAX2_INCIDENT_PLAN_LENGTH','MAX2_INCIDENT_PLAN_EMPTY',
 'MAX2_INCIDENT_PLAN_CONTEXT','MAX2_INCIDENT_PLAN_FORMAT','MENTOR_JSON_INVALID',
 'MENTOR_CODE_SYNTAX_INVALID','MENTOR_UNINSPECTED_EDIT','MENTOR_TEST_REQUIRED'
]);
const progressStates=new Set(['WAITING_EXTERNAL','STALLED','BLOCKED','NO_PROGRESS','ADVANCING']);
const literals=values=>[...values].map(x=>"'"+x+"'").join(',');
export const WATCHDOG_SQL=`SELECT status,last_seen,
 CASE WHEN json_type(metadata_json,'$.last_block_reason')='null' THEN NULL
 WHEN json_extract(metadata_json,'$.last_block_reason') IN (${literals(progressReasons)})
 THEN json_extract(metadata_json,'$.last_block_reason') ELSE 'UNCLASSIFIED' END AS reason
 FROM dev_bridge_state WHERE bridge_id='runtime-watchdog:max-progress'
 AND status IN (${literals(progressStates)}) AND CASE WHEN json_valid(metadata_json) THEN
 json_extract(metadata_json,'$.status')=status AND json_extract(metadata_json,'$.last_job_id')=?
 AND json_extract(metadata_json,'$.last_job_status')=?
 AND json_extract(metadata_json,'$.last_tick_at')=strftime('%Y-%m-%dT%H:%M:%fZ',last_seen/1000.0,'unixepoch')
 END LIMIT 2`;
export async function readCurrentProgress(select,mission,now){
 const unknown={state:'UNVERIFIED'};
 if(!mission||!localId(mission.id)||!MISSION_STATUSES.has(mission.status)||
    !uint(mission.updated_at)||!uint(now))return unknown;
 let rows;
 try{rows=await select(WATCHDOG_SQL,[mission.id,mission.status]);}
 catch(error){
  if(error?.message==='CUTOVER_READ_ONLY_UNPROVEN')throw error;
  return unknown;
 }
 const r=rows?.[0];
 if(!Array.isArray(rows)||rows.length!==1||!progressStates.has(r?.status)||
    !uint(r.last_seen)||r.last_seen<mission.updated_at||r.last_seen>now||now-r.last_seen>180000||
    (r.reason!==null&&r.reason!=='UNCLASSIFIED'&&!progressReasons.has(r.reason))||
    (r.status==='ADVANCING'&&r.reason!==null))return unknown;
 return {state:'OBSERVED',status:r.status,tick_at:r.last_seen,reason:r.reason};
}

const LOCAL_COMMAND_SQL="SELECT status,session_id,plan_json,error_code,created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=? LIMIT 1";
const localId=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
const localFailureCodes=new Set([
 'COMPANION_SOVEREIGNTY_TIMEOUT','COMPANION_PERIODIC_RECEIPT_EXPIRED','COMPANION_SOVEREIGNTY_CANCELLED',
 'MAX2_LOCAL_COMMAND_COMPUTE_UNAVAILABLE','MAX2_LOCAL_COMMAND_AUTHORITY_REQUIRED','MAX2_LOCAL_COMMAND_INVALID',
 'MAX2_LOCAL_COMMAND_COMPUTE_WAIT','LOCAL_AI_REQUEST_EXPIRED','LOCAL_AI_INSUFFICIENT_FREE_RAM','LOCAL_AI_ENGINE_OFFLINE',
 // The local runner reports fixed codes as well as occasional free-form
 // messages. Never copy a prefix match or derive any retry authority here.
 'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED','SOVEREIGNTY_AI_LOCAL_CPU_SAMPLE_UNAVAILABLE',
 'SOVEREIGNTY_AI_LOCAL_INSUFFICIENT_RAM','SOVEREIGNTY_AI_LOCAL_RAM_UNVERIFIED',
 'SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED','SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED','SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE',
 'SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED','SOVEREIGNTY_AI_LOCAL_PROFILE_INVALID',
 'SOVEREIGNTY_AI_LOCAL_EMPTY_RESPONSE','SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED',
 'SOVEREIGNTY_AI_LOCAL_HTTP_FAILED','SOVEREIGNTY_AI_LOCAL_ENGINE_UNAVAILABLE',
 'SOVEREIGNTY_AI_LOCAL_METADATA_UNAVAILABLE','SOVEREIGNTY_AI_LOCAL_MODEL_MISSING',
 'SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED','SOVEREIGNTY_AI_MODEL_NOT_INSTALLED',
 'SOVEREIGNTY_AI_LOCAL_ONLY_CLOUD_UNVERIFIED','SOVEREIGNTY_AI_LOCAL_ONLY_ENDPOINT_INVALID',
 'SOVEREIGNTY_AI_LOCAL_ONLY_REMOTE_RESULT','SOVEREIGNTY_AI_MODEL_NOT_ALLOWED',
 'SOVEREIGNTY_AI_MESSAGE_TOO_LARGE','SOVEREIGNTY_AI_INPUT_TOO_LARGE','SOVEREIGNTY_AI_PINNED_MODEL_INVALID',
 'LOCAL_COMPUTE_PROFILE_CHANGED','LOCAL_COMPUTE_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',
 'LOCAL_COMPUTE_PC_CPU_BUSY','LOCAL_COMPUTE_COMPUTE_BUSY','COMPUTER_COMMAND_FAILED',
 'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE','SOVEREIGNTY_AI_PINNED_MODEL_MISMATCH',
 'SOVEREIGNTY_AI_PINNED_MODEL_DIGEST_MISMATCH','SOVEREIGNTY_AI_TIMEOUT',
 'LOCAL_COMPUTE_INSUFFICIENT_FREE_RAM','LOCAL_COMPUTE_CPU_BUSY','LOCAL_COMPUTE_DISABLED',
 'LOCAL_COMPUTE_CPU_GUARD_BLOCKED','OWNER_HALT_ACTIVE','COMMAND_DEADLINE_EXCEEDED'
]);
// Re-check the prepared package independently from the worker on both
// snapshots. Only these two bounded reads are available to the verifier.
// The result carries no model responses, command identifiers or grants.
const publicationControl='SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?';
const publicationCommand='SELECT status,session_id,plan_json,result_json,error_code,created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=? LIMIT 1';
const publicationReasons=new Set([
 'MAX2_LOCAL_PLANNING_RECEIPT_INVALID','MAX2_LOCAL_SELECTED_PLAN_INVALID','MAX2_LOCAL_IMPLEMENTATION_RECEIPT_INVALID',
 'MAX2_LOCAL_PACKAGE_PROVENANCE_INVALID','MAX2_LOCAL_PUBLICATION_BINDING_INVALID','MAX2_BRIDGE_RECEIPT_UNVERIFIED',
 'MAX2_OWNER_CUTOVER_EXPIRED_OR_REVOKED','MAX2_OWNER_CUTOVER_REQUIRED','MAX2_LOCAL_BRIDGE_PUBLICATION_NOT_QUALIFIED'
]);
export async function inspectLocalPackageReceipts(select,row,deployedSha){
 const negative={state:'UNVERIFIED',release_authorized:false,live_qualified:false};
 let readFailed=false,writeFence=false,commands=0,controls=0;
 try{
  const result_json=parseMissionColumn(row.result_json,{},'object');
  if(result_json.bridge_preparation?.status!=='READY'||!result_json.max2_local_journal)return null;
  const authority=result_json.work_dag?.max2_authority;
  if(row.requested_by!=='mel-autonomy'||row.status!=='TEACHER_APPROVED'||!sha(deployedSha)||
     result_json.bridge_preparation.candidate_branch!=='candidate/mel-clean-autonomy'||
     result_json.implementation_proposal?.candidate_branch!=='candidate/mel-clean-autonomy'||
     (row.candidate_branch!=null&&row.candidate_branch!=='candidate/mel-clean-autonomy')||authority?.workerSha!==deployedSha||
     authority.executionPolicy!=='LOCAL_ONLY')return negative;
  const job={id:row.id,status:row.status,requested_by:row.requested_by,candidate_branch:row.candidate_branch,
    updated_at:row.updated_at,result_json,files_json:parseMissionColumn(row.files_json,[],'array'),
    tests_json:parseMissionColumn(row.tests_json,[],'array')};
  const db={prepare:sql=>({bind:(...params)=>({first:async()=>{
   const permitted=(sql===publicationControl&&params.length===1&&params[0]==='mel-autonomy-control'&&++controls===1)||
    (sql===publicationCommand&&params.length===2&&params.every(localId)&&++commands<=3);
   if(!permitted){readFailed=true;return null;}
   try{
    const rows=await select(sql,params);
    if(!Array.isArray(rows)||rows.length!==1){readFailed=true;return null;}
    return rows[0];
   }catch(error){
    readFailed=true;
    if(error?.message==='CUTOVER_READ_ONLY_UNPROVEN')writeFence=true;
    return null;
   }
  }})})};
  const {verifyMax2BridgeAuthorization}=await import('../src/evolution/max2-owner-cutover.js');
  const proof=await verifyMax2BridgeAuthorization(db,job,{requireLocal:true});
  if(readFailed||controls!==1||proof.allowed!==false)return negative;
  if(proof.localProofVerified===true&&proof.code==='MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED'&&
     (commands===2||commands===3)&&commands===result_json.max2_local_journal.length)
   return {state:'RECEIPTS_MATCH',receipt_count:commands,release_authorized:false,live_qualified:false};
  return publicationReasons.has(proof.code)?{...negative,reason:proof.code}:negative;
 }catch{return negative;}
 finally{
  // Runtime readers deliberately absorb database errors. A failure to
  // prove zero writes must still invalidate the whole operator report.
  if(writeFence)throw Error('CUTOVER_READ_ONLY_UNPROVEN');
 }
}

async function localReceiptDiagnosis(select,row){
 let result;
 try{result=parseMissionColumn(row.result_json,{},'object');}catch{return null;}
 const unknown=reason=>({state:'UNKNOWN',reason,replay_safe:false});
 const teacher=row.status==='WAITING_TEACHER'&&result.max2_local_teacher_receipts!==undefined;
 let r;
 if(teacher){
  const request=result.teacher_bridge?.request,records=result.max2_local_teacher_receipts;
  if(!localId(request?.request_id)||!sha(request.target_sha)||!Array.isArray(records)||records.length>8)
   return unknown('JOURNAL_INVALID');
  const current=records.filter(entry=>entry?.requestId===request.request_id);
  if(!current.length)return {state:'EMPTY',replay_safe:false};
  const item=current[0],identity=item.identity;
  if(current.length!==1||item.schema!=='mel.max2.local-teacher-receipt/v1'||
     identity?.jobId!==row.id||identity.requestId!==request.request_id||identity.candidateSha!==request.target_sha||
     !sha(identity.workerSha)||!uint(identity.ownerControlVersion)||!identity.ownerControlVersion||
     !localId(identity.deviceId)||!localId(item.commandId)||!localId(item.sessionId)||!uint(item.deadlineAt)||
     !sha64(item.planDigest)||!sha64(identity.inputDigest)||!sha64(identity.modelDigest)||
     typeof identity.model!=='string'||!identity.model||await sha256Json(request)!==item.requestDigest)
   return unknown('JOURNAL_INVALID');
  r={...item,deviceId:identity.deviceId};
 }else{
  const records=result.max2_local_journal;
  if(records===undefined)return null;
  if(!Array.isArray(records)||records.length>32)return unknown('JOURNAL_INVALID');
  const nodes=new Set(),commands=new Set();
  for(const r of records){
   if(r?.schema!=='mel.max2.local-receipt/v1'||!localId(r.nodeId)||!/^local-[a-f0-9]{64}$/.test(r.operationId??'')||
     !localId(r.deviceId)||!localId(r.commandId)||!localId(r.sessionId)||!sha64(r.planDigest)||!uint(r.deadlineAt)||r.deadlineAt===0||
     nodes.has(r.nodeId)||commands.has(r.commandId))return unknown('JOURNAL_INVALID');
   nodes.add(r.nodeId);commands.add(r.commandId);
  }
  // Inspect only the latest bound command; the outer snapshot reads it twice.
  r=records.at(-1);
 }
 if(!r)return {state:'EMPTY',replay_safe:false};
 const rows=await select(LOCAL_COMMAND_SQL,[r.commandId,r.deviceId]);
 if(teacher&&!rows.length){
  // Observe the exact settled slot and global absence in one read. A
  // command found on a different device also rules out this conclusion.
  const receipts=await select("SELECT state_json FROM mel_sovereignty_runtime_state WHERE id='companion-ai-prevalidation:remote-receipt' AND NOT EXISTS (SELECT 1 FROM computer_commands WHERE id=?) LIMIT 1",[r.commandId]);
  let settlement;
  try{settlement=receipts.length===1?JSON.parse(receipts[0].state_json):null;}catch{}
  if(!exactUnsubmittedTeacher(settlement,r))return unknown('RESERVATION_UNVERIFIED');
  return {state:'OBSERVED',step:'TEACHER',status:'NOT_SUBMITTED',claimed:false,
   failure_code:'EXPIRED_RESERVATION_NOT_DISPATCHED',replay_safe:false};
 }
 if(rows.length!==1)return unknown('COMMAND_NOT_UNIQUE');
 const c=rows[0];
 if(c.session_id!==r.sessionId||typeof c.plan_json!=='string'||await planSha256(c.plan_json)!==r.planDigest)return unknown('RECEIPT_CORRELATION_MISMATCH');
 let p;try{p=JSON.parse(c.plan_json);}catch{return unknown('PLAN_INVALID');}
 const step=p?.steps?.[0],payload=step?.payload;
 if(p?.schema!=='mel.sovereignty.local-command/v1'||p.owner_authorized!==true||p.internal_executor!==true||
   !Array.isArray(p.steps)||p.steps.length!==1||step?.action!=='sovereignty.ai.invoke'||payload?.local_only!==true||
   !isMax2Profile(payload.required_compute_profile)||payload.owner_inference_deadline_ms!==r.deadlineAt)return unknown('PLAN_INVALID');
 if(teacher&&(payload.model!==r.identity.model||payload.model_digest!==r.identity.modelDigest||
    !Array.isArray(payload.messages)||!uint(payload.max_tokens)||!payload.max_tokens||
    await sha256Json({messages:payload.messages,max_tokens:payload.max_tokens})!==r.identity.inputDigest||
    r.deadlineAt<=c.created_at||r.deadlineAt>c.created_at+120000))return unknown('PLAN_INVALID');
 if(!uint(c.created_at)||c.created_at===0||!['PENDING','CLAIMED','RUNNING','FAILED','SUCCEEDED'].includes(c.status))return unknown('COMMAND_STATE_INVALID');
 if(c.status==='SUCCEEDED'&&!completedMax2LocalCommand(c,r.deadlineAt))return unknown('COMMAND_STATE_INVALID');
 const terminal=['FAILED','SUCCEEDED'].includes(c.status);
 if(terminal?(!uint(c.finished_at)||c.finished_at<c.created_at):c.finished_at!==null)return unknown('COMMAND_STATE_INVALID');
 if(c.claimed_at!==null&&(!uint(c.claimed_at)||c.claimed_at<c.created_at||(terminal&&c.claimed_at>c.finished_at)))return unknown('COMMAND_STATE_INVALID');
 // Project only fixed labels after correlation. A journal entry cannot
 // establish that a command is reusable or that a grant is current.
 const stage=teacher?'TEACHER':r.nodeId==='max2-plan-1'?'FIRST_PLAN':r.nodeId==='max2-plan-2'?'SECOND_PLAN':
  r.nodeId==='max2-implement-1'?'IMPLEMENTATION':'OTHER';
 const spec=result.teacher_bridge?.request?.spec,v=spec?.local_planning_prompt_version;
 const version=[5,6,7].includes(v)?v:spec&&typeof spec==='object'&&!Array.isArray(spec)&&v===undefined?'LEGACY':'UNKNOWN';
 return {state:'OBSERVED',step:stage,planning_version:version,status:c.status,claimed:c.claimed_at!==null,
  failure_code:c.status==='FAILED'?(localFailureCodes.has(c.error_code)?c.error_code:'UNCLASSIFIED_LOCAL_FAILURE'):null,
  command_fingerprint:await sha256Json([r.deviceId,r.commandId]),created_at:c.created_at,
  finished_at:terminal?c.finished_at:null,replay_safe:false};
}

// Independent observations only. Never return arbitrary exceptions, inputs,
// DAG identifiers or execution results, even from a malformed stress report.
const observedTools=['work.list','work.status','work.artifacts','evolution.gap.detect','autonomy.status','code.read','code.search','github.repository.read'];
const safeCodes=[
 'WORK_DAG_NOT_FOUND','WORK_DAG_INTEGRITY_REQUIRED','WORK_DAG_INTEGRITY_MISMATCH',
 'WORK_DAG_STORE_ID_MISMATCH','WORK_DAG_STORE_CORRUPT','WORK_DAG_STATUS_INVALID',
 'WORK_DAG_ID_REQUIRED','WORK_DAG_INVALID','WORK_DAG_NODE_ID_INVALID','WORK_DAG_NODE_KIND_INVALID',
 'WORK_DAG_NODES_REQUIRED','WORK_DAG_CYCLE','WORK_DAG_DEPENDENCY_INVALID',
 'CAPABILITY_RETURNED_NOT_OK','CAPABILITY_AUDIT_EXECUTION_TIMEOUT','CAPABILITY_AUDIT_SAMPLE_TIMEOUT',
 'CAPABILITY_TIMEOUT','CAPABILITY_FAILED','CAPABILITY_INPUT_INVALID','CAPABILITY_OUTPUT_INVALID',
 'CAPABILITY_REPLAY_REFUSED','INVALID_INPUT','INVALID_OUTPUT','INPUT_SCHEMA_INVALID','OUTPUT_SCHEMA_INVALID',
];
export const WORK_STRESS_SQL=`SELECT r.completed_at,json_extract(c.value,'$.id') AS tool,
 CASE WHEN json_type(c.value,'$.execution.ok')='true' AND json_type(c.value,'$.tested_now')='true' THEN 'SUCCEEDED'
 WHEN json_type(c.value,'$.execution.ok') IS NOT 'false' THEN 'UNVERIFIED'
 WHEN json_extract(c.value,'$.execution.code') IN ('${safeCodes.join("','")}') THEN json_extract(c.value,'$.execution.code')
 WHEN json_extract(c.value,'$.execution.code') LIKE 'D1_ERROR:%' THEN 'D1_ERROR'
 ELSE 'OTHER_FAILURE' END AS outcome
 FROM (SELECT completed_at,report_json FROM capability_stress_runs
 WHERE status IN ('COMPLETE','COMPLETE_WITH_FAILURES') AND completed_at>0 ORDER BY completed_at DESC,id DESC LIMIT 1) r
 JOIN json_each(r.report_json,'$.capabilities') c ON json_extract(c.value,'$.id') IN ('${observedTools.join("','")}')
 LIMIT ${observedTools.length+1}`;
export async function readStressObservation(select){
 let rows;
 try{rows=await select(WORK_STRESS_SQL);}catch(error){
  if(error?.message==='CUTOVER_READ_ONLY_UNPROVEN')throw error;
  return {state:'UNVERIFIED'};
 }
 const outcomes=new Set([...safeCodes,'SUCCEEDED','UNVERIFIED','OTHER_FAILURE','D1_ERROR']);
 if(!Array.isArray(rows)||!rows.length||rows.length>observedTools.length||
    new Set(rows.map(r=>r?.tool)).size!==rows.length||
    rows.some(r=>!observedTools.includes(r?.tool)||!outcomes.has(r.outcome)||!uint(r.completed_at)||!r.completed_at||r.completed_at!==rows[0].completed_at))
  return {state:'UNVERIFIED'};
 return {state:'OBSERVED',completed_at:rows[0].completed_at,tools:Object.fromEntries(rows.map(r=>[r.tool,r.outcome]))};
}

// Look only at the shape of the same kind of row used for work.list. The
// record and its stored fingerprint never leave D1. No recovery authority.
export const WORK_CHECKPOINT_SQL=`SELECT CASE WHEN status IN ('RUNNING','WAITING','COMPLETED','BLOCKED') THEN status ELSE 'UNKNOWN' END AS phase,
 CASE WHEN json_valid(record_json)=0 THEN 'CORRUPT'
 WHEN json_extract(record_json,'$.schema') IS NOT 'mel.work-dag' OR json_extract(record_json,'$.version') IS NOT 1 THEN 'OTHER_SCHEMA'
 WHEN json_extract(record_json,'$.id') IS NOT id OR json_extract(record_json,'$.job_id') IS NOT job_id
 OR json_extract(record_json,'$.status') IS NOT status OR json_extract(record_json,'$.updated_at') IS NOT updated_at THEN 'INDEX_MISMATCH'
 WHEN json_type(record_json,'$.integrity_sha256') IS NOT 'text' OR length(json_extract(record_json,'$.integrity_sha256'))<>64 THEN 'INVALID_DIGEST_SHAPE'
 WHEN json_array_length(record_json,'$.nodes')>100 OR json_array_length(record_json,'$.artifacts')>100 OR json_array_length(record_json,'$.audit')>100 THEN 'LARGE'
 WHEN EXISTS (SELECT 1 FROM json_each(record_json,'$.nodes') WHERE json_extract(value,'$.kind')='AUGMENTIO') THEN 'MODEL'
 WHEN EXISTS (SELECT 1 FROM json_each(record_json,'$.nodes') WHERE json_extract(value,'$.kind')='TEACHER') THEN 'TEACHER'
 ELSE 'STANDARD' END AS shape,
 CASE WHEN updated_at<=? THEN 'PREDATES_CHECK' ELSE 'CHANGED_SINCE_CHECK' END AS timing
 FROM work_dags ORDER BY updated_at DESC LIMIT 1`;
export async function readWorkCheckpointShape(select,stress){
 if(stress?.state!=='OBSERVED'||!['work.status','work.artifacts'].some(id=>stress.tools?.[id]==='WORK_DAG_INTEGRITY_MISMATCH'))return null;
 try{
  const rows=await select(WORK_CHECKPOINT_SQL,[stress.completed_at]),r=rows?.[0];
  if(rows?.length===1&&['RUNNING','WAITING','COMPLETED','BLOCKED','UNKNOWN'].includes(r?.phase)&&
     ['CORRUPT','OTHER_SCHEMA','INDEX_MISMATCH','INVALID_DIGEST_SHAPE','LARGE','MODEL','TEACHER','STANDARD'].includes(r.shape)&&
     ['PREDATES_CHECK','CHANGED_SINCE_CHECK'].includes(r.timing))
    return {state:'LATEST_INDEX_ONLY',phase:r.phase,shape:r.shape,timing:r.timing};
 }catch(error){if(error?.message==='CUTOVER_READ_ONLY_UNPROVEN')throw error;}
 return {state:'UNVERIFIED'};
}

export async function readMax2CutoverEvidence({accountId,apiToken,databaseId,fetchImpl=fetch,executionPolicy='METERED_CLOUD'}={}){
 if(!['METERED_CLOUD','LOCAL_ONLY'].includes(executionPolicy))return wait('CUTOVER_DIAGNOSTIC_POLICY_INVALID');
 const localOnly=executionPolicy==='LOCAL_ONLY';
 if(!/^[a-f0-9]{32}$/i.test(accountId||'')||!apiToken||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId||''))return wait('CUTOVER_READ_ACCESS_UNAVAILABLE');
 const access={accountId,apiToken,fetchImpl};
 async function select(sql,params=[]){
  const res=await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`,{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+apiToken,'content-type':'application/json'},body:JSON.stringify({sql,params})
  });
  if(!res.ok)throw Error('CUTOVER_QUERY_UNAVAILABLE');
  const body=await res.json(),r=body?.result?.[0];
  if(body?.success!==true||r?.success!==true||r.meta?.rows_written!==0||!Array.isArray(r.results))throw Error('CUTOVER_READ_ONLY_UNPROVEN');
  return r.results;
 }
 async function snapshot(){
  const tables=await select(CATALOG_SQL);
  const names=tables.map(x=>x.name);
  if(names.length===0)return {phase:'SCHEMA_ABSENT'};
  if(names.length!==2||!names.includes('mel_neuron_meter_cutover')||!names.includes('mel_neuron_legacy_inflight'))throw Error('CUTOVER_SCHEMA_INCOMPLETE');
  const rows=await select(STATE_SQL);
  if(rows.length===0){
   const counts=await select("SELECT COUNT(*) AS receipt_count FROM mel_neuron_legacy_inflight");
   if(counts.length!==1||!uint(counts[0]?.receipt_count))throw Error('CUTOVER_STATE_INVALID');
   if(counts[0].receipt_count!==0)throw Error('CUTOVER_ORPHAN_RECEIPTS');
   return {phase:'NOT_INITIALIZED'};
  }
  const r=rows[0];
  if(rows.length!==1||!['TRACKED_LEGACY','DRAINING','SHARED_READY'].includes(r.phase)||!uint(r.revision)||r.revision<1||!sha(r.worker_sha)||!uint(r.open_count)||!uint(r.unresolved_count))throw Error('CUTOVER_STATE_INVALID');
  return {phase:r.phase,revision:r.revision,worker_sha:r.worker_sha,open_count:r.open_count,unresolved_count:r.unresolved_count};
 }
 async function missionSnapshot(deployedSha){
  const rows=await select(ACTIVE_MISSION_SQL),mission=await sanitizeActiveMission(rows);
  if(mission&&localOnly){
   const diagnosis=await localReceiptDiagnosis(select,rows[0]);
   if(diagnosis)mission.local_receipt_diagnosis=diagnosis;
   const publication=await inspectLocalPackageReceipts(select,rows[0],deployedSha);
   if(publication)mission.local_package_receipts=publication;
  }
  return mission;
 }
 async function runtimeSnapshot(effectiveCapEvidence){
  const lease=sanitizeLease(await select(LEASE_SQL));
  const maintenance=sanitizeMaintenance(await select(MAINTENANCE_SQL));
  const checkpoint=sanitizeCheckpoint(await select(CHECKPOINT_SQL));
  const budget=localOnly?{state:'NOT_OBSERVED_LOCAL_ONLY'}:await budgetSnapshot(select,effectiveCapEvidence);
  return {lease,maintenance,checkpoint,budget};
 }
 try{
  const before=await observeProductionProvenance(access);
  const effectiveCap=localOnly?null:await readEffectiveBackgroundCapFromWorkerVersion({accountId,apiToken,versionId:before.cloudflare_version_id,fetchImpl,
   defaultDailyCap:DEFAULT_DAILY_NEURON_CAP,backgroundShare:BACKGROUND_NEURON_SHARE});
  const first=await snapshot();
  const firstMission=await missionSnapshot(before.deployed_sha);
  const firstRuntime=await runtimeSnapshot(effectiveCap);
  const firstSlots=await receiptSlotSnapshot(select,before.deployed_sha);
  const control=await readAutonomyD1Evidence({...access,databaseId});
  if(!control.ok)return wait('CUTOVER_OWNER_CONTROL_UNPROVEN');
  // Read once inside the two matching deployment and owner observations.
  // Never run the tools here. An absent, expired or malformed sample is unknown.
  const readerRows=localOnly?await select(CODE_SAMPLE_SQL,[readerKey]):[];
  const current_progress=localOnly&&firstMission
   ?await readCurrentProgress(select,firstMission,Date.now()):null;
  const second=await snapshot();
  const secondMission=await missionSnapshot(before.deployed_sha);
  const secondRuntime=await runtimeSnapshot(effectiveCap);
  const secondSlots=await receiptSlotSnapshot(select,before.deployed_sha);
  const last_completed_stress=await readStressObservation(select);
  const work_checkpoint_shape=await readWorkCheckpointShape(select,last_completed_stress);
  const controlAfter=await readAutonomyD1Evidence({...access,databaseId});
  if(!controlAfter.ok)return wait('CUTOVER_OWNER_CONTROL_UNPROVEN');
  if(JSON.stringify(ownerSnapshot(control))!==JSON.stringify(ownerSnapshot(controlAfter)))return wait('CUTOVER_OWNER_CONTROL_CHANGED');
  const after=await observeProductionProvenance(access);
  if(before.deployed_sha!==after.deployed_sha||before.cloudflare_version_id!==after.cloudflare_version_id||JSON.stringify(first)!==JSON.stringify(second))return wait('CUTOVER_OBSERVATION_CHANGED');
  if(JSON.stringify(firstMission)!==JSON.stringify(secondMission))return wait('CUTOVER_MISSION_CHANGED');
  if(JSON.stringify(firstRuntime)!==JSON.stringify(secondRuntime))return wait('CUTOVER_RUNTIME_STATE_CHANGED');
  const blockers=['INDEPENDENT_OLD_WORKER_DRAIN_PROOF_REQUIRED','SHARED_RUNTIME_NOT_ACTIVATED'];
  if(first.phase!=='SHARED_READY')blockers.push('TRACKED_DRAIN_NOT_COMPLETE');
  if(first.worker_sha&&first.worker_sha!==after.deployed_sha)blockers.push('CUTOVER_WORKER_SHA_MISMATCH');
  if(first.open_count||first.unresolved_count)blockers.push('UNRESOLVED_TRACKED_CALLS');
  if(control.paused||!control.max_autonomy)blockers.push('OWNER_CONTROL_NOT_RUNNING');
  if(secondRuntime.lease.state!=='ACTIVE')blockers.push('AUTONOMY_RUNTIME_LEASE_NOT_ACTIVE');
  if(secondRuntime.maintenance.state!=='CLEAR')blockers.push('MAINTENANCE_FENCE_NOT_CLEAR');
  if(secondRuntime.budget.state!=='OBSERVED')blockers.push('NEURON_BUDGET_NOT_OBSERVED');
  else if(!secondRuntime.budget.runtime_cap_verified)blockers.push('EFFECTIVE_BACKGROUND_CAP_UNVERIFIED');
  else if(secondRuntime.budget.above_effective_background_cap)blockers.push('BACKGROUND_NEURON_SHARE_EXHAUSTED');
  if(secondRuntime.checkpoint.state==='STARTED')blockers.push('AUTONOMY_CHECKPOINT_REQUIRES_RESUME_RECONCILIATION');
  if(secondRuntime.checkpoint.state==='INVALID')blockers.push('AUTONOMY_CHECKPOINT_INVALID');
  if(!uint(control.owner_control_version)||control.owner_control_version===0||control.launch_approved_sha!==after.deployed_sha)blockers.push('OWNER_EXACT_SHA_APPROVAL_UNPROVEN');
  const receipt_slot_observation=JSON.stringify(firstSlots)===JSON.stringify(secondSlots)?secondSlots:{state:'CHANGED_DURING_OBSERVATION',slots:[]};
  const report={ok:true,schema,...(current_progress?{current_progress}:{}),receipt_slot_observation,last_completed_stress,work_checkpoint_shape,diagnostic_policy:executionPolicy,proof_source:'live-cloudflare-and-d1-readonly',deployed_sha:after.deployed_sha,cloudflare_version_id:after.cloudflare_version_id,cutover:second,owner_control:ownerSnapshot(controlAfter),active_mission:secondMission,runtime_state:secondRuntime,rows_written:0,activation_authorized:false,blockers,observed_at:after.observed_at};
  if(localOnly)report.core_reader_sample=(readerRows.length===1&&projectReaderSample(readerRows[0],Date.now(),after.deployed_sha,controlAfter))||{state:'UNVERIFIED'};
  // Preserve the v1 cloud view for existing consumers. Never infer the actual
  // selected PC policy or local hardware readiness from Cloudflare telemetry.
  report.admission_preflight=evaluateMax2RuntimeAdmissionPreflight(report);
  report.policy_views={
   cloud:{cloud_budget_applicable:true,blockers:max2RuntimeBlockersForPolicy(blockers),admission_preflight:report.admission_preflight},
   local_only:{cloud_budget_applicable:false,local_runtime_verified:false,
    blockers:max2RuntimeBlockersForPolicy(blockers,{localOnly:true}),
    admission_preflight:evaluateMax2RuntimeAdmissionPreflight(report,{localOnly:true})}
  };
  return report;
 }catch(e){return wait(String(e?.code||'').startsWith('MAX2_WORKER_')?'EFFECTIVE_BACKGROUND_CAP_UNVERIFIED':['CUTOVER_SCHEMA_INCOMPLETE','CUTOVER_STATE_INVALID','CUTOVER_ORPHAN_RECEIPTS','CUTOVER_QUERY_UNAVAILABLE','CUTOVER_READ_ONLY_UNPROVEN','MAX2_MISSION_INVALID','MAX2_MISSION_AMBIGUOUS','MAX2_LEASE_INVALID','MAX2_MAINTENANCE_INVALID','MAX2_BUDGET_SCHEMA_INVALID','MAX2_BUDGET_INVALID','MAX2_CHECKPOINT_INVALID','MAX2_RECEIPT_SLOT_EVIDENCE_INVALID'].includes(e?.message)?e.message:'CUTOVER_OBSERVATION_UNAVAILABLE');}
}

// CLI observation only. A periodic heartbeat can split the two reads. Throw
// away both and start from production identity, never from partial evidence.
// Control and deployment changes always stop the current diagnostic.
export async function readStableLocalEvidence(options,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
 const retries=[];
 for(;;){
  const proof=await readMax2CutoverEvidence(options);
  if(options?.executionPolicy!=='LOCAL_ONLY'||proof.ok||retries.length>=2||
     !['CUTOVER_MISSION_CHANGED','CUTOVER_RUNTIME_STATE_CHANGED'].includes(proof.code))
   return retries.length?{...proof,observation_retries:retries}:proof;
  retries.push(proof.code);
  await pause(1500*retries.length);
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let proof;
 try{
  const {unstable_readConfig}=await import('wrangler');
  const config=unstable_readConfig({config:'wrangler.jsonc'});
  proof=await readStableLocalEvidence({accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.MAX2_CLOUDFLARE_READONLY_TOKEN,databaseId:config.d1_databases?.find(x=>x.binding==='DB')?.database_id,executionPolicy:process.argv.includes('--local-only')?'LOCAL_ONLY':'METERED_CLOUD'});
 }catch{proof=wait('CUTOVER_CONFIGURATION_UNAVAILABLE');}
 console.log(JSON.stringify(proof,null,2));
 if(!proof.ok)process.exitCode=1;
}
