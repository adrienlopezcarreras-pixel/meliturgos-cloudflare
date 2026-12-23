const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const missionSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const wait = code => ({kind:'WAIT',code,consultationSent:false,releaseAuthorized:false});
import {ensureCompanionSovereigntyTables} from '../portability/companion-sovereignty-executor.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';

export function redactMax2TechnicalReceipt(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/ig,'$1[REDACTED]')
    .replace(/\bbearer\s+[A-Za-z0-9._~+\/=-]+/ig,'Bearer [REDACTED]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,'[REDACTED_GITHUB_TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,'[REDACTED_GITHUB_TOKEN]')
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,'[REDACTED_PRIVATE_KEY]')
    .replace(/([A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY))=.{1,200}/g,'$1=[REDACTED]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^@\s]+@/g,'$1[REDACTED]@');
}

export function ingestMax2AuthorizedTechnicalReceipt({authorized=false,missionSha,candidateSha,text,source='technical-receipt'}={}) {
  if (!authorized)
    return wait('MAX2_TECHNICAL_RECEIPT_AUTHORIZATION_REQUIRED');
  if (typeof missionSha!=='string' || !/^[A-Za-z0-9_.:-]{1,180}$/.test(missionSha) ||
      typeof candidateSha!=='string' || !/^[a-f0-9]{40}$/.test(candidateSha))
    return wait('MAX2_TECHNICAL_RECEIPT_CORRELATION_REQUIRED');
  if (typeof text!=='string'||!text.trim()||typeof source!=='string'||!source)
    return wait('MAX2_TECHNICAL_RECEIPT_INVALID');
  return {kind:'MAX2_TECHNICAL_RECEIPT_INGESTED',redacted:redactMax2TechnicalReceipt(text),
    source,missionSha,candidateSha,releaseAuthorized:false};
}

export function feedMax2VerifiedLessons(history=[],verifiedLessons=[]){
  if(!Array.isArray(history)||!Array.isArray(verifiedLessons))
    return wait('MAX2_LESSON_HISTORY_INVALID');
  const byFingerprint=new Map();
  for(const lesson of verifiedLessons){
    if(!lesson||typeof lesson.fingerprint!=='string'||!lesson.fingerprint)continue;
    byFingerprint.set(lesson.fingerprint,lesson);
  }
  const failures=history.filter(row=>row?.verified===true&&typeof row?.code==='string');
  return {kind:'MAX2_VERIFIED_LESSONS_READY',lessons:failures.map(row=>({
    fingerprint:row.fingerprint||row.code,
    code:row.code,
    strategy:byFingerprint.get(row.fingerprint||row.code)?.strategy||null,
  })),releaseAuthorized:false};
}

export function evaluateMax2ConsultationPolicy({ownerEnabled=false,localOnly=true,ownerStopped=false,scopeAuthorized=false}={}){
  if(ownerStopped) return wait('MAX2_OWNER_STOP');
  if(ownerEnabled!==true||scopeAuthorized!==true)
    return wait('MAX2_EXTERNAL_CONSULTATION_NOT_AUTHORIZED');
  if(localOnly!==false)
    return wait('MAX2_EXTERNAL_CONSULTATION_LOCAL_ONLY_UNAVAILABLE');
  return {kind:'MAX2_EXTERNAL_CONSULTATION_AUTHORIZED',consultationSent:false,releaseAuthorized:false};
}

export function enqueueMax2Consultation({queue=[],jobId,candidateSha,question,ownerEnabled=false,ownerStopped=false}={}){
  if(!jobId||!candidateSha||!question||typeof question!=='string'||ownerStopped)
    return wait(ownerStopped?'MAX2_OWNER_STOP':'MAX2_CONSULTATION_QUEUE_INVALID');
  const policy=evaluateMax2ConsultationPolicy({ownerEnabled,localOnly:false,ownerStopped,scopeAuthorized:true});
  if(policy.kind==='WAIT') return policy;
  if(!Array.isArray(queue)) return wait('MAX2_CONSULTATION_QUEUE_INVALID');
  const fingerprint=[jobId,candidateSha,question.trim()].join(':');
  if(queue.some(item=>item?.fingerprint===fingerprint))
    return {kind:'MAX2_CONSULTATION_DEDUPLICATED',fingerprint,consultationSent:false,releaseAuthorized:false};
  return {kind:'MAX2_CONSULTATION_ENQUEUED',item:{jobId,candidateSha,question:question.trim(),fingerprint,
    status:'PENDING'},consultationSent:false,releaseAuthorized:false};
}

export function resumeMax2ConsultationQueue({queue=[],inFlight=null}={}){
  if(!Array.isArray(queue)) return wait('MAX2_CONSULTATION_QUEUE_INVALID');
  if(inFlight && queue.some(item=>item.status==='SENT'&&item.fingerprint===inFlight.fingerprint))
    return {kind:'MAX2_CONSULTATION_RECONCILED',replay:false,consultationSent:false,releaseAuthorized:false};
  const pending=queue.filter(item=>item?.status==='PENDING');
  return pending.length
    ? {kind:'MAX2_CONSULTATION_PENDING',item:{...pending[0]},consultationSent:false,releaseAuthorized:false}
    : {kind:'MAX2_CONSULTATION_QUEUE_EMPTY',consultationSent:false,releaseAuthorized:false};
}

export function verifyMax2ExternalAdvice({advice,missionSha,candidateSha,independentlyVerified=false}={}){
  if(!advice||typeof advice!=='string'||typeof missionSha!=='string'||
     !/^[A-Za-z0-9_.:-]{1,180}$/.test(missionSha)||
     typeof candidateSha!=='string'||!/^[a-f0-9]{40}$/.test(candidateSha))
    return wait('MAX2_EXTERNAL_ADVICE_INVALID');
  if(independentlyVerified!==true)
    return wait('MAX2_EXTERNAL_ADVICE_UNVERIFIED');
  return {kind:'MAX2_EXTERNAL_ADVICE_VERIFIED',advice:redactMax2TechnicalReceipt(advice),
    missionSha,candidateSha,releaseAuthorized:false};
}

export function createMax2ConsultationCommandId({jobId,candidateSha,question}={}){
 if(!jobId||!candidateSha||!question||typeof question!=='string')
  return null;
 return planSha256(JSON.stringify({jobId,candidateSha,question:redactMax2TechnicalReceipt(question)})).then(digest=>'consult-'+digest);
}

export async function queueMax2ExternalConsultation({env,deviceId,jobId,candidateSha,question,
 ownerEnabled=false,ownerStopped=false,localOnly=true,conversationUrl=null,now=Date.now}={}){
 if(ownerEnabled!==true||ownerStopped||localOnly!==false||!deviceId||!jobId||
    typeof candidateSha!=='string'||!/^[a-f0-9]{40}$/.test(candidateSha)||
    typeof question!=='string'||!question.trim())
  return wait(ownerStopped?'MAX2_OWNER_STOP':'MAX2_EXTERNAL_CONSULTATION_LOCAL_ONLY_UNAVAILABLE');
 if(conversationUrl!==null&&typeof conversationUrl==='string'&&
    !/^https:\/\/chatgpt\.com\/c\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(conversationUrl))
  return wait('MAX2_CONSULTATION_QUEUE_INVALID');
 if(!env?.DB?.prepare)return wait('MAX2_CONSULTATION_PROVIDER_REQUIRED');
 try{
  await ensureCompanionSovereigntyTables(env.DB);
  const redacted=redactMax2TechnicalReceipt(question.trim()).slice(0,4096);
  const fingerprint=await planSha256(JSON.stringify({jobId,candidateSha,question:redacted}));
  const commandId='consult-'+fingerprint;
  const plan=JSON.stringify({schema:'mel.sovereignty.local-command/v1',owner_authorized:true,
   internal_executor:true,steps:[{id:'consultation-1',action:'sovereignty.consultation.submit',
    payload:{job_id:jobId,candidate_sha:candidateSha,question:redacted,
     owner_enabled:true,local_only:false,external_consultation_authorized:true,
     ...(conversationUrl?{conversation_url:conversationUrl}:{})}}]});
  await env.DB.prepare(`INSERT OR IGNORE INTO computer_commands
   (id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json,error_code)
   VALUES(?,?,'',?, 'PENDING',?,NULL,NULL,NULL,NULL)`)
   .bind(commandId,deviceId,plan,now()).run();
  const row=await env.DB.prepare(`SELECT status,session_id,plan_json,result_json,error_code,
   created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=?`)
   .bind(commandId,deviceId).first();
  if(!row||typeof row.plan_json!=='string'||await planSha256(row.plan_json)!==await planSha256(plan))
   return wait('MAX2_CONSULTATION_CORRELATION_MISMATCH');
  if(row.status==='PENDING'||row.status==='RUNNING'||row.status==='CLAIMED')
   return {kind:'WAIT',code:'MAX2_CONSULTATION_PENDING',consultationSent:false,
    commandId,fingerprint,releaseAuthorized:false};
  if(row.status==='FAILED')
   return wait('MAX2_CONSULTATION_FAILED',{commandId,fingerprint});
  if(row.status!=='SUCCEEDED'||typeof row.result_json!=='string')
   return wait('MAX2_CONSULTATION_PENDING',{commandId,fingerprint});
  let result;try{result=JSON.parse(row.result_json);}catch{return wait('MAX2_CONSULTATION_UNVERIFIED',{commandId,fingerprint});}
  const output=result?.outputs?.[0];
  if(!Array.isArray(result.outputs)||result.outputs.length!==1||
     output.action!=='sovereignty.consultation.submit'||output.job_id!==jobId||
     output.candidate_sha!==candidateSha||output.question_digest!==fingerprint||
     output.submission_verified!==true)
   return wait('MAX2_CONSULTATION_UNVERIFIED',{commandId,fingerprint});
  const observeId='consult-observe-'+fingerprint;
  const observePlan=JSON.stringify({schema:'mel.sovereignty.local-command/v1',owner_authorized:true,
    internal_executor:true,steps:[{id:'consultation-observe-1',action:'sovereignty.consultation.observe',
      payload:{job_id:jobId,candidate_sha:candidateSha,question_digest:fingerprint,
       owner_enabled:true,local_only:false,external_consultation_authorized:true}}]});
  await env.DB.prepare(`INSERT OR IGNORE INTO computer_commands
    (id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json,error_code)
    VALUES(?,?,'',?, 'PENDING',?,NULL,NULL,NULL,NULL)`)
    .bind(observeId,deviceId,observePlan,now()).run();
  const observed=await env.DB.prepare(`SELECT status,session_id,plan_json,result_json,error_code,
    created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=?`)
    .bind(observeId,deviceId).first();
  if(!observed||typeof observed.plan_json!=='string'||await planSha256(observed.plan_json)!==await planSha256(observePlan))
    return wait('MAX2_CONSULTATION_CORRELATION_MISMATCH',{commandId:observeId,fingerprint});
  if(observed.status==='PENDING'||observed.status==='RUNNING'||observed.status==='CLAIMED')
    return {kind:'WAIT',code:'MAX2_CONSULTATION_PENDING',consultationSent:true,
      commandId:observeId,fingerprint,answerCaptured:false,releaseAuthorized:false};
  if(observed.status==='FAILED')
    return wait('MAX2_CONSULTATION_OBSERVATION_FAILED',{commandId:observeId,fingerprint});
  if(observed.status!=='SUCCEEDED'||typeof observed.result_json!=='string')
    return wait('MAX2_CONSULTATION_PENDING',{commandId:observeId,fingerprint});
  let observeResult;try{observeResult=JSON.parse(observed.result_json);}catch{return wait('MAX2_CONSULTATION_UNVERIFIED',{commandId:observeId,fingerprint});}
  const observeOutput=observeResult?.outputs?.[0];
  if(!Array.isArray(observeResult.outputs)||observeResult.outputs.length!==1||
     observeOutput.action!=='sovereignty.consultation.observe'||observeOutput.job_id!==jobId||
     observeOutput.candidate_sha!==candidateSha||observeOutput.question_digest!==fingerprint||
     observeOutput.answer_captured!==true||typeof observeOutput.answer!=='string'||
     typeof observeOutput.answer_sha256!=='string'||!/^[a-f0-9]{64}$/.test(observeOutput.answer_sha256))
    return wait('MAX2_CONSULTATION_UNVERIFIED',{commandId:observeId,fingerprint});
  const answerDigest=await planSha256(observeOutput.answer);
  if(answerDigest!==observeOutput.answer_sha256)
    return wait('MAX2_CONSULTATION_UNVERIFIED',{commandId:observeId,fingerprint});
  return {kind:'MAX2_CONSULTATION_SUBMITTED',consultationSent:true,commandId:observeId,fingerprint,
   answer:redactMax2TechnicalReceipt(observeOutput.answer).slice(0,4096),
   answerCaptured:true,releaseAuthorized:false};
 }catch(error){
  return wait(error?.code&&/^[A-Z0-9_]{1,120}$/.test(error.code)?error.code:'MAX2_CONSULTATION_PROVIDER_UNAVAILABLE');
 }
}
