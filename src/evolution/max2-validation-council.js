// The local coder reviews failed checks without access to private logs or execution rights.
import {classifyDeliveryTests} from './max2-delivery.js';
import {authorizedPackage,candidateLaunch} from './max2-candidate-qualification.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {isCoderFeedback} from '../learning/max2-coder-feedback.js';
import {verifyMax2AutonomyLeaseFence} from './max2-runtime-lease-fence.js';
import {readMax2OwnerCutover} from './max2-owner-cutover.js';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {D1DevJobRepository} from '../dev/d1-dev-job-repository.js';
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export const councilIndex=node=>node==='max2-council-1'?0:node==='max2-council-2'?1:node==='max2-council-code-1'?2:-1;
export function failureContext(job,control){
 const j=job?.result_json,b=j?.dev_bridge,g=control?.max2_cutover,r=j?.max2_delivery_result;
 if(!g||job.status!=='REPAIR_REQUIRED'||job.id!==g.jobId||g.localPublication!==true||
    g.executionPolicy!=='LOCAL_ONLY'||j.candidate_ci_failure||j.repair_cycle||g.repairRevisionDigest||
    !r?.scope?.deliveryRun||r.request!==g.teacherRequestId||r.scope.workerSha!==g.workerSha||
    control.max2_continuity?.deliveryRun!==r.scope.deliveryRun||!eq(control.max2_one_click_review?.candidateScope,r.scope)||
    r.run!==b?.github_run_id||r.head!==g.candidateSha||r.decision!=='ASK_LOCAL_COUNCIL'||
    classifyDeliveryTests(b,g.candidateSha)!==r.decision)return null;
 return {checks:[...new Set(b.tests.filter(t=>t.passed===false&&t.executed===true&&
  ['test','smoke','check'].includes(t.command)).map(t=>t.command))].sort(),run:r.run};
}
export function localCritique(job,control,index){
 const failed=failureContext(job,control);
 if(!failed||![0,1,2].includes(index))return null;
 return [{role:'system',content:'MAX2 local Council. Diagnose a failed candidate validation. No approval or commands. Return one category only: SYNTAX, API, SEARCH, REGRESSION, NO_CHANGE, FORMAT.'},
  {role:'user',content:(index===2?'Local coder':('Independent '+(index?'test':'code')))+' review. Checks with a nonzero exit: '+failed.checks.join(', ')+'. Choose the correction focus for a new Teacher review.'}];
}
const wait=code=>({handled:true,kind:'WAIT',advanced:false,releaseAuthorized:false,cloudFallbackAllowed:false,code});

export async function consultValidationCouncil({env,job,runtimeLeaseOwner:owner,signal,selection}){
 const db=env.DB,g=selection.grant,raw=JSON.parse(selection.controlRow.metadata_json);
 const failed=failureContext(job,raw);
 if(!failed||!candidateLaunch(env,raw)?.deliveryRun||!await authorizedPackage(env,selection,job))return null;
 if(!owner||signal?.aborted||!g.implementationSpec)return wait('MAX2_LOCAL_COUNCIL_WAIT');
 const repo=new D1DevJobRepository(db).scopeAutonomyRuntimeWrites({owner,controlVersion:g.ownerControlVersion,signal});
 const verify=async()=>{
  if(signal?.aborted||!await verifyMax2AutonomyLeaseFence({db,owner})||
    (await db.prepare(SINGLE_FLIGHT_AUTONOMY_JOB_SQL).first())?.id!==job.id)return false;
  const fresh=await repo.get(job.id),auth=await readMax2OwnerCutover(db,fresh,{required:true});
  return auth.allowed&&eq(auth.grant,g)&&auth.controlRow.metadata_json===selection.controlRow.metadata_json&&
    eq(failureContext(fresh,raw),failed)&&await authorizedPackage(env,auth,fresh);
 };
 const {createMax2LocalOperation,runMax2LocalCandidateStep}=await import('./max2-local-step.js');
 if(!await verify())return wait('MAX2_LOCAL_FENCE_BLOCKED');
 const current=await repo.get(job.id),nodeId='max2-council-code-1',spec=g.implementationSpec;
 const journal=current.result_json.max2_council_journal??[];
 if(!Array.isArray(journal))return wait('MAX2_LOCAL_COUNCIL_WAIT');
 for(const old of journal){
  if(old?.nodeId===nodeId)continue;
  if(!old||![0,1].includes(councilIndex(old.nodeId)))return wait('MAX2_LOCAL_COUNCIL_WAIT');
  const command=await db.prepare("SELECT status,plan_json FROM computer_commands WHERE id=? AND device_id=? AND session_id=?")
   .bind(old.commandId,old.deviceId,old.sessionId).first();
  if(command?.status!=='SUCCEEDED'||typeof command.plan_json!=='string'||await planSha256(command.plan_json)!==old.planDigest)
   return wait('MAX2_LOCAL_COUNCIL_WAIT');
 }
 const inputs={messages:localCritique(current,raw,2),max_tokens:spec.outputLimit};
 const operation=await createMax2LocalOperation({jobId:job.id,nodeId,phase:'PLAN',policy:'LOCAL_ONLY',
  candidateSha:g.candidateSha,ownerControlVersion:g.ownerControlVersion,teacherRequestId:g.teacherRequestId,
  workerSha:g.workerSha,jobRevision:current.updated_at,model:spec.model,modelDigest:spec.modelDigest,deviceId:spec.deviceId,inputs});
 const result=await runMax2LocalCandidateStep({env,repository:repo,operation,inputs,leaseOwner:owner,
  verifyOwnerCutover:verify,verifyRuntimeFence:verify,signal});
 if(result.kind!=='MAX2_LOCAL_RESULT_OBSERVED')return wait(result.code);
 const word=result.text.trim().toUpperCase();
 const replies=[{digest:result.resultDigest,category:isCoderFeedback(word)?word:null}];
 if(!await verify())return wait('MAX2_LOCAL_FENCE_BLOCKED');
 const fresh=await repo.get(job.id);
 const feedback=replies.find(r=>r.category)?.category||(failed.checks.includes('check')?'SYNTAX':'REGRESSION');
 const evidence={run:failed.run,feedback,replies,failureDigest:await planSha256(JSON.stringify(fresh.result_json.dev_bridge))};
 const {reopenAfterTestFailure}=await import('./max2-validation-recovery.js');
 const changed=await reopenAfterTestFailure({env,job:fresh,owner,selection,evidence,signal});
 return changed?{...wait('MAX2_LOCAL_COUNCIL_REVIEWED'),kind:'LOCAL_REVIEW_REQUEUED',advanced:true}:wait('MAX2_LOCAL_COUNCIL_WAIT');
}
