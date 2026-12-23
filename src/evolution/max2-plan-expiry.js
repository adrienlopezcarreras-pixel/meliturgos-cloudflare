import {hasEmptyTeacherOutput} from './max2-teacher-cpu-receipt.js';

// A native failure after claim is different from an executor timeout.
// These shared checks describe a terminal receipt, not a retry grant.
// Each caller still has to prove its own node and signed work history.
export function claimedPlanDeadline(row,record,now=Date.now()){
 return /^max2-plan-[12]$/.test(record?.nodeId)&&claimedInferenceDeadline(row,record,now);
}

export function claimedInferenceDeadline(row,record,now=Date.now()){
 return row?.status==='FAILED'&&row.error_code==='SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED'&&
  hasEmptyTeacherOutput(row)&&Number.isSafeInteger(row.created_at)&&row.created_at>0&&
  Number.isSafeInteger(row.claimed_at)&&row.claimed_at>=row.created_at&&
  Number.isSafeInteger(record?.deadlineAt)&&row.claimed_at<record.deadlineAt&&
  record.deadlineAt<=row.created_at+120000&&Number.isSafeInteger(row.finished_at)&&
  row.finished_at>=record.deadlineAt&&Number.isSafeInteger(now)&&row.finished_at<=now;
}

// Both executor expiry paths atomically retire a PENDING command. Neither
// a missing claim nor a timestamp by itself is evidence of non-execution.
export function unclaimedPlanExpiry(row,record,now=Date.now()){
 return /^max2-plan-[12]$/.test(record?.nodeId)&&unclaimedInferenceExpiry(row,record,now);
}

export function unclaimedInferenceExpiry(row,record,now=Date.now()){
 return row?.status==='FAILED'&&row.claimed_at===null&&row.result_json===null&&
  ['COMPANION_SOVEREIGNTY_TIMEOUT','COMPANION_PERIODIC_RECEIPT_EXPIRED'].includes(row.error_code)&&
  Number.isSafeInteger(row.created_at)&&row.created_at>0&&Number.isSafeInteger(row.finished_at)&&
  Number.isSafeInteger(record?.deadlineAt)&&record.deadlineAt>row.created_at&&
  record.deadlineAt<=row.created_at+120000&&row.finished_at>=record.deadlineAt&&Number.isSafeInteger(now)&&row.finished_at<=now;
}

export function expiredPlanStep(row,record,dag,version,now=Date.now()){
 return unclaimedPlanExpiry(row,record,now)&&hasPlanHistory(row,record,dag,version);
}

export function deadlinePlanStep(row,record,dag,version,now=Date.now()){
 return claimedPlanDeadline(row,record,now)&&hasPlanHistory(row,record,dag,version);
}

function hasPlanHistory(row,record,dag,version){
 if(![5,6,7,8].includes(version)||!Array.isArray(dag?.audit))return false;
 const a=dag.audit, start=a[0],last=a.at(-1),second=record.nodeId==='max2-plan-2';
 if(second){
  if(![4,5].includes(a.length)||a[1]?.event!=='WORK_NODE_STARTED'||a[1].node_id!=='max2-plan-1'||a[1].attempt!==1||
    a[2]?.event!=='WORK_NODE_COMPLETED'||a[2].node_id!=='max2-plan-1'||a[2].artifact_count!==1||
    (a.length===5&&a[3]?.event!=='WORK_DAG_YIELDED_FOR_RESUME'))return false;
 }else if(a.length!==2)return false;
 return start?.event==='WORK_DAG_CREATED'&&last?.event==='WORK_NODE_STARTED'&&
  last.node_id===record.nodeId&&last.attempt===1&&Number.isSafeInteger(dag.created_at)&&dag.created_at>0&&dag.created_at<=start.at&&dag.created_at<=row.created_at&&
  a.every((e,i)=>Number.isSafeInteger(e?.at)&&e.at>0&&e.at<=row.created_at&&(!i||e.at>=a[i-1].at));
}
