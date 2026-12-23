// Dormant local MAX2 candidate step. Reuses paired Companion, its existing
// atomic receipt slot and the canonical job. No AI cloud binding, new queue,
// scheduler or automatic fallback. Physical zero-cost proof remains separate.
import { createPeriodicCompanionReceiptStore } from '../portability/periodic-companion-receipt-store.js';
import { planSha256 } from '../portability/atomic-dispatch.mjs';
import { normalizeOllamaPerformanceEvidence } from '../portability/companion-local-ai-adapter.js';
import { evaluateOptionalAiResultProof,isMax2Profile,getOwnerCompanionComputeReadiness,supportsMax2ObservedCpuGuard } from '../devices/companion-compute-admission.js';
import { createMax2CanonicalFence } from './max2-canonical-fence.js';
import { MAX2_LOCAL_INFERENCE_TIMEOUT_MS } from './max2-local-only-policy.js';
import { completedMax2LocalCommand,MAX2_LOCAL_MESSAGE_LIMIT,validateMax2LocalOperation,evaluateMax2LocalAdmission,isMax2LocalOutputComplete } from './max2-local-only-contract.js';
import {unclaimedPlanExpiry,claimedPlanDeadline} from './max2-plan-expiry.js';
import {PLAN_DEADLINE_WAIT,PLAN_EXPIRY_WAIT,PLAN_CPU_WAIT,inspectCpuPlanAbort,cpuPlanReady} from './max2-plan-cpu.js';
import {isEmptyTeacherCpuAbort} from './max2-teacher-cpu-receipt.js';
import {evaluateMax2ExactContextBudget} from './max2-context-budget.js';
const wait=code=>({kind:'WAIT',code,replayAllowed:false,cloudFallbackAllowed:false,activationAuthorized:false});
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
import {councilIndex} from './max2-validation-council.js';
const modelDigestValid=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);

// Called only after the canonical command, device and result proof checks.
export function normalizeMax2ContextEvidence(raw, op, row, commandId, profile){
 if(!modelDigestValid(op?.modelDigest)||!id(op.deviceId)||!id(commandId))return null;
 const requested={light:1024,balanced:2048,performance:4096}[profile];
 if(!requested)return null;
 const base={deviceId:op.deviceId,commandId,model:op.model,modelDigest:op.modelDigest,
  requestedContextTokens:requested,observedContextTokens:null,observedAt:null,status:'UNKNOWN'};
 if(!raw||raw.status!=='OBSERVED'||raw.source!=='ollama-localhost/api/ps'||
    raw.model!==op.model||raw.model_digest!==op.modelDigest||raw.requested_context_tokens!==requested||
    !Number.isSafeInteger(raw.observed_context_tokens)||raw.observed_context_tokens<=0||
    typeof raw.observed_at!=='string'||raw.observed_at.length>40)return base;
 const at=Date.parse(raw.observed_at);
 if(!Number.isSafeInteger(at)||!Number.isSafeInteger(row?.claimed_at)||
    !Number.isSafeInteger(row?.finished_at)||at<row.claimed_at||at>row.finished_at)return base;
 return {...base,observedContextTokens:raw.observed_context_tokens,observedAt:at,
  source:raw.source,status:'OBSERVED'};
}

// Keep snapshots separate: post-inference residency is not admission proof.
export function normalizeMax2ContextSnapshots(output,op,row,commandId,profile){
 const before=normalizeMax2ContextEvidence(output?.pre_inference_context_evidence,op,row,commandId,profile);
 const after=normalizeMax2ContextEvidence(output?.context_evidence,op,row,commandId,profile);
 if(!before||!after)return null;
 const inconsistent=before.status==='OBSERVED'&&after.status==='OBSERVED'&&before.observedAt>after.observedAt;
 const unknown=()=>normalizeMax2ContextEvidence(null,op,row,commandId,profile);
 return {
  before:{...(inconsistent?unknown():before),phase:'BEFORE_INFERENCE'},
  after:{...(inconsistent?unknown():after),phase:'AFTER_INFERENCE'},
  chronologicalOrder:inconsistent?'INVALID':before.status==='OBSERVED'&&after.status==='OBSERVED'?'CONSISTENT':'UNKNOWN'
 };
}

export async function createMax2LocalOperation(args={}){
 const {jobId,nodeId,candidateSha,ownerControlVersion,phase,policy,jobRevision,workerSha,teacherRequestId,deviceId,model,modelDigest}=args;
 // Clone only the operation payload, never runtime bindings or callbacks.
 const inputs=structuredClone(args.inputs);
 const base={jobId,nodeId,candidateSha,ownerControlVersion,phase,policy};
 if(validateMax2LocalOperation(base).kind==='WAIT'||!sha(workerSha)||!id(teacherRequestId)||!id(deviceId)||
    typeof model!=='string'||!/^[A-Za-z0-9_.:/-]{1,120}$/.test(model)||/cloud/i.test(model)||
    (modelDigest!==undefined&&!modelDigestValid(modelDigest))||
    !Number.isSafeInteger(jobRevision)||jobRevision<=0||
    !inputs||!Array.isArray(inputs.messages)||!inputs.messages.length||inputs.messages.length>8||
    !inputs.messages.every(m=>m&&['system','assistant','user'].includes(m.role)&&typeof m.content==='string'&&m.content.trim()&&Object.keys(m).every(k=>['role','content'].includes(k)))||
    inputs.messages.reduce((n,m)=>n+new TextEncoder().encode(m.content).length,0)>MAX2_LOCAL_MESSAGE_LIMIT||
    !Number.isSafeInteger(inputs.max_tokens)||inputs.max_tokens<1||inputs.max_tokens>512||
    (inputs.schema_mode!==undefined&&(phase!=='PLAN'||inputs.schema_mode!=='implement-v1'))||Object.keys(inputs).some(k=>!['messages','max_tokens','schema_mode'].includes(k)))throw Error('MAX2_LOCAL_OPERATION_INVALID');
 const requestDigest=await planSha256(JSON.stringify({model,...(modelDigest!==undefined?{modelDigest}:{}),messages:inputs.messages.map(m=>({role:m.role,content:m.content})),max_tokens:inputs.max_tokens,...(inputs.schema_mode!==undefined?{schema_mode:inputs.schema_mode}:{})}));
 const identity={...base,workerSha,teacherRequestId,deviceId,model,...(modelDigest!==undefined?{modelDigest}:{}),requestDigest};
 return Object.freeze({...identity,jobRevision,operationId:'local-'+await planSha256(JSON.stringify(identity))});
}

export async function runMax2LocalCandidateStep({env,repository,operation,inputs,leaseOwner,
 verifyOwnerCutover,verifyRuntimeFence,signal,now=Date.now,observeOnly=false,contextPreflight=null}={}){
 if(!env?.DB?.prepare||typeof repository?.get!=='function'||typeof repository?.update!=='function'||
    typeof verifyOwnerCutover!=='function'||typeof verifyRuntimeFence!=='function')return wait('MAX2_LOCAL_AUTHORITY_REQUIRED');
 try{
  const payload=structuredClone(inputs);
  const operationSnapshot=structuredClone(operation);
  const op=await createMax2LocalOperation({...operationSnapshot,inputs:payload});
  if(op.operationId!==operationSnapshot?.operationId)return wait('MAX2_LOCAL_OPERATION_MISMATCH');
  const field=councilIndex(op.nodeId)>=0?'max2_council_journal':'max2_local_journal';
  const db=env.DB;
  const fence=createMax2CanonicalFence({db,repository,leaseOwner,operation:op,verifyOwnerCutover,verifyRuntimeFence,signal,now});
  let localBlock='MAX2_LOCAL_COMPUTE_WAIT';
  let requiredProfile, cpuAbort;
  async function localReady(){
   if(!await fence())return false;
   const d=await db.prepare('SELECT id,platform,halted,last_seen_at,metadata FROM computer_devices WHERE id=? LIMIT 1').bind(op.deviceId).first();
   if(!d||d.platform!=='windows')return false;
   const m=JSON.parse(d.metadata);
   if(m.local_only_ollama_contract!=='v1'||m.remote_access_enabled!==true||!supportsMax2ObservedCpuGuard(m))return false;
   if(op.modelDigest!==undefined&&m.local_only_model_digest_contract!=='v1')return false;
   if(payload.schema_mode!==undefined&&m.max2_structured_plan_contract!=='v1'){
    localBlock='MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE';
    return false;
   }
   const readiness=getOwnerCompanionComputeReadiness({...d,metadata:m},{now:now(),max2:op.modelDigest!==undefined});
   if(!readiness.allowed||readiness.profile!==readiness.effective_profile)return false;
   requiredProfile??=readiness.profile;
   if(readiness.profile!==requiredProfile)return false;
   return evaluateMax2LocalAdmission(op,{ownerPaused:false,safetyStop:false,ownerControlVersion:op.ownerControlVersion,
    jobId:op.jobId,candidateSha:op.candidateSha,canonicalHolder:true,leaseValid:true,maintenanceClear:true,
    localComputeEnabled:m.local_compute_enabled,profile:m.local_compute_profile,backend:'ollama-localhost',
    authenticated:true,activeJobs:m.local_compute_telemetry?.active_jobs,cpuPercent:m.local_compute_telemetry?.cpu_percent,
    observedAt:m.local_compute_telemetry?.observed_at,gpuAuthorized:readiness.gpu_consent,
    engineVersion:m.engine_version,observedCpuGuard:m.max2_observed_cpu_guard_contract},now()).kind==='LOCAL_ADMISSION_VALIDATED';
  }
  async function current(){
   const job=await repository.get(op.jobId), records=job?.result_json?.[field]??[];
   if(!job||!Array.isArray(records)||records.length>32)throw Error('MAX2_LOCAL_JOURNAL_INVALID');
   const found=records.filter(r=>r?.nodeId===op.nodeId);
   if(found.length>1)throw Error('MAX2_LOCAL_JOURNAL_CONFLICT');
   return {job,records,record:found[0]};
  }
  async function observe(inspectAbort=false){
   if(!await fence())return wait('MAX2_LOCAL_FENCE_BLOCKED');
   const {job,record}=await current();
   if(!record)return wait('MAX2_LOCAL_RECEIPT_ABSENT');
   if(record.schema!=='mel.max2.local-receipt/v1'||record.operationId!==op.operationId||record.deviceId!==op.deviceId||!id(record.commandId)||
      !Number.isSafeInteger(record.deadlineAt)||record.deadlineAt<=0||
      !id(record.sessionId)||typeof record.planDigest!=='string'||!/^[a-f0-9]{64}$/.test(record.planDigest))
    return wait('MAX2_LOCAL_RECEIPT_MISMATCH');
   const row=await db.prepare('SELECT status,session_id,plan_json,result_json,error_code,created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=? LIMIT 1').bind(record.commandId,op.deviceId).first();
   if(!row||row.session_id!==record.sessionId||
      typeof row.plan_json!=='string'||await planSha256(row.plan_json)!==record.planDigest)return wait('MAX2_LOCAL_OUTCOME_UNKNOWN');
   // Diagnose only the exact persisted command. A status is a database
   // observation, not proof of physical quiescence or permission to replay.
   if(row.status!=='SUCCEEDED'){
    if(!await fence())return wait('MAX2_LOCAL_FENCE_BLOCKED');
    if(!Number.isSafeInteger(row.created_at)||row.created_at<=0)return wait('MAX2_LOCAL_OUTCOME_UNKNOWN');
    if(row.status==='PENDING'&&row.claimed_at===null&&row.finished_at===null)
     return wait('MAX2_LOCAL_PENDING_CLAIM');
    if(['RUNNING','CLAIMED'].includes(row.status)&&row.finished_at===null)
     return wait('MAX2_LOCAL_COMMAND_IN_PROGRESS');
    const observedAt=now();
    if(row.status==='FAILED'&&Number.isSafeInteger(observedAt)&&Number.isSafeInteger(row.finished_at)&&row.finished_at>=row.created_at&&row.finished_at<=observedAt){
     if(inspectAbort&&op.phase==='PLAN'&&(isEmptyTeacherCpuAbort(row)||unclaimedPlanExpiry(row,record,observedAt)||claimedPlanDeadline(row,record,observedAt))){
      cpuAbort=await inspectCpuPlanAbort({env,job,record,op,payload,row,now:observedAt});
      if(cpuAbort)return wait(cpuAbort.entry.deadlineAfterClaim?PLAN_DEADLINE_WAIT:cpuAbort.entry.expiredBeforeClaim?PLAN_EXPIRY_WAIT:PLAN_CPU_WAIT);
     }
     if(row.claimed_at===null)return wait('MAX2_LOCAL_FAILED_WITHOUT_RECORDED_CLAIM');
     if(Number.isSafeInteger(row.claimed_at)&&row.claimed_at>=row.created_at&&row.claimed_at<=row.finished_at)
      return wait(op.phase==='PLAN'&&op.modelDigest&&row.error_code==='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE'?
       'MAX2_LOCAL_PLAN_RESULT_INCOMPLETE':row.error_code==='SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE'?
       'MAX2_LOCAL_AUTHORITY_CHECK_UNAVAILABLE':'MAX2_LOCAL_TERMINAL_FAILURE');
    }
    return wait('MAX2_LOCAL_OUTCOME_UNKNOWN');
   }
   const plan=JSON.parse(row.plan_json), result=JSON.parse(row.result_json);
   if(plan?.schema!=='mel.sovereignty.local-command/v1'||plan.owner_authorized!==true||plan.internal_executor!==true||
      plan.steps?.length!==1||plan.steps[0].action!=='sovereignty.ai.invoke'||
      plan.steps[0].payload?.model!==op.model||plan.steps[0].payload?.model_digest!==op.modelDigest||plan.steps[0].payload?.local_only!==true||!isMax2Profile(plan.steps[0].payload?.required_compute_profile)||
      (op.modelDigest===undefined&&plan.steps[0].payload.required_compute_profile!=='light')||
      JSON.stringify(plan.steps[0].payload?.messages)!==JSON.stringify(payload.messages)||
      plan.steps[0].payload?.schema_mode!==payload.schema_mode||plan.steps[0].payload?.max_tokens!==payload.max_tokens||plan.steps[0].payload?.owner_inference_deadline_ms!==record.deadlineAt||
      !completedMax2LocalCommand(row,record.deadlineAt,now())||
      evaluateOptionalAiResultProof({plan,result}).ok!==true||!isMax2LocalOutputComplete(result.outputs[0],payload.max_tokens)||
      result.outputs[0].network_scope!=='localhost-only'||
      (op.modelDigest!==undefined&&result.outputs[0].model_digest!==op.modelDigest))return wait('MAX2_LOCAL_RESULT_UNVERIFIED');
   const resultDigest=await planSha256(row.result_json);
   const performance=normalizeOllamaPerformanceEvidence(result.outputs[0].inference_metrics);
   const contextSnapshots=normalizeMax2ContextSnapshots(result.outputs[0],op,row,record.commandId,plan.steps[0].payload.required_compute_profile);
   const contextEvidence=contextSnapshots?.after;
   const promptDigest=await planSha256(JSON.stringify(payload.messages.map(m=>({role:m.role,content:m.content}))));
   const promptBytes=payload.messages.reduce((n,m)=>n+new TextEncoder().encode(m.content).length,0);
   const evaluatedPromptTokens=result.outputs[0].inference_metrics?.evaluated_prompt_tokens;
   const tokenization=Number.isSafeInteger(evaluatedPromptTokens)&&evaluatedPromptTokens>0?{
    kind:'EXACT_RENDERED_PROMPT',model:op.model,modelDigest:op.modelDigest,
    deviceId:op.deviceId,promptDigest,promptTokens:evaluatedPromptTokens,
   }:null;
   const contextAdmission=evaluateMax2ExactContextBudget({
    allocation:contextSnapshots?.before,
    tokenization,
    expected:{model:op.model,modelDigest:op.modelDigest,deviceId:op.deviceId,promptDigest},
    outputTokens:payload.max_tokens,
    overheadTokens:128,
    promptBytes,
    transportLimitBytes:MAX2_LOCAL_MESSAGE_LIMIT,
   });
   if(contextAdmission.kind==='WAIT')return wait(contextAdmission.code);
   if(contextAdmission.kind==='DECOMPOSE')return wait(contextAdmission.code);
   if(!await fence())return wait('MAX2_LOCAL_FENCE_BLOCKED');
   return {kind:'MAX2_LOCAL_RESULT_OBSERVED',operationId:op.operationId,commandId:record.commandId,
    requestDigest:op.requestDigest,planDigest:record.planDigest,resultDigest,text:result.outputs[0].text,model:op.model,...(op.modelDigest!==undefined?{modelDigest:op.modelDigest}:{}),replayAllowed:false,
    ...(performance?{performance}:{}),
    ...(contextEvidence?{contextEvidence,contextSnapshots}:{}),
    cloudFallbackAllowed:false,cloudConsumptionVerified:false,activationAuthorized:false};
  }
  if(!await fence())return wait('MAX2_LOCAL_FENCE_BLOCKED');
  // Read-only evidence consumers must never reach the queue preparation.
  if(observeOnly===true)return observe();
  const initial=await current();
  if(initial.record){
   const observed=await observe(true);
   if(!cpuAbort||!await cpuPlanReady(env,op,cpuAbort.after,now()))return observed;
  }
  if(initial.job.updated_at!==op.jobRevision)return wait('MAX2_LOCAL_REVISION_CHANGED');
  if(!await localReady())return wait(localBlock);
  // Candidate opt-in only: supplied by the trusted runtime, never job input.
  // Existing receipt observation above remains read-only and unaffected.
  let contextProof=null;
  const contextBound=()=>{
   const at=now();
   return contextProof?.operationId===op.operationId&&
    contextProof.requestDigest===op.requestDigest&&contextProof.deviceId===op.deviceId&&
    contextProof.modelDigest===op.modelDigest&&contextProof.profile===requiredProfile&&
    contextProof.outputTokens===payload.max_tokens&&
    Number.isSafeInteger(at)&&Number.isSafeInteger(contextProof.observedAt)&&
    contextProof.observedAt>0&&contextProof.observedAt<=at&&at-contextProof.observedAt<=15000;
  };
  const contextFresh=()=>contextProof?.kind==='FITS'&&contextBound();
  if(contextPreflight!==null){
   if(typeof contextPreflight!=='function'||!modelDigestValid(op.modelDigest))
    return wait('MAX2_CONTEXT_PREFLIGHT_PROVIDER_REQUIRED');
   contextProof=structuredClone(await contextPreflight({operation:op,inputs:structuredClone(payload),
    profile:requiredProfile,signal}));
   if(!await localReady())return wait(localBlock);
   if(contextBound()&&contextProof.kind==='DECOMPOSE'&&contextProof.code==='MAX2_ROADMAP_PLAN_CONTEXT')
    return wait('MAX2_ROADMAP_PLAN_CONTEXT');
   if(!contextFresh())return wait('MAX2_CONTEXT_PREFLIGHT_UNVERIFIED');
  }
  const store=createPeriodicCompanionReceiptStore(db,'ai');
  const heldSlot=await store.checkMax2Slot(payload.messages);
  if(heldSlot)return wait(heldSlot);
  const execute=store.createExecutor({DB:db},{sourceSha:op.workerSha,deviceId:op.deviceId,timeoutMs:MAX2_LOCAL_INFERENCE_TIMEOUT_MS,
   retryPreAdmissionContention:true,
   beforeDispatch:async(receipt,{sessionId,planJson})=>{
    if(receipt.device_id!==op.deviceId||receipt.action!=='sovereignty.ai.invoke'||!await localReady())return false;
    if(contextPreflight!==null&&!contextFresh())return false;
    const plan=JSON.parse(planJson), p=plan.steps?.[0]?.payload;
    if(p?.model!==op.model||p.model_digest!==op.modelDigest||p.local_only!==true||p.required_compute_profile!==requiredProfile||
       JSON.stringify(p.messages)!==JSON.stringify(payload.messages)||p.max_tokens!==payload.max_tokens||p.schema_mode!==payload.schema_mode)return false;
    const {job,records,record}=await current();
    if(records.length>=32||job.updated_at!==op.jobRevision)return false;
    if(cpuAbort){
     if(JSON.stringify(record)!==JSON.stringify(cpuAbort.entry.receipt)||sessionId===record.sessionId||
        receipt.command_id===record.commandId||!await cpuPlanReady(env,op,cpuAbort.after,now())||!await fence())return false;
    }else if(record)return false;
    const next={schema:'mel.max2.local-receipt/v1',operationId:op.operationId,nodeId:op.nodeId,deviceId:op.deviceId,
      commandId:receipt.command_id,sessionId,planDigest:await planSha256(planJson),deadlineAt:receipt.deadline_at,
      ...(op.modelDigest!==undefined?{leaseOwner}:{})};
    if(cpuAbort){
     // The old record remains active until the new command is bound. The
     // UPDATE compares the exact failed result, control, mission and lease.
     const {D1DevJobRepository}=await import('../dev/d1-dev-job-repository.js');
     const scoped=new D1DevJobRepository(db).scopeAutonomyRuntimeWrites({owner:leaseOwner,controlVersion:op.ownerControlVersion,signal});
     await scoped.update(op.jobId,{result_json:{...job.result_json,[field]:[...records.slice(0,-1),next],
      [cpuAbort.archive]:[...(job.result_json[cpuAbort.archive]??[]),cpuAbort.entry]}},
      {expected:job,cpuPlan:cpuAbort});
    }else await repository.update(op.jobId,{result_json:{...job.result_json,[field]:[...records,next]}},{expected:job});
    const saved=(await current()).record;
    // Never replace an uncertain command. The new ID must already be durable.
    return JSON.stringify(saved)===JSON.stringify(next)&&await localReady()&&
     (contextPreflight===null||contextFresh());
   }});
  const dispatched=await execute({capability:'sovereignty.ai',action:'invoke',signal,
   payload:{model:op.model,...(op.modelDigest!==undefined?{model_digest:op.modelDigest}:{}),messages:payload.messages,max_tokens:payload.max_tokens,...(payload.schema_mode!==undefined?{schema_mode:payload.schema_mode}:{}),temperature:0,local_only:true,required_compute_profile:requiredProfile}});
  // A bounded acquisition exhaustion is an exact pre-admission result. Surface
  // it to MAX2 directly; do not reduce it to RECEIPT_ABSENT or start a new op.
  if(dispatched?.code==='MAX2_CONTENTION_RETRY_EXHAUSTED'&&dispatched.executed===false&&
     dispatched.execution_outcome==='NOT_SUBMITTED'&&dispatched.admitted===false)
   return {...wait('MAX2_CONTENTION_RETRY_EXHAUSTED'),executionOutcome:'NOT_SUBMITTED',
    attempts:dispatched.attempts,acquisitionAttemptIds:dispatched.acquisition_attempt_ids,
    commandId:dispatched.command_id,deviceReported:false};
  return observe(true);
 }catch{return wait('MAX2_LOCAL_STEP_UNCONFIRMED');}
}
