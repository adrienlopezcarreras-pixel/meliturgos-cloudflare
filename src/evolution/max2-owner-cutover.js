// Single-mission MAX2 pilot authorization. The owner-facing API must pass the
// existing authenticated launch gate; this record is not a second control table.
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
 if(v.executionPolicy==='LOCAL_ONLY')return (v.localPublication===undefined||typeof v.localPublication==='boolean')&&v.modelSpecs.every(isMax2LocalModelSpec)&&isMax2LocalModelSpec(v.implementationSpec)&&
 v.modelSpecs[0].model.toLowerCase()!==v.modelSpecs[1].model.toLowerCase()&&v.modelSpecs[0].modelDigest!==v.modelSpecs[1].modelDigest&&
 v.modelSpecs[0].deviceId===v.modelSpecs[1].deviceId&&v.modelSpecs[0].deviceId===v.implementationSpec.deviceId;
 return v.executionPolicy==='METERED_CLOUD'&&v.localPublication===undefined&&v.modelSpecs.every(model)&&
 v.modelSpecs[0].model!==v.modelSpecs[1].model&&model(v.implementationSpec)&&
 [...v.modelSpecs,v.implementationSpec].reduce((n,s)=>n+s.reservedNeurons,0)<=5400;
}
function fields(v){const map=v.executionPolicy==='LOCAL_ONLY'?localSpec:spec;
 return {jobId:v.jobId,candidateSha:v.candidateSha,workerSha:v.workerSha,teacherRequestId:v.teacherRequestId,
 safetyReviewDigest:v.safetyReviewDigest,executionPolicy:v.executionPolicy,...(v.executionPolicy==='LOCAL_ONLY'?{localPublication:v.localPublication===true}:{}),modelSpecs:v.modelSpecs.map(map),implementationSpec:map(v.implementationSpec)};}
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
export function sealMax2OwnerCutover(request,control){
 return normalizeMax2OwnerCutover({schema:'mel.max2.owner-cutover/v1',...fields(request),
 ownerControlVersion:control.owner_control_version,launchGateDigest:control.launch_gate_digest,
 approvedAt:control.updated_at,expiresAt:control.updated_at+request.ttlMinutes*60_000});
}
export function isMax2ReceiptMission(job){
 const j=job?.result_json;
 return Boolean(j?.max2_repair_revision||j?.max2_repair_archive?.length||j?.work_dag?.max2_authority||j?.work_dag?.nodes?.some?.(n=>n?.payload?.schema==='mel.max2.receipt-step/v1')||
 j?.implementation_proposal?.max2_receipt_proof||j?.bridge_preparation?.max2_receipt_proof||j?.max2_implementation_intent||
 j?.max2_local_journal?.length||j?.max2_provider_journal?.length);
}
function jobMatches(job,grant){
 const b=job?.result_json?.teacher_bridge;
 return job?.id===grant.jobId&&job.requested_by==='mel-autonomy'&&b?.status==='ANSWERED'&&
 b.request?.request_id===grant.teacherRequestId&&b.review?.request_id===grant.teacherRequestId&&
 b.review?.verdict==='APPROVE_PLAN'&&b.review?.development_allowed===true&&
 b.request?.candidate?.branch==='candidate/mel-clean-autonomy'&&b.request?.candidate?.sha===grant.candidateSha;
}
export function canAuthorizeMax2Pilot(job,request){
 return jobMatches(job,request)&&job.status==='TEACHER_APPROVED'&&!isMax2ReceiptMission(job)&&
 !job.result_json?.work_dag&&!job.result_json?.implementation_proposal&&!job.result_json?.bridge_preparation&&
 !job.result_json?.bridge_preparation_attempt&&!job.result_json?.mentor_proposal_checkpoint&&
 !job.result_json?.candidate_ci_failure&&!job.result_json?.repair_cycle&&!job.result_json?.runtime_retry;
}
export async function readMax2OwnerCutover(db,job,{now=Date.now(),required=false}={}){
 const marked=isMax2ReceiptMission(job);
 const wait=(code,selected=marked||required)=>({selected,allowed:false,code});
 if(!job?.id||!db?.prepare)return wait('MAX2_CONTROL_UNAVAILABLE');
 try{
  const row=await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first();
  const raw=JSON.parse(row?.metadata_json||'{}'),stored=raw.max2_cutover;
  const selected=marked||stored?.jobId===job.id;
  if(!selected)return {selected:false,allowed:false,code:null};
  const grant=normalizeMax2OwnerCutover(stored);
  if(!grant||!jobMatches(job,grant))return wait('MAX2_OWNER_CUTOVER_REQUIRED',true);
  if(!['RUNNING','MAX_AUTONOMY'].includes(row?.status)||raw.paused!==false||raw.max_autonomy!==true||
    (raw.owner_stopped!==undefined&&raw.owner_stopped!==false)||raw.repair!=null||raw.repair_invalid===true||
    raw.owner_control_version!==grant.ownerControlVersion||raw.launch_approved_sha!==grant.workerSha||
    raw.launch_gate_digest!==grant.launchGateDigest||now<grant.approvedAt||now>=grant.expiresAt)
    return wait('MAX2_OWNER_CUTOVER_EXPIRED_OR_REVOKED',true);
  return {selected:true,allowed:true,grant,controlRow:row};
 }catch{return wait('MAX2_CONTROL_UNAVAILABLE');}
}
async function hash(value){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))].map(b=>b.toString(16).padStart(2,'0')).join('');}
// Bridge publication is not permission to apply code. Check the same
// persisted approval and exact bytes at dispatch, atomic claim and precommit.
export async function verifyMax2BridgeAuthorization(db,job,{now=Date.now()}={}){
 if(!isMax2ReceiptMission(job))return {allowed:true,selected:false};
 try{
  const auth=await readMax2OwnerCutover(db,job,{now});
  if(!auth.allowed)return auth;
  const g=auth.grant,j=job.result_json,dag=j.work_dag,a=dag?.max2_authority,p=j.implementation_proposal,b=j.bridge_preparation;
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
   // Even verified candidate bytes are not a live qualification or release.
   return {selected:true,allowed:false,code:'MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED',localProofVerified:true};
  }
  return auth;
 }catch{return {selected:true,allowed:false,code:'MAX2_BRIDGE_RECEIPT_UNVERIFIED'};}
}
