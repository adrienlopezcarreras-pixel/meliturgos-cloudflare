// Candidate-only bridge from the tracked MEL meter to the canonical dev job.
// No scheduler, separate quota, schema migration or automatic provider retry.
// The caller owns the canonical runtime fence. Only the exact tracked receipt
// may be journaled or observed; test doubles do not prove live qualification.
import { measureTextNeurons } from '../augmentio/neuron-budget.js';
import { closeTrackedLegacyCall } from '../augmentio/neuron-cutover.js';
import { extractWorkersAIText } from '../augmentio/workers-ai-adapter.js';
import { planSha256 } from '../portability/atomic-dispatch.mjs';
const sha = v => typeof v==='string' && /^[a-f0-9]{40}$/.test(v);
const id = v => typeof v==='string' && /^[A-Za-z0-9_.:-]{1,180}$/.test(v);
const wait = code => ({kind:'WAIT',code,replayAllowed:false,activationAuthorized:false});
const fail = code => {throw Object.assign(Error(code),{code});};
const field='max2_provider_journal';
const sensitive=/(bearer\s+[a-z0-9._~+\/=-]{8,}|\bsk-[a-z0-9_-]{8,}|\bgh[pousr]_[a-z0-9]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;

export async function createMax2ProviderOperation({jobId,nodeId,jobRevision,candidateSha,teacherRequestId,ownerControlVersion,workerSha,model,inputs,reservedNeurons}={}) {
 if(!id(jobId)||!id(nodeId)||!id(teacherRequestId)||!sha(candidateSha)||!sha(workerSha)||
    !Number.isSafeInteger(jobRevision)||jobRevision<=0||!Number.isSafeInteger(ownerControlVersion)||ownerControlVersion<=0||
    typeof model!=='string'||measureTextNeurons(model,{prompt_tokens:1,completion_tokens:0})===null||
    !Number.isSafeInteger(reservedNeurons)||reservedNeurons<=0||reservedNeurons>5400||
    !inputs||!Array.isArray(inputs.messages)||!inputs.messages.length||inputs.messages.length>32||
    !inputs.messages.every(m=>m&&['system','assistant','user'].includes(m.role)&&typeof m.content==='string'&&m.content.length>0&&Object.keys(m).every(k=>['role','content'].includes(k)))||
    inputs.messages.reduce((n,m)=>n+m.content.length,0)>64000||
    !Number.isSafeInteger(inputs.max_tokens)||inputs.max_tokens<1||inputs.max_tokens>8192||
    Object.keys(inputs).some(k=>!['messages','max_tokens'].includes(k)))fail('MAX2_PROVIDER_OPERATION_INVALID');
 const requestDigest=await planSha256(JSON.stringify({model,messages:inputs.messages.map(m=>({role:m.role,content:m.content})),max_tokens:inputs.max_tokens}));
 // Revision is the admission fence, not a way to create a fresh charge for
 // an operation whose journal write itself changed the revision.
 const identity={jobId,nodeId,candidateSha,teacherRequestId,ownerControlVersion,workerSha,model,requestDigest};
 const receiptId='max2-'+await planSha256(JSON.stringify(identity));
 return Object.freeze({...identity,receiptId,jobRevision,reservedNeurons});
}
function boundJob(job,op) {
 const b=job?.result_json?.teacher_bridge;
 return job?.id===op.jobId&&job.requested_by==='mel-autonomy'&&job.status==='TEACHER_APPROVED'&&
  b?.status==='ANSWERED'&&b.review?.verdict==='APPROVE_PLAN'&&b.review?.development_allowed===true&&
  b.request?.request_id===op.teacherRequestId&&b.review?.request_id===op.teacherRequestId&&
  b.request?.candidate?.branch==='candidate/mel-clean-autonomy'&&b.request?.candidate?.sha===op.candidateSha;
}
const entries=job=>job?.result_json?.[field]??[];
async function meterRow(db,op) {
 return db.prepare('SELECT id,worker_sha,day,state,started_at,finished_at,spent FROM mel_neuron_legacy_inflight WHERE id=? LIMIT 1').bind(op.receiptId).first();
}
function rowMatches(row,op) {
 return row?.id===op.receiptId&&row.worker_sha===op.workerSha&&
  typeof row.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(row.day)&&
  Number.isSafeInteger(row.started_at)&&row.started_at>0;
}
async function recordValid(record,op,row) {
 if(!record||record.schema!=='mel.max2.provider-journal/v1'||record.receiptId!==op.receiptId||
  record.nodeId!==op.nodeId||record.jobId!==op.jobId||record.candidateSha!==op.candidateSha||
  record.teacherRequestId!==op.teacherRequestId||record.ownerControlVersion!==op.ownerControlVersion||
  record.workerSha!==op.workerSha||record.model!==op.model||record.requestDigest!==op.requestDigest||
  record.day!==row.day||!Number.isFinite(record.measuredNeurons)||
  measureTextNeurons(op.model,record.usage)!==record.measuredNeurons||
  !['USABLE','UNUSABLE'].includes(record.resultState)||
  (record.resultState==='USABLE'?(typeof record.text!=='string'||!record.text.trim()||record.text.length>32000||sensitive.test(record.text)):record.text!==null))return false;
 const {resultDigest,...body}=record;
 return resultDigest===await planSha256(JSON.stringify(body));
}
export function createMax2ProviderJournal({db,repository,operation:op}={}) {
 if(!db?.prepare||typeof repository?.get!=='function'||typeof repository?.update!=='function'||
   !op||typeof op.receiptId!=='string'||!/^max2-[a-f0-9]{64}$/.test(op.receiptId))fail('MAX2_PROVIDER_JOURNAL_CONFIG_INVALID');
 async function observe(){
  try{
   const job=await repository.get(op.jobId);
   if(!boundJob(job,op))return wait('MAX2_PROVIDER_JOB_FENCE_LOST');
   const records=entries(job);
   if(!Array.isArray(records)||records.length>32)return wait('MAX2_PROVIDER_JOURNAL_INVALID');
   const matches=records.filter(r=>r?.nodeId===op.nodeId);
   if(matches.length>1)return wait('MAX2_PROVIDER_JOURNAL_CONFLICT');
   const record=matches[0];
   const row=await meterRow(db,op);
   if(!row)return record?wait('MAX2_PROVIDER_METER_RECEIPT_MISSING'):
    job.updated_at===op.jobRevision?{kind:'NOT_STARTED',replayAllowed:false,activationAuthorized:false}:wait('MAX2_PROVIDER_JOB_REVISION_CHANGED');
   if(!rowMatches(row,op))return wait('MAX2_PROVIDER_METER_RECEIPT_MISMATCH');
   if(!record)return wait(row.state==='NOT_SENT'?'MAX2_PROVIDER_NOT_SENT_REQUIRES_RECONCILIATION':'MAX2_PROVIDER_OUTCOME_UNKNOWN');
   if(!await recordValid(record,op,row))return wait('MAX2_PROVIDER_JOURNAL_INVALID');
   if(row.state==='OPEN')return wait('MAX2_PROVIDER_JOURNALED_UNSETTLED');
   if(row.state!=='ACCOUNTED'||row.spent!==record.measuredNeurons||
      !Number.isSafeInteger(row.finished_at)||row.finished_at<row.started_at)return wait('MAX2_PROVIDER_ACCOUNTING_UNVERIFIED');
   if(record.measuredNeurons>op.reservedNeurons)return wait('MAX2_PROVIDER_BOUND_EXCEEDED');
   if(record.resultState!=='USABLE')return wait('MAX2_PROVIDER_RESULT_UNUSABLE');
   return {kind:'MAX2_PROVIDER_RESULT_OBSERVED',receiptId:op.receiptId,resultDigest:record.resultDigest,
    text:record.text,measuredNeurons:record.measuredNeurons,replayAllowed:false,activationAuthorized:false};
  }catch{return wait('MAX2_PROVIDER_JOURNAL_UNAVAILABLE');}
 }
 async function journalResult(observed){
  try{
   const job=await repository.get(op.jobId);
   if(!boundJob(job,op)||job.updated_at!==op.jobRevision)return false;
   const records=entries(job);
   if(!Array.isArray(records)||records.length>=32||records.some(r=>r?.nodeId===op.nodeId))return false;
   const row=await meterRow(db,op);
   if(!rowMatches(row,op)||row.state!=='OPEN'||row.spent!==null||
      observed?.receiptId!==op.receiptId||observed.workerSha!==op.workerSha||observed.day!==row.day||
      observed.model!==op.model)return false;
   const rawUsage=observed.output?.usage;
   const measured=measureTextNeurons(op.model,rawUsage);
   if(measured===null||measured!==observed.measuredNeurons||observed.output?.local===true||observed.output?.provider==='local-pc')return false;
   const usage={prompt_tokens:rawUsage.prompt_tokens,completion_tokens:rawUsage.completion_tokens};
   if(rawUsage.total_tokens!==undefined)usage.total_tokens=rawUsage.total_tokens;
   const answer=extractWorkersAIText(observed.output);
   const usable=typeof answer==='string'&&answer.trim()&&answer.length<=32000&&!sensitive.test(answer);
   const body={schema:'mel.max2.provider-journal/v1',receiptId:op.receiptId,nodeId:op.nodeId,jobId:op.jobId,
    candidateSha:op.candidateSha,teacherRequestId:op.teacherRequestId,ownerControlVersion:op.ownerControlVersion,
    workerSha:op.workerSha,model:op.model,requestDigest:op.requestDigest,day:row.day,
    measuredNeurons:measured,usage,resultState:usable?'USABLE':'UNUSABLE',text:usable?answer:null};
   const record={...body,resultDigest:await planSha256(JSON.stringify(body))};
   await repository.update(op.jobId,{result_json:{...job.result_json,[field]:[...records,record]}},{expected:job});
   // A lost write acknowledgement may have committed; never call again.
   // Confirm the canonical persisted row, not just the caller's returned object.
   const after=await repository.get(op.jobId);
   const saved=entries(after);
   return boundJob(after,op)&&Array.isArray(saved)&&saved.filter(r=>r?.nodeId===op.nodeId).length===1&&
     saved.some(r=>r.resultDigest===record.resultDigest)&&await recordValid(saved.find(r=>r.nodeId===op.nodeId),op,row);
  }catch{return false;}
 }
 // Reconcile only an already durable, measured result. The canonical meter
 // performs its idempotent settlement; no provider binding is needed.
 async function reconcile({verifyFence,now=Date.now}={}){
  if(typeof verifyFence!=='function'||typeof now!=='function')return wait('MAX2_PROVIDER_RECOVERY_FENCE_REQUIRED');
  try{
   if(await verifyFence()!==true)return wait('MAX2_PROVIDER_RECOVERY_FENCE_LOST');
   const existing=await observe();
   if(existing.code!=='MAX2_PROVIDER_JOURNALED_UNSETTLED')return existing;
   const job=await repository.get(op.jobId);
   if(!boundJob(job,op))return wait('MAX2_PROVIDER_JOB_FENCE_LOST');
   const records=entries(job);
   if(!Array.isArray(records)||records.length>32)return wait('MAX2_PROVIDER_JOURNAL_INVALID');
   const matches=records.filter(r=>r?.nodeId===op.nodeId);
   const row=await meterRow(db,op);
   if(matches.length!==1||!rowMatches(row,op)||row.state!=='OPEN'||row.spent!==null||
      !await recordValid(matches[0],op,row))return wait('MAX2_PROVIDER_RECOVERY_EVIDENCE_CHANGED');
   if(await verifyFence()!==true)return wait('MAX2_PROVIDER_RECOVERY_FENCE_LOST');
   const latest=await repository.get(op.jobId);
   if(!boundJob(latest,op)||latest.updated_at!==job.updated_at||
      JSON.stringify(entries(latest))!==JSON.stringify(records))return wait('MAX2_PROVIDER_RECOVERY_EVIDENCE_CHANGED');
   const settled=await closeTrackedLegacyCall(db,{workerSha:op.workerSha,id:op.receiptId,
    now:now(),state:'ACCOUNTED',spent:matches[0].measuredNeurons});
   if(!['COMMITTED','OBSERVED'].includes(settled.kind))return wait('MAX2_PROVIDER_SETTLEMENT_UNCONFIRMED');
   if(await verifyFence()!==true)return wait('MAX2_PROVIDER_RECOVERY_FENCE_LOST');
   return observe();
  }catch{return wait('MAX2_PROVIDER_RECOVERY_UNAVAILABLE');}
 }
 return Object.freeze({observe,journalResult,reconcile});
}
