import {readMax2ArchiveProfile, MAX2_ARCHIVE_PROFILE_SQL} from './max2-running-heartbeat.js';
import {isMax2Profile} from '../devices/companion-compute-admission.js';
import {otherPlanCommandConflictSql,otherPlanCommandConflictExceptTerminalSql,otherPlanCommandConflictExceptPairSql} from './max2-plan-command-history.js';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {D1DevJobRepository} from '../dev/d1-dev-job-repository.js';
import {aiIsolationKey} from '../portability/ai-isolation-key.js';
// Evidence verifier only. No shell dispatch or inference. Previously claimed
// commands keep their original result channel and are never marked terminal.
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {assertPermissionGrant} from '../security/permission-broker.js';
import {verifyMax2AutonomyLeaseFence} from './max2-runtime-lease-fence.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from './autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {readAutonomyControl} from './autonomy-control.js';

const slot='companion-ai-prevalidation:remote-receipt';
const time=x=>Number.isSafeInteger(x)&&x>0;
const validId=x=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const guardMs=300000;

// Fixed diagnostic, available only through the existing owner's authorized
// local channel. Never evaluate arbitrary command text or stdout as code.
export function expectedDrainProbe(deadline){
 if(!time(deadline))throw Error('INVALID_DRAIN_DEADLINE');
 return `$ErrorActionPreference='Stop'; $limit=${deadline}L+300000L; $os=Get-CimInstance -ClassName Win32_OperatingSystem; $boot=([DateTimeOffset]$os.LastBootUpTime).ToUnixTimeMilliseconds(); $state='NOT_PROVEN'; if($boot -gt $limit){$state='REBOOTED'}else{$old=@(Get-CimInstance -ClassName Win32_Process -Filter "Name LIKE 'ollama%.exe'" | Where-Object { !$_.CreationDate -or ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() -le $limit }); if($old.Count -eq 0){$state='NO_PRIOR_OLLAMA'}else{$wc=New-Object System.Net.WebClient; $wc.Proxy=$null; try{$ps=$wc.DownloadString('http://127.0.0.1:11434/api/ps') | ConvertFrom-Json; if($ps.models -is [array] -and $ps.models.Count -eq 0){$state='NO_LOADED_MODELS'}}finally{$wc.Dispose()}}}; Write-Output ('MEL_DRAIN_V1 '+$state+' '+[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())`;
}

export async function localDrainKey(receipt){
 return 'mel.max2.drain.v1.'+await planSha256(JSON.stringify([receipt.device_id,receipt.command_id]));
}

function verifiedObservation(proof,owner,deadline,now){
 const plan=JSON.parse(proof.plan_json),step=plan.steps?.[0],args=step?.payload;
 if(plan.schema!=='mel.devices.pc-control.v1'||plan.owner_authorized!==true||
    plan.permission_owner_id!==owner||!validId(plan.permission_grant_id)||
    !Array.isArray(plan.steps)||plan.steps.length!==1||step?.action!=='system.exec'||
    args?.command!==expectedDrainProbe(deadline)||args.timeout_ms!==20000||
    args.require_success_exit!==true||args.require_local_powershell_permission!==true||
    !time(proof.created_at)||proof.created_at<=deadline+guardMs||
    !time(proof.claimed_at)||proof.claimed_at<proof.created_at||
    !time(proof.finished_at)||proof.finished_at<proof.claimed_at||proof.finished_at>now||
    proof.finished_at-proof.claimed_at>60000)return null;
 return plan.permission_grant_id;
}

function stopProof(outputJson,proof){
 const outputs=JSON.parse(outputJson)?.outputs;
 if(!Array.isArray(outputs)||outputs.length!==1)return null;
 const output=outputs[0];
 if(output?.action!=='system.exec'||output.exit_code!==0||typeof output.stdout!=='string'||
    output.ok===false||output.timed_out===true||output.stdout_truncated===true)return null;
 const match=/^MEL_DRAIN_V1 (REBOOTED|NO_PRIOR_OLLAMA) (\d{13})$/.exec(output.stdout.trim());
 if(!match||Number(match[2])<proof.claimed_at-5000||Number(match[2])>proof.finished_at+5000)return null;
 return match[1];
}


async function readInference(db,state,policy){
 const r=state.receipt;
 const row=await db.prepare(`SELECT plan_json,claimed_at FROM computer_commands
   WHERE id=? AND device_id=? AND session_id=? AND status='RUNNING' AND created_at=?
   AND finished_at IS NULL AND result_json IS NULL AND error_code IS NULL`)
  .bind(r.command_id,r.device_id,state.session_id,r.prepared_at).first();
 if(!row||!time(row.claimed_at)||row.claimed_at<r.prepared_at||row.claimed_at>=r.deadline_at||
    typeof row.plan_json!=='string'||await planSha256(row.plan_json)!==state.plan_sha256)return null;
 const plan=JSON.parse(row.plan_json),step=plan.steps?.[0],p=step?.payload;
 if(plan.schema!=='mel.sovereignty.local-command/v1'||plan.owner_authorized!==true||
    plan.internal_executor!==true||!Array.isArray(plan.steps)||plan.steps.length!==1||
    step?.action!==r.action||p?.local_only!==true||!isMax2Profile(p.required_compute_profile)||
    p.owner_inference_deadline_ms!==r.deadline_at||p.temperature!==0||
    !policy.modelSpecs.some(s=>s.deviceId===r.device_id&&s.model===p.model&&s.modelDigest===p.model_digest)||
    !Array.isArray(p.messages)||!p.messages.length||!p.messages.every(m=>typeof m?.role==='string'&&typeof m.content==='string')||
    Object.keys(p).some(k=>!['model','model_digest','messages','max_tokens','temperature','schema_mode',
      'local_only','required_compute_profile','owner_inference_deadline_ms'].includes(k)))return null;
 return {...row,key:await aiIsolationKey(p.messages)};
}

const consent=`d.halted=0 AND lower(d.platform)='windows'
 AND json_extract(d.metadata,'$.association_archived_at') IS NULL
 AND json_extract(d.metadata,'$.remote_access_enabled')=1
 AND json_type(d.allowed_apps)='array'
 AND EXISTS (SELECT 1 FROM json_each(d.allowed_apps) WHERE value='powershell')`;

// The timing and success of another arbitrary command cannot prove a drain.
// Check the original grant before reading the dedicated diagnostic output.
async function readDrain(env,r,now){
 const owner=String(env.MEL_PERMISSION_OWNER_ID||env.MELITURGOS_USER||'').trim();
 if(!owner)return null;
 const key=await localDrainKey(r);
 const proof=await env.DB.prepare(`SELECT c.id,c.plan_json,c.created_at,c.claimed_at,c.finished_at
  FROM computer_powershell_requests p JOIN computer_commands c ON p.command_id=c.id AND p.device_id=c.device_id
  WHERE p.owner_id=? AND p.request_key=? AND p.device_id=? AND c.status='SUCCEEDED' AND c.error_code IS NULL`)
  .bind(owner,key,r.device_id).first();
 if(!proof||proof.id===r.command_id)return null;
 const grant=verifiedObservation(proof,owner,r.deadline_at,now);
 if(!grant||!(await assertPermissionGrant(env,{owner,scope:'companion:powershell',resource:r.device_id,deviceId:r.device_id,grantId:grant})).ok)return null;
 const result=await env.DB.prepare(`SELECT c.result_json FROM computer_commands c
  JOIN computer_devices d ON d.id=c.device_id WHERE c.id=? AND c.device_id=? AND c.status='SUCCEEDED'
  AND c.plan_json=? AND ${consent}`)
  .bind(proof.id,r.device_id,proof.plan_json).first();
 const observation=stopProof(result?.result_json,proof);
 return observation?{...proof,observation,grant,key,owner,result:result.result_json}:null;
}

const clock="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";

// Move only the exact old slot to a durable, non-replayable quarantine.
// The original command stays RUNNING with UNKNOWN outcome. A late authenticated
// result can still reach it. No change to owner, lease, job, or Teacher history.
export async function isolateDrainedInference({env,leaseOwner,signal}={}){
 const db=env?.DB;
 try{
  if(!db?.prepare||signal?.aborted||!validId(leaseOwner))return false;
  const policy=readMax2OneClickPolicy(env);
  if(!policy)return false;
  const stored=await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?').bind(slot).first();
  if(!stored)return false;
  const state=JSON.parse(stored.state_json),r=state.receipt,now=Date.now();
  if(!validInference(state,now))return false;
  const owner=await db.prepare('SELECT status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first();
  const raw=JSON.parse(owner.metadata_json),intent=raw.max2_one_click_intent;
  const worker=env.MEL_DEPLOYED_GIT_SHA||(typeof MEL_DEPLOYED_GIT_SHA==='string'?MEL_DEPLOYED_GIT_SHA:'');
  if(!['MAX_AUTONOMY','RUNNING'].includes(owner.status)||!sha(worker)||worker===state.source_sha||
     worker!==intent?.workerSha||intent.issuedAt<=r.deadline_at||
     !max2OneClickIntentMatches(intent,raw,policy,now)||
     !max2OneClickIntentMatches(intent,await readAutonomyControl(db),policy,now)||
     !await verifyMax2AutonomyLeaseFence({db,owner:leaseOwner,now}))return false;
  const prior=await readInference(db,state,policy);
  if(!prior?.key)return false;
  const proof=await readDrain(env,r,now);
  if(!proof||signal?.aborted)return false;
  const liveProfile=await readMax2ArchiveProfile(db,r.device_id);
  if(!liveProfile||signal?.aborted)return false;
  const archive={schema:'mel.max2.isolated-inference/v1',original:state,observed:proof.observation,
    outcome:'UNKNOWN',replay_safe:false,proof_command:proof.id,isolated_at:Date.now()};
  const result=await db.prepare(`UPDATE mel_sovereignty_runtime_state SET id=?,state_json=?,updated_at=${clock}
   WHERE id=? AND state_json=? AND NOT EXISTS (SELECT 1 FROM mel_sovereignty_runtime_state WHERE id=?)
    AND EXISTS (SELECT 1 FROM computer_commands WHERE id=? AND device_id=? AND session_id=? AND plan_json=?
     AND status='RUNNING' AND created_at=? AND claimed_at=? AND finished_at IS NULL AND result_json IS NULL AND error_code IS NULL)
    AND EXISTS (SELECT 1 FROM computer_powershell_requests p JOIN computer_commands c ON c.id=p.command_id AND c.device_id=p.device_id
     WHERE p.owner_id=? AND p.request_key=? AND p.device_id=? AND c.id=? AND c.status='SUCCEEDED' AND c.error_code IS NULL
     AND c.plan_json=? AND c.result_json=? AND c.created_at=? AND c.claimed_at=? AND c.finished_at=?)
    AND EXISTS (SELECT 1 FROM permission_grants WHERE grant_id=? AND owner_id=? AND scope='companion:powershell'
     AND resource=? AND device_id=? AND status='ACTIVE' AND expires_at>${clock} AND revoked_at IS NULL)
    AND EXISTS (SELECT 1 FROM computer_devices d WHERE d.id=? AND ${consent}
     AND json_extract(metadata,'$.local_compute_enabled')=1
     AND ${MAX2_ARCHIVE_PROFILE_SQL} AND json_extract(metadata,'$.command_queue_diag.state')='idle'
     AND json_extract(metadata,'$.command_queue_diag.received_at') BETWEEN ${clock}-20000 AND ${clock}
     AND json_extract(metadata,'$.command_queue_diag.received_at')>?)
    AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control' AND status=? AND metadata_json=?)
    AND ?>${clock} AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen>${clock})
    AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND COALESCE(upper(status),'') NOT IN ('CLEAR','RUNNING'))`)
   .bind(prior.key,JSON.stringify(archive),slot,stored.state_json,prior.key,
     r.command_id,r.device_id,state.session_id,prior.plan_json,r.prepared_at,prior.claimed_at,
     proof.owner,proof.key,r.device_id,proof.id,proof.plan_json,proof.result,proof.created_at,proof.claimed_at,proof.finished_at,
     proof.grant,proof.owner,r.device_id,r.device_id,r.device_id,...liveProfile,proof.finished_at,
     owner.status,owner.metadata_json,intent.expiresAt,AUTONOMY_RUNTIME_LEASE_KEY,'LEASED:'+leaseOwner,MAINTENANCE_FENCE_ID).run();
  return result?.success===true&&result.meta?.changes===1;
 }catch{return false;}
}

function validInference(state,now){
 const r=state.receipt;
  if(state.schema!=='mel.ai.remote-receipt/v1'||state.status!=='PREPARED'||state.dispatch_phase!=='DISPATCHING'||
     (state.acquisition!==undefined&&(!validId(state.acquisition?.attempt_id)||state.acquisition.logical_operation_id!==r?.command_id||
      !time(state.acquisition.attempt_number)||state.acquisition.attempt_number>5))||
     !sha(state.source_sha)||!validId(state.session_id)||!validId(state.dispatch_attempt_id)||
     !validId(r?.command_id)||!validId(r.device_id)||r.action!=='sovereignty.ai.invoke'||
     !time(r.prepared_at)||!time(r.deadline_at)||r.deadline_at<=r.prepared_at||r.deadline_at-r.prepared_at>120000||
     now<=r.deadline_at+guardMs||state.diagnosis!=null)return false;
 return true;
}

// An isolated inference intentionally remains RUNNING to accept late results.
// A verified isolation predating a different, unsubmitted plan is only
// evidence for archiving that plan. Never grant execution or free a slot.
export async function inspectPriorIsolation({env,policy,command,device,created,revision,now,terminalCommand=null,verifiedCommand=null}){
 try{
  if(!validId(command)||!time(created)||!time(revision)||revision<created||revision>now)return null;
  if(terminalCommand!==null&&(!validId(terminalCommand)||terminalCommand===command))return null;
  if(verifiedCommand!==null&&(!terminalCommand||!validId(verifiedCommand)||
     verifiedCommand===command||verifiedCommand===terminalCommand))return null;
  const db=env.DB;
  const rows=await db.prepare(`SELECT id,state_json,updated_at FROM mel_sovereignty_runtime_state
    WHERE id GLOB 'max2:inference-isolated:*' AND json_valid(state_json)
     AND json_extract(state_json,'$.original.receipt.command_id')=? LIMIT 2`).bind(command).all();
  if(rows.results?.length!==1)return null;
  const row=rows.results[0],item=JSON.parse(row.state_json),state=item.original;
  const r=state?.receipt;
  if(item.schema!=='mel.max2.isolated-inference/v1'||item.outcome!=='UNKNOWN'||item.replay_safe!==false||
     !time(item.isolated_at)||!time(row.updated_at)||row.updated_at>=created||item.isolated_at>=created||
     !validInference(state,item.isolated_at)||r.command_id!==command||r.device_id!==device||
     await db.prepare(verifiedCommand?otherPlanCommandConflictExceptPairSql:
      terminalCommand?otherPlanCommandConflictExceptTerminalSql:otherPlanCommandConflictSql)
      .bind(device,command,...(terminalCommand?[terminalCommand]:[]),...(verifiedCommand?[verifiedCommand]:[]),created,now,created,revision).first())return null;
  if(terminalCommand&&!await db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='FAILED'")
   .bind(terminalCommand,device).first())return null;
  if(verifiedCommand&&!await db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='SUCCEEDED'")
   .bind(verifiedCommand,device).first())return null;
  const prior=await readInference(db,state,policy);
  if(!prior?.key||prior.key!==row.id)return null;
  const proof=await readDrain(env,r,now);
  if(!proof||proof.id!==item.proof_command||proof.observation!==item.observed||
     proof.finished_at>item.isolated_at||proof.finished_at>row.updated_at)return null;
  return {row,r,prior,proof,session:state.session_id};
 }catch{return null;}
}

// Recheck the exact isolated command, drain proof and grant in the same write
// that retires the later terminal command; neither command is modified.
export function priorIsolationMutationFence({isolation,created,revision,now,terminalCommand,verifiedCommand=null,slotRaw}){
 const {row,r,prior,proof,session}=isolation;
 return {
  sql:` AND EXISTS(SELECT 1 FROM mel_sovereignty_runtime_state WHERE id=? AND state_json=? AND updated_at=?)
   AND EXISTS(SELECT 1 FROM mel_sovereignty_runtime_state WHERE id=? AND state_json=?)
   AND EXISTS(SELECT 1 FROM computer_commands c WHERE c.id=? AND c.device_id=? AND c.session_id=?
    AND c.status='RUNNING' AND c.created_at=? AND c.claimed_at=? AND c.plan_json=?
    AND c.finished_at IS NULL AND c.result_json IS NULL AND c.error_code IS NULL)
   AND NOT EXISTS(${verifiedCommand?otherPlanCommandConflictExceptPairSql:otherPlanCommandConflictExceptTerminalSql})
   AND NOT EXISTS(SELECT 1 FROM computer_commands c WHERE c.device_id=? AND c.id<>? AND c.id<>?
    AND c.created_at>?)
   AND EXISTS(SELECT 1 FROM computer_powershell_requests p JOIN computer_commands c ON p.command_id=c.id AND p.device_id=c.device_id
    WHERE p.owner_id=? AND p.request_key=? AND p.device_id=? AND c.id=? AND c.status='SUCCEEDED' AND c.error_code IS NULL
    AND c.plan_json=? AND c.result_json=? AND c.created_at=? AND c.claimed_at=? AND c.finished_at=?)
   AND EXISTS(SELECT 1 FROM permission_grants WHERE grant_id=? AND owner_id=? AND scope='companion:powershell'
    AND resource=? AND device_id=? AND status='ACTIVE' AND expires_at>${clock} AND revoked_at IS NULL)
   AND EXISTS(SELECT 1 FROM computer_devices d WHERE d.id=? AND ${consent})`,
  bindings:[row.id,row.state_json,row.updated_at,slot,slotRaw,
   r.command_id,r.device_id,session,r.prepared_at,prior.claimed_at,prior.plan_json,
   r.device_id,r.command_id,terminalCommand,...(verifiedCommand?[verifiedCommand]:[]),created,now,created,revision,
   r.device_id,r.command_id,terminalCommand,revision,
   proof.owner,proof.key,r.device_id,proof.id,proof.plan_json,proof.result,proof.created_at,proof.claimed_at,proof.finished_at,
   proof.grant,proof.owner,r.device_id,r.device_id,r.device_id],
 };
}

// Commit the exact old-plan retirement with a fresh check of the archive,
// both commands, the device, the current grant and every competing command.
// No command, proof, quarantine or shared receipt is modified here.
export async function archiveAfterPriorIsolation({env,job,patch,intent,leaseOwner,signal,guard}){
 const {row,r,prior,proof,session,slotRaw}=guard,db=env.DB;
 if(!validId(leaseOwner)||signal?.aborted||!['QUEUED','PLANNING'].includes(patch.status))return null;
 const control=await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first();
 if(JSON.stringify(JSON.parse(control.metadata_json).max2_one_click_intent)!==JSON.stringify(intent))return null;
 const created=job.result_json.work_dag.created_at;
 const now=Date.now(),updated=Math.max(now,job.updated_at+1);
 const result={...patch.result_json};
 if(patch.status==='QUEUED'){
  if((job.result_json.autonomy_queue_pass?.round??1)!==1)return null;
  result.autonomy_queue_pass={passive:true,round:2,deferred_at:updated,previous_status:'TEACHER_APPROVED'};
 }
 const liveProfile=await readMax2ArchiveProfile(db,r.device_id);
 if(!liveProfile||signal?.aborted)return null;
 const canonical=new D1DevJobRepository(db);
 const scoped=canonical.scopeAutonomyRuntimeWrites({owner:leaseOwner,controlVersion:intent.ownerControlVersion,signal});
 const written=await scoped.prepareRuntimeMutation(`UPDATE dev_jobs SET status=?,updated_at=?,result_json=?,plan_json=?,error=NULL
  WHERE id=? AND requested_by='mel-autonomy' AND status='TEACHER_APPROVED' AND updated_at=?
   AND result_json=? AND plan_json=? AND optional_context=? AND goal IS ?
   AND COALESCE(files_json,'[]')=? AND COALESCE(tests_json,'[]')=? AND COALESCE(patch_json,'null')=?
   AND id=(${SINGLE_FLIGHT_AUTONOMY_JOB_SQL})
   AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control' AND metadata_json=?)
   AND ? > ${clock}
   AND EXISTS(SELECT 1 FROM mel_sovereignty_runtime_state WHERE id=? AND state_json=? AND updated_at=?)
   AND EXISTS(SELECT 1 FROM mel_sovereignty_runtime_state WHERE id=? AND state_json=?)
   AND EXISTS(SELECT 1 FROM computer_commands c WHERE c.id=? AND c.device_id=? AND c.session_id=?
    AND c.status='RUNNING' AND c.created_at=? AND c.claimed_at=? AND c.plan_json=?
    AND c.finished_at IS NULL AND c.result_json IS NULL AND c.error_code IS NULL)
   AND NOT EXISTS(${otherPlanCommandConflictSql})
   AND EXISTS(SELECT 1 FROM computer_powershell_requests p JOIN computer_commands c ON p.command_id=c.id AND p.device_id=c.device_id
    WHERE p.owner_id=? AND p.request_key=? AND p.device_id=? AND c.id=? AND c.status='SUCCEEDED' AND c.error_code IS NULL
    AND c.plan_json=? AND c.result_json=? AND c.created_at=? AND c.claimed_at=? AND c.finished_at=?)
   AND EXISTS(SELECT 1 FROM permission_grants WHERE grant_id=? AND owner_id=? AND scope='companion:powershell'
    AND resource=? AND device_id=? AND status='ACTIVE' AND expires_at>${clock} AND revoked_at IS NULL)
   AND EXISTS(SELECT 1 FROM computer_devices d WHERE d.id=? AND ${consent}
    AND json_extract(metadata,'$.local_compute_enabled')=1 AND ${MAX2_ARCHIVE_PROFILE_SQL})`)
  .bind(patch.status,updated,JSON.stringify(result),JSON.stringify(patch.plan_json),job.id,job.updated_at,
    JSON.stringify(job.result_json),JSON.stringify(job.plan_json),JSON.stringify(job.optional_context),job.goal,
    JSON.stringify(job.files_json||[]),JSON.stringify(job.tests_json||[]),JSON.stringify(job.patch_json??null),
    control.metadata_json,intent.expiresAt,row.id,row.state_json,row.updated_at,slot,slotRaw,
    r.command_id,r.device_id,session,r.prepared_at,prior.claimed_at,prior.plan_json,
    r.device_id,r.command_id,created,now,created,job.updated_at,
    proof.owner,proof.key,r.device_id,proof.id,proof.plan_json,proof.result,proof.created_at,proof.claimed_at,proof.finished_at,
    proof.grant,proof.owner,r.device_id,r.device_id,r.device_id,...liveProfile).run();
 if(written?.success===false||written?.meta?.changes!==1)return null;
 const saved=await canonical.get(job.id);
 if(saved?.updated_at!==updated||JSON.stringify(saved.result_json)!==JSON.stringify(result)||
    JSON.stringify(saved.plan_json)!==JSON.stringify(patch.plan_json))return null;
 return saved;
}
