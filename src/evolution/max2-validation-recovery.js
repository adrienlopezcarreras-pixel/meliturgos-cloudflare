import {AUTONOMY_RUNTIME_LEASE_KEY} from './autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {makeMax2OneClickIntent,readMax2OneClickPolicy} from './max2-one-click-policy.js';
import {MAX_AUTONOMOUS_REPAIR_ATTEMPTS} from './autonomy-repair-policy.js';
import {failureContext} from './max2-validation-council.js';
import {isCoderFeedback} from '../learning/max2-coder-feedback.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {authorizedPackage} from './max2-candidate-qualification.js';

// A new Teacher review is possible only for a tested, rejected change
// that did not reach the candidate. Keep the whole old revision separately.
export async function reopenAfterTestFailure({env,job,owner,selection,evidence,signal}){
 const db=env.DB,j=job.result_json,row=selection.controlRow,c=JSON.parse(row.metadata_json);
 const failed=failureContext(job,c),policy=readMax2OneClickPolicy(env);
 const count=j.max2_validation?.attempt??0;
 if(!failed||!policy||!owner||signal?.aborted||!await authorizedPackage(env,selection,job)||
    !Number.isSafeInteger(count)||count<0||count>=MAX_AUTONOMOUS_REPAIR_ATTEMPTS||
    evidence.run!==failed.run||!isCoderFeedback(evidence.feedback)||
    evidence.failureDigest!==await planSha256(JSON.stringify(j.dev_bridge))||
    !Array.isArray(j.max2_council_journal)||evidence.replies?.length!==1)return false;
 const proof=[];
 const reviews=j.max2_council_journal.filter(r=>r?.nodeId==='max2-council-code-1');
 if(reviews.length!==1)return false;
 for(const [i,r] of reviews.entries()){
  const x=await db.prepare("SELECT plan_json,result_json FROM computer_commands WHERE id=? AND device_id=? AND session_id=? AND status='SUCCEEDED'")
    .bind(r.commandId,r.deviceId,r.sessionId).first();
  if(!x||await planSha256(x.plan_json)!==r.planDigest||await planSha256(x.result_json)!==evidence.replies[i].digest)return false;
  proof.push(r.commandId,r.deviceId,r.sessionId,x.plan_json,x.result_json);
 }
 const now=Math.max(Date.now(),job.updated_at+1,c.updated_at+1);
 const next={...c,updated_at:now};
 delete next.max2_cutover;delete next.max2_one_click_review;
 next.max2_one_click_intent=makeMax2OneClickIntent(policy,next,now);
 if(!next.max2_one_click_intent||signal?.aborted)return false;
 const key='max2-rejected:'+await planSha256(JSON.stringify([job.id,job.updated_at,evidence.failureDigest]));
 const result={autonomy_queue_pass:j.autonomy_queue_pass,max2_validation:{...evidence,archive:key,attempt:count+1}};
 const archive=JSON.stringify({job,evidence,review:c.max2_one_click_review,grant:c.max2_cutover});
 const cmp=" AND EXISTS(SELECT 1 FROM computer_commands WHERE id=? AND device_id=? AND session_id=? AND status='SUCCEEDED' AND plan_json=? AND result_json=?)";
 const conditions=" AND status='REPAIR_REQUIRED' AND requested_by='mel-autonomy' AND id=("+SINGLE_FLIGHT_AUTONOMY_JOB_SQL+")"+
   " AND updated_at=? AND goal=? AND json(result_json)=json(?) AND json(files_json)=json(?) AND json(tests_json)=json(?)"+
   " AND json(optional_context) IS json(?) AND json(plan_json) IS json(?) AND json(patch_json) IS json(?)"+
   " AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control' AND status=? AND last_seen=? AND metadata_json=?)"+
   " AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen>?)"+
   " AND NOT EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND COALESCE(upper(status),'') NOT IN ('CLEAR','RUNNING'))"+cmp;
 const bindings=[job.id,job.updated_at,job.goal,JSON.stringify(j),JSON.stringify(job.files_json),JSON.stringify(job.tests_json),
  ...[job.optional_context,job.plan_json,job.patch_json].map(v=>v==null?null:JSON.stringify(v)),row.status,row.last_seen,row.metadata_json,
  AUTONOMY_RUNTIME_LEASE_KEY,'LEASED:'+owner,now,MAINTENANCE_FENCE_ID,...proof];
 const save=db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) SELECT ?,?,'REJECTED',? WHERE EXISTS(SELECT 1 FROM dev_jobs WHERE id=?"+conditions+")")
  .bind(key,now,archive,...bindings);
 const reopen=db.prepare("UPDATE dev_jobs SET status='PLANNING',result_json=?,updated_at=?,files_json='[]',tests_json='[]',patch_json=NULL,error=NULL,plan_json=? WHERE id=?"+
  " AND updated_at=? AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND last_seen=? AND status='REJECTED' AND metadata_json=?)")
  .bind(JSON.stringify(result),now,JSON.stringify({max2_execution_policy:'LOCAL_ONLY'}),job.id,job.updated_at,key,now,archive);
 const release=db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control' AND metadata_json=?"+
  " AND EXISTS(SELECT 1 FROM dev_jobs WHERE id=? AND updated_at=? AND status='PLANNING' AND result_json=?)")
  .bind(now,JSON.stringify(next),row.metadata_json,job.id,now,JSON.stringify(result));
 if(signal?.aborted||Date.now()>=selection.grant.expiresAt)return false;
 const written=await db.batch([save,reopen,release]);
 return written?.length===3&&written.every(r=>r.meta?.changes===1);
}
