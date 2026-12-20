// Recognition of one terminal, unsubmitted AI reservation. A missing command
// by itself proves nothing. This predicate grants no dispatch or replay.
export const teacherSlot='companion-ai-prevalidation:remote-receipt';

const only=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
 Object.keys(value).every(key=>keys.includes(key));

export function exactUnsubmittedTeacher(state,record,now=Date.now()){
 const r=state?.receipt,d=state?.diagnosis,a=state?.acquisition,identity=record?.identity;
 const id=record?.commandId,device=identity?.deviceId;
 // This narrow state may be retained by the local journal. Never admit
 // additional fields such as prompts, application outputs or session data.
 if(!only(state,['schema','status','dispatch_phase','source_sha','receipt','acquisition','diagnosis','settled_at'])||
    !only(r,['command_id','device_id','action','prepared_at','deadline_at'])||
    !only(d,['command_id','device_id','status','outcome','reason','replay_safe'])||
    (a!==undefined&&!only(a,['attempt_id','attempt_number','logical_operation_id'])))return false;
 return Boolean(record?.schema==='mel.max2.local-teacher-receipt/v1'&&id&&device&&
  state?.schema==='mel.ai.remote-receipt/v1'&&state.status==='SETTLED'&&state.dispatch_phase==='RESERVED'&&
  state.source_sha===identity.workerSha&&state.session_id===undefined&&state.plan_sha256===undefined&&
  r?.command_id===id&&r.device_id===device&&r.action==='sovereignty.ai.invoke'&&
  r.session_id===undefined&&r.plan_sha256===undefined&&r.deadline_at===record.deadlineAt&&
  Number.isSafeInteger(r.prepared_at)&&r.prepared_at>0&&Number.isSafeInteger(r.deadline_at)&&
  r.deadline_at>r.prepared_at&&r.deadline_at<=r.prepared_at+120000&&
  d?.command_id===id&&d.device_id===device&&d.status==='NOT_SUBMITTED'&&d.outcome==='NOT_SUBMITTED'&&
  d.reason==='EXPIRED_RESERVATION_NOT_DISPATCHED'&&d.replay_safe===false&&
  Number.isSafeInteger(state.settled_at)&&state.settled_at>=r.deadline_at&&state.settled_at<=now&&
  (a===undefined||(a?.logical_operation_id===id&&typeof a.attempt_id==='string'&&/^[a-zA-Z0-9._:-]{1,180}$/.test(a.attempt_id)&&
    Number.isSafeInteger(a.attempt_number)&&a.attempt_number>=1&&a.attempt_number<=5)));
}
