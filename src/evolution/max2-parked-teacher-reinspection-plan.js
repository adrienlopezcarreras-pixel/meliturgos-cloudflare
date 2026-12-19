import {verifyParkedTeacherTerminal} from './max2-parked-teacher-terminal-proof.js';

// Produces a proposal only. The caller must independently verify candidate
// head, owner grant, lease and single-flight admission before any CAS write.
export async function proposeParkedTeacherReinspection({db,job,verifiedCandidateSha,now=Date.now()}={}){
 if(!await verifyParkedTeacherTerminal({db,job,now}))return null;
 const result=job.result_json,bridge=result.teacher_bridge,request=bridge?.request;
 const previous=String(request?.target_sha||request?.candidate?.sha||'').toLowerCase();
 const next=String(verifiedCandidateSha||'').toLowerCase();
 if(!/^[a-f0-9]{40}$/.test(previous)||!/^[a-f0-9]{40}$/.test(next)||previous===next)return null;
 const history=result.teacher_bridge_history??[];
 if(!Array.isArray(history)||history.length>=20||history.some(h=>h?.request?.request_id===request.request_id))return null;
 const at=new Date(now).toISOString(),reason='PARKED_TEACHER_CANDIDATE_CHANGED';
 return {jobId:job.id,expectedUpdatedAt:job.updated_at,reason,
  previousRequestId:request.request_id,previousCandidateSha:previous,candidateSha:next,
  archivedBridge:{...bridge,status:'STALE',stale_at:at,stale_reason:reason,current_candidate_sha:next},
  revision:{requested_at:at,previous_request_id:request.request_id,previous_target_sha:previous,current_candidate_sha:next,reason},
  requiresFreshInspection:true,releaseAuthorized:false};
}
