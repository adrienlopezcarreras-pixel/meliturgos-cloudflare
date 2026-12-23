// Only a proven empty inference or a reproducible structural rejection of
// the exact signed V7 output may restart a generation without a package.
// Archive it and request a different, smaller task under a new review.
// No command, model invocation or bridge mutation is permitted here.
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {completedMax2LocalCommand,isMax2LocalOutputComplete} from './max2-local-only-contract.js';
import {evaluateOptionalAiResultProof,isMax2Profile} from '../devices/companion-compute-admission.js';
import {verifyWorkDag} from '../work/work-dag.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from './autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {hasResumedMax2TeacherSlot,isMax2LocalTeacherApproval} from './max2-preteacher-admission.js';
import {verifyMax2LocalTeacherApprovalReceipt,inspectRejectedProofPair,inspectInterruptedPlan} from './max2-local-teacher-review.js';
import {createMax2LocalOperation} from './max2-local-step.js';
import {candidateLaunch,signedPackageReviewMatches} from './max2-candidate-qualification.js';
import {makeMax2OneClickIntent,readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {hasEmptyTeacherOutput,isEmptyTeacherCpuAbort,teacherCpuGuard} from './max2-teacher-cpu-receipt.js';
import {claimedInferenceDeadline,unclaimedInferenceExpiry} from './max2-plan-expiry.js';
import {MAX_MAX2_GENERATION_RECOVERIES} from './max2-retry-round.js';

import {max2OwnerCutoverFromRow} from './max2-owner-cutover.js';
import {MAX2_DEVICE_NOW_SQL,readMax2PinnedDevice,runningHeartbeatValid,MAX2_RUNNING_BEAT_SQL} from './max2-running-heartbeat.js';
import {hasFreshMax2CompanionReceiptVeto} from './max2-local-only-policy.js';
import {inspectPriorIsolation,priorIsolationMutationFence} from './max2-inference-drain.js';

const controlFailures=new Set(['SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED',
 'SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE']);
const errorCode='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE';
const cancelledBeforeClaim='COMPANION_SOVEREIGNTY_CANCELLED';
const terminalCodes=new Set([errorCode,teacherCpuGuard,'SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED',
 cancelledBeforeClaim,'COMPANION_SOVEREIGNTY_TIMEOUT','COMPANION_PERIODIC_RECEIPT_EXPIRED']);
const node='max2-implement-1';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const time=n=>Number.isSafeInteger(n)&&n>0;
// Only an inference before a patch exists. A deadline on the clock, an
// unknown outcome or an empty response alone never retires a command.
function emptyGeneration(x,r){
 if(r?.nodeId!==node||x?.status!=='FAILED'||!terminalCodes.has(x.error_code)||
    !time(x.finished_at)||x.finished_at>Date.now()||!time(r.deadlineAt))return false;
 // The executor can revoke a still-PENDING inference when the tick aborts.
 // This is a separate proof from expiry. Never accept a claimed command,
 // serialized output (even "null"), or a cancellation of a planning step.
 if(x.error_code===cancelledBeforeClaim)
  return x.claimed_at===null&&x.result_json===null&&time(x.created_at)&&
   x.created_at<=x.finished_at&&x.finished_at<r.deadlineAt&&r.deadlineAt<=x.created_at+120000;
 if(unclaimedInferenceExpiry(x,r)||claimedInferenceDeadline(x,r))return true;
 return x.finished_at<r.deadlineAt&&(isEmptyTeacherCpuAbort(x)||
   x.error_code===errorCode&&hasEmptyTeacherOutput(x)&&time(x.created_at)&&time(x.claimed_at)&&
   x.created_at<=x.claimed_at&&x.claimed_at<=x.finished_at);
}
function confirmedTerminalCoderFailure(x,r){
 return r?.nodeId===node&&x?.status==='FAILED'&&terminalCodes.has(x.error_code)&&
  time(x.created_at)&&time(x.finished_at)&&time(r.deadlineAt)&&
  x.created_at<=x.finished_at&&x.finished_at<=Date.now()&&x.finished_at<r.deadlineAt&&
  r.deadlineAt<=x.created_at+120000&&
  (x.claimed_at===null|| (time(x.claimed_at)&&x.created_at<=x.claimed_at&&x.claimed_at<=x.finished_at));
}
const readCommand='SELECT status,session_id,plan_json,result_json,error_code,created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=?';
const commandFence=' AND EXISTS(SELECT 1 FROM computer_commands WHERE id=? AND device_id=? AND status=? AND session_id=? AND plan_json=? AND result_json IS ? AND error_code IS ? AND created_at=? AND claimed_at IS ? AND finished_at=?)';

// A successful local command is not necessarily a usable edit. Replay only
// the pure parser on its immutable text. Do not fetch a mutable path, run
// generated code, accept a stored error label or salvage partial replies.
async function rejectedProof(job,row,record){
 try{
  const c=job.optional_context,j=job.result_json,spec=j.teacher_bridge.request.spec;
  const target=c.verification_target_id,format=spec.local_proof_code;
  if(c.proof_recipe_only!==true||c.work_mode!=='IMPLEMENT'||c.required_proof!=='DIFF_TESTS_EXACT_SHA_CI'||
     !target||c.roadmap_id!=='ROADMAP-PROOF-'+target||spec.roadmap_id!==c.roadmap_id||
     spec.local_planning_prompt_version!==7||spec.local_proof_result!=='ok-v1'||
     !completedMax2LocalCommand(row,record.deadlineAt))return null;
  const {compactCodeFormat,compactProofMessages,expandProofFixture}=await import('../learning/max2-compact-proof.js');
  const {validateProofSource}=await import('../learning/max2-proof-edits.js');
  if(!compactCodeFormat(format))return null;
  const plan=JSON.parse(row.plan_json),result=JSON.parse(row.result_json),v=plan.steps[0].payload,out=result.outputs[0];
  const request={proofTarget:target};
  if(result.outputs.length!==1||typeof out.text!=='string'||!out.text.trim()||v.schema_mode!==undefined||
     out.model_digest!==v.model_digest||out.network_scope!=='localhost-only'||
     !isMax2LocalOutputComplete(out,v.max_tokens)||evaluateOptionalAiResultProof({plan,result}).ok!==true||
     !same(v.messages,compactProofMessages(request,job.goal,j.implementation_proposal.selected.text,format)))return null;
  try{
   validateProofSource(expandProofFixture(out.text,request,format));
  }catch(e){
   if(['MAX2_PROOF_EDITS_INVALID','MAX2_PROOF_TEMPLATE_COPIED'].includes(e?.code))
    return {reason:e.code,digest:await planSha256(row.result_json)};
  }
 }catch{ /* Ambiguous, unsupported or corrupted evidence stays untouched. */ }
 return null;
}

async function verifyInference(db,job,policy,end,park=false){
 const j=job.result_json,p=j.implementation_proposal,i=j.max2_implementation_intent;
 const dag=j.work_dag,a=dag?.max2_authority,proof=p?.max2_receipt_proof,records=j.max2_local_journal;
 const request=j.teacher_bridge.request;
 const singlePlan=request.spec?.local_planning_prompt_version===8;
 const planningCount=singlePlan?1:2;
 if(!isMax2LocalTeacherApproval(job)||request.provenance?.source!=='MEL_RUNTIME_CRON'||
    ![6,7,8].includes(request.spec?.local_planning_prompt_version)||j.teacher_bridge.evidence?.runtime_generated!==true||
    a?.executionPolicy!=='LOCAL_ONLY'||a.jobId!==job.id||a.teacherRequestId!==request.request_id||
    a.workerSha!==a.candidateSha||a.candidateSha!==request.target_sha||!time(a.ownerControlVersion)||
    dag.job_id!==job.id||dag.candidate_sha!==a.candidateSha||dag.status!=='COMPLETED'||dag.nodes.length!==planningCount||
    proof?.executionPolicy!=='LOCAL_ONLY'||proof.dagDigest!==dag.integrity_sha256||proof.dagId!==dag.id||
    proof.receipts.length!==planningCount||p.status!=='READY'||p.candidate_sha!==a.candidateSha||
    p.teacher_request_id!==request.request_id||p.candidate_write_performed!==false||p.production_touched!==false||
    i?.schema!=='mel.max2.implementation-intent/v1'||i.executionPolicy!=='LOCAL_ONLY'||i.nodeId!==node||
    i.planDigest!==await planSha256(JSON.stringify(p))||records?.length!==planningCount+1||
    new Set(records.map(r=>r.commandId)).size!==planningCount+1||!await verifyWorkDag(dag))return null;
 const bindings=[];
 let rejection=null,interruption=null;
 for(const [index,r] of records.entries()){
  const coder=index===planningCount;
  const spec=coder?policy.implementationSpec:(singlePlan?policy.implementationSpec:policy.modelSpecs[index]);
  const n=coder?null:dag.nodes[index],q=coder?i:proof.receipts[index];
  if(r.nodeId!==(coder?node:'max2-plan-'+(index+1))||r.schema!=='mel.max2.local-receipt/v1'||
     !r.commandId||!r.sessionId||!r.leaseOwner||r.deviceId!==spec.deviceId||!time(r.deadlineAt)||
     q.receiptId!==r.operationId||q.model!==spec.model||q.modelDigest!==spec.modelDigest||
     (coder?(q.deviceId!==spec.deviceId||q.outputLimit!==spec.outputLimit):
       (n.id!==r.nodeId||n.status!=='COMPLETED'||n.result?.resultDigest!==q.resultDigest||q.nodeId!==r.nodeId||q.commandId!==r.commandId)))return null;
  const x=await db.prepare(readCommand).bind(r.commandId,r.deviceId).first();
  if(!x||x.session_id!==r.sessionId||!time(x.created_at)||!time(x.finished_at)||
     r.deadlineAt>x.created_at+120000||x.finished_at>Date.now()||
     await planSha256(x.plan_json)!==r.planDigest)return null;
  if(coder&&!same(x,end))return null;
  if(coder&&(emptyGeneration(x,r)||confirmedTerminalCoderFailure(x,r)||park&&emptyControlFailure(x,r)))interruption=x.error_code;
  else if(!time(x.claimed_at)||x.created_at>x.claimed_at||x.claimed_at>x.finished_at||
     x.finished_at>=r.deadlineAt)return null;
  if(coder){
   if(x.status==='SUCCEEDED'){
    rejection=await rejectedProof(job,x,r);
    if(!rejection)return null;
   }else if(!interruption)return null;
  }else if(x.status!=='SUCCEEDED'||x.error_code!=null||typeof x.result_json!=='string'||
    await planSha256(x.result_json)!==q.resultDigest)return null;
  const plan=JSON.parse(x.plan_json),s=plan.steps?.[0],v=s?.payload;
  if(plan.schema!=='mel.sovereignty.local-command/v1'||plan.owner_authorized!==true||plan.internal_executor!==true||
     plan.steps?.length!==1||s.action!=='sovereignty.ai.invoke'||v?.local_only!==true||
     !isMax2Profile(v.required_compute_profile)||v.model!==spec.model||v.model_digest!==spec.modelDigest||
     v.owner_inference_deadline_ms!==r.deadlineAt||v.max_tokens!==spec.outputLimit||v.temperature!==0)return null;
  const op=await createMax2LocalOperation({...a,jobRevision:job.updated_at,nodeId:r.nodeId,phase:coder?'IMPLEMENT':'PLAN',
   deviceId:r.deviceId,model:v.model,modelDigest:v.model_digest,policy:'LOCAL_ONLY',
   inputs:{messages:v.messages,max_tokens:v.max_tokens,...(v.schema_mode!==undefined?{schema_mode:v.schema_mode}:{})}});
  if(op.operationId!==r.operationId||op.requestDigest!==(coder?i.requestDigest:n.payload.requestDigest))return null;
  bindings.push(r.commandId,r.deviceId,x.status,x.session_id,x.plan_json,x.result_json,x.error_code,x.created_at,x.claimed_at,x.finished_at);
 }
 return {a,bindings,rejection,interruption};
}

// A retry counter is not evidence that an earlier generation failed. Bind
// the previous immutable archive to this mission and compare it again in
// the transaction that yields the slot. Never fetch or replay model output.
const planReason='MAX2_LOCAL_PROOF_PAIR_REJECTED';
const recoveryField=planning=>planning?'max2_plan_recovery':'max2_code_recovery';
const archivePrefix=planning=>planning?'max2-rejected-plan:':'max2-incomplete-code:';
async function priorFailure(db,job,planning){
 const field=recoveryField(planning),hint=job.result_json[field],prefix=archivePrefix(planning);
 if(!hint.archive?.startsWith(prefix)||!/^[a-f0-9]{64}$/.test(hint.archive.slice(prefix.length)))return null;
 const row=await db.prepare('SELECT last_seen,status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(hint.archive).first();
 if(!row||!['INCOMPLETE','REJECTED'].includes(row.status))return null;
 const previous=JSON.parse(row.metadata_json),prior=previous.job,old=prior?.result_json;
 const receipt=old?.max2_local_journal?.at(-1);
 if(!time(row.last_seen)||previous.replaySafe!==false||previous.reason!==hint.reason||
    (row.status==='INCOMPLETE'?planning||!terminalCodes.has(hint.reason):
      !(planning?[planReason]:['MAX2_PROOF_EDITS_INVALID','MAX2_PROOF_TEMPLATE_COPIED']).includes(hint.reason)||!/^[a-f0-9]{64}$/.test(previous.resultDigest))||
    prior?.id!==job.id||prior.requested_by!==job.requested_by||prior.status!=='TEACHER_APPROVED'||
    prior.optional_context?.roadmap_id!==job.optional_context.roadmap_id||
    (old?.[field]?.attempt??0)!==hint.attempt-1||
    !hint.previous_request||old.teacher_bridge?.request?.request_id!==hint.previous_request||
    hint.previous_request===job.result_json.teacher_bridge.request.request_id||
    receipt?.nodeId!==(planning?'max2-plan-2':node)||receipt.commandId===job.result_json.max2_local_journal.at(-1).commandId||
    hint.archive!==prefix+await planSha256(JSON.stringify([job.id,receipt.commandId,receipt.planDigest])))return null;
 return [hint.archive,row.last_seen,row.status,row.metadata_json];
}

// The PC cannot distinguish a timeout of /control-state from a refusal.
// A confirmed empty failure may only yield the slot. Never restore its
// operation, infer physical quiescence, or use it to authorize any work.
function emptyControlFailure(x,r){
 return x?.status==='FAILED'&&controlFailures.has(x.error_code)&&hasEmptyTeacherOutput(x)&&
  time(x.created_at)&&time(x.claimed_at)&&time(x.finished_at)&&time(r.deadlineAt)&&
  x.created_at<=x.claimed_at&&x.claimed_at<=x.finished_at&&x.finished_at<=Date.now()&&
  x.finished_at<r.deadlineAt&&r.deadlineAt<=x.created_at+120000;
}
async function liveAfterInterruption(env,job,row,last,end,policy,intent=null){
 const db=env.DB;
 const auth=intent?null:await max2OwnerCutoverFromRow(row,job,{required:true});
 if(!intent&&(!auth.allowed||auth.grant.localPublication!==true))return null;
 const device=await readMax2PinnedDevice(db,last.deviceId);
 if(device?.platform!=='windows'||device.halted!==0)return null;
 const meta=JSON.parse(device.metadata),profile=JSON.parse(end.plan_json).steps[0].payload.required_compute_profile;
 if(meta.engine_heartbeat_at<=end.finished_at||meta.remote_access_enabled!==true||
    !runningHeartbeatValid(meta,device.observed_at,Date.now(),profile)||hasFreshMax2CompanionReceiptVeto(meta)||
    meta.local_compute_telemetry?.active_jobs!==0)return null;
 const active=await db.prepare("SELECT id,status FROM computer_commands WHERE device_id=? AND status IN ('PENDING','CLAIMED','RUNNING') LIMIT 2")
  .bind(last.deviceId).all();
 if(active.success===false||!Array.isArray(active.results)||active.results.length>1)return null;
 let prior=null;
 if(active.results.length){
  const second=last.nodeId==='max2-plan-2'&&job.result_json.max2_local_journal.length===2;
  const first=last.nodeId==='max2-plan-1'&&job.result_json.max2_local_journal.length===1;
  if(active.results[0].status!=='RUNNING'||(!first&&!second))return null;
  const raw=await db.prepare("SELECT state_json FROM mel_sovereignty_runtime_state WHERE id='companion-ai-prevalidation:remote-receipt'").first();
  const slot=JSON.parse(raw?.state_json||'null');
  if(slot?.schema!=='mel.ai.remote-receipt/v1'||slot.status!=='SETTLED'||slot.dispatch_phase!=='DISPATCHING'||
     slot.session_id!==last.sessionId||slot.plan_sha256!==last.planDigest||
     slot.receipt?.command_id!==last.commandId||slot.receipt?.device_id!==last.deviceId||
     slot.receipt?.action!=='sovereignty.ai.invoke'||slot.receipt?.deadline_at!==last.deadlineAt||
     slot.diagnosis?.command_id!==last.commandId||slot.diagnosis?.device_id!==last.deviceId||
     slot.diagnosis?.outcome!=='FAILED')return null;
  const now=Date.now(),created=job.result_json.work_dag.created_at;
  const verifiedCommand=second?job.result_json.max2_local_journal[0].commandId:null;
  const isolation=await inspectPriorIsolation({env,policy,command:active.results[0].id,device:last.deviceId,
   created,revision:job.updated_at,now,terminalCommand:last.commandId,verifiedCommand});
  if(!isolation)return null;
  prior={...priorIsolationMutationFence({isolation,created,revision:job.updated_at,now,
   terminalCommand:last.commandId,verifiedCommand,slotRaw:raw.state_json}),commandId:active.results[0].id};
 }
 return {bindings:[last.deviceId,device.metadata,meta.engine_heartbeat_at,intent?.expiresAt??auth.grant.expiresAt,last.deviceId,
   ...(prior?[prior.commandId]:[])],prior};
}
const liveGuard=prior=>" AND EXISTS(SELECT 1 FROM computer_devices WHERE id=? AND platform='windows' AND halted=0 AND metadata=?)"+
 MAX2_RUNNING_BEAT_SQL+' AND ?>'+MAX2_DEVICE_NOW_SQL+
 " AND NOT EXISTS(SELECT 1 FROM computer_commands WHERE device_id=? AND status IN ('PENDING','CLAIMED','RUNNING')"+
 (prior?' AND id<>?':'')+")"+(prior?.sql||'');

export const parkInterruptedPlan=options=>recoverBeforePackage(options,true,true);
export const parkInterruptedCode=options=>recoverBeforePackage(options,false);
export const recoverIncompleteCode=options=>recoverBeforePackage(options,false);
export const recoverRejectedPlan=options=>recoverBeforePackage(options,true);

async function recoverBeforePackage({env,job,runtimeLeaseOwner:owner,signal,ownerAction},planning,interruptedPlan=false){
 const db=env.DB,j=job?.result_json;
 if(ownerAction!==undefined&&(!['cancel','skip'].includes(ownerAction)||planning&&!interruptedPlan))return null;
 if(signal?.aborted||!owner||job?.status!=='TEACHER_APPROVED'||job.requested_by!=='mel-autonomy'||
    !job.optional_context?.roadmap_id||job.optional_context.work_mode==='VERIFY_RUNTIME'||
    !j?.max2_local_journal?.length||
    (!interruptedPlan&&j.max2_local_journal.at(-1).nodeId!==(planning?'max2-plan-2':node))||j.bridge_preparation||j.bridge_preparation_attempt||
    j.dev_bridge||j.bridge_package||j.max2_delivery_result||j.candidate_ci_failure||j.max2_repair_revision||
    j.repair_cycle||j.max2_council_journal||j.mentor_proposal_checkpoint||j.council_review||j.autonomy_completion||j.teacher_handoff||
    j.last_teacher_handoff||job.patch_json||!same(job.files_json,[])||!same(job.tests_json,[]))return null;
 const last=j.max2_local_journal.at(-1),count=j[recoveryField(planning)]?.attempt??0;
 if(!Number.isSafeInteger(count)||count<0||count>MAX_MAX2_GENERATION_RECOVERIES)return null;
 const pass=j.autonomy_queue_pass;
 let end;
 if(!planning||interruptedPlan)end=await db.prepare(readCommand).bind(last.commandId,last.deviceId).first();
 const park=emptyControlFailure(end,last);
 if(interruptedPlan&&!park)return null;
 if(ownerAction!==undefined&&!park)return null;
 const exhausted=!park&&count===MAX_MAX2_GENERATION_RECOVERIES;
 const defer=park||count>0;
 if(defer&&pass&&pass.round!==1&&!hasResumedMax2TeacherSlot(job))return null;
 if(!planning&&!park){
  if(end?.status==='SUCCEEDED'){
   if(!job.optional_context.proof_recipe_only||!j.teacher_bridge?.request?.spec?.local_proof_code)return null;
  }else if(!emptyGeneration(end,last))return null;
 }
 const row=await db.prepare("SELECT last_seen,status,metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first();
 const c=JSON.parse(row.metadata_json),scope=candidateLaunch(env,c),policy=readMax2OneClickPolicy(env);
 if(!scope?.deliveryRun||!policy||!c.max_remembered||c.owner_stopped||c.repair_invalid)return null;
 const verified=interruptedPlan?await inspectInterruptedPlan({env,job,policy}):
  planning?await inspectRejectedProofPair({env,job,policy}):await verifyInference(db,job,policy,end,park);
 if(!verified)return null;
 const {a,rejection}=verified;
 const bindings=planning?verified.commands.flatMap(x=>[x.commandId,x.deviceId,x.status,x.session_id,x.plan_json,
  x.result_json,x.error_code,x.created_at,x.claimed_at,x.finished_at]):verified.bindings;
 if(interruptedPlan){
  const final=verified.commands.at(-1);
  if(!Object.keys(end).every(k=>final[k]===end[k]))return null;
 }
 const reason=park?end.error_code:planning?planReason:rejection?.reason??verified.interruption;
 if(!reason)return null;
 const needsPrior=!park&&(defer||planning&&count>0);
 const prior=needsPrior?await priorFailure(db,job,planning):null;
 if(needsPrior&&!prior)return null;
 const rotatedInterruption=interruptedPlan&&!c.max2_cutover&&!c.max2_one_click_review&&
  a.ownerControlVersion<scope.ownerControlVersion&&
  max2OneClickIntentMatches(c.max2_one_click_intent,c,policy);
 if(!rotatedInterruption&&(a.ownerControlVersion<scope.decisionAt||a.ownerControlVersion>scope.ownerControlVersion))return null;
 if(c.max2_cutover){
  if(c.max2_cutover.ownerControlVersion!==a.ownerControlVersion||
     !await signedPackageReviewMatches(env,c,c.max2_cutover,job))return null;
 }else if(c.max2_one_click_review||a.ownerControlVersion>=scope.ownerControlVersion||
  !max2OneClickIntentMatches(c.max2_one_click_intent,c,policy))return null;
 const live=park?await liveAfterInterruption(env,job,row,last,end,policy,
  rotatedInterruption?c.max2_one_click_intent:null):null;
 if(park&&!live)return null;
 const snapshot={};
 if(!await verifyMax2LocalTeacherApprovalReceipt({env,job,policy,intent:a,snapshot}))return null;
 const t=snapshot.teacher;
 if(!t||j.max2_local_journal.some(r=>r.commandId===t.commandId))return null;
 bindings.push(t.commandId,t.deviceId,t.status,t.session_id,t.plan_json,t.result_json,t.error_code,t.created_at,t.claimed_at,t.finished_at);
 const key=(park?'max2-control-interruption:':archivePrefix(planning))+await planSha256(JSON.stringify([job.id,last.commandId,last.planDigest]));
 const now=Math.max(Date.now(),job.updated_at+1,c.updated_at+1);
 const next={...c,updated_at:now};
 delete next.max2_cutover;
 delete next.max2_one_click_review;
 next.max2_one_click_intent=rotatedInterruption?c.max2_one_click_intent:makeMax2OneClickIntent(policy,next,now);
 if(!next.max2_one_click_intent||signal?.aborted)return null;
 // A rotated mandate resumes this mission directly after preserving evidence.
 // Other interrupted or repeated failures still yield their queue slot.
 const status=ownerAction==='cancel'?'CANCELLED':ownerAction==='skip'?'QUEUED':defer&&!rotatedInterruption?'QUEUED':'PLANNING';
 const nextRound=pass?pass.round+1:2;
 if(!Number.isSafeInteger(nextRound)||nextRound>2*MAX_MAX2_GENERATION_RECOVERIES+1)return null;
 const queue=ownerAction==='cancel'?pass:ownerAction==='skip'||park&&!rotatedInterruption?
  {passive:true,round:2,deferred_at:now,previous_status:job.status}:defer&&!rotatedInterruption?
  {schema:'mel.max2.retry-round/v1',passive:true,round:nextRound,deferred_at:now,previous_status:job.status,
   recovery:planning?'plan':'code',attempt:exhausted?count:count+1,archive:key}:pass;
 // Keep independent failure histories. A planning error must not reset
 // the coding strategy, and a code retry must keep its corrected format.
 const result=JSON.stringify(park?{
  autonomy_queue_pass:queue,max2_validation:j.max2_validation,max2_plan_recovery:j.max2_plan_recovery,
  max2_code_recovery:j.max2_code_recovery,max2_control_interruption:{
   archive:key,archived_at:now,previous_request:a.teacherRequestId,step:last.nodeId,replaySafe:false},
  ...(ownerAction==='cancel'?{autonomy_owner_cancel:{schema:'mel.autonomy-owner-cancel/v1',
   cancelled_at:now,previous_status:job.status,owner_control_version:c.owner_control_version}}:
   ownerAction==='skip'?{autonomy_owner_skip:{schema:'mel.autonomy-owner-skip/v1',skipped_at:now,previous_status:job.status}}:{})
 }:{autonomy_queue_pass:queue,max2_validation:j.max2_validation,
  [recoveryField(!planning)]:j[recoveryField(!planning)],
  [recoveryField(planning)]:{archive:key,attempt:exhausted?count:count+1,reason,previous_request:a.teacherRequestId,
   ...(exhausted?{exhausted:true}:{}),
   ...(planning?{issues:verified.issues,archived_at:now}:rejection||j.max2_code_recovery?.rejected_proof?{rejected_proof:true}:{})}});
 const archive=JSON.stringify({event:crypto.randomUUID(),job,reason,resultDigest:planning?verified.digest:rejection?.digest,deliveryRun:scope.deliveryRun,replaySafe:false});
 const guard=" AND status='TEACHER_APPROVED' AND requested_by='mel-autonomy' AND id=("+SINGLE_FLIGHT_AUTONOMY_JOB_SQL+")"+
   " AND updated_at=? AND goal=? AND json(result_json)=json(?) AND json(files_json)=json('[]') AND json(tests_json)=json('[]')"+
   " AND json(optional_context) IS json(?) AND json(plan_json) IS json(?) AND COALESCE(patch_json,'null')='null'"+
   " AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control' AND status=? AND last_seen=? AND metadata_json=?)"+
   " AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen>?)"+
   " AND NOT EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND COALESCE(upper(status),'') NOT IN ('CLEAR','RUNNING'))"+commandFence.repeat(bindings.length/10);
 const state=park?'INTERRUPTED':planning||rejection?'REJECTED':'INCOMPLETE';
 const priorGuard=prior?' AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND last_seen=? AND status=? AND metadata_json=?)':'';
 const archiveRow=db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM dev_jobs WHERE id=?"+guard+priorGuard+(park?liveGuard(live.prior):'')+")")
  .bind(key,now,state,archive,job.id,job.updated_at,job.goal,JSON.stringify(j),JSON.stringify(job.optional_context),
   job.plan_json==null?null:JSON.stringify(job.plan_json),row.status,row.last_seen,row.metadata_json,
   AUTONOMY_RUNTIME_LEASE_KEY,'LEASED:'+owner,now,MAINTENANCE_FENCE_ID,...bindings,...(prior||[]),
   ...(live?.bindings||[]),...(live?.prior?.bindings||[]));
 const reopen=db.prepare("UPDATE dev_jobs SET status=?,result_json=?,updated_at=?,error=NULL,plan_json=? WHERE id=? AND updated_at=?"+
  " AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND last_seen=? AND status=? AND metadata_json=?)")
  .bind(status,result,now,JSON.stringify({max2_execution_policy:'LOCAL_ONLY'}),job.id,job.updated_at,key,now,state,archive);
 const release=db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control' AND metadata_json=?"+
  " AND EXISTS(SELECT 1 FROM dev_jobs WHERE id=? AND updated_at=? AND status=? AND result_json=?)")
  .bind(now,JSON.stringify(next),row.metadata_json,job.id,now,status,result);
 if(signal?.aborted)return null;
 const written=await db.batch([archiveRow,reopen,release]);
 if(written.length!==3||!written.every(x=>x.meta?.changes===1))return null;
 if(ownerAction)return {handled:true,kind:'LOCAL_TEACHER_OWNER_ACTION',code:'MAX2_LOCAL_CONTROL_INTERRUPTED',
  action:ownerAction,archivedAt:now,advanced:true,releaseAuthorized:false,cloudFallbackAllowed:false};
 if(park)return {handled:true,kind:rotatedInterruption?'LOCAL_TEACHER_STALE_ARCHIVED':'LOCAL_TEACHER_PARKED',
  code:rotatedInterruption?'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED':'MAX2_LOCAL_CONTROL_INTERRUPTED',
  advanced:rotatedInterruption,releaseAuthorized:false,cloudFallbackAllowed:false};
 if(planning)return {handled:true,kind:defer?'LOCAL_TEACHER_PARKED':'LOCAL_PLAN_REJECTION_ARCHIVED',
  code:defer?(exhausted?'MAX2_LOCAL_PLAN_RETRY_LIMIT':'MAX2_LOCAL_PLAN_DEFERRED'):'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED',
  advanced:!defer,releaseAuthorized:false,cloudFallbackAllowed:false};
 if(defer)return {handled:true,kind:'LOCAL_CODE_DEFERRED',code:exhausted?'MAX2_LOCAL_CODE_RETRY_LIMIT':'MAX2_LOCAL_CODE_DEFERRED',
  advanced:false,releaseAuthorized:false,cloudFallbackAllowed:false};
 return {handled:true,kind:rejection?'LOCAL_CODE_REJECTION_ARCHIVED':'LOCAL_CODE_FAILURE_ARCHIVED',code:'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED',
  advanced:true,releaseAuthorized:false,cloudFallbackAllowed:false};
}
