// Candidate-only repair revision staging. Preserve every byte of the former
// mission and keep the owner STOP in force. This module has no scheduler,
// inference, Bridge, grant or deploy capability.
import {authenticateMax2RepairReviewAnswer,inspectMax2RepairEvidence} from './max2-repair-evidence.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from './autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';
import {MAX_AUTONOMOUS_REPAIR_ATTEMPTS} from './autonomy-repair-policy.js';
const wait=code=>({kind:'WAIT',code,authorizationGranted:false,cloudFallbackAllowed:false,releaseAuthorized:false});
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
const nowSql="(CAST(strftime('%s','now') AS INTEGER)*1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const bytes=v=>new TextEncoder().encode(JSON.stringify(v)).length;

export async function prepareMax2RepairRevision({job,env,council,handoff,reply,attestation,fetchImpl=fetch}={}){
 try{
  if(job?.requested_by!=='mel-autonomy'||job.status!=='REPAIR_REQUIRED')return wait('MAX2_REPAIR_STAGE_SOURCE_REQUIRED');
  // The only implemented repair executor is LOCAL_ONLY. Never archive a
  // metered mission into a revision that cannot receive an execution grant.
  const source=await inspectMax2RepairEvidence(job);
  if(source.kind!=='MAX2_REPAIR_REVIEW_EVIDENCE_READY')return source;
  if(source.executionPolicy!=='LOCAL_ONLY')return wait('MAX2_REPAIR_STAGE_LOCAL_ONLY_REQUIRED');
  const matched=await authenticateMax2RepairReviewAnswer({job,env,council,handoff,reply,attestation,fetchImpl});
  if(matched.kind!=='MAX2_REPAIR_TEACHER_AUTHENTICATED')return matched;
  const prior=await inspectMax2RepairEvidence(job);
  if(prior.kind!=='MAX2_REPAIR_REVIEW_EVIDENCE_READY'||prior.repairEvidenceDigest!==matched.evidence.repairEvidenceDigest)
   return wait('MAX2_REPAIR_STAGE_PRIOR_EVIDENCE_CHANGED');
  const result=structuredClone(job.result_json),history=result.max2_repair_archive??[];
  if(!Array.isArray(history)||history.length!==prior.attempts||history.length>=MAX_AUTONOMOUS_REPAIR_ATTEMPTS)
   return wait('MAX2_REPAIR_ARCHIVE_INCOMPLETE');
  let previousDigest=null;
  for(let i=0;i<history.length;i++){
   const h=history[i];
   if(h?.schema!=='mel.max2.repair-archive/v1'||h.attempt!==i+1||h.previousDigest!==previousDigest||
      !digest(h.archiveDigest)||await planSha256(JSON.stringify(h.snapshot))!==h.snapshotDigest||
      await planSha256(JSON.stringify({schema:h.schema,attempt:h.attempt,previousDigest:h.previousDigest,snapshotDigest:h.snapshotDigest}))!==h.archiveDigest)
    return wait('MAX2_REPAIR_ARCHIVE_INVALID');
   previousDigest=h.archiveDigest;
  }
  if(history.length&&result.max2_repair_revision?.archiveDigest!==previousDigest)return wait('MAX2_REPAIR_ARCHIVE_INVALID');
  delete result.max2_repair_archive;
  const snapshot={id:job.id,requested_by:job.requested_by,status:job.status,goal:job.goal,optional_context:job.optional_context,
    candidate_branch:job.candidate_branch,approval_status:job.approval_status,error:job.error,updated_at:job.updated_at,
    plan_json:job.plan_json,files_json:job.files_json,tests_json:job.tests_json,patch_json:job.patch_json,result_json:result};
  const archive={schema:'mel.max2.repair-archive/v1',attempt:prior.attempts+1,previousDigest,snapshotDigest:await planSha256(JSON.stringify(snapshot))};
  archive.archiveDigest=await planSha256(JSON.stringify(archive));
  archive.snapshot=snapshot;
  const request=structuredClone(handoff.request);
  const marker={schema:'mel.max2.repair-revision/v1',jobId:job.id,sourceRevision:job.updated_at,attempt:archive.attempt,
    executionPolicy:prior.executionPolicy,candidateSha:matched.evidence.targetSha,teacherRequestId:matched.evidence.requestId,
    repairEvidenceDigest:prior.repairEvidenceDigest,externalDigest:matched.evidence.externalDigest,
    reviewAnswerDigest:matched.reviewAnswerDigest,packetDigest:matched.evidence.packetDigest,requestDigest:await planSha256(JSON.stringify(request)),teacherKeyId:matched.teacherKeyId,
    teacherAttestationDigest:matched.teacherAttestationDigest,archiveDigest:archive.archiveDigest};
  marker.revisionDigest=await planSha256(JSON.stringify(marker));
  // Persist only the signed review fields. The answer's unsignatured
  // provenance/evidence cannot silently add authority or source scope.
  const next={max2_repair_revision:marker,max2_repair_archive:[...history,archive],teacher_bridge:{
   status:'ANSWERED',request,review:{ok:true,request_id:marker.teacherRequestId,target_sha:marker.candidateSha,
    verdict:'APPROVE_PLAN',development_allowed:true,feedback:matched.evidence.feedback,
    provenance:{source:'MAX2_PINNED_TEACHER_SIGNATURE',teacherKeyId:marker.teacherKeyId,reviewAnswerDigest:marker.reviewAnswerDigest}},
   evidence:{repairRevisionDigest:marker.revisionDigest,inspection_files:request.spec.allowed_paths,candidate_sha:marker.candidateSha},queued_at:request.created_at,reviewed_at:request.created_at}};
  if(bytes(next)>512*1024)return wait('MAX2_REPAIR_ARCHIVE_SIZE_LIMIT');
  return {kind:'MAX2_REPAIR_REVISION_PREPARED',marker,result_json:next,authorizationGranted:false,cloudFallbackAllowed:false,releaseAuthorized:false};
 }catch{return wait('MAX2_REPAIR_REVISION_UNCONFIRMED');}
}

// Explicit owner-confirmed internal candidate transition. Caller must be an
// authenticated owner route; the flag is independent and off by default.
// The owner-authenticated route calls this only after explicit confirmation.
// The exact stopped control row, job bytes,
// canonical holder, lease and maintenance are rechecked in the UPDATE.
export async function stageMax2RepairRevision({env,jobId,confirmation,council,handoff,reply,attestation,fetchImpl=fetch}={}){
 try{
  if(env?.MEL_MAX2_REPAIR_STAGING_ENABLED!=='true')return wait('MAX2_REPAIR_STAGING_DISABLED');
  const db=env.DB;
  if(!db?.prepare||!id(jobId)||confirmation?.confirm!==true||!digest(confirmation.revisionDigest)||
     !Number.isSafeInteger(confirmation.ownerControlVersion)||confirmation.ownerControlVersion<=0)
   return wait('MAX2_REPAIR_STAGE_CONFIRMATION_REQUIRED');
  const control=await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first();
  const c=JSON.parse(control?.metadata_json||'{}');
  if(control?.status!=='PAUSED'||c.paused!==true||c.max_autonomy!==false||c.owner_stopped!==true||c.max2_cutover||c.repair||c.repair_invalid||
     c.owner_control_version!==confirmation.ownerControlVersion)return wait('MAX2_REPAIR_STAGE_STOP_REQUIRED');
  const raw=await db.prepare('SELECT * FROM dev_jobs WHERE id=?').bind(jobId).first();
  if(!raw||raw.status!=='REPAIR_REQUIRED'||raw.requested_by!=='mel-autonomy')return wait('MAX2_REPAIR_STAGE_SOURCE_REQUIRED');
  const job={...raw};for(const k of ['optional_context','plan_json','files_json','patch_json','tests_json','result_json'])job[k]=JSON.parse(raw[k]??'null');
  const draft=await prepareMax2RepairRevision({job,env,council,handoff,reply,attestation,fetchImpl});
  if(draft.kind!=='MAX2_REPAIR_REVISION_PREPARED')return draft;
  if(draft.marker.revisionDigest!==confirmation.revisionDigest)return wait('MAX2_REPAIR_STAGE_CONFIRMATION_MISMATCH');
  const nextAt=Math.max(Date.now(),raw.updated_at+1);
  // Archive has the full previous payload, while active execution fields
  // start empty. A new owner grant remains mandatory and currently disabled.
  const q=await db.prepare("UPDATE dev_jobs SET status='TEACHER_APPROVED',updated_at=?,result_json=?,plan_json=?,files_json=?,tests_json=?,patch_json=?,error=NULL WHERE id=? AND requested_by='mel-autonomy' AND status='REPAIR_REQUIRED' AND updated_at=? AND result_json=? AND plan_json IS ? AND files_json IS ? AND tests_json IS ? AND patch_json IS ? AND goal IS ? AND optional_context IS ? AND candidate_branch IS ? AND approval_status IS ? AND error IS ?"+
    " AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen=? AND metadata_json=?)"+
    " AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status LIKE 'LEASED:%' AND last_seen>"+nowSql+")"+
    " AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND COALESCE(UPPER(status),'') NOT IN ('CLEAR','RUNNING'))"+
    " AND ?=("+SINGLE_FLIGHT_AUTONOMY_JOB_SQL+")")
   .bind(nextAt,JSON.stringify(draft.result_json),'{}','[]','[]','{}',jobId,raw.updated_at,raw.result_json,raw.plan_json,raw.files_json,
    raw.tests_json,raw.patch_json,raw.goal,raw.optional_context,raw.candidate_branch,raw.approval_status,raw.error,
    'mel-autonomy-control',control.status,control.last_seen,control.metadata_json,AUTONOMY_RUNTIME_LEASE_KEY,MAINTENANCE_FENCE_ID,jobId).run();
  if(Number(q.meta?.changes??q.changes??0)!==1)return wait('MAX2_REPAIR_STAGE_CAS_CONFLICT');
  const saved=await db.prepare('SELECT status,updated_at,result_json FROM dev_jobs WHERE id=?').bind(jobId).first();
  if(saved?.status!=='TEACHER_APPROVED'||saved.updated_at!==nextAt||saved.result_json!==JSON.stringify(draft.result_json))
   return wait('MAX2_REPAIR_STAGE_READBACK_UNCONFIRMED');
  return {kind:'MAX2_REPAIR_REVISION_STAGED',marker:draft.marker,ownerStopPreserved:true,newOwnerGrantRequired:true,
    authorizationGranted:false,cloudFallbackAllowed:false,releaseAuthorized:false};
 }catch{return wait('MAX2_REPAIR_STAGE_UNCONFIRMED');}
}


// Only called from the existing owner-authenticated autonomy API.
// Return no archived code, raw credentials or full job snapshot.
export async function handleMax2RepairOwnerRequest(request,env,{fetchImpl=fetch}={}){
 const response=(value,status=200,headers={})=>Response.json(value,{status,headers:{'cache-control':'no-store',...headers}});
 try{
  if(request.method!=='POST')return response({ok:false,code:'METHOD_NOT_ALLOWED'},405,{allow:'POST'});
  if(env?.MEL_MAX2_REPAIR_STAGING_ENABLED!=='true')return response({ok:false,...wait('MAX2_REPAIR_STAGING_DISABLED')},409);
  const limit=256*1024;
  if(Number(request.headers.get('content-length')||0)>limit)return response({ok:false,code:'MAX2_REPAIR_REQUEST_TOO_LARGE'},413);
  const reader=request.body?.getReader();
  if(!reader)return response({ok:false,code:'MAX2_REPAIR_REQUEST_REQUIRED'},400);
  const chunks=[];let total=0;
  while(true){
   const {done,value}=await reader.read();if(done)break;
   total+=value.byteLength;if(total>limit){await reader.cancel();return response({ok:false,code:'MAX2_REPAIR_REQUEST_TOO_LARGE'},413);}
   chunks.push(value);
  }
  const buffer=new Uint8Array(total);let offset=0;
  for(const chunk of chunks){buffer.set(chunk,offset);offset+=chunk.byteLength;}
  let body;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer));}catch{return response({ok:false,code:'MAX2_REPAIR_REQUEST_INVALID'},400);}
  if(!body||!id(body.jobId)||!['draft','preview','stage'].includes(body.action))
   return response({ok:false,code:'MAX2_REPAIR_REQUEST_INVALID'},400);
  if(body.action==='stage'){
   const result=await stageMax2RepairRevision({env,jobId:body.jobId,confirmation:body.confirmation,council:body.council,
    handoff:body.handoff,reply:body.reply,attestation:body.attestation,fetchImpl});
   return response({ok:result.kind==='MAX2_REPAIR_REVISION_STAGED',...result},result.kind==='MAX2_REPAIR_REVISION_STAGED'?200:409);
  }
  const {D1DevJobRepository}=await import('../dev/d1-dev-job-repository.js');
  const job=await new D1DevJobRepository(env.DB).get(body.jobId);
  if(!job||job.requested_by!=='mel-autonomy'||job.status!=='REPAIR_REQUIRED')return response({ok:false,...wait('MAX2_REPAIR_STAGE_SOURCE_REQUIRED')},409);
  if(body.action==='draft'){
   const {prepareMax2RepairReviewDraft}=await import('./max2-repair-evidence.js');
   const result=await prepareMax2RepairReviewDraft({job,env,council:body.council,localFocus:body.localFocus,fetchImpl});
   const ok=result.kind==='MAX2_REPAIR_TEACHER_DRAFT_READY';
   return response({ok,...result},ok?200:409);
  }
  const draft=await prepareMax2RepairRevision({job,env,council:body.council,handoff:body.handoff,reply:body.reply,attestation:body.attestation,fetchImpl});
  if(draft.kind!=='MAX2_REPAIR_REVISION_PREPARED')return response({ok:false,...draft},409);
  const row=await env.DB.prepare('SELECT status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first();
  const c=JSON.parse(row?.metadata_json||'{}');
  const stopped=row?.status==='PAUSED'&&c.paused===true&&c.max_autonomy===false&&c.owner_stopped===true&&!c.max2_cutover&&!c.repair&&!c.repair_invalid;
  return response({ok:true,kind:draft.kind,marker:draft.marker,ownerControlVersion:c.owner_control_version??null,
   ownerStopObserved:stopped,newOwnerGrantRequired:true,authorizationGranted:false,cloudFallbackAllowed:false,releaseAuthorized:false});
 }catch{return response({ok:false,...wait('MAX2_REPAIR_OWNER_REQUEST_UNCONFIRMED')},409);}
}
