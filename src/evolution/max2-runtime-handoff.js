// Existing runtime calls this only for its selected canonical job. No new
// scheduler, endpoint, lease, provider meter or production deployment.
import { readMax2OwnerCutover } from './max2-owner-cutover.js';
import { verifyMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';
import { isMax2LocalOnly } from './max2-local-only-policy.js';
import { localPcModelReady } from '../models/local-pc-model.js';
import { runApprovedMax2MissionTick } from './autonomy-bridge-preparer.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
function buildSha(env){
 try{const sha=String(env?.MEL_DEPLOYED_GIT_SHA||(typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'')).toLowerCase();
 return /^[a-f0-9]{40}$/.test(sha)?sha:'';}catch{return '';}
}
export async function runMax2RuntimeHandoff({env,job,runtimeLeaseOwner,signal,fetchImpl=fetch}={}){
 const enabled=env?.MEL_MAX2_RUNTIME_ENABLED==='true';
 const selection=await readMax2OwnerCutover(env?.DB,job,{required:enabled&&Boolean(job?.id)});
 if(!selection.selected)return {handled:false};
 const wait=code=>({handled:true,kind:'WAIT',code,advanced:false,releaseAuthorized:false,cloudFallbackAllowed:false});
 if(!enabled)return wait('MAX2_RUNTIME_DISABLED');
 if(!selection.allowed)return wait(selection.code);
 if(job.status!=='TEACHER_APPROVED')return wait('MAX2_AWAITING_CANONICAL_RECONCILIATION');
 const grant=selection.grant,workerSha=buildSha(env),leaseOwner=runtimeLeaseOwner;
 if(workerSha!==grant.workerSha||!leaseOwner||signal?.aborted)return wait('MAX2_RUNTIME_AUTHORITY_REQUIRED');
 // The first pilot is metered only. A green/available PC never silently
 // falls through to cloud. Local independent-model proof remains separate.
 const local=async()=>isMax2LocalOnly(env,job.result_json?.work_dag)||(await localPcModelReady(env)).ok===true;
 if(await local())return wait('MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
 const repository=new D1DevJobRepository(env.DB);
 const same=JSON.stringify(grant);
 const verify=async()=>{
  if(signal?.aborted||buildSha(env)!==grant.workerSha||!await verifyMax2AutonomyLeaseFence({db:env.DB,owner:leaseOwner})||await local())return false;
  const current=await repository.get(job.id);
  const live=await readMax2OwnerCutover(env.DB,current);
  return live.allowed&&JSON.stringify(live.grant)===same;
 };
 if(!await verify())return wait('MAX2_RUNTIME_AUTHORITY_REQUIRED');
 const authority={jobId:grant.jobId,candidateSha:grant.candidateSha,workerSha,ownerControlVersion:grant.ownerControlVersion,
  teacherRequestId:grant.teacherRequestId,leaseOwner,executionPolicy:grant.executionPolicy,verifyOwnerCutover:verify,
  verifyRuntimeFence:verify,signal};
 const before=await repository.get(job.id);
 const result=await runApprovedMax2MissionTick({env,job:before,authority,modelSpecs:grant.modelSpecs,implementationSpec:grant.implementationSpec,fetchImpl});
 const after=await repository.get(job.id);
 const progress=j=>JSON.stringify([j?.result_json?.work_dag?.integrity_sha256,
   j?.result_json?.implementation_proposal?.max2_receipt_proof,j?.result_json?.max2_implementation_intent,
   j?.result_json?.max2_provider_journal?.map(r=>r.resultDigest),j?.result_json?.bridge_preparation?.max2_receipt_proof]);
 return {handled:true,kind:result.kind,code:result.code||null,advanced:progress(before)!==progress(after),
  implementation:after?.result_json?.implementation_proposal||null,
  bridgePreparation:result.kind==='MAX2_BRIDGE_PACKAGE_PREPARED'?result.package:null,
  releaseAuthorized:false,cloudFallbackAllowed:false};
}
