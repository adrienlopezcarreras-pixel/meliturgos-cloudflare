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
  const count=Number(j.max2_repair_revision?.attempt??j.repair_cycle?.attempts??j.runtime_retry?.attempts??0);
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
     run.repository?.full_name!==repo||run.head_repository?.full_name!==repo||
     !Number.isSafeInteger(run.run_attempt)||run.run_attempt<1)
   return fail('MAX2_REPAIR_CI_RUN_MISMATCH');
  // Job/step identities locate the failure without downloading potentially
  // sensitive raw logs. Reject partial pages and mismatched attempts.
  const jr=await readRepairGitHubJson('actions/runs/'+e.runId+'/attempts/'+run.run_attempt+'/jobs?per_page=100',{token,fetchImpl});
  if(!jr.ok)return fail('MAX2_REPAIR_CI_JOBS_READ_'+jr.code);
  const rows=jr.data?.jobs,total=jr.data?.total_count;
  if(!Number.isSafeInteger(total)||total<1||total>100||!Array.isArray(rows)||rows.length!==total||
     new Set(rows.map(j=>j?.id)).size!==rows.length||
     !rows.every(j=>Number.isSafeInteger(j?.id)&&j.id>0&&Number(j.run_id)===e.runId&&j.head_sha===e.failedSha&&
      j.run_attempt===run.run_attempt&&j.status==='completed'&&typeof j.conclusion==='string'))
   return fail('MAX2_REPAIR_CI_JOBS_UNVERIFIED');
  const safeLabel=v=>typeof v==='string'&&v.length>0&&v.length<=160&&/^[\p{L}\p{N} ._:/()+-]+$/u.test(v)?v:null;
  const failedJobs=rows.filter(j=>['failure','timed_out'].includes(j.conclusion));
  if(!failedJobs.length||failedJobs.length>12)return fail('MAX2_REPAIR_CI_FAILURE_DIAGNOSTIC_REQUIRED');
  const diagnostics=failedJobs.map(j=>({jobId:j.id,name:safeLabel(j.name),conclusion:j.conclusion,
   steps:(Array.isArray(j.steps)?j.steps:[]).filter(s=>['failure','timed_out'].includes(s?.conclusion))
    .map(s=>({number:s.number,name:safeLabel(s.name),conclusion:s.conclusion}))}));
  if(diagnostics.some(j=>!j.name||j.steps.length>12||new Set(j.steps.map(s=>s.number)).size!==j.steps.length||j.steps.some(s=>!Number.isSafeInteger(s.number)||s.number<1||!s.name)))
   return fail('MAX2_REPAIR_CI_FAILURE_DIAGNOSTIC_UNVERIFIED');
  if(e.proposedReviewSha!==e.failedSha){
   const proof=await diagnoseUnchangedRepairDescendant({acceptedSha:e.failedSha,deployedSha:e.proposedReviewSha,
     protectedPaths:job.result_json.bridge_preparation.files,token,fetchImpl});
   if(proof.ok!==true)return fail('MAX2_REPAIR_CANDIDATE_DIVERGED');
  }
  const reader=createGitHubCodeReader({repository:repo,branch,token,pinnedSha:e.proposedReviewSha,
   fetchImpl:(url,init={})=>fetchImpl(url,{...init,redirect:'manual',signal:init.signal||AbortSignal.timeout(15000)})});
  const head=await reader.head();
  if(head?.sha!==e.proposedReviewSha)return fail('MAX2_REPAIR_CANDIDATE_STALE');
  // A concurrent rerun can supersede an otherwise valid failed attempt.
  const latest=await readRepairGitHubJson('actions/runs/'+e.runId,{token,fetchImpl});
  if(!latest.ok||latest.data?.id!==run.id||latest.data?.run_attempt!==run.run_attempt||
     latest.data?.head_sha!==run.head_sha||latest.data?.head_branch!==branch||
     latest.data?.repository?.full_name!==repo||latest.data?.head_repository?.full_name!==repo||
     latest.data?.name!==run.name||latest.data?.status!==run.status||latest.data?.conclusion!==run.conclusion)
   return fail('MAX2_REPAIR_CI_ATTEMPT_CHANGED');
  const external={schema:'mel.max2.repair-ci-proof/v1',repairEvidenceDigest:e.repairEvidenceDigest,
   repository:repo,branch,runId:e.runId,runAttempt:run.run_attempt,failedSha:e.failedSha,reviewSha:e.proposedReviewSha,conclusion:run.conclusion,diagnostics};
  return {...e,kind:'MAX2_REPAIR_EXTERNAL_FAILURE_VERIFIED',freshExternalFailureVerified:true,
   external,externalDigest:await planSha256(JSON.stringify(external)),authorizationGranted:false};
 }catch(error){return fail(error?.code==='CODE_HEAD_PIN_MISMATCH'?'MAX2_REPAIR_CANDIDATE_STALE':'MAX2_REPAIR_EXTERNAL_PROOF_UNCONFIRMED');}
}


// Prepare, but do not queue, a new standard Teacher request. Fresh Council
// evidence must be supplied by a separately authorized review path; never
// run the legacy cloud Council to fill a missing LOCAL_ONLY prerequisite.
export async function prepareMax2RepairReviewDraft({job,env,council,localFocus,fetchImpl=fetch}={}){
 const fail=code=>({...wait(code),reviewQueued:false});
 try{
  const verified=await verifyMax2RepairCandidateFailure({job,env,fetchImpl});
  if(verified.kind!=='MAX2_REPAIR_EXTERNAL_FAILURE_VERIFIED')return verified;
  if(council?.context?.target_sha!==verified.proposedReviewSha||
     council.context.job_id!==job.id||council.context.repair_evidence_digest!==verified.repairEvidenceDigest)
   return fail('MAX2_REPAIR_FRESH_COUNCIL_REQUIRED');
  if(verified.executionPolicy==='LOCAL_ONLY'&&
     (!Array.isArray(council.providers_attempted)||council.providers_attempted.length!==0||
      !Array.isArray(council.providers_succeeded)||council.providers_succeeded.length!==0||
      (Array.isArray(council.responses)&&council.responses.length!==0)||
      council.status!=='DEGRADED'||council.development_allowed!==false))
   return fail('MAX2_REPAIR_LOCAL_COUNCIL_CONTRACT_REQUIRED');
  const paths=job.result_json.bridge_preparation.files;
  if(!Array.isArray(paths)||paths.length<2||paths.length>5||new Set(paths).size!==paths.length||
     paths.some(p=>typeof p!=='string'||p.length>240||! /^(?:src|tests)\/[A-Za-z0-9_./-]+$/.test(p)||p.split('/').some(s=>!s||s==='.'||s==='..')))
   return fail('MAX2_REPAIR_SCOPE_INVALID');
  const {createGitHubCodeReader}=await import('../capabilities/github-code-capabilities.js');
  const reader=createGitHubCodeReader({repository:verified.external.repository,branch:verified.external.branch,
    pinnedSha:verified.proposedReviewSha,token:env.MEL_GITHUB_TOKEN,
    fetchImpl:(url,init={})=>fetchImpl(url,{...init,redirect:'manual',signal:init.signal||AbortSignal.timeout(15000)})});
  const evidence=[],full=[];
  for(const path of paths){
   const f=await reader.read(path);
   if(f.path!==path||typeof f.content!=='string'||!f.content.length)return fail('MAX2_REPAIR_SOURCE_UNVERIFIED');
   const sourceBytes=new TextEncoder().encode(f.content).length;
   if(sourceBytes>200000)return fail('MAX2_REPAIR_SOURCE_TOO_LARGE');
   full.push(f);
   evidence.push({kind:'CODE_READ',path,sha:await planSha256(f.content),bytes:sourceBytes,
     repository:verified.external.repository,branch:verified.external.branch,source_ref:verified.proposedReviewSha});
  }
  if((await reader.head()).sha!==verified.proposedReviewSha)return fail('MAX2_REPAIR_CANDIDATE_STALE');
  const {roadmapCodeContract,roadmapContractRevision}=await import('../roadmap/roadmap-code-contracts.js');
  const roadmapId=job.optional_context?.roadmap_id,contract=roadmapCodeContract(roadmapId);
  if(!contract||job.optional_context?.roadmap_contract_revision!==roadmapContractRevision(roadmapId)||
     !paths.every(p=>[...contract.code_paths,...contract.test_paths].includes(p))||
     !paths.some(p=>contract.code_paths.includes(p))||!paths.some(p=>contract.test_paths.includes(p)))
   return fail('MAX2_REPAIR_ROADMAP_SCOPE_UNVERIFIED');
  const {normalizeMax2LocalFocus,inspectMax2LocalFocus}=await import('./max2-local-focus.js');
  if(localFocus!==undefined&&verified.executionPolicy!=='LOCAL_ONLY')return fail('MAX2_REPAIR_LOCAL_ONLY_REQUIRED');
  const focus=normalizeMax2LocalFocus(localFocus,{allowedPaths:paths,inspectedPaths:paths,candidateSha:verified.proposedReviewSha});
  if(focus)await inspectMax2LocalFocus(focus,full);
  const {createTeacherReviewRequest}=await import('../teachers/teacher-request.js');
  const request=createTeacherReviewRequest({goal:job.goal,council,
    inspection:{status:'COMPLETE',candidate_sha:verified.proposedReviewSha,evidence},
    candidate:{repository:verified.external.repository,branch:verified.external.branch,sha:verified.proposedReviewSha},
    spec:{candidate_only:true,execution_policy:verified.executionPolicy,repair_evidence_digest:verified.repairEvidenceDigest,
     external_failure_digest:verified.externalDigest,prior_publication_digest:verified.priorPublicationDigest,
     prior_request_id:verified.priorTeacherRequestId,allowed_paths:paths,attempt:verified.attempts+1,max_attempts:verified.maxAttempts,...(focus?{local_focus:focus}:{})},
    patchSummary:'Fresh review of failed candidate; no repair code generated or executed.',
    tests:verified.external.diagnostics.map(j=>({name:j.name,passed:false,run_id:verified.runId,head_sha:verified.failedSha,steps:j.steps})),
    security:{candidate_only:true,production_deploy_allowed:false,cloud_fallback_allowed:false,owner_grant_required:true},
    rollback:{strategy:'Preserve prior receipt archive; new reviewed revision only.'},
    provenance:{source:'MEL_MAX2_REPAIR_DRAFT',job_id:job.id,revision_of:verified.priorTeacherRequestId,
     target_sha:verified.proposedReviewSha,repair_evidence_digest:verified.repairEvidenceDigest,external_failure_digest:verified.externalDigest}});
  // The standard request generator uses a fresh UUID/time. A repair draft
  // is a durable identity instead: re-reading the same reviewed snapshot
  // must not issue a second logical Teacher request.
  request.created_at=new Date(job.updated_at).toISOString();
  delete request.request_id;
  request.request_id='max2-repair-'+await planSha256(JSON.stringify(request));
  const {createTeacherHandoffPacket}=await import('../teachers/teacher-handoff-packet.js');
  const handoff=await createTeacherHandoffPacket({request,job,transport:'max2-repair-candidate',
   additionalEvidence:{repairEvidenceDigest:verified.repairEvidenceDigest,externalDigest:verified.externalDigest,
    priorPublicationDigest:verified.priorPublicationDigest,authorizationGranted:false}});
  return {kind:'MAX2_REPAIR_TEACHER_DRAFT_READY',request,handoff,repairEvidenceDigest:verified.repairEvidenceDigest,
    externalDigest:verified.externalDigest,reviewQueued:false,newOwnerGrantRequired:true,authorizationGranted:false,
    cloudFallbackAllowed:false,releaseAuthorized:false};
 }catch(error){return fail(error?.code==='CODE_HEAD_PIN_MISMATCH'?'MAX2_REPAIR_CANDIDATE_STALE':/^MAX2_LOCAL_FOCUS_[A-Z_]+$/.test(error?.code||'')?error.code:'MAX2_REPAIR_TEACHER_DRAFT_UNCONFIRMED');}
}


// Check the returned answer against the freshly reconstructed handoff and
// candidate. This is a read-only evidence join, not Teacher authentication,
// owner approval, queue admission, or permission to apply a repair.
export async function inspectMax2RepairReviewAnswer({job,env,council,handoff,reply,fetchImpl=fetch}={}){
 const fail=code=>({...wait(code),reviewQueued:false,teacherAuthenticationVerified:false});
 try{
  const fresh=await prepareMax2RepairReviewDraft({job,env,council,localFocus:handoff?.request?.spec?.local_focus,fetchImpl});
  if(fresh.kind!=='MAX2_REPAIR_TEACHER_DRAFT_READY')return fresh;
  const {verifyTeacherHandoffPacket,applyTeacherHandoffReview}=await import('../teachers/teacher-handoff-packet.js');
  await verifyTeacherHandoffPacket(handoff);
  if(handoff.integrity.digest!==fresh.handoff.integrity.digest||handoff.request_id!==fresh.request.request_id||
     handoff.target?.sha!==fresh.request.target_sha)return fail('MAX2_REPAIR_HANDOFF_MISMATCH');
  const review=await applyTeacherHandoffReview(handoff,reply);
  if(review.development_allowed!==true||review.verdict!=='APPROVE_PLAN')return fail('MAX2_REPAIR_TEACHER_REVIEW_NOT_APPROVED');
  const evidence={schema:'mel.max2.repair-review-answer/v1',jobId:job.id,jobRevision:job.updated_at,
   repairEvidenceDigest:fresh.repairEvidenceDigest,externalDigest:fresh.externalDigest,
   packetDigest:handoff.integrity.digest,requestId:review.request_id,targetSha:review.target_sha,
   verdict:review.verdict,feedback:review.feedback};
  return {kind:'MAX2_REPAIR_REVIEW_ANSWER_MATCHED',evidence,reviewAnswerDigest:await planSha256(JSON.stringify(evidence)),
   teacherAuthenticationVerified:false,newOwnerGrantRequired:true,authorizationGranted:false,reviewQueued:false,
   cloudFallbackAllowed:false,releaseAuthorized:false};
 }catch(error){return fail(typeof error?.code==='string'&&/^TEACHER_[A-Z0-9_]{1,100}$/.test(error.code)?error.code:'MAX2_REPAIR_REVIEW_ANSWER_UNCONFIRMED');}
}


// Optional authenticated review evidence. Trust comes only from the configured
// server public key, not from a key or identity submitted with the reply.
// A verified signature is not an owner grant or permission to mutate a job.
const b64url=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function decodeCanonicalB64url(value,length){
 if(typeof value!=='string'||!/^[A-Za-z0-9_-]+$/.test(value)||value.length!==Math.ceil(length*8/6))return null;
 const bytes=Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(value.length/4)*4,'=')),c=>c.charCodeAt(0));
 return bytes.length===length&&b64url(bytes)===value?bytes:null;
}
export async function authenticateMax2RepairReviewAnswer({job,env,council,handoff,reply,attestation,fetchImpl=fetch}={}){
 const fail=code=>({...wait(code),reviewQueued:false,teacherAuthenticationVerified:false});
 try{
  const configured=env?.MEL_MAX2_REPAIR_TEACHER_PUBLIC_KEY_JWK;
  if(typeof configured!=='string'||configured.length>2048)return fail('MAX2_REPAIR_TEACHER_TRUST_KEY_REQUIRED');
  const jwk=JSON.parse(configured);
  if(jwk?.kty!=='EC'||jwk.crv!=='P-256'||Object.hasOwn(jwk,'d')||
     !decodeCanonicalB64url(jwk.x,32)||!decodeCanonicalB64url(jwk.y,32)||
     (jwk.alg!==undefined&&jwk.alg!=='ES256')||
     (jwk.use!==undefined&&jwk.use!=='sig')||
     (jwk.key_ops!==undefined&&JSON.stringify(jwk.key_ops)!=='["verify"]'))
   return fail('MAX2_REPAIR_TEACHER_TRUST_KEY_INVALID');
  const keyId=await planSha256(JSON.stringify({crv:'P-256',kty:'EC',x:jwk.x,y:jwk.y}));
  if(attestation?.schema!=='mel.max2.repair-teacher-attestation/v1'||attestation.keyId!==keyId||
     !digest(attestation.reviewAnswerDigest)||!Object.keys(attestation).every(k=>['schema','keyId','reviewAnswerDigest','signature'].includes(k)))
   return fail('MAX2_REPAIR_TEACHER_ATTESTATION_INVALID');
  const signature=decodeCanonicalB64url(attestation.signature,64);
  if(!signature)return fail('MAX2_REPAIR_TEACHER_ATTESTATION_INVALID');
  const key=await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:jwk.x,y:jwk.y,ext:true},
    {name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  const signed={schema:attestation.schema,keyId,reviewAnswerDigest:attestation.reviewAnswerDigest};
  if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,signature,new TextEncoder().encode(JSON.stringify(signed))))
   return fail('MAX2_REPAIR_TEACHER_SIGNATURE_INVALID');
  const matched=await inspectMax2RepairReviewAnswer({job,env,council,handoff,reply,fetchImpl});
  if(matched.kind!=='MAX2_REPAIR_REVIEW_ANSWER_MATCHED')return {...matched,teacherAuthenticationVerified:false};
  if(matched.reviewAnswerDigest!==attestation.reviewAnswerDigest)return fail('MAX2_REPAIR_TEACHER_SIGNED_ANSWER_MISMATCH');
  return {...matched,kind:'MAX2_REPAIR_TEACHER_AUTHENTICATED',teacherAuthenticationVerified:true,
   teacherKeyId:keyId,teacherAttestationDigest:await planSha256(JSON.stringify({...signed,signature:attestation.signature})),
   newOwnerGrantRequired:true,authorizationGranted:false,reviewQueued:false,releaseAuthorized:false,cloudFallbackAllowed:false};
 }catch{return fail('MAX2_REPAIR_TEACHER_AUTHENTICATION_UNCONFIRMED');}
}
