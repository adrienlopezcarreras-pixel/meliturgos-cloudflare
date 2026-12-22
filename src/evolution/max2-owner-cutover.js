// Single-mission MAX2 pilot authorization. The owner-facing API must pass the
// existing authenticated launch gate; this record is not a second control table.
import { verifyMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';
import { AUTONOMY_RUNTIME_LEASE_KEY } from './autonomy-runtime-lease.js';
import { MAINTENANCE_FENCE_ID } from '../maintenance/maintenance-gate.js';
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const ID=/^[A-Za-z0-9_.:-]{1,180}$/;
const exact=(v,re)=>typeof v==='string'&&re.test(v);
const pos=v=>Number.isSafeInteger(v)&&v>0;
const model=v=>v&&typeof v==='object'&&typeof v.model==='string'&&v.model.startsWith('@cf/')&&v.model.length<=120&&
 pos(v.outputLimit)&&v.outputLimit<=8192&&pos(v.reservedNeurons)&&v.reservedNeurons<=5400;
const spec=v=>({model:v.model,outputLimit:v.outputLimit,reservedNeurons:v.reservedNeurons});
export const isMax2LocalModelSpec=v=>Boolean(v&&typeof v==='object'&&
 exact(v.model,/^[A-Za-z0-9_.:/-]{1,120}$/)&&!(/cloud/i.test(v.model))&&exact(v.modelDigest,DIGEST)&&exact(v.deviceId,ID)&&
 pos(v.outputLimit)&&v.outputLimit<=512&&v.reservedNeurons===undefined);
const localSpec=v=>({model:v.model,modelDigest:v.modelDigest,deviceId:v.deviceId,outputLimit:v.outputLimit});
function common(v){
 if(!(v&&exact(v.jobId,ID)&&exact(v.candidateSha,SHA)&&exact(v.workerSha,SHA)&&exact(v.teacherRequestId,ID)&&
 exact(v.safetyReviewDigest,DIGEST)&&Array.isArray(v.modelSpecs)&&v.modelSpecs.length===2))return false;
 if(v.missionDecomposition!==undefined&&(typeof v.missionDecomposition!=='boolean'||v.executionPolicy!=='LOCAL_ONLY'))return false;
 if(v.executionPolicy==='LOCAL_ONLY')return (v.repairRevisionDigest===undefined||exact(v.repairRevisionDigest,DIGEST))&&(v.localPublication===undefined||typeof v.localPublication==='boolean')&&v.modelSpecs.every(isMax2LocalModelSpec)&&isMax2LocalModelSpec(v.implementationSpec)&&
 v.modelSpecs[0].model.toLowerCase()!==v.modelSpecs[1].model.toLowerCase()&&v.modelSpecs[0].modelDigest!==v.modelSpecs[1].modelDigest&&
 v.modelSpecs[0].deviceId===v.modelSpecs[1].deviceId&&v.modelSpecs[0].deviceId===v.implementationSpec.deviceId;
 return v.executionPolicy==='METERED_CLOUD'&&v.repairRevisionDigest===undefined&&v.localPublication===undefined&&v.modelSpecs.every(model)&&
 v.modelSpecs[0].model!==v.modelSpecs[1].model&&model(v.implementationSpec)&&
 [...v.modelSpecs,v.implementationSpec].reduce((n,s)=>n+s.reservedNeurons,0)<=5400;
}
function fields(v){const map=v.executionPolicy==='LOCAL_ONLY'?localSpec:spec;
 return {jobId:v.jobId,candidateSha:v.candidateSha,workerSha:v.workerSha,teacherRequestId:v.teacherRequestId,
 safetyReviewDigest:v.safetyReviewDigest,executionPolicy:v.executionPolicy,...(v.missionDecomposition===true?{missionDecomposition:true}:{}),...(v.repairRevisionDigest!==undefined?{repairRevisionDigest:v.repairRevisionDigest}:{}),...(v.executionPolicy==='LOCAL_ONLY'?{localPublication:v.localPublication===true}:{}),modelSpecs:v.modelSpecs.map(map),implementationSpec:map(v.implementationSpec)};}
export function normalizeMax2CutoverRequest(v){
 if(v?.schema!=='mel.max2.cutover-request/v1'||v.confirm!==true||!common(v)||!Number.isSafeInteger(v.ttlMinutes)||v.ttlMinutes<5||v.ttlMinutes>120)return null;
 return {...fields(v),ttlMinutes:v.ttlMinutes};
}
export function normalizeMax2OwnerCutover(v){
 if(v?.schema!=='mel.max2.owner-cutover/v1'||!common(v)||!pos(v.ownerControlVersion)||!exact(v.launchGateDigest,DIGEST)||
 !pos(v.approvedAt)||!pos(v.expiresAt)||v.expiresAt<=v.approvedAt||v.expiresAt-v.approvedAt>120*60_000)return null;
 return {schema:v.schema,...fields(v),ownerControlVersion:v.ownerControlVersion,launchGateDigest:v.launchGateDigest,
 approvedAt:v.approvedAt,expiresAt:v.expiresAt};
}
export function sealMax2OwnerCutover(request,control,{approvedAt=control.updated_at}={}){
 return normalizeMax2OwnerCutover({schema:'mel.max2.owner-cutover/v1',...fields(request),
 ownerControlVersion:control.owner_control_version,launchGateDigest:control.launch_gate_digest,
 approvedAt,expiresAt:approvedAt+request.ttlMinutes*60_000});
}
// A damaged MAX2 journal is not proof of an untouched legacy mission.
// Empty arrays remain compatible with clean candidate initialization.
const hasReceiptHistory=v=>v!=null&&(!Array.isArray(v)||v.length>0);
export function isMax2ReceiptMission(job){
 const j=job?.result_json,dag=j?.work_dag;
 return Boolean(j?.max2_repair_revision!=null||hasReceiptHistory(j?.max2_repair_archive)||dag?.max2_authority||
 ['LOCAL_ONLY','METERED_CLOUD'].includes(dag?.max2_execution_policy)||
 (Array.isArray(dag?.nodes)&&dag.nodes.some(n=>n?.local_receipt||n?.payload?.schema==='mel.max2.receipt-step/v1'))||
 j?.implementation_proposal?.max2_receipt_proof||j?.bridge_preparation?.max2_receipt_proof||j?.max2_implementation_intent||
 hasReceiptHistory(j?.max2_local_journal)||hasReceiptHistory(j?.max2_provider_journal));
}
function jobMatches(job,grant){
 const b=job?.result_json?.teacher_bridge;
 return job?.id===grant.jobId&&job.requested_by==='mel-autonomy'&&b?.status==='ANSWERED'&&
 b.request?.request_id===grant.teacherRequestId&&b.review?.request_id===grant.teacherRequestId&&
 b.review?.verdict==='APPROVE_PLAN'&&b.review?.development_allowed===true&&
 b.request?.candidate?.branch==='candidate/mel-clean-autonomy'&&b.request?.candidate?.sha===grant.candidateSha;
}
export function canAuthorizeMax2Pilot(job,request){
 return request?.repairRevisionDigest===undefined&&jobMatches(job,request)&&job.status==='TEACHER_APPROVED'&&!isMax2ReceiptMission(job)&&
 !job.result_json?.work_dag&&!job.result_json?.implementation_proposal&&!job.result_json?.bridge_preparation&&
 !job.result_json?.bridge_preparation_attempt&&!job.result_json?.mentor_proposal_checkpoint&&
 !job.result_json?.candidate_ci_failure&&!job.result_json?.repair_cycle&&!job.result_json?.runtime_retry;
}
export async function canAuthorizeMax2RepairPilot(job,request){
 if(!jobMatches(job,request)||job.status!=='TEACHER_APPROVED'||!request?.repairRevisionDigest||
    job.result_json?.work_dag||job.result_json?.implementation_proposal||job.result_json?.bridge_preparation||
    hasReceiptHistory(job.result_json?.max2_local_journal)||hasReceiptHistory(job.result_json?.max2_provider_journal)||
    job.result_json?.max2_implementation_intent||job.result_json?.candidate_ci_failure||job.result_json?.repair_cycle||job.result_json?.runtime_retry)return false;
 return verifyMax2RepairGrantBinding(job,request);
}
async function verifyMax2RepairGrantBinding(job,grant){
 try{
  const j=job?.result_json,m=j?.max2_repair_revision,archive=j?.max2_repair_archive,b=j?.teacher_bridge;
  // Absent or empty arrays are clean; malformed archives and revision markers
  // must never be treated as an ordinary initial grant.
  if(archive!=null&&!Array.isArray(archive))return false;
  if(m==null&&!hasReceiptHistory(archive))return grant.repairRevisionDigest===undefined;
  if(!m||m.schema!=='mel.max2.repair-revision/v1'||grant.executionPolicy!=='LOCAL_ONLY'||m.executionPolicy!==grant.executionPolicy||
     m.revisionDigest!==grant.repairRevisionDigest||!exact(m.revisionDigest,DIGEST)||m.jobId!==grant.jobId||
     m.candidateSha!==grant.candidateSha||m.teacherRequestId!==grant.teacherRequestId||
     !pos(m.attempt)||!Array.isArray(archive)||archive.length!==m.attempt||archive.length>8||
     ![m.repairEvidenceDigest,m.externalDigest,m.reviewAnswerDigest,m.packetDigest,m.requestDigest,m.teacherKeyId,m.teacherAttestationDigest,m.archiveDigest].every(v=>exact(v,DIGEST)))return false;
  const {revisionDigest,...marker}=m;
  if(await hash(marker)!==revisionDigest)return false;
  let previousDigest=null;
  for(let i=0;i<archive.length;i++){
   const entry=archive[i];
   if(entry?.schema!=='mel.max2.repair-archive/v1'||entry.attempt!==i+1||entry.previousDigest!==previousDigest||
      entry.snapshot?.id!==job.id||await hash(entry.snapshot)!==entry.snapshotDigest||
      await hash({schema:entry.schema,attempt:entry.attempt,previousDigest:entry.previousDigest,snapshotDigest:entry.snapshotDigest})!==entry.archiveDigest)return false;
   previousDigest=entry.archiveDigest;
  }
  if(previousDigest!==m.archiveDigest||archive.at(-1).snapshot.updated_at!==m.sourceRevision||
     b.evidence?.repairRevisionDigest!==m.revisionDigest||b.review?.provenance?.source!=='MAX2_PINNED_TEACHER_SIGNATURE'||
     b.review.provenance.teacherKeyId!==m.teacherKeyId||b.review.provenance.reviewAnswerDigest!==m.reviewAnswerDigest||
     b.request?.spec?.repair_evidence_digest!==m.repairEvidenceDigest||b.request.spec.external_failure_digest!==m.externalDigest||
     b.request.spec.execution_policy!==m.executionPolicy||b.request.spec.attempt!==m.attempt||
     b.request.target_sha!==m.candidateSha||b.review.target_sha!==m.candidateSha||
     await hash(b.request)!==m.requestDigest)return false;
  return await hash({schema:'mel.max2.repair-review-answer/v1',jobId:job.id,jobRevision:m.sourceRevision,
   repairEvidenceDigest:m.repairEvidenceDigest,externalDigest:m.externalDigest,packetDigest:m.packetDigest,
   requestId:m.teacherRequestId,targetSha:m.candidateSha,verdict:b.review.verdict,feedback:b.review.feedback})===m.reviewAnswerDigest;
 }catch{return false;}
}
// A local grant whose owner, SHA and launch gate are unchanged is not a
// revocation when only its wall clock has elapsed. Malformed, stopped,
// paused, repaired or cloud grants still occupy the mandate.
export function max2CutoverClockExpiredOnly(raw,rowStatus,now=Date.now()){
 const grant=normalizeMax2OwnerCutover(raw?.max2_cutover);
 if(!grant||grant.executionPolicy!=='LOCAL_ONLY'||grant.repairRevisionDigest!==undefined||!Number.isSafeInteger(now))return false;
 const authority=['RUNNING','MAX_AUTONOMY'].includes(String(rowStatus||''))&&raw.paused===false&&raw.max_autonomy===true&&
  (raw.owner_stopped===undefined||raw.owner_stopped===false)&&raw.repair==null&&raw.repair_invalid!==true&&
  raw.owner_control_version===grant.ownerControlVersion&&raw.launch_approved_sha===grant.workerSha&&
  raw.launch_gate_digest===grant.launchGateDigest&&now>=grant.approvedAt;
 return authority&&!raw.max2_release_reauthorization_required&&now>=grant.expiresAt;
}
export async function readMax2OwnerCutover(db,job,{now=Date.now(),required=false}={}){
 const unavailable={selected:isMax2ReceiptMission(job)||required,allowed:false,code:'MAX2_CONTROL_UNAVAILABLE'};
 if(!job?.id||!db?.prepare)return unavailable;
 try{
  const row=await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first();
  return await max2OwnerCutoverFromRow(row,job,{now,required});
 }catch{return unavailable;}
}

export async function max2OwnerCutoverFromRow(row,job,{now=Date.now(),required=false}={}){
 const marked=isMax2ReceiptMission(job);
 const wait=(code,selected=marked||required)=>({selected,allowed:false,code});
 if(!job?.id)return wait('MAX2_CONTROL_UNAVAILABLE');
 try{
  const raw=JSON.parse(row?.metadata_json||'{}'),stored=raw.max2_cutover;
  // An explicitly required MAX2 handoff must never return the legacy lane.
  const selected=required||marked||stored?.jobId===job.id;
  if(!selected)return {selected:false,allowed:false,code:null};
  const grant=normalizeMax2OwnerCutover(stored);
  if(!grant||!jobMatches(job,grant)||!await verifyMax2RepairGrantBinding(job,grant))return wait('MAX2_OWNER_CUTOVER_REQUIRED',true);
  if(!['RUNNING','MAX_AUTONOMY'].includes(row?.status)||raw.paused!==false||raw.max_autonomy!==true||
    (raw.owner_stopped!==undefined&&raw.owner_stopped!==false)||raw.repair!=null||raw.repair_invalid===true||
    raw.owner_control_version!==grant.ownerControlVersion||raw.launch_approved_sha!==grant.workerSha||
    raw.launch_gate_digest!==grant.launchGateDigest||now<grant.approvedAt||now>=grant.expiresAt)
    return {...wait('MAX2_OWNER_CUTOVER_EXPIRED_OR_REVOKED',true),...(max2CutoverClockExpiredOnly(raw,row?.status,now)?{expiredOnly:true}:{})};
  return {selected:true,allowed:true,grant,controlRow:row};
 }catch{return wait('MAX2_CONTROL_UNAVAILABLE');}
}
// Same job, same owner authority, new 120-minute window at most. Never a new
// mission, model, SHA or publication right. The PC must still be the paired device.
export async function refreshExpiredMax2OwnerCutover(db,job,{env,now=Date.now(),leaseOwner,deviceId,workerSha,policy,signal}={}){
 const fail=code=>({ok:false,code});
 if(signal?.aborted||job?.status!=='TEACHER_APPROVED'||!Number.isSafeInteger(job.updated_at)||!policy||!workerSha)return fail('MAX2_RUNTIME_AUTHORITY_REQUIRED');
 if(!db?.prepare||!job?.id||typeof leaseOwner!=='string'||!leaseOwner.trim()||typeof deviceId!=='string'||!deviceId)return fail('MAX2_OWNER_CUTOVER_EXPIRED_OR_REVOKED');
 if(!await verifyMax2AutonomyLeaseFence({db,owner:leaseOwner,now}))return fail('MAX2_RUNTIME_AUTHORITY_REQUIRED');
 let row;
 try{row=await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first();}
 catch{return fail('MAX2_CONTROL_UNAVAILABLE');}
 let raw;
 try{raw=JSON.parse(row?.metadata_json||'{}');}catch{return fail('MAX2_OWNER_CUTOVER_EXPIRED_OR_REVOKED');}
 const grant=normalizeMax2OwnerCutover(raw?.max2_cutover);
 if(!grant||!max2CutoverClockExpiredOnly(raw,row?.status,now)||!jobMatches(job,grant)||!await verifyMax2RepairGrantBinding(job,grant))return fail('MAX2_OWNER_CUTOVER_EXPIRED_OR_REVOKED');
 if([...(grant.modelSpecs||[]),grant.implementationSpec].some(spec=>spec?.deviceId!==deviceId))return fail('MAX2_REVIEW_DEVICE_CHANGED');
 // Only an existing one-click delegation can resume automatically. A manual
 // approval keeps the explicit time limit chosen by its owner.
 const review=raw.max2_one_click_review;
 // A signed package keeps precisely its original mission. The same
 // compare-and-swap below protects both clocks from concurrent heartbeats.
 if(grant.localPublication){
  const {signedPackageReviewMatches}=await import('./max2-candidate-qualification.js');
  if(!await signedPackageReviewMatches(env,raw,grant,job))return fail('MAX2_RUNTIME_AUTHORITY_REQUIRED');
 }
 if(review?.schema!=='mel.max2.one-click-review/v1'||grant.workerSha!==workerSha||
    review.workerSha!==workerSha||review.jobId!==job.id||review.ownerControlVersion!==grant.ownerControlVersion||
    review.launchGateDigest!==grant.launchGateDigest||review.candidateSha!==grant.candidateSha||
    review.teacherRequestId!==grant.teacherRequestId||await hash(review)!==grant.safetyReviewDigest||
    JSON.stringify(review.policy)!==JSON.stringify(policy)||JSON.stringify(policy.modelSpecs)!==JSON.stringify(grant.modelSpecs)||
    !matchesOneClickImplementationPin(policy,review,grant)||signal?.aborted)
    return fail('MAX2_RUNTIME_AUTHORITY_REQUIRED');
 const span=grant.expiresAt-grant.approvedAt;
 const nextGrant=normalizeMax2OwnerCutover({...grant,approvedAt:now,expiresAt:now+span});
 if(!nextGrant)return fail('MAX2_OWNER_CUTOVER_EXPIRED_OR_REVOKED');
 const updatedAt=Math.max(now,Number(raw.updated_at||0)+1);
 const next={...raw,updated_at:updatedAt,max2_cutover:nextGrant};
 const result=await db.prepare('UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id=? AND last_seen=? AND status=? AND metadata_json=?'+
  ' AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen>?)'+
  " AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND COALESCE(upper(status),'') NOT IN ('CLEAR','RUNNING'))"+
  " AND EXISTS (SELECT 1 FROM dev_jobs WHERE id=? AND status='TEACHER_APPROVED' AND updated_at=? AND requested_by='mel-autonomy')")
  .bind(updatedAt,JSON.stringify(next),'mel-autonomy-control',row.last_seen,row.status,row.metadata_json,
    AUTONOMY_RUNTIME_LEASE_KEY,'LEASED:'+leaseOwner,now,MAINTENANCE_FENCE_ID,job.id,job.updated_at).run();
 if(Number(result?.meta?.changes??result?.changes??0)!==1)return fail('MAX2_OWNER_CUTOVER_EXPIRED_OR_REVOKED');
 return {ok:true,grant:nextGrant};
}
// Renewal preserves the exact reviewed pin; it never runs the selector again.
export function matchesOneClickImplementationPin(policy,review,grant){
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 if(!policy||!review||!grant)return false;
 if((policy.missionDecomposition===true)!==(grant.missionDecomposition===true))return false;
 const selected=review.selectedImplementationSpec;
 if(policy.adaptiveImplementation===true&&!grant.localPublication){
  return isMax2LocalModelSpec(selected)&&Array.isArray(policy.modelSpecs)&&
   policy.modelSpecs.some(s=>same(s,selected))&&same(selected,grant.implementationSpec);
 }
 return selected===undefined&&same(policy.implementationSpec,grant.implementationSpec);
}
async function hash(value){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))].map(b=>b.toString(16).padStart(2,'0')).join('');}
// Bridge publication is not permission to apply code. Check the same
// persisted approval and exact bytes at dispatch, atomic claim and precommit.
export async function verifyMax2BridgeAuthorization(db,job,{now=Date.now(),requireLocal=false,env=null}={}){
 if(!isMax2ReceiptMission(job)){
  if(requireLocal&&job?.requested_by==='mel-autonomy')return {allowed:false,selected:true,code:'MAX2_LEGACY_BRIDGE_RETIRED'};
  return {allowed:true,selected:false};
 }
 try{
  const auth=await readMax2OwnerCutover(db,job,{now});
  if(!auth.allowed)return auth;
  const g=auth.grant,j=job.result_json,dag=j.work_dag,a=dag?.max2_authority,p=j.implementation_proposal,b=j.bridge_preparation;
  if(requireLocal&&g.executionPolicy!=='LOCAL_ONLY')return {selected:true,allowed:false,code:'MAX2_LOCAL_ONLY_REQUIRED'};
  if(g.executionPolicy==='LOCAL_ONLY'&&!g.localPublication)return {selected:true,allowed:false,code:'MAX2_LOCAL_BRIDGE_PUBLICATION_NOT_QUALIFIED'};
  const binding=a?.schema==='mel.max2.dag-authority/v1'&&a.jobId===g.jobId&&a.candidateSha===g.candidateSha&&
   a.workerSha===g.workerSha&&a.ownerControlVersion===g.ownerControlVersion&&a.teacherRequestId===g.teacherRequestId&&a.executionPolicy===g.executionPolicy;
  const proof=p?.max2_receipt_proof,receipt=b?.max2_receipt_proof;
  if(!binding||dag.status!=='COMPLETED'||!Array.isArray(dag.nodes)||!dag.nodes.length||!dag.nodes.every(n=>n.status==='COMPLETED')||
    proof?.schema!=='mel.max2.planning-publication/v1'||proof.dagDigest!==dag.integrity_sha256||proof.dagId!==dag.id||
    p.status!=='READY'||p.candidate_sha!==g.candidateSha||p.teacher_request_id!==g.teacherRequestId||
    b?.status!=='READY'||b.candidate_sha!==g.candidateSha||b.teacher_request_id!==g.teacherRequestId||
    receipt?.schema!=='mel.max2.bridge-publication/v1'||receipt.planDigest!==await hash(p)||
    receipt.publicationDigest!==await hash({files:job.files_json,tests:job.tests_json})||
    b.production_deploy_allowed!==false||b.human_release_approval_required!==true)
    return {selected:true,allowed:false,code:'MAX2_BRIDGE_RECEIPT_UNVERIFIED'};
  if(g.executionPolicy==='LOCAL_ONLY'){
   const {verifyMax2LocalPublicationReceipts}=await import('./max2-local-publication-proof.js');
   const localProof=await verifyMax2LocalPublicationReceipts(db,job,g);
   if(!localProof.ok)return {selected:true,allowed:false,code:localProof.code};
   if(requireLocal&&env?.DB===db){
    const {qualifyDeliveryBridge}=await import('./max2-candidate-qualification.js');
    if(await qualifyDeliveryBridge(env,auth,job,now))
     return {...auth,localProofVerified:true,delivery:true,releaseAuthorized:false};
   }
   // A historical one-draft authorization still stops here.
   return {selected:true,allowed:false,code:'MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED',localProofVerified:true};
  }
  return auth;
 }catch{return {selected:true,allowed:false,code:'MAX2_BRIDGE_RECEIPT_UNVERIFIED'};}
}
