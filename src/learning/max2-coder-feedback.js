// MAX2 learns only a validator category. Neither free text nor source or
// credentials from prior jobs may enter the next prompt. A parsed proposal
// is still an observation, never a verified solution or execution grant.
import {MentorMemoryRepository,MAX2_CODER_OBSERVATION as kind} from './mentor-memory.js';
import {roadmapContractRevision,codeContractForRoadmapJob} from '../roadmap/roadmap-code-contracts.js';
import {LOCAL_PC_MODEL,LOCAL_PC_CODER_MODEL} from '../models/local-pc-model.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {normalizeOllamaPerformanceEvidence} from '../portability/companion-local-ai-adapter.js';

const schema='mel.max2.coder-observation/v1';
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const category=new Map([
 ['MENTOR_CODE_SYNTAX_INVALID','SYNTAX'],
 ['MENTOR_EXPORT_CONTRACT_REMOVED','API'],
 ['MENTOR_CLASS_CONTRACT_REMOVED','API'],
 ['MENTOR_UNINSPECTED_EDIT','SEARCH'],
 ['MENTOR_ADDITIVE_TEST_REQUIRED','REGRESSION'],
 ['MENTOR_IMPLEMENTATION_REQUIRED','NO_CHANGE'],
 ['MENTOR_JSON_INVALID','FORMAT'],
 ['MAX2_MENTOR_EXACT_EDITS_REQUIRED','FORMAT']
]);
export const coderIssueForError=error=>category.get(error?.code)??null;
export const isCoderFeedback=v=>[...category.values()].includes(v);
function contractKey(job){
 const {roadmap_id:id,roadmap_contract_revision:revision}=job?.optional_context||{};
 return codeContractForRoadmapJob(job)&&revision===roadmapContractRevision(id)?id+'@'+revision:null;
}

export async function rememberCoderResult({db,job,operation,result,error,verify}){
 const key=contractKey(job),issue=error?coderIssueForError(error):'PARSED';
 if(!db?.prepare||!key||!issue||operation?.phase!=='IMPLEMENT'||operation.policy!=='LOCAL_ONLY'||
    operation.jobId!==job.id||operation.nodeId!=='max2-implement-1'||
    job.result_json?.teacher_bridge?.request?.spec?.local_coder_prompt_version!==2||
    result?.kind!=='MAX2_LOCAL_RESULT_OBSERVED'||result.replayAllowed!==false||
    result.operationId!==operation.operationId||!/^local-[a-f0-9]{64}$/.test(result.operationId)||
    !digest(result.resultDigest)||!digest(result.modelDigest)||result.modelDigest!==operation.modelDigest||
    result.cloudFallbackAllowed!==false||typeof verify!=='function')return false;
 const id='max2-coder-'+result.operationId;
 const existing=await db.prepare('SELECT id FROM mentor_lessons WHERE id=? LIMIT 1').bind(id).first();
 if(existing)return false;
 // Recheck the exact immutable result immediately before the runtime fence.
 const command=await db.prepare('SELECT status,result_json FROM computer_commands WHERE id=? AND device_id=? LIMIT 1')
  .bind(result.commandId,operation.deviceId).first();
 if(command?.status!=='SUCCEEDED'||typeof command.result_json!=='string'||
    await planSha256(command.result_json)!==result.resultDigest||await verify()!==true)return false;
 // Derive metrics from the hashed command bytes, never caller-supplied metrics.
 let performance=null;
 try{
  const output=JSON.parse(command.result_json)?.outputs?.[0];
  if(output?.model===operation.model&&output.model_digest===operation.modelDigest&&result.model===operation.model)
   performance=normalizeOllamaPerformanceEvidence(output.inference_metrics);
 }catch{/* No metrics from unreadable evidence. */}
 const memory=new MentorMemoryRepository(db);
 await memory.remember({id,job_id:job.id,kind,goal:key,lesson:issue,outcome:'OBSERVED',tags:['max2','local-only'],
  evidence:{schema,operationId:result.operationId,resultDigest:result.resultDigest,modelDigest:result.modelDigest,
   ...([LOCAL_PC_MODEL,LOCAL_PC_CODER_MODEL].includes(operation.model)&&result.model===operation.model?{model:operation.model}:{}),
   ...(performance?{performance}:{}),
   issue,baseCandidateSha:operation.candidateSha,validation:{validated:false}}});
 return true;
}

// Read once, before Teacher review. Later ticks use ONLY the frozen enum
// in the approved request, even if the memory changes between two ticks.
export async function previousCoderFeedback(db,job){
 const key=contractKey(job);
 if(!key||!db?.prepare)return null;
 const row=await db.prepare('SELECT id,job_id,evidence_json FROM mentor_lessons WHERE kind=? AND goal=? AND outcome=? AND job_id<>? AND job_id<>\'\' AND length(id)=81 AND substr(id,1,17)=\'max2-coder-local-\' AND substr(id,18) NOT GLOB \'*[^0-9a-f]*\' AND json_type(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.operationId\')=\'text\' AND id=(\'max2-coder-\'||json_extract(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.operationId\')) AND json_type(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.modelDigest\')=\'text\' AND length(json_extract(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.modelDigest\'))=64 AND json_extract(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.modelDigest\') NOT GLOB \'*[^0-9a-f]*\' AND json_type(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.resultDigest\')=\'text\' AND length(json_extract(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.resultDigest\'))=64 AND json_extract(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.resultDigest\') NOT GLOB \'*[^0-9a-f]*\' AND json_type(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.validation.validated\')=\'false\' AND json_extract(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.schema\')=\'mel.max2.coder-observation/v1\' AND json_extract(CASE WHEN json_valid(evidence_json) THEN evidence_json ELSE NULL END,\'$.issue\') IN (\'SYNTAX\',\'API\',\'SEARCH\',\'REGRESSION\',\'NO_CHANGE\',\'FORMAT\') ORDER BY created_at DESC,id DESC LIMIT 1')
  .bind(kind,key,'OBSERVED',job.id).first();
 if(!row||!row.job_id||row.job_id===job.id)return null;
 let e;
 try{e=JSON.parse(row.evidence_json);}catch{return null;}
 if(e?.schema!==schema||e.validation?.validated!==false||!digest(e.modelDigest)||!digest(e.resultDigest)||
    (typeof e.operationId!=='string'||!/^local-[a-f0-9]{64}$/.test(e.operationId))||row.id!=='max2-coder-'+e.operationId||!isCoderFeedback(e.issue))return null;
 return e.issue;
}

// Bounded read-only history: one persisted observation per operation.
// PARSED contributes only to the observation denominator, never to verified success.
export async function readPinnedCoderIssueStats(db,specs,observationWindow=null){
 const counts=new Map();
 if(!db?.prepare||!Array.isArray(specs))return counts;
 const rows=await db.prepare('SELECT id,evidence_json FROM mentor_lessons WHERE kind=? AND outcome=? ORDER BY created_at DESC,id DESC LIMIT 200')
  .bind(kind,'OBSERVED').all();
 const seen=new Set();
 for(const row of rows.results||[]){
  let e;
  try{e=JSON.parse(row.evidence_json);}catch{continue;}
  if(e?.schema!==schema||e.validation?.validated!==false||!digest(e.resultDigest)||!digest(e.modelDigest)||
     (typeof e.operationId!=='string'||!/^local-[a-f0-9]{64}$/.test(e.operationId))||row.id!=='max2-coder-'+e.operationId||
     seen.has(e.operationId)||(e.issue!=='PARSED'&&!isCoderFeedback(e.issue)))continue;
  const matches=specs.filter(s=>s?.model===e.model);
  // Counters are keyed by model name; ambiguous digest pins cannot be pooled.
  if(matches.length!==1||matches[0].modelDigest!==e.modelDigest||![LOCAL_PC_MODEL,LOCAL_PC_CODER_MODEL].includes(e.model))continue;
  seen.add(e.operationId);
  const stats=counts.get(e.model)||{observations:0,rejections:0};
  if(observationWindow instanceof Map&&e.issue==='PARSED')observationWindow.set(e.operationId,{model:e.model,modelDigest:e.modelDigest,resultDigest:e.resultDigest,performance:normalizeOllamaPerformanceEvidence(e.performance)});
  stats.observations++;
  if(isCoderFeedback(e.issue))stats.rejections++;
  counts.set(e.model,stats);
 }
 return counts;
}

export async function countPinnedCoderIssues(db,specs){
 const stats=await readPinnedCoderIssueStats(db,specs);
 return new Map([...stats].filter(([,v])=>v.rejections>0).map(([model,v])=>[model,v.rejections]));
}

// A successful parser observation is not a successful implementation.
// A caller must independently verify the candidate CI receipt before using
// this predicate; it only checks the binding to the observed candidate.
export function matchesVerifiedCoderCandidateCi(candidate,proof){
 return typeof candidate?.sha==='string'&&/^[a-f0-9]{40}$/.test(candidate.sha)&&
  typeof candidate.branch==='string'&&candidate.branch.startsWith('candidate/')&&
  candidate.branch.length>'candidate/'.length&&proof?.verified===true&&
  proof.workflow==='full-candidate-ci'&&proof.conclusion==='success'&&
  Number.isSafeInteger(proof.run_id)&&proof.run_id>0&&
  proof.head_sha===candidate.sha&&proof.head_branch===candidate.branch;
}

// Keep verified outcomes separate from parser observations and generic prompt memory.
// verify must recheck the operation-to-candidate binding and remote CI evidence.
export async function rememberVerifiedCoderOutcome({db,job,operationId,candidate,proof,verify}={}){
 const jobId=job?.id,key=contractKey(job);
 if(!db?.prepare||!key||typeof jobId!=='string'||!jobId||typeof operationId!=='string'||!/^local-[a-f0-9]{64}$/.test(operationId)||
    !matchesVerifiedCoderCandidateCi(candidate,proof)||typeof verify!=='function')return false;
 const initialCandidate=Object.freeze({__proto__:null,sha:candidate.sha,branch:candidate.branch,runId:proof.run_id});
 const missionStillBound=()=>job.id===jobId&&contractKey(job)===key;
 const proofStillBound=()=>matchesVerifiedCoderCandidateCi(candidate,proof)&&candidate.sha===initialCandidate.sha&&candidate.branch===initialCandidate.branch&&proof.run_id===initialCandidate.runId;
 if(!missionStillBound()||!proofStillBound())return false;
 const existing=await db.prepare('SELECT id FROM mentor_lessons WHERE id=? LIMIT 1').bind('max2-verified-'+operationId).first();
 if(existing||!missionStillBound())return false;
 if(!proofStillBound())return false;
 const observation=await db.prepare('SELECT job_id,goal,evidence_json FROM mentor_lessons WHERE id=? AND kind=? AND outcome=? LIMIT 1')
  .bind('max2-coder-'+operationId,kind,'OBSERVED').first();
 if(!observation||observation.job_id!==jobId||observation.goal!==key||typeof observation.evidence_json!=='string'||!missionStillBound()||!proofStillBound())return false;
 let e;
 try{e=JSON.parse(observation.evidence_json);}catch{return false;}
 if(e?.schema!==schema||e.operationId!==operationId||e.issue!=='PARSED'||e.validation?.validated!==false||
    !digest(e.resultDigest)||!digest(e.modelDigest)||![LOCAL_PC_MODEL,LOCAL_PC_CODER_MODEL].includes(e.model))return false;
 const evidence=Object.freeze({__proto__:null,schema:'mel.max2.verified-coder-outcome/v1',operationId,model:e.model,modelDigest:e.modelDigest,
  resultDigest:e.resultDigest,baseCandidateSha:e.baseCandidateSha,candidateSha:initialCandidate.sha,candidateBranch:initialCandidate.branch,runId:initialCandidate.runId});
 if(!proofStillBound())return false;
 if(typeof evidence.baseCandidateSha!=='string'||!/^[a-f0-9]{40}$/.test(evidence.baseCandidateSha)||evidence.baseCandidateSha===evidence.candidateSha)return false;
 let verifiedEvidenceJson;
 try{
  verifiedEvidenceJson=JSON.stringify(evidence);
  if(typeof verifiedEvidenceJson!=='string'||!verifiedEvidenceJson)return false;
  if(await verify(evidence)!==true||JSON.stringify(evidence)!==verifiedEvidenceJson)return false;
 }catch{return false;}
 // Do not attribute a receipt if the caller changed the mission during verification.
 if(!missionStillBound())return false;
 if(!proofStillBound())return false;
 const current=await db.prepare('SELECT job_id,goal,evidence_json FROM mentor_lessons WHERE id=? AND kind=? AND outcome=? LIMIT 1')
  .bind('max2-coder-'+operationId,kind,'OBSERVED').first();
 if(!current||current.job_id!==observation.job_id||current.goal!==key||current.evidence_json!==observation.evidence_json)return false;
 if(!missionStillBound())return false;
 if(!proofStillBound())return false;
 const result=await db.prepare('INSERT OR IGNORE INTO mentor_lessons (id,job_id,goal,kind,lesson,evidence_json,outcome,score,tags_json,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM mentor_lessons WHERE id=? AND kind=? AND outcome=? AND job_id=? AND goal=? AND evidence_json=?)')
  .bind('max2-verified-'+operationId,jobId,key,kind,'VERIFIED_CI',verifiedEvidenceJson,'VERIFIED_CI',0,'[]',Date.now(), 'max2-coder-'+operationId,kind,'OBSERVED',observation.job_id,key,observation.evidence_json).run();
 return result?.meta?.changes===1;
}

// Count only persisted, independently verified outcomes for exact pinned models.
// A parser observation is deliberately excluded from this success counter.
export async function readPinnedVerifiedCoderSuccesses(db,specs,observationWindow=null){
 const counts=new Map();
 if(!db?.prepare||!Array.isArray(specs))return counts;
 const rows=await db.prepare('SELECT id,evidence_json FROM mentor_lessons WHERE kind=? AND outcome=? ORDER BY created_at DESC,id DESC LIMIT 200')
  .bind(kind,'VERIFIED_CI').all();
 const seen=new Set(),seenRuns=new Set(),seenCandidates=new Set();
 for(const row of rows.results||[]){
  let e;
  try{e=JSON.parse(row.evidence_json);}catch{continue;}
  if(e?.schema!=='mel.max2.verified-coder-outcome/v1'||typeof e.operationId!=='string'||!/^local-[a-f0-9]{64}$/.test(e.operationId)||
     row.id!=='max2-verified-'+e.operationId||seen.has(e.operationId)||!digest(e.resultDigest)||!digest(e.modelDigest)||
     typeof e.baseCandidateSha!=='string'||!/^[a-f0-9]{40}$/.test(e.baseCandidateSha)||e.baseCandidateSha===e.candidateSha||
     typeof e.candidateSha!=='string'||!/^[a-f0-9]{40}$/.test(e.candidateSha)||typeof e.candidateBranch!=='string'||!e.candidateBranch.startsWith('candidate/')||
     e.candidateBranch.length<=10||!Number.isSafeInteger(e.runId)||e.runId<=0||
     ![LOCAL_PC_MODEL,LOCAL_PC_CODER_MODEL].includes(e.model))continue;
  const matches=specs.filter(s=>s?.model===e.model);
  if(matches.length!==1||matches[0].modelDigest!==e.modelDigest)continue;
  if(observationWindow instanceof Map){
   const observed=observationWindow.get(e.operationId);
   if(!observed||observed.model!==e.model||observed.modelDigest!==e.modelDigest||observed.resultDigest!==e.resultDigest)continue;
  }
  if(seenRuns.has(e.runId)||seenCandidates.has(e.candidateSha))continue;
  seenCandidates.add(e.candidateSha);
  seen.add(e.operationId);
  seenRuns.add(e.runId);
  counts.set(e.model,(counts.get(e.model)||0)+1);
 }
 return counts;
}

// Bind a learning receipt to the exact published package provenance before
// the completion reconciler may attribute CI success to a local coder.
export function matchesCoderPublication(job,evidence){
 const result=job?.result_json,prep=result?.bridge_preparation;
 const intent=result?.max2_implementation_intent,provenance=prep?.mentor?.provenance;
 const publication=prep?.max2_receipt_proof;
 return !!evidence&&prep?.status==='READY'&&intent?.schema==='mel.max2.implementation-intent/v1'&&
  intent.executionPolicy==='LOCAL_ONLY'&&intent.receiptId===evidence.operationId&&
  intent.model===evidence.model&&intent.modelDigest===evidence.modelDigest&&
  provenance?.source==='max2-receipt-code'&&provenance.executionPolicy==='LOCAL_ONLY'&&
  provenance.receiptId===evidence.operationId&&provenance.model===evidence.model&&provenance.resultDigest===evidence.resultDigest&&
  provenance.modelDigest===evidence.modelDigest&&prep.candidate_sha===evidence.baseCandidateSha&&
  prep.candidate_branch===evidence.candidateBranch&&publication?.schema==='mel.max2.bridge-publication/v1'&&
  digest(publication.planDigest)&&publication.planDigest===intent.planDigest&&
  digest(publication.packageDigest)&&publication.packageDigest===provenance.package_sha256&&
  digest(publication.publicationDigest);
}

// Advisory performance only, using the same bounded parsed observation window.
// Never pool different model digests or treat residency as GPU capacity.
export async function readPinnedCoderPerformance(db,specs){
 const window=new Map(), samples=new Map();
 await readPinnedCoderIssueStats(db,specs,window);
 for(const e of window.values()){
  const p=e.performance;
  if(!p||!(p.output_tokens>0)||!(p.eval_duration_ns>0))continue;
  const rate=p.output_tokens/(p.eval_duration_ns/1e9);
  if(!Number.isFinite(rate)||rate<=0||rate>1e6)continue;
  const entry=samples.get(e.model)||{modelDigest:e.modelDigest,rates:[],gpuResidencySamples:0};
  entry.rates.push(rate);
  if(p.gpu_evidence==='OLLAMA_VRAM_RESIDENCY_REPORTED')entry.gpuResidencySamples++;
  samples.set(e.model,entry);
 }
 return new Map([...samples].map(([model,e])=>{
  const rates=e.rates.sort((a,b)=>a-b),mid=Math.floor(rates.length/2);
  return [model,{modelDigest:e.modelDigest,observations:rates.length,medianTokensPerSecond:rates.length%2?rates[mid]:(rates[mid-1]+rates[mid])/2,gpuResidencySamples:e.gpuResidencySamples}];
 }));
}
