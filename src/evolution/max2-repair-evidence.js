// Read-only handoff for a NEW reviewed repair revision. No deletion of the
// prior DAG, no second queue, model call, authorization or release.
import {isMax2ReceiptMission} from './max2-owner-cutover.js';
import {verifyWorkDag} from '../work/work-dag.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {MAX_AUTONOMOUS_REPAIR_ATTEMPTS} from './autonomy-repair-policy.js';
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
const wait=code=>({kind:'WAIT',code,authorizationGranted:false,cloudFallbackAllowed:false,releaseAuthorized:false});

export async function inspectMax2RepairEvidence(job){
 try{
  if(!isMax2ReceiptMission(job)||!id(job?.id)||!Number.isSafeInteger(job.updated_at)||job.updated_at<=0||
     !['REPAIR_REQUIRED','READY_FOR_REVIEW','FAILED'].includes(job.status))
   return wait('MAX2_REPAIR_SOURCE_REQUIRED');
  const j=job.result_json,dag=j.work_dag,a=dag?.max2_authority,p=j.implementation_proposal,
    b=j.bridge_preparation,teacher=j.teacher_bridge;
  if(!dag||a?.schema!=='mel.max2.dag-authority/v1'||a.jobId!==job.id||
     !['LOCAL_ONLY','METERED_CLOUD'].includes(a.executionPolicy)||dag.max2_execution_policy!==a.executionPolicy||
     !sha(a.candidateSha)||dag.candidate_sha!==a.candidateSha||dag.candidate_branch!=='candidate/mel-clean-autonomy'||
     !sha(a.workerSha)||!id(a.teacherRequestId)||teacher?.request?.request_id!==a.teacherRequestId||
     teacher.review?.request_id!==a.teacherRequestId||teacher.review?.development_allowed!==true||
     teacher.review?.verdict!=='APPROVE_PLAN'||teacher.request?.candidate?.sha!==a.candidateSha)
   return wait('MAX2_REPAIR_PRIOR_AUTHORITY_UNVERIFIED');
  await verifyWorkDag(dag);
  const local=j.max2_local_journal??[],metered=j.max2_provider_journal??[];
  if(!Array.isArray(local)||!Array.isArray(metered)||local.length>32||metered.length>32||
     (a.executionPolicy==='LOCAL_ONLY'&&metered.length)||(a.executionPolicy==='METERED_CLOUD'&&local.length))
   return wait('MAX2_REPAIR_RECEIPT_HISTORY_UNVERIFIED');
  // Bridge results replace tests_json with executed results. Keep the
  // original requested tests separately; the original publication digest
  // authenticates the exact stored request together with unchanged files.
  const requestedTests=b?.max2_receipt_proof?.requestedTests??job.tests_json;
  if(!Array.isArray(requestedTests)||!requestedTests.length||requestedTests.length>4||
     !requestedTests.every(t=>t&&typeof t.name==='string'&&t.command===t.name&&t.passed===false))
   return wait('MAX2_REPAIR_PRIOR_TEST_REQUEST_UNVERIFIED');
  if(b?.status!=='READY'||p?.status!=='READY'||p.max2_receipt_proof?.dagDigest!==dag.integrity_sha256||
     p.max2_receipt_proof?.dagId!==dag.id||b.max2_receipt_proof?.planDigest!==await planSha256(JSON.stringify(p))||
     b.max2_receipt_proof?.publicationDigest!==await planSha256(JSON.stringify({files:job.files_json,tests:requestedTests})))
   return wait('MAX2_REPAIR_PRIOR_PACKAGE_UNVERIFIED');
  const count=Number(j.repair_cycle?.attempts??j.runtime_retry?.attempts??0);
  if(!Number.isSafeInteger(count)||count<0)return wait('MAX2_REPAIR_BUDGET_UNVERIFIED');
  if(count>=MAX_AUTONOMOUS_REPAIR_ATTEMPTS)return wait('MAX2_REPAIR_BUDGET_EXHAUSTED');
  let failure,revision;
  const ci=j.candidate_ci_failure,review=j.council_review,bridge=j.dev_bridge;
  if(ci){
   if(!Number.isSafeInteger(Number(ci.run_id))||Number(ci.run_id)<=0||
      !sha(ci.failed_candidate_sha)||!sha(ci.candidate_sha)||ci.base_sha!==a.candidateSha||
      ci.teacher_request_id!==a.teacherRequestId||!Array.isArray(ci.files)||!ci.files.length||
      !ci.files.every(path=>Array.isArray(b.files)&&b.files.includes(path)))
    return wait('MAX2_REPAIR_CI_IDENTITY_UNVERIFIED');
   failure={source:'CANDIDATE_CI_FAILURE',runId:Number(ci.run_id),failedSha:ci.failed_candidate_sha,evidence:ci};
   revision=ci.candidate_sha;
  }else if(review?.decision==='REJECTED'&&!review.addressed_in_repair_at){
   if(!sha(review.head)||!Array.isArray(review.objections)||!review.objections.length)
    return wait('MAX2_REPAIR_COUNCIL_IDENTITY_UNVERIFIED');
   failure={source:'COUNCIL_REJECTION',failedSha:review.head,evidence:review};revision=review.head;
  }else if(bridge?.needs_repair===true&&sha(bridge.candidate_sha)&&
    Array.isArray(bridge.tests)&&bridge.tests.some(t=>t?.passed===false&&t.executed===true)){
   failure={source:'EXECUTED_TEST_FAILURE',failedSha:bridge.candidate_sha,evidence:bridge.tests};
   revision=bridge.candidate_sha;
  }else return wait('MAX2_REPAIR_EXECUTION_OUTCOME_UNCONFIRMED');
  // Hash the original exact evidence rather than exposing test logs or code.
  // Stored evidence is not a fresh GitHub/Council verification.
  const snapshot={schema:'mel.max2.repair-evidence/v1',jobId:job.id,jobRevision:job.updated_at,
    executionPolicy:a.executionPolicy,priorTeacherRequestId:a.teacherRequestId,priorCandidateSha:a.candidateSha,
    proposedReviewSha:revision,source:failure.source,failedSha:failure.failedSha,
    ...(failure.runId?{runId:failure.runId}:{}),
    priorDagDigest:dag.integrity_sha256,priorPublicationDigest:b.max2_receipt_proof.publicationDigest,
    priorJournalDigest:await planSha256(JSON.stringify({local,metered})),
    failureDigest:await planSha256(JSON.stringify(failure.evidence)),attempts:count,
    maxAttempts:MAX_AUTONOMOUS_REPAIR_ATTEMPTS};
  if(!digest(snapshot.priorDagDigest)||!digest(snapshot.priorPublicationDigest))
   return wait('MAX2_REPAIR_PRIOR_PACKAGE_UNVERIFIED');
  return {kind:'MAX2_REPAIR_REVIEW_EVIDENCE_READY',...snapshot,repairEvidenceDigest:await planSha256(JSON.stringify(snapshot)),
   evidenceSource:'STORED_JOB_RECORD',freshExternalFailureVerified:false,newTeacherReviewRequired:true,
   newOwnerGrantRequired:true,authorizationGranted:false,cloudFallbackAllowed:false,releaseAuthorized:false};
 }catch{return wait('MAX2_REPAIR_EVIDENCE_UNCONFIRMED');}
}


// Explicit read-only qualification; no scheduling or retry on transport
// failure. Bind the stored failure to the actual GitHub run, current head
// and unchanged protected paths before constructing a new review request.
export async function verifyMax2RepairCandidateFailure({job,env,fetchImpl=fetch}={}){
 const fail=code=>({...wait(code),freshExternalFailureVerified:false});
 try{
  const e=await inspectMax2RepairEvidence(job);
  if(e.kind!=='MAX2_REPAIR_REVIEW_EVIDENCE_READY')return e;
  if(e.source!=='CANDIDATE_CI_FAILURE')return fail('MAX2_REPAIR_EXTERNAL_FAILURE_ADAPTER_REQUIRED');
  const repo='adrienlopezcarreras-pixel/meliturgos-cloudflare',branch='candidate/mel-clean-autonomy';
  if(env?.MEL_GITHUB_REPOSITORY!==repo||env.MEL_GITHUB_BRANCH!==branch||
     typeof env.MEL_GITHUB_TOKEN!=='string'||!env.MEL_GITHUB_TOKEN)
   return fail('MAX2_REPAIR_CANONICAL_GITHUB_REQUIRED');
  const {readRepairGitHubJson}=await import('./repair-github-json.js');
  const {diagnoseUnchangedRepairDescendant}=await import('./autonomy-repair.js');
  const {createGitHubCodeReader}=await import('../capabilities/github-code-capabilities.js');
  const token=env.MEL_GITHUB_TOKEN;
  const read=await readRepairGitHubJson('actions/runs/'+e.runId,{token,fetchImpl});
  if(!read.ok)return fail('MAX2_REPAIR_CI_READ_'+read.code);
  const run=read.data;
  if(Number(run?.id)!==e.runId||run.name!=='full-candidate-ci'||run.head_branch!==branch||
     run.head_sha!==e.failedSha||run.status!=='completed'||!['failure','timed_out'].includes(run.conclusion)||
     run.repository?.full_name!==repo||run.head_repository?.full_name!==repo)
   return fail('MAX2_REPAIR_CI_RUN_MISMATCH');
  if(e.proposedReviewSha!==e.failedSha){
   const proof=await diagnoseUnchangedRepairDescendant({acceptedSha:e.failedSha,deployedSha:e.proposedReviewSha,
     protectedPaths:job.result_json.bridge_preparation.files,token,fetchImpl});
   if(proof.ok!==true)return fail('MAX2_REPAIR_CANDIDATE_DIVERGED');
  }
  const reader=createGitHubCodeReader({repository:repo,branch,token,pinnedSha:e.proposedReviewSha,
   fetchImpl:(url,init={})=>fetchImpl(url,{...init,redirect:'manual',signal:init.signal||AbortSignal.timeout(15000)})});
  const head=await reader.head();
  if(head?.sha!==e.proposedReviewSha)return fail('MAX2_REPAIR_CANDIDATE_STALE');
  const external={schema:'mel.max2.repair-ci-proof/v1',repairEvidenceDigest:e.repairEvidenceDigest,
   repository:repo,branch,runId:e.runId,failedSha:e.failedSha,reviewSha:e.proposedReviewSha,conclusion:run.conclusion};
  return {...e,kind:'MAX2_REPAIR_EXTERNAL_FAILURE_VERIFIED',freshExternalFailureVerified:true,
   external,externalDigest:await planSha256(JSON.stringify(external)),authorizationGranted:false};
 }catch(error){return fail(error?.code==='CODE_HEAD_PIN_MISMATCH'?'MAX2_REPAIR_CANDIDATE_STALE':'MAX2_REPAIR_EXTERNAL_PROOF_UNCONFIRMED');}
}
