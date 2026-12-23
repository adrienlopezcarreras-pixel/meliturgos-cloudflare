// An empty native CPU abort proves that this idempotent PLAN produced no
// answer. A never-claimed timeout requires separate proof and a separate
// archive. Both use the same lease, telemetry, backoff and atomic write.
import {expiredPlanStep,deadlinePlanStep} from './max2-plan-expiry.js';
import {isEmptyTeacherCpuAbort} from './max2-teacher-cpu-receipt.js';
import {readMax2OwnerCutover} from './max2-owner-cutover.js';
import {readMax2LocalReadiness} from './max2-local-only-policy.js';
import {verifyWorkDag} from '../work/work-dag.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {isMax2Profile} from '../devices/companion-compute-admission.js';

export const PLAN_DEADLINE_WAIT='MAX2_LOCAL_PLAN_DEADLINE_COOLDOWN';
export const PLAN_EXPIRY_WAIT='MAX2_LOCAL_PLAN_EXPIRED_BEFORE_CLAIM';
export const PLAN_CPU_WAIT='MAX2_LOCAL_PLAN_CPU_COOLDOWN';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export async function inspectCpuPlanAbort({env,job,record,op,payload,row,now}){
 if(!Number.isSafeInteger(now)||now<=0)return null;
 if(!job?.result_json||!record||!op||!payload||!row||typeof row.plan_json!=='string')return null;
 const version=job.result_json?.teacher_bridge?.request?.spec?.local_planning_prompt_version;
 const expired=expiredPlanStep(row,record,job.result_json?.work_dag,version,now);
 const deadline=deadlinePlanStep(row,record,job.result_json?.work_dag,version,now);
 if(!Number.isSafeInteger(record.deadlineAt)||!Number.isSafeInteger(row.created_at)||row.created_at<=0||
    record.deadlineAt<=row.created_at||!Number.isSafeInteger(row.finished_at)||row.finished_at<row.created_at||
    op.phase!=='PLAN'||op.policy!=='LOCAL_ONLY'||!op.modelDigest||
    (!expired&&!deadline&&(!isEmptyTeacherCpuAbort(row)||row.finished_at>=record.deadlineAt))||
    row.finished_at>now||record.deadlineAt>row.created_at+120000||
    record.sessionId!==row.session_id||record.operationId!==op.operationId||record.nodeId!==op.nodeId||
    record.deviceId!==op.deviceId||await planSha256(row.plan_json)!==record.planDigest)return null;
 const j=job.result_json, dag=j.work_dag, a=dag?.max2_authority;
 if(!Array.isArray(dag?.nodes)||!Array.isArray(j.max2_local_journal))return null;
 const node=dag.nodes.find(n=>n?.id===op.nodeId);
 if(job.id!==op.jobId||job.status!=='TEACHER_APPROVED'||
    job.requested_by!=='mel-autonomy'||j.implementation_proposal||j.max2_implementation_intent||
    j.bridge_preparation||j.dev_bridge||j.repair_cycle||j.max2_repair_revision||
    dag?.status!=='RUNNING'||dag.job_id!==op.jobId||dag.candidate_sha!==op.candidateSha||
    !/^max2-plan-[12]$/.test(op.nodeId)||dag.nodes.length!==(version===8?1:2)||node?.idempotent!==true||
    node.status!=='RUNNING'||node.payload?.requestDigest!==op.requestDigest||node.payload.phase!=='PLAN'||
    a?.executionPolicy!=='LOCAL_ONLY'||['workerSha','candidateSha','jobId','ownerControlVersion','teacherRequestId']
     .some(k=>a[k]!==op[k])||!same(j.max2_local_journal?.at(-1),record)||!await verifyWorkDag(dag))return null;
 let plan;
 try { plan=JSON.parse(row.plan_json); } catch { return null; }
 if(!plan||typeof plan!=='object'||Array.isArray(plan))return null;
 const s=plan.steps?.[0],p=s?.payload;
 if(plan.schema!=='mel.sovereignty.local-command/v1'||plan.owner_authorized!==true||plan.internal_executor!==true||
    !Array.isArray(plan.steps)||plan.steps.length!==1||s?.action!=='sovereignty.ai.invoke'||p?.local_only!==true||
    p.temperature!==0||p.model!==op.model||p.model_digest!==op.modelDigest||
    !isMax2Profile(p.required_compute_profile)||p.owner_inference_deadline_ms!==record.deadlineAt||
    p.max_tokens!==payload.max_tokens||p.schema_mode!==payload.schema_mode||!same(p.messages,payload.messages))return null;
 const auth=await readMax2OwnerCutover(env.DB,job,{required:true,now}),g=auth.grant;
 const spec=version===8?g?.implementationSpec:g?.modelSpecs?.[op.nodeId==='max2-plan-1'?0:1];
 if(!auth.allowed||!g||typeof auth.controlRow?.metadata_json!=='string'||g.executionPolicy!=='LOCAL_ONLY'||g.repairRevisionDigest!==undefined||
    ['workerSha','candidateSha','jobId','ownerControlVersion','teacherRequestId'].some(k=>g[k]!==op[k])||
    spec?.model!==op.model||spec.modelDigest!==op.modelDigest||spec.deviceId!==op.deviceId)return null;
 const archive=deadline?'max2_plan_deadline_archive':expired?'max2_plan_expiry_archive':'max2_plan_cpu_archive';
 // A change of failure category must not reset the same operation's backoff.
 const archives=['max2_plan_deadline_archive','max2_plan_expiry_archive','max2_plan_cpu_archive'];
 const previous=new Set(),seen=new Set();
 for(const key of archives){
  const entries=j[key]??[];
  if(!Array.isArray(entries)||entries.some(h=>typeof h?.receipt?.commandId!=='string'||!h.receipt.commandId.trim()||typeof h.receipt.operationId!=='string'||!h.receipt.operationId.trim()||h.receipt.commandId===record.commandId))return null;
  for(const h of entries){
   if(seen.has(h.receipt.commandId))return null;
   seen.add(h.receipt.commandId);
   if(h.receipt.operationId===record.operationId)previous.add(h.receipt.commandId);
  }
 }
 const count=previous.size;
 const after=row.finished_at+Math.min(15,2**Math.min(count,4))*60000;
 const command={...row,commandId:record.commandId,deviceId:record.deviceId};
 return {after,command,archive,control:auth.controlRow.metadata_json,expiresAt:g.expiresAt,
  entry:{receipt:record,...(deadline?{deadlineAfterClaim:true}:{}),...(expired?{expiredBeforeClaim:true}:{}),errorCode:row.error_code,createdAt:row.created_at,claimedAt:row.claimed_at,
   finishedAt:row.finished_at,replaySafe:false,teacherRequestId:op.teacherRequestId}};
}

export async function cpuPlanReady(env,op,after,now){
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(after)||after<=0||now<after)return false;
 if(typeof op?.deviceId!=='string'||!op.deviceId.trim())return false;
 const ready=await readMax2LocalReadiness(env,{requirePinnedModel:true,cpuRecoveryAfter:after});
 return ready?.ok===true&&ready.device_id===op.deviceId;
}
