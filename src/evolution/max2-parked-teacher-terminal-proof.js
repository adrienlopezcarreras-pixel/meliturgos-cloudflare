import {isMax2Profile} from '../devices/companion-compute-admission.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';

// Read-only prerequisite for recovery. A terminal receipt is not a new
// execution grant, a Teacher verdict, or evidence that a new method works.
export async function verifyParkedTeacherTerminal({db,job,now=Date.now()}={}){
 try{
  const result=job?.result_json,wait=result?.dependency_wait;
  if(job?.requested_by!=='mel-autonomy'||job.status!=='WAITING_DEPENDENCY'||
     wait?.reason!=='MAX2_LOCAL_TEACHER_RETRY_LIMIT'||wait.previous_status!=='WAITING_TEACHER')return false;
  const records=result.max2_local_teacher_receipts;
  if(!Array.isArray(records))return false;
  const matches=records.filter(r=>r?.commandId===wait.teacher_command_id&&r?.requestId===wait.teacher_request_id);
  if(matches.length!==1)return false;
  const r=matches[0],request=result.teacher_bridge?.request;
  if(r.schema!=='mel.max2.local-teacher-receipt/v1'||r.identity?.jobId!==job.id||
     r.identity?.requestId!==r.requestId||request?.request_id!==r.requestId||
     !r.commandId||!r.sessionId||!r.identity?.deviceId||
     !/^[0-9a-f]{40}$/i.test(r.identity.workerSha||'')||
     !/^[0-9a-f]{64}$/i.test(r.planDigest||'')||
     !/^[0-9a-f]{64}$/i.test(r.identity.inputDigest||'')||
     await planSha256(JSON.stringify(request))!==r.requestDigest)return false;
  const row=await db.prepare('SELECT status,session_id,plan_json,created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=? LIMIT 1')
    .bind(r.commandId,r.identity.deviceId).first();
  if(row?.status!=='FAILED'||row.session_id!==r.sessionId||
     !Number.isSafeInteger(row.created_at)||row.created_at<=0||
     !Number.isSafeInteger(now)||!Number.isSafeInteger(r.deadlineAt)||
     r.deadlineAt<=row.created_at||r.deadlineAt>row.created_at+120000||
     !Number.isSafeInteger(row.finished_at)||row.finished_at<row.created_at||row.finished_at>now||
     (row.claimed_at!==null&&(!Number.isSafeInteger(row.claimed_at)||row.claimed_at<row.created_at||row.claimed_at>row.finished_at))||
     typeof row.plan_json!=='string'||await planSha256(row.plan_json)!==r.planDigest)return false;
  const plan=JSON.parse(row.plan_json),step=plan.steps?.[0],p=step?.payload;
  return plan.schema==='mel.sovereignty.local-command/v1'&&plan.owner_authorized===true&&
    plan.internal_executor===true&&plan.steps?.length===1&&step.action==='sovereignty.ai.invoke'&&
    p?.local_only===true&&isMax2Profile(p.required_compute_profile)&&p.model===r.identity.model&&
    p.model_digest===r.identity.modelDigest&&p.owner_inference_deadline_ms===r.deadlineAt&&
    await planSha256(JSON.stringify({messages:p.messages,max_tokens:p.max_tokens}))===r.identity.inputDigest;
 }catch{return false;}
}
