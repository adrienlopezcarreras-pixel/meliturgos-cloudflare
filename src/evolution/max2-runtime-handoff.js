import {authorizedPackage} from './max2-candidate-qualification.js';
// Existing runtime calls this only for its selected canonical job. No new
// scheduler, endpoint, lease, provider meter or production deployment.
import { verifyMax2BridgeAuthorization,readMax2OwnerCutover,max2OwnerCutoverFromRow,isMax2ReceiptMission,refreshExpiredMax2OwnerCutover } from './max2-owner-cutover.js';
import {inspectMax2RepairEvidence} from './max2-repair-evidence.js';
import { validMax2LeaseRows } from './max2-runtime-lease-fence.js';
import { readMax2OneClickPolicy } from './max2-one-click-policy.js';
import { isMax2LocalMission, readMax2LocalReadiness } from './max2-local-only-policy.js';
import {isMax2LocalTeacherApproval} from './max2-preteacher-admission.js';
import { localPcModelReady } from '../models/local-pc-model.js';
import { reusablePackage,runApprovedMax2MissionTick } from './autonomy-bridge-preparer.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { MAX2_RETIRED, max2ProductionRetired, max2LegacyExecutionRetired } from './max2-retirement.js';
export { MAX2_RETIRED, max2ProductionRetired, max2LegacyExecutionRetired } from './max2-retirement.js';
// A review at the end of a planning-only grant has no external response
// pending. Expose only a reason code. Never forward the model output.
export function max2RuntimeWaitCode(result,grant){
 if(result?.code)return result.code;
 const reviewed=result?.kind==='MAX2_LOCAL_PLANNING_QUALITY_VALIDATED'&&
  grant?.executionPolicy==='LOCAL_ONLY'&&grant.localPublication===false&&
  result.jobId===grant.jobId&&result.candidateSha===grant.candidateSha&&
  result.proposalPersisted===false&&result.activationAuthorized===false&&
  result.releaseAuthorized===false&&result.cloudFallbackAllowed===false;
 return reviewed?'MAX2_LOCAL_PLANNING_ONLY_COMPLETE':null;
}
function buildSha(env){
 try{const sha=String(env?.MEL_DEPLOYED_GIT_SHA||(typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'')).toLowerCase();
 return /^[a-f0-9]{40}$/.test(sha)?sha:'';}catch{return '';}
}
// MAX1 is retired in built Workers and cannot be selected explicitly.
// Unconfigured source-only fixtures retain historical test compatibility;
// no deployed Worker may fall back to that lane on a missing/invalid flag.
function builtWorker(){return typeof MEL_DEPLOYED_GIT_SHA!=='undefined';}
// Explicit isolated-preview markers also require MAX2, including source runners
// that lack the compile-time Worker SHA. Only unconfigured fixtures retain compatibility.
export const max2OnlyRuntime=env=>builtWorker()||env?.MEL_RUNTIME_ENV==='preview'||env?.MEL_PREVIEW_ISOLATED==='true'||env?.MEL_AUTONOMY_ENGINE!=null;
export function max2OnlyDisabledReason(env){
 if(max2LegacyExecutionRetired(env))return MAX2_RETIRED;
 if(!max2OnlyRuntime(env))return null;
 if(env?.MEL_AUTONOMY_ENGINE!=='MAX2_ONLY')return 'MAX1_RETIRED_MAX2_CONFIGURATION_REQUIRED';
 if(env.MEL_MAX2_RUNTIME_ENABLED!=='true')return 'MAX2_RUNTIME_DISABLED';
 if(env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true')return 'MAX2_LOCAL_RUNTIME_DISABLED';
 return null;
}
export async function runMax2RuntimeHandoff({env,job,runtimeLeaseOwner,signal,fetchImpl=fetch}={}){
 if(max2LegacyExecutionRetired(env))return {handled:true,kind:'WAIT',code:MAX2_RETIRED,advanced:false,
  releaseAuthorized:false,cloudFallbackAllowed:false};
 const enabled=env?.MEL_MAX2_RUNTIME_ENABLED==='true';
 // Green PC and persisted local evidence are a veto on the legacy lane
 // even when a deployment forgot to enable the MAX2 pilot. Never reinterpret
 // a missing flag or grant as permission for the old cloud Council.
 const only=max2OnlyRuntime(env);
 const localRequired=isMax2LocalMission(env,job);
 let selection=await readMax2OwnerCutover(env?.DB,job,{required:(enabled||localRequired||only)&&Boolean(job?.id)});
 if(!selection.selected&&!only)return {handled:false};
 const wait=code=>({handled:true,kind:'WAIT',code,advanced:false,releaseAuthorized:false,cloudFallbackAllowed:false});
 if(max2OnlyDisabledReason(env))return wait(max2OnlyDisabledReason(env));
 if(!enabled)return wait('MAX2_RUNTIME_DISABLED');
 if(!selection.allowed&&selection.expiredOnly&&runtimeLeaseOwner&&!signal?.aborted&&
    job?.status==='TEACHER_APPROVED'&&isMax2LocalTeacherApproval(job)&&readMax2OneClickPolicy(env)){
  const pc=await readMax2LocalReadiness(env,{requirePinnedModel:true}).catch(()=>null);
  if(pc?.ok&&!signal?.aborted){
   const refreshed=await refreshExpiredMax2OwnerCutover(env.DB,job,{env,leaseOwner:runtimeLeaseOwner,deviceId:pc.device_id,
    workerSha:buildSha(env),policy:readMax2OneClickPolicy(env),signal});
   if(refreshed.ok)selection=await readMax2OwnerCutover(env.DB,job,{required:true});
  }
 }
 if(!selection.allowed)return wait(localRequired&&env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true'?'MAX2_LOCAL_RUNTIME_DISABLED':selection.code);
 if(job.status==='REPAIR_REQUIRED'&&job.result_json?.max2_delivery_result?.decision==='ASK_LOCAL_COUNCIL'){
  const {consultValidationCouncil}=await import('./max2-validation-council.js');
  const advice=await consultValidationCouncil({env,job,runtimeLeaseOwner,signal,selection});
  if(advice)return advice;
 }
 if(isMax2ReceiptMission(job)&&(job.status==='REPAIR_REQUIRED'||
    (job.status==='READY_FOR_REVIEW'&&job.result_json?.dev_bridge?.needs_repair===true)||
    (job.status==='FAILED'&&(job.result_json?.candidate_ci_failure||job.result_json?.repair_cycle))))
  return {...wait('MAX2_REPAIR_REAUTHORIZATION_REQUIRED'),repairEvidence:await inspectMax2RepairEvidence(job)};
 if(job.status!=='TEACHER_APPROVED')return wait('MAX2_AWAITING_CANONICAL_RECONCILIATION');
 const grant=selection.grant,workerSha=buildSha(env),leaseOwner=runtimeLeaseOwner;
 if(workerSha!==grant.workerSha||!leaseOwner||signal?.aborted)return wait('MAX2_RUNTIME_AUTHORITY_REQUIRED');
 // A local grant permanently binds this mission to the paired PC. Never
 // call the cloud adapter even when the device goes offline. The local
 // step checks fresh idle resources before dispatch, not while observing.
 const localGrant=grant.executionPolicy==='LOCAL_ONLY';
 if(only&&!localGrant)return wait('MAX2_LOCAL_ONLY_REQUIRED');
 if(only&&grant.repairRevisionDigest===undefined&&!isMax2LocalTeacherApproval(job))return wait('MAX2_LOCAL_TEACHER_REVIEW_REQUIRED');
 const local=async(current=job)=>isMax2LocalMission(env,current)||(await localPcModelReady(env)).ok===true;
 if(localGrant&&env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true')return wait('MAX2_LOCAL_RUNTIME_DISABLED');
 const localPublication=localGrant&&grant.localPublication===true;
 if(grant.repairRevisionDigest!==undefined&&env.MEL_MAX2_REPAIR_RUNTIME_ENABLED!=='true')return wait('MAX2_REPAIR_RUNTIME_DISABLED');
 if(localPublication&&!await authorizedPackage(env,selection,job))return wait('MAX2_LOCAL_PUBLICATION_DISABLED');
 if(!localGrant&&await local())return wait('MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
 const repository=new D1DevJobRepository(env.DB);
 const same=JSON.stringify(grant);
 const verify=async(expected=null)=>{
  if(signal?.aborted||env.MEL_MAX2_RUNTIME_ENABLED!=='true'||buildSha(env)!==grant.workerSha||(localGrant&&env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true')||(grant.repairRevisionDigest!==undefined&&env.MEL_MAX2_REPAIR_RUNTIME_ENABLED!=='true'))return false;
  const rows=await repository.readMax2FenceRows(job.id).catch(()=>null);
  if(!rows||signal?.aborted||!validMax2LeaseRows({...rows,owner:leaseOwner,now:Date.now()}))return false;
  const current=rows.job;
  if(expected && JSON.stringify(current)!==JSON.stringify(expected))return false;
  if(!localGrant&&await local(current))return false;
  if(only&&grant.repairRevisionDigest===undefined&&!isMax2LocalTeacherApproval(current))return false;
  const live=await max2OwnerCutoverFromRow(rows.control,current);
  return live.allowed&&JSON.stringify(live.grant)===same&&(!localPublication||await authorizedPackage(env,live,current));
 };
 if(!await verify())return wait('MAX2_RUNTIME_AUTHORITY_REQUIRED');
 const verifyGrant=()=>verify();
 const authority={jobId:grant.jobId,candidateSha:grant.candidateSha,workerSha,ownerControlVersion:grant.ownerControlVersion,
  teacherRequestId:grant.teacherRequestId,leaseOwner,executionPolicy:grant.executionPolicy,
  ...(localGrant?{localPublication,modelSpecs:grant.modelSpecs,implementationSpec:grant.implementationSpec}:{}),
  verifyOwnerCutover:verifyGrant,verifyRuntimeFence:verifyGrant,signal};
 const before=await repository.get(job.id);
 // An explicitly delegated decomposition must not silently fall through
 // to the ordinary whole-mission planner before its receipt route is ready.
 if(grant.missionDecomposition===true){
  if(!localGrant||!await verify(before))return wait('MAX2_RUNTIME_AUTHORITY_REQUIRED');
  const decompositionAuthority={...authority,missionDecomposition:true};
  const options={env,job:before,authority:decompositionAuthority,modelSpecs:grant.modelSpecs};
  const {runMax2DecompositionPlanningTick,publishMax2DecompositionPlanningTick}=await import('./max2-mission-decomposition.js');
  const existing=before?.result_json?.max2_mission_decomposition;
  const result=existing||before?.result_json?.work_dag?.status==='COMPLETED'
   ?await publishMax2DecompositionPlanningTick(options)
   :await runMax2DecompositionPlanningTick(options);
  const after=await repository.get(job.id);
  if(!await verify())return wait('MAX2_RUNTIME_AUTHORITY_REQUIRED');
  const progress=j=>JSON.stringify([j?.result_json?.work_dag?.integrity_sha256,
   j?.result_json?.max2_mission_decomposition?.integrity_sha256,
   j?.result_json?.max2_decomposition_review?.planDigest,
   j?.result_json?.max2_decomposition_review?.receiptId]);
  return {...wait(result.code||'MAX2_DECOMPOSITION_PLANNING_PENDING'),kind:result.kind,
   advanced:progress(before)!==progress(after),releaseAuthorized:false,cloudFallbackAllowed:false};
 }
 // The local package already exists. Only observe the current release and
 // independent receipt check. This path can only wait, never enqueue,
 // authorize, claim, apply or rebuild a package. A future dispatch must
 // perform its own full validation, regardless of this diagnosis.
 if(localPublication&&before?.result_json?.bridge_preparation?.status==='READY'){
  let reason=null;
  try{
   const {inspectMax2PackageHead}=await import('./autonomy-implementation-planner.js');
   const head=await inspectMax2PackageHead(env,before.result_json.teacher_bridge,fetchImpl);
   if(head!==grant.candidateSha)reason='TEACHER_APPROVAL_CANDIDATE_SHA_STALE';
  }catch(error){
   reason=error?.code==='TEACHER_APPROVAL_CANDIDATE_SHA_STALE'?error.code:'MAX2_LOCAL_PACKAGE_HEAD_UNCONFIRMED';
  }
  if(!await verify(before))return wait('MAX2_RUNTIME_AUTHORITY_REQUIRED');
  if(reason)return wait(reason);
  const proof=await verifyMax2BridgeAuthorization(env.DB,before,{requireLocal:true,env});
  if(!await verify(before))return wait('MAX2_RUNTIME_AUTHORITY_REQUIRED');
  if(proof?.allowed===true&&proof.delivery===true&&proof.localProofVerified===true){
   const implementation=before.result_json.implementation_proposal;
   const bridgePreparation=reusablePackage(before,implementation);
   if(!bridgePreparation)return wait('MAX2_LOCAL_PUBLICATION_PROOF_INVALID');
   return {...wait('MAX2_LOCAL_BRIDGE_VALIDATION_PENDING'),kind:'MAX2_BRIDGE_PACKAGE_PREPARED',implementation,bridgePreparation};
  }
  if(proof?.allowed!==false||proof.localProofVerified!==true||
     proof.code!=='MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED')
   return wait('MAX2_LOCAL_PUBLICATION_PROOF_INVALID');
  const implementation=before.result_json.implementation_proposal;
  const bridgePreparation=reusablePackage(before,implementation);
  if(!bridgePreparation)return wait('MAX2_LOCAL_PUBLICATION_PROOF_INVALID');
  // Keep the existing read-back contract. Reuse never counts as new
  // progress, and the explicit wait code reaches CORE and the watchdog.
  return {...wait(proof.code),kind:'MAX2_BRIDGE_PACKAGE_PREPARED',implementation,bridgePreparation};
 }
 // The default local pilot is evidence-only. Explicit local publication
 // can prepare candidate bytes but never claim, apply or deploy them.
 const result=localGrant&&!localPublication?await (await import('./autonomy-implementation-planner.js')).runApprovedMax2PlanningTick({
   env,job:before,authority,modelSpecs:grant.modelSpecs,fetchImpl,persistProposal:false
 }):await runApprovedMax2MissionTick({env,job:before,authority,modelSpecs:grant.modelSpecs,implementationSpec:grant.implementationSpec,fetchImpl});
 const after=await repository.get(job.id);
 // A release can also move after consumption. Only classify a wait
 // before any plan or command, with the exact same job and authority.
 // A package or a started plan retains its specific reconciliation rules.
 if(localPublication&&result?.kind==='WAIT'&&result.code==='TEACHER_APPROVAL_CANDIDATE_SHA_STALE'&&
    grant.candidateSha===workerSha&&before?.result_json?.work_dag==null&&
    before.result_json.max2_local_journal==null&&before.result_json.max2_implementation_intent==null&&
    before.result_json.implementation_proposal==null&&before.result_json.bridge_preparation==null&&
    before.updated_at===after?.updated_at&&JSON.stringify(before.result_json)===JSON.stringify(after.result_json)){
  if(!await verify(before))return wait('MAX2_RUNTIME_AUTHORITY_REQUIRED');
  return wait('MAX2_LOCAL_APPROVED_RELEASE_PENDING');
 }
 const progress=j=>JSON.stringify([j?.result_json?.work_dag?.integrity_sha256,
   j?.result_json?.implementation_proposal?.max2_receipt_proof,j?.result_json?.max2_implementation_intent,
   j?.result_json?.max2_provider_journal?.map(r=>r.resultDigest),j?.result_json?.max2_local_journal?.map(r=>r.operationId),j?.result_json?.bridge_preparation?.max2_receipt_proof]);
 return {handled:true,kind:result.kind,code:max2RuntimeWaitCode(result,grant),advanced:progress(before)!==progress(after),
  implementation:after?.result_json?.implementation_proposal||null,
  bridgePreparation:result.kind==='MAX2_BRIDGE_PACKAGE_PREPARED'?result.package:null,
  releaseAuthorized:false,cloudFallbackAllowed:false};
}
