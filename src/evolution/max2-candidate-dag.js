// Dormant candidate composition; the production scheduler is deliberately
// unchanged. Reuse the canonical Work-DAG, lease, receipt journals and meter.
// An external, authenticated owner cutover decision is still required.
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { Max2D1WorkDagCasStore } from './max2-d1-workdag-cas-store.js';
import { runMax2BoundedWorkDag } from './max2-bounded-workdag-executor.js';
import { createMax2ProviderOperation } from './max2-provider-journal.js';
import { runMax2CandidateProviderStep } from './max2-provider-step.js';
import { createMax2LocalOperation,runMax2LocalCandidateStep } from './max2-local-step.js';
import { createMax2CanonicalFence } from './max2-canonical-fence.js';
import { createWorkDag, signWorkDagCheckpoint, verifyWorkDag, workMissionReceipt } from '../work/work-dag.js';
import { isMax2LocalOnly } from './max2-local-only-policy.js';
import { hasDistinctProviderAttempts } from './autonomy-provider-attempts.js';
const wait=code=>({kind:'WAIT',code,activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false});
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const deferred=code=>Object.assign(Error('WORK_DAG_DEFERRED'),{code:'WORK_DAG_DEFERRED',reason:code});
function validNode(node,policy){
 const p=node.payload;
 return node.kind==='TASK'&&node.idempotent===true&&id(node.id)&&
  p?.schema==='mel.max2.receipt-step/v1'&&p.policy===policy&&
  ['PLAN','IMPLEMENT'].includes(p.phase)&&digest(p.requestDigest)&&
  typeof p.model==='string'&&p.model.length>0&&p.model.length<=120&&
  Number.isSafeInteger(p.outputLimit)&&p.outputLimit>0&&
  (policy==='LOCAL_ONLY'?id(p.deviceId)&&p.outputLimit<=512&&(p.modelDigest===undefined||digest(p.modelDigest)):
   Number.isSafeInteger(p.reservedNeurons)&&p.reservedNeurons>0&&p.reservedNeurons<=5400&&p.outputLimit<=8192);
}
export async function runMax2CandidateDag({env,jobId,candidateSha,workerSha,ownerControlVersion,teacherRequestId,leaseOwner,
 executionPolicy,verifyOwnerCutover,verifyRuntimeFence,inputsByNode,signal,now=Date.now,planningEvidenceOnly=false,expectedPlanningMessages=null,contextPreflight=null}={}){
 if(!env?.DB?.prepare||!id(jobId)||!sha(candidateSha)||!sha(workerSha)||!id(teacherRequestId)||
    !Number.isSafeInteger(ownerControlVersion)||ownerControlVersion<=0||!id(leaseOwner)||
    !['LOCAL_ONLY','METERED_CLOUD'].includes(executionPolicy)||
    typeof verifyOwnerCutover!=='function'||typeof verifyRuntimeFence!=='function'||
    !inputsByNode||typeof inputsByNode!=='object')return wait('MAX2_DAG_AUTHORITY_REQUIRED');
 try{
  const repository=new D1DevJobRepository(env.DB);
  const store=new Max2D1WorkDagCasStore(repository,jobId);
  const planningJob=planningEvidenceOnly===true?await repository.get(jobId):null;
  const singleLocalPlan=executionPolicy==='LOCAL_ONLY'&&
   planningJob?.result_json?.teacher_bridge?.request?.spec?.local_planning_prompt_version===8;
  const expectedLocalPlans=singleLocalPlan?1:2;
  const authority={jobId,candidateSha,workerSha,ownerControlVersion,teacherRequestId,executionPolicy};
  const fence=createMax2CanonicalFence({db:env.DB,repository,leaseOwner,operation:authority,verifyOwnerCutover,verifyRuntimeFence,signal,now});
  if(!await fence())return wait('MAX2_DAG_FENCE_LOST');
  const dag=await store.load();
  if(!dag||dag.candidate_branch!=='candidate/mel-clean-autonomy'||dag.candidate_sha!==candidateSha||
    dag.nodes.length>16||dag.nodes.filter(n=>n.status==='RUNNING').length>1||
    !dag.nodes.every(n=>validNode(n,executionPolicy)))return wait('MAX2_DAG_CONTRACT_INVALID');
  if(executionPolicy==='METERED_CLOUD'&&isMax2LocalOnly(env,dag))return wait('MAX2_CLOUD_POLICY_DENIED');
  if(dag.max2_authority&&Object.entries(authority).some(([k,v])=>dag.max2_authority[k]!==v))return wait('MAX2_DAG_AUTHORITY_CHANGED');
  if(planningEvidenceOnly===true){
   if(dag.status!=='COMPLETED'||dag.nodes.some(n=>n.status!=='COMPLETED'||n.payload.phase!=='PLAN'))
    return wait('MAX2_PLANNING_RECEIPTS_INCOMPLETE');
   // Local models are not independent remote providers. Require the exact
   // signed model manifests and separate receipts, and return a distinct
   // evidence type that cannot publish a legacy/cloud planning proposal.
   if(executionPolicy==='LOCAL_ONLY'&&(!dag.max2_authority||
     dag.nodes.length!==expectedLocalPlans||!dag.nodes.every(n=>digest(n.payload.modelDigest))||
     (!singleLocalPlan&&(new Set(dag.nodes.map(n=>n.payload.modelDigest)).size!==2||
      new Set(dag.nodes.map(n=>n.payload.model.toLowerCase())).size!==2))||
     new Set(dag.nodes.map(n=>n.payload.deviceId)).size!==1))
    return wait('MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
   if(!Array.isArray(expectedPlanningMessages)||!expectedPlanningMessages.length||
      dag.nodes.some(n=>JSON.stringify(inputsByNode[n.id]?.messages)!==JSON.stringify(expectedPlanningMessages)))
    return wait('MAX2_PLANNING_CONTEXT_MISMATCH');
   if(executionPolicy==='METERED_CLOUD'&&!hasDistinctProviderAttempts(dag.nodes.map(n=>'workers-ai:'+n.payload.model)))
    return wait('IMPLEMENTATION_MULTI_AI_NOT_PROVEN');
  }
  const expectedPlan=JSON.stringify(dag.nodes.map(n=>({id:n.id,kind:n.kind,idempotent:n.idempotent,depends_on:n.depends_on,payload:n.payload})));
  const verifyFence=async()=>{
   if(!await fence())return false;
   const current=await store.load();
   return !(executionPolicy==='METERED_CLOUD'&&isMax2LocalOnly(env,current))&&current?.id===dag.id&&current.candidate_sha===candidateSha&&current.candidate_branch===dag.candidate_branch&&
     JSON.stringify(current.nodes.map(n=>({id:n.id,kind:n.kind,idempotent:n.idempotent,depends_on:n.depends_on,payload:n.payload})))===expectedPlan;
  };
  if(!await verifyFence())return wait('MAX2_DAG_FENCE_LOST');
  // No generic executor injection; the signed node fixes the lane and request.
  const executeReceipt=async(node,currentDag,{observeOnly=false}={})=>{
   if(!validNode(node,executionPolicy)||!await verifyFence())throw deferred('MAX2_DAG_FENCE_LOST');
   const p=node.payload;
   if(!Object.hasOwn(inputsByNode,node.id))throw deferred('MAX2_DAG_INPUT_UNAVAILABLE');
   const inputs=structuredClone(inputsByNode[node.id]);
   if(inputs?.max_tokens!==p.outputLimit)throw deferred('MAX2_DAG_REQUEST_MISMATCH');
   const job=await repository.get(jobId);
   if(job?.result_json?.work_dag?.integrity_sha256!==currentDag.integrity_sha256)throw deferred('MAX2_DAG_CHECKPOINT_CHANGED');
   const args={...authority,nodeId:node.id,jobRevision:job.updated_at,model:p.model,inputs};
   const local=executionPolicy==='LOCAL_ONLY';
   const operation=local?await createMax2LocalOperation({...args,policy:'LOCAL_ONLY',phase:p.phase,deviceId:p.deviceId,modelDigest:p.modelDigest}):
     await createMax2ProviderOperation({...args,reservedNeurons:p.reservedNeurons});
   if(operation.requestDigest!==p.requestDigest)throw deferred('MAX2_DAG_REQUEST_MISMATCH');
   const step={env,repository,leaseOwner,operation,inputs,executionPolicy,verifyOwnerCutover,verifyRuntimeFence:verifyFence,signal,now,observeOnly};
   // Trusted candidate runtime option only; never read from signed node input.
   // Observation of completed receipts must not call a tokenizer or allocation provider.
   const result=local?await runMax2LocalCandidateStep({...step,
    contextPreflight:observeOnly?null:contextPreflight}):await runMax2CandidateProviderStep(step);
   const kind=local?'MAX2_LOCAL_RESULT_OBSERVED':'MAX2_PROVIDER_RESULT_OBSERVED';
   if(result?.kind!==kind||!digest(result.resultDigest))throw deferred(result?.code||'MAX2_DAG_RESULT_UNVERIFIED');
   return {local,result};
  };
  const executor=async(node,currentDag)=>{
   const {local,result}=await executeReceipt(node,currentDag);
   // Only the verified reference enters Work-DAG. The canonical provider
   // journal / Companion command retains the original result.
   return {artifacts:[{type:'MAX2_RECEIPT',lane:executionPolicy,receiptId:local?result.operationId:result.receiptId,resultDigest:result.resultDigest}],
    resultDigest:result.resultDigest};
  };
  // A signed DAG checkpoint is not provider proof. Validate every completed
  // node against its original durable receipt before resuming or returning a
  // terminal receipt. Never allow this read to dispatch or reconcile.
  async function verifyCompleted(currentDag){
   const observations=[];
   for(const node of currentDag.nodes.filter(n=>n.status==='COMPLETED')){
    const {local,result}=await executeReceipt(node,currentDag,{observeOnly:true});
    const expected={type:'MAX2_RECEIPT',lane:executionPolicy,receiptId:local?result.operationId:result.receiptId,resultDigest:result.resultDigest};
    const same=a=>a?.type===expected.type&&a.lane===expected.lane&&a.receiptId===expected.receiptId&&a.resultDigest===expected.resultDigest;
    if(node.result?.resultDigest!==expected.resultDigest||node.artifacts?.length!==1||!same(node.artifacts[0])||
       currentDag.artifacts?.filter(a=>a.node_id===node.id).length!==1||
       !same(currentDag.artifacts.find(a=>a.node_id===node.id).artifact))throw deferred('MAX2_DAG_RECEIPT_MISMATCH');
    observations.push({nodeId:node.id,model:node.payload.model,text:result.text,receiptId:expected.receiptId,resultDigest:expected.resultDigest,
      ...(local&&result.modelDigest!==undefined?{modelDigest:result.modelDigest}:{}),...(local?{commandId:result.commandId}:{})});
   }
   return observations;
  }
  const completed=await verifyCompleted(dag);
  if(planningEvidenceOnly===true){
   if(!await verifyFence()||(await workMissionReceipt(dag)).status!=='COMPLETED')return wait('MAX2_PLANNING_RECEIPTS_INCOMPLETE');
   if(executionPolicy==='LOCAL_ONLY'){
    if(completed.length!==expectedLocalPlans||!completed.every(n=>digest(n.modelDigest)&&id(n.commandId))||
       (!singleLocalPlan&&new Set(completed.map(n=>n.modelDigest)).size!==2)||
       new Set(completed.map(n=>n.commandId)).size!==expectedLocalPlans||
       new Set(completed.map(n=>n.receiptId)).size!==expectedLocalPlans)
     return wait('MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
    return {kind:'MAX2_LOCAL_PLANNING_EVIDENCE_OBSERVED',candidates:completed,
     modelsAttempted:completed.map(n=>({model:n.model,modelDigest:n.modelDigest})),providersAttempted:[],
     activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false,cloudConsumptionVerified:false};
   }
   return {kind:'MAX2_PLANNING_EVIDENCE_OBSERVED',candidates:completed,
    providersAttempted:completed.map(n=>'workers-ai:'+n.model),activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false};
  }
  // Terminal replay is genuinely read-only, including when a cloud binding
  // is unavailable. The outer authority fence still has to hold.
  const out=dag.status==='COMPLETED'&&dag.nodes.every(n=>n.status==='COMPLETED')?dag:await runMax2BoundedWorkDag({env,store,executors:{TASK:executor},candidateSha,jobId,verifyFence,
   leaseDb:env.DB,leaseOwner,signal,executionPolicy,deferIdempotent:true,now});
  if(!await verifyFence())return wait('MAX2_DAG_FENCE_LOST');
  await verifyCompleted(out);
  const receipt=await workMissionReceipt(out);
  return {kind:receipt.status==='COMPLETED'?'MAX2_DAG_RECEIPT_OBSERVED':'MAX2_DAG_STEP_PERSISTED',receipt,activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false};
 }catch(e){return wait(e?.code==='WORK_DAG_DEFERRED'?e.reason:'MAX2_DAG_EXECUTION_UNCONFIRMED');}
}


// Create the first checkpoint in the canonical job, using the same CAS as
// subsequent transitions. Never replace an existing MAX1 or MAX2 DAG.
export async function prepareMax2ReceiptDag({env,jobId,candidateSha,workerSha,ownerControlVersion,teacherRequestId,leaseOwner,
 executionPolicy,verifyOwnerCutover,verifyRuntimeFence,steps,signal,now=Date.now}={}){
 if(!env?.DB?.prepare||!id(jobId)||!sha(candidateSha)||!sha(workerSha)||!id(teacherRequestId)||
    !Number.isSafeInteger(ownerControlVersion)||ownerControlVersion<=0||!id(leaseOwner)||
    !['LOCAL_ONLY','METERED_CLOUD'].includes(executionPolicy)||
    typeof verifyOwnerCutover!=='function'||typeof verifyRuntimeFence!=='function'||
    !Array.isArray(steps)||!steps.length||steps.length>16)return wait('MAX2_DAG_AUTHORITY_REQUIRED');
 try{
  const repository=new D1DevJobRepository(env.DB);
  const authority={jobId,candidateSha,workerSha,ownerControlVersion,teacherRequestId,executionPolicy};
  const fence=createMax2CanonicalFence({db:env.DB,repository,leaseOwner,operation:authority,verifyOwnerCutover,verifyRuntimeFence,signal,now});
  if(!await fence())return wait('MAX2_DAG_FENCE_LOST');
  const current=await repository.get(jobId);
  if(!current)return wait('MAX2_DAG_CONTRACT_INVALID');
  const previous=current.result_json?.work_dag;
  if(executionPolicy==='METERED_CLOUD'&&isMax2LocalOnly(env,previous))return wait('MAX2_CLOUD_POLICY_DENIED');
  const nodes=[];
  for(const step of structuredClone(steps)){
   if(!id(step?.nodeId)||!['PLAN','IMPLEMENT'].includes(step.phase)||
      !Array.isArray(step.dependsOn??[])||!(step.dependsOn??[]).every(id))return wait('MAX2_DAG_CONTRACT_INVALID');
   const args={...authority,nodeId:step.nodeId,jobRevision:current.updated_at,model:step.model,inputs:step.inputs};
   const local=executionPolicy==='LOCAL_ONLY';
   const op=local?await createMax2LocalOperation({...args,policy:'LOCAL_ONLY',phase:step.phase,deviceId:step.deviceId,modelDigest:step.modelDigest}):
    await createMax2ProviderOperation({...args,reservedNeurons:step.reservedNeurons});
   nodes.push({id:step.nodeId,kind:'TASK',idempotent:true,depends_on:step.dependsOn??[],
    payload:{schema:'mel.max2.receipt-step/v1',policy:executionPolicy,phase:step.phase,model:op.model,
      outputLimit:step.inputs.max_tokens,requestDigest:op.requestDigest,
      ...(local?{deviceId:op.deviceId,...(op.modelDigest!==undefined?{modelDigest:op.modelDigest}:{})}:{reservedNeurons:op.reservedNeurons})}});
  }
  const plan=nodes.map(n=>({id:n.id,kind:n.kind,idempotent:n.idempotent,depends_on:n.depends_on,payload:n.payload}));
  const binding={schema:'mel.max2.dag-authority/v1',...authority};
  if(previous){
   await verifyWorkDag(previous);
   const p=previous.nodes.map(n=>({id:n.id,kind:n.kind,idempotent:n.idempotent,depends_on:n.depends_on,payload:n.payload}));
   const stable=v=>JSON.stringify(v,Object.keys(v).sort()); // top-level binding has scalar fields only
   if(previous.job_id!==jobId||previous.candidate_branch!=='candidate/mel-clean-autonomy'||previous.candidate_sha!==candidateSha||
      !previous.max2_authority||stable(previous.max2_authority)!==stable(binding)||JSON.stringify(p)!==JSON.stringify(plan))
    return wait('MAX2_EXISTING_DAG_RECONCILIATION_REQUIRED');
   return {kind:'MAX2_DAG_ALREADY_PREPARED',dagId:previous.id,activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false};
  }
  if(current.result_json?.max2_provider_journal?.length||current.result_json?.max2_local_journal?.length||
     current.result_json?.implementation_proposal||current.result_json?.bridge_preparation||
     current.result_json?.bridge_preparation_attempt)return wait('MAX2_EXISTING_MISSION_RECONCILIATION_REQUIRED');
  const dag=await signWorkDagCheckpoint({...createWorkDag({jobId,goal:current.goal,
    candidateBranch:'candidate/mel-clean-autonomy',candidateSha,nodes}),
    max2_execution_policy:executionPolicy,max2_authority:binding});
  if(!await fence()||(executionPolicy==='METERED_CLOUD'&&isMax2LocalOnly(env)))return wait('MAX2_DAG_FENCE_LOST');
  await repository.update(jobId,{result_json:{...current.result_json,work_dag:dag}},{expected:current});
  const persisted=await repository.get(jobId);
  if(persisted?.result_json?.work_dag?.integrity_sha256!==dag.integrity_sha256||!await fence())
    return wait('MAX2_DAG_PREPARATION_UNCONFIRMED');
  await verifyWorkDag(persisted.result_json.work_dag);
  return {kind:'MAX2_DAG_PREPARED',dagId:dag.id,activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false};
 }catch{return wait('MAX2_DAG_PREPARATION_UNCONFIRMED');}
}
