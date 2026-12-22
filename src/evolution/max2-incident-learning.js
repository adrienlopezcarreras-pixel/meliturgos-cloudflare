import {hasValidMax2InspectionCoverage} from './max2-inspection-evidence.js';
// Diagnostic only. Learn from signed historical evidence; never authorize a
// new operation or transfer a previous approval. No raw model output is copied
// into an instruction, Teacher request or user-visible question.
import {codeContractForRoadmapJob} from '../roadmap/roadmap-code-contracts.js';
import {canonicalProofResponse,compactIncidentIssue,decodeMax2LocalPlanJson,incidentPlanIssue,isMax2ProofPlan} from './max2-local-plan-json.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';

// Only the choice of wire format is shared between missions. The same
// device must have rejected two pairs for different targets in the last day.
// Never load a model response, device command or an old grant into a prompt.
export async function preferLabelledProofPlan(db,device,now){
 if(typeof device!=='string'||!device.trim()||!Number.isSafeInteger(now)||now<=0)return false;
 try{
  const row=await db.prepare(`SELECT count(DISTINCT target) AS targets FROM (
    SELECT json_extract(metadata_json,'$.job.optional_context.roadmap_id') AS target
    FROM dev_bridge_state WHERE bridge_id GLOB 'max2-rejected-plan:*'
      AND status='REJECTED' AND last_seen>? AND last_seen<=? AND json_valid(metadata_json)
      AND json_extract(metadata_json,'$.reason')='MAX2_LOCAL_PROOF_PAIR_REJECTED'
      AND json_type(metadata_json,'$.replaySafe')='false'
      AND json_extract(metadata_json,'$.job.requested_by')='mel-autonomy'
      AND json_type(metadata_json,'$.job.optional_context.proof_recipe_only')='true'
      AND json_extract(metadata_json,'$.job.result_json.max2_local_journal[1].deviceId')=?
      AND json_extract(metadata_json,'$.job.result_json.max2_local_journal[1].nodeId')='max2-plan-2'
      AND json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.spec.local_planning_prompt_version')=7
      AND coalesce(json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.spec.local_proof_format'),'') NOT IN ('details-en-v4','details-en-v5')
      AND json_extract(metadata_json,'$.job.result_json.max2_local_journal[0].deviceId')=?
    ORDER BY last_seen DESC LIMIT 12) WHERE target GLOB 'ROADMAP-PROOF-*'`)
   .bind(now-86400000,now,device,device).first();
  return Number.isSafeInteger(row?.targets)&&row.targets>=2&&row.targets<=12;
 }catch{return false;}
}

// A cross-mission preference must not repeat the very format which failed
// for this job. Read only the shape flag, including archives made before
// rollout. This changes presentation on a NEW Teacher request only.
export async function rejectedLabelledProofPlan(db,job){
 return rejectedProofPlanFormat(db,job,'details-en-v5');
}

export async function rejectedProofPlanFormat(db,job,format){
 if(!['details-en-v4','details-en-v5'].includes(format))return false;
 const hint=job?.result_json?.max2_plan_recovery;
 if(hint?.reason!=='MAX2_LOCAL_PROOF_PAIR_REJECTED'||typeof hint.previous_request!=='string'||!hint.previous_request.trim()||
    typeof hint.archive!=='string'||!/^max2-rejected-plan:[a-f0-9]{64}$/.test(hint.archive)||
    !Number.isSafeInteger(hint.archived_at)||hint.archived_at<=0||!job?.id||
    job.requested_by!=='mel-autonomy'||job.optional_context?.proof_recipe_only!==true)return false;
 try{
  const match=await db.prepare(`SELECT 1 AS rejected FROM dev_bridge_state
   WHERE bridge_id=? AND status='REJECTED' AND last_seen=? AND json_valid(metadata_json)
    AND json_extract(metadata_json,'$.reason')='MAX2_LOCAL_PROOF_PAIR_REJECTED'
    AND json_type(metadata_json,'$.replaySafe')='false'
    AND json_extract(metadata_json,'$.job.id')=?
    AND json_extract(metadata_json,'$.job.requested_by')='mel-autonomy'
    AND json_extract(metadata_json,'$.job.optional_context.roadmap_id')=?
    AND json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.request_id')=?
    AND json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.spec.local_proof_format')=?
    AND json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.spec.local_planning_prompt_version')=7
    AND json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.spec.local_proof_transport')='bounded-text-v1'
    LIMIT 1`).bind(hint.archive,hint.archived_at,job.id,job.optional_context.roadmap_id,hint.previous_request,format).first();
  return match?.rejected===1;
 }catch{return false;}
}

const questions=Object.freeze({
 TEMPLATE:'Which concrete fix and new test express the observed fault without copying any prompt hints?',
 FORMAT:'How should the plan encode all required fields as valid JSON?',
 PATH:'Which inspected source path must be copied exactly?',
 DECISION:'Why is implementation required, without invented live checks?',
 EMPTY:'Which specific repair details must replace empty required fields?',
 LENGTH:'How can the same concrete action fit the 48-character field limit?',
 CONTENT:'Which observed cause, concrete fix and regression input/expected result are missing?',
 CONTEXT:'How can the proposed repair fit the approved edit scope and prompt budget?'
});
const keyFor=Object.freeze({
 MAX2_INCIDENT_PLAN_FORMAT:'FORMAT',MAX2_INCIDENT_PLAN_PATH:'PATH',
 MAX2_INCIDENT_PLAN_DECISION:'DECISION',MAX2_INCIDENT_PLAN_CONTENT:'CONTENT'
});
export function incidentLearningQuestionIds(raw,sourcePath,format){

 const files=[{path:sourcePath}];
 try{decodeMax2LocalPlanJson(raw,7,files);return [compactIncidentIssue(raw,format)||'CONTEXT'];}
 catch{
  const reason=keyFor[incidentPlanIssue(typeof raw==='string'?raw:'',files)]||'CONTENT';
  if(reason==='CONTENT'){
   try{
    const plan=JSON.parse(raw.trim().replace(/^`{3}json\s*([\s\S]*?)\s*`{3}$/i,'$1'));
    const values=['CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN'].map(k=>plan[k]);
    if(values.some(v=>typeof v==='string'&&!v.trim()))return ['EMPTY'];
    if(values.some(v=>typeof v==='string'&&Array.from(v).length>48))return ['LENGTH'];
   }catch{}
  }
  return [reason];
 }
}
export function validIncidentLearningQuestions(ids){
 return Array.isArray(ids)&&ids.length>0&&ids.length<=2&&new Set(ids).size===ids.length&&
  ids.every(id=>typeof id==='string'&&Object.hasOwn(questions,id));
}
export function incidentLearningQuestionText(ids){
 if(!validIncidentLearningQuestions(ids))return null;
 return ids.map(id=>questions[id]).join(' ');
}
// Older text requests inspected generic roadmap files. Without a verified
// target only a syntax failure or a missing required value can be learned.
// Do not accept a path, validate a proposal or infer any file access here.
function legacyShapeIssue(raw){
 let plan;
 try{plan=JSON.parse(raw.trim().replace(/^`{3}json\s*([\s\S]*?)\s*`{3}$/i,'$1'));}
 catch{return 'FORMAT';}
 if(!plan||typeof plan!=='object'||Array.isArray(plan))return 'FORMAT';
 const keys=['CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN'];
 if(!keys.every(k=>typeof plan[k]==='string'))return 'FORMAT';
 return keys.some(k=>!plan[k].trim())?'EMPTY':null;
}

// Only the archived Teacher's exact inspection may supply file names.
// Model text and task descriptions cannot become future instructions.
export async function collectProofLearningQuestions(db,job){
 if(!isMax2ProofPlan(job))return null;
 const j=job.result_json,archives=j?.max2_local_planning_archive;
 if(!Array.isArray(archives))return null;
 const pair=archives.at(-1),dag=pair?.workDag,authority=dag?.max2_authority;
 if(pair?.schema!=='mel.max2.completed-planning-archive/v1'||pair.jobId!==job.id||
    dag?.job_id!==job.id||dag.status!=='COMPLETED'||!Array.isArray(dag.nodes)||dag.nodes.length!==2||
    authority?.jobId!==job.id||authority.executionPolicy!=='LOCAL_ONLY'||!authority.teacherRequestId||
    !/^[a-f0-9]{40}$/.test(dag.candidate_sha)||authority.candidateSha!==dag.candidate_sha||
    !Array.isArray(pair.localJournal)||pair.localJournal.length!==2||!Array.isArray(pair.proofs)||pair.proofs.length!==2||
    !Array.isArray(j.teacher_bridge_history))return null;
 const history=j.teacher_bridge_history.filter(h=>h?.request?.request_id===authority.teacherRequestId);
 const old=history[0],r=old?.request,i=r?.inspection;
 if(history.length!==1||old.status!=='STALE'||old.stale_reason!=='PLANNING_PAIR_WORKER_AND_OWNER_ROTATED'||
    r.spec?.local_planning_prompt_version!==7||r.spec.roadmap_id!==job.optional_context.roadmap_id||
    r.target_sha!==dag.candidate_sha||r.candidate?.sha!==r.target_sha||!r.candidate.repository||
    i?.status!=='COMPLETE'||i.candidate_remote_verified!==true||i.candidate_sha!==r.target_sha||
    !Array.isArray(i.evidence))return null;
 const contract=codeContractForRoadmapJob(job);
 const reads=i.evidence.filter(e=>e?.kind==='CODE_READ'&&e.repository===r.candidate.repository&&
   e.branch===r.target_sha&&hasValidMax2InspectionCoverage(e)).map(e=>e.path);
 const paths=reads.filter(path=>[...contract.code_paths,...contract.test_paths].includes(path));
 const legacy=!paths.length&&r.spec.local_proof_transport==='bounded-text-v1'&&
  r.spec.local_proof_format===undefined&&r.spec.local_proof_result==='ok-v1'&&
  reads.some(path=>['src/evaluation/capability-watch-runtime.js','src/roadmap/master-roadmap.js'].includes(path));
 if(!paths.length&&!legacy)return null;
 try{
  const ids=new Set(),commands=new Set(),sessions=new Set();
  for(const [index,receipt] of pair.localJournal.entries()){
   const node=dag.nodes[index],proof=pair.proofs[index];
   if(receipt?.schema!=='mel.max2.local-receipt/v1'||!receipt.commandId||!receipt.deviceId||!receipt.sessionId||commands.has(receipt.commandId)||sessions.has(receipt.sessionId)||
      node.id!=='max2-plan-'+(index+1)||receipt.nodeId!==node.id||node.status!=='COMPLETED'||
      receipt.deviceId!==node.payload?.deviceId||proof?.status!=='SUCCEEDED'||proof.errorCode!==null||
      proof.resultDigest!==node.result?.resultDigest)return null;
   commands.add(receipt.commandId);sessions.add(receipt.sessionId);
   const row=await db.prepare('SELECT status,session_id,result_json FROM computer_commands WHERE id=? AND device_id=? LIMIT 1')
    .bind(receipt.commandId,receipt.deviceId).first();
   if(row?.status!=='SUCCEEDED'||row.session_id!==receipt.sessionId||typeof row.result_json!=='string'||
      await planSha256(row.result_json)!==proof.resultDigest)return null;
   const outputs=JSON.parse(row.result_json)?.outputs;
   if(!Array.isArray(outputs)||outputs.length!==1||typeof outputs[0]?.text!=='string')return null;
   const issue=legacy?legacyShapeIssue(outputs[0].text):proofPlanIssue(canonicalProofResponse(outputs[0].text,r.spec),paths,r.spec);
   if(!issue)return null; // A valid alternative is not a rejected pair.
   ids.add(issue);
  }
  return [...ids];
 }catch{return null;}
}

export function proofPlanIssue(raw,paths,spec){
 const files=paths.map(path=>({path}));
 try{decodeMax2LocalPlanJson(raw,7,files,spec);return null;}catch{}
 let target;
 try{target=JSON.parse(raw.trim().replace(/^```json\s*([\s\S]*?)\s*```$/i,'$1')).FICHIERS;}catch{return 'FORMAT';}
 const [id]=incidentLearningQuestionIds(raw,paths.includes(target)?target:paths[0]);
 return id==='CONTEXT'?'CONTENT':id;
}

export async function collectIncidentLearningQuestions(db,job){
 const result=job?.result_json;
 const archives=result?.max2_local_planning_archive;
 if(!Array.isArray(archives))return null;
 const pair=archives.findLast(a=>a?.schema==='mel.max2.completed-planning-archive/v1');
 if(!pair||pair.jobId!==job.id||pair.localJournal?.length!==2||pair.proofs?.length!==2)return null;
 const dag=pair.workDag,auth=dag?.max2_authority,teacherId=auth?.teacherRequestId;
 if(!teacherId||auth.jobId!==job.id||auth.executionPolicy!=='LOCAL_ONLY'||
    dag.job_id!==job.id||dag.status!=='COMPLETED'||!Array.isArray(dag.nodes)||dag.nodes.length!==2||
    !/^[a-f0-9]{40}$/.test(dag.candidate_sha)||auth.candidateSha!==dag.candidate_sha||
    !Array.isArray(result.teacher_bridge_history)||!Array.isArray(pair.localJournal)||!Array.isArray(pair.proofs))return null;
 const reviews=result.teacher_bridge_history.filter(h=>h?.request?.request_id===teacherId);
 const old=reviews.length===1?reviews[0]:null,r=old?.request;
 const path=r?.spec?.local_focus?.ranges?.[0]?.path;
 if(old?.status!=='STALE'||old.stale_reason!=='PLANNING_PAIR_WORKER_AND_OWNER_ROTATED'||
    r.target_sha!==dag.candidate_sha||r.spec?.local_planning_prompt_version!==6||
    typeof path!=='string'||!path)return null;
 try{
  const ids=[],commands=new Set(),sessions=new Set();
  for(const [i,receipt] of pair.localJournal.entries()){
   const node=dag.nodes[i],proof=pair.proofs[i];
   if(receipt?.schema!=='mel.max2.local-receipt/v1'||!receipt.commandId||!receipt.deviceId||!receipt.sessionId||
      commands.has(receipt.commandId)||sessions.has(receipt.sessionId)||receipt.nodeId!=='max2-plan-'+(i+1)||receipt.nodeId!==node?.id||
      node.status!=='COMPLETED'||node.payload?.deviceId!==receipt.deviceId||proof?.status!=='SUCCEEDED'||
      proof.errorCode!==null||!proof.resultDigest||proof.resultDigest!==node.result?.resultDigest)return null;
   commands.add(receipt.commandId);sessions.add(receipt.sessionId);
   const row=await db.prepare('SELECT status,session_id,result_json FROM computer_commands WHERE id=? AND device_id=? LIMIT 1')
    .bind(receipt.commandId,receipt.deviceId).first();
   if(row?.status!=='SUCCEEDED'||row.session_id!==receipt.sessionId||typeof row.result_json!=='string'||
      await planSha256(row.result_json)!==pair.proofs[i]?.resultDigest)return null;
   const outputs=JSON.parse(row.result_json)?.outputs;
   if(!Array.isArray(outputs)||outputs.length!==1||typeof outputs[0]?.text!=='string')return null;
   const [issue]=incidentLearningQuestionIds(outputs[0].text,path,r.spec.local_incident_format);
   // A valid alternative is not proof of a context overflow. Do not
   // turn a successful plan into a negative lesson on the next release.
   if(issue==='CONTEXT')return null;
   ids.push(issue);
  }
  return [...new Set(ids)];
 }catch{return null;}
}


 // Cumulative rejection evidence is scoped to the exact job, roadmap and candidate.
export async function rejectedProofPlanFormats(db,job,candidateSha){
 if(job?.requested_by!=='mel-autonomy'||job.optional_context?.proof_recipe_only!==true||
    typeof job.id!=='string'||!job.id||typeof job.optional_context.roadmap_id!=='string'||
    typeof candidateSha!=='string'||! /^[a-f0-9]{40}$/.test(candidateSha))return [];
 try{
  const result=await db.prepare(`SELECT DISTINCT json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.spec.local_proof_format') AS format
   FROM dev_bridge_state WHERE bridge_id GLOB 'max2-rejected-plan:*' AND status='REJECTED' AND json_valid(metadata_json)
    AND json_extract(metadata_json,'$.reason')='MAX2_LOCAL_PROOF_PAIR_REJECTED'
    AND json_type(metadata_json,'$.replaySafe')='false'
    AND json_extract(metadata_json,'$.job.id')=?
    AND json_extract(metadata_json,'$.job.requested_by')='mel-autonomy'
    AND json_type(metadata_json,'$.job.optional_context.proof_recipe_only')='true'
    AND json_extract(metadata_json,'$.job.optional_context.roadmap_id')=?
    AND json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.target_sha')=?
    AND json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.spec.local_planning_prompt_version')=7
    AND json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.spec.local_proof_transport')='bounded-text-v1'
    AND json_extract(metadata_json,'$.job.result_json.teacher_bridge.request.spec.local_proof_format') IN ('details-en-v4','details-en-v5','keys-en-v3')`)
   .bind(job.id,job.optional_context.roadmap_id,candidateSha).all();
  if(result?.success===false||!Array.isArray(result?.results))throw new Error('Invalid rejection history result');
  return [...new Set(result.results.map(row=>row.format).filter(format=>['details-en-v4','details-en-v5','keys-en-v3'].includes(format)))];
 }catch{
  // Without durable rejection evidence, a retry cannot be proven safe.
  throw Object.assign(new Error('MAX2_LOCAL_PROOF_MEMORY_UNAVAILABLE'),{code:'MAX2_LOCAL_PROOF_MEMORY_UNAVAILABLE'});
 }
}


// A recovery proposal is diagnostic only: it cannot clear a block or grant
// execution. A fresh Teacher review must establish a different method.
export function proofStrategyRecoveryProposal(block){
 if(block?.code!=='MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED'||
    !/^[a-f0-9]{40}$/.test(block.candidateSha||'')||
    typeof block.roadmapId!=='string'||!block.roadmapId.trim())return null;
 return {
  schema:'mel.max2.strategy-recovery/v1',
  candidateSha:block.candidateSha,
  roadmapId:block.roadmapId,
  decision:'REVIEW',
  strategy:'targeted-reinspection',
  requiredEvidence:['fresh-source-inspection','revised-technical-approach','bounded-regression-test'],
  teacherReviewRequired:true,
  reviewRequest:{
   kind:'STRATEGY_RECOVERY_REVIEW_ONLY',
   objective:'Identify a materially different technical approach, not another proof format.',
   requiredOutputs:['failure-cause','revised-scope','alternative-method','regression-test'],
   candidateSha:block.candidateSha,
   roadmapId:block.roadmapId,
   implementationAllowed:false
  },
  ownerAuthorizationRequired:true,
  replay:false,
  executionAuthorized:false
 };
}

// A Teacher recommendation is untrusted diagnostic evidence, not an
// executable instruction. Council must evaluate it against fresh source.
export function proofStrategyCouncilProposal(job){
 const result=job?.result_json,block=result?.max2_strategy_block;
 const record=result?.max2_strategy_recovery_review,review=record?.review;
 const request=result?.teacher_bridge?.request;
 if(!proofStrategyRecoveryProposal(block)||block.roadmapId!==job.optional_context?.roadmap_id||
    record?.targetSha!==block.candidateSha||record?.roadmapId!==block.roadmapId||
    record?.executionAuthorized!==false||record?.replay!==false||
    request?.spec?.strategy_recovery_review?.kind!=='STRATEGY_RECOVERY_REVIEW_ONLY'||
    result.teacher_bridge.status!=='ANSWERED'||typeof record.requestId!=='string'||!record.requestId.trim()||
    JSON.stringify(result.teacher_bridge.review)!==JSON.stringify(review)||
    request.provenance?.job_id!==job.id||request.target_sha!==block.candidateSha||request.request_id!==record.requestId||
    review?.request_id!==record.requestId||review?.target_sha!==block.candidateSha||
    review?.development_allowed!==false||!['APPROVE_PLAN','NEEDS_CHANGES','REJECT'].includes(review?.verdict)||
    typeof review.feedback!=='string'||!review.feedback.trim()||review.feedback.length>400)return null;
 return {schema:'mel.max2.strategy-council-review/v1',candidateSha:block.candidateSha,
  roadmapId:block.roadmapId,teacherRequestId:record.requestId,
  recommendation:{verdict:review.verdict,feedback:review.feedback},
  requiredChecks:['fresh-inspection','materially-different-method','regression-test','owner-authority'],
  executionAuthorized:false,replay:false};
}

 // Pure selection: never return a rejected format; null means review required.
export function selectProofRetryFormat({rejectedLines=false,rejectedDetails=false,rejectedGuided=false,preferLines=false,hasQuestions=false,linesAdmissible=preferLines||rejectedDetails}={}){
 if(rejectedLines&&rejectedDetails)return !rejectedGuided&&hasQuestions?'keys-en-v3':null;
 if(rejectedLines)return hasQuestions?'details-en-v4':null;
 if(rejectedDetails)return linesAdmissible?'details-en-v5':!rejectedGuided&&hasQuestions?'keys-en-v3':null;
 if(preferLines&&linesAdmissible)return 'details-en-v5';
 return hasQuestions?'details-en-v4':linesAdmissible?'details-en-v5':null;
}
