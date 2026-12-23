import {ensureCompanionSovereigntyTables} from '../portability/companion-sovereignty-executor.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {evaluateMax2PreflightContextBudget} from './max2-context-budget.js';

const wait=(code,extra={})=>({kind:'WAIT',code,admissionAuthorized:false,...extra});
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

export function createMax2ProductionContextPreflight({env,now=Date.now,authority}={}){
 const db=env?.DB;
 return async function contextPreflight({operation,inputs,profile,signal}={}){
  if(!db?.prepare||signal?.aborted||!operation?.operationId||!operation?.requestDigest||
     !operation?.deviceId||!digest(operation?.modelDigest)||typeof operation?.model!=='string')
   return wait('MAX2_CONTEXT_PREFLIGHT_PROVIDER_REQUIRED');
  try{
   await ensureCompanionSovereigntyTables(db);
   const payload=structuredClone(inputs);
   const preflightId=operation.operationId;
   const requestKey=await planSha256(JSON.stringify({preflightId,requestDigest:operation.requestDigest,profile,payload}));
   const commandId='max2ctx-'+requestKey;
   const createdAt=now();
   if(!Number.isSafeInteger(createdAt)||createdAt<=0||!Number.isSafeInteger(createdAt+110000))
    return wait('MAX2_CONTEXT_PREFLIGHT_CLOCK_INVALID');
   const buildPlan=deadline=>JSON.stringify({
    schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
    steps:[{id:'context-preflight-1',action:'sovereignty.ai.context-preflight',
     payload:{preflight_id:preflightId,request_digest:operation.requestDigest,
      model:operation.model,model_digest:operation.modelDigest,device_id:operation.deviceId,
      profile,messages:payload.messages,max_tokens:payload.max_tokens,
      local_only:true,owner_inference_deadline_ms:deadline}}],
   });
   const plan=buildPlan(createdAt+110000);
   await db.prepare(`INSERT OR IGNORE INTO computer_commands
    (id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json,error_code)
    VALUES(?,?,'',?, 'PENDING',?,NULL,NULL,NULL,NULL)`)
    .bind(commandId,operation.deviceId,plan,createdAt).run();
   const row=await db.prepare(`SELECT status,session_id,plan_json,result_json,error_code,
    created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=?`)
    .bind(commandId,operation.deviceId).first();
   const checkedAt=now();
   if(!row||typeof row.plan_json!=='string'||!Number.isSafeInteger(row.created_at)||
      !Number.isSafeInteger(checkedAt)||checkedAt<createdAt||row.created_at<=0||
      row.created_at>checkedAt||!Number.isSafeInteger(row.created_at+110000)||
      await planSha256(row.plan_json)!==await planSha256(buildPlan(row.created_at+110000)))
    return wait('MAX2_CONTEXT_PREFLIGHT_CORRELATED');
   if(row.status==='PENDING'||row.status==='RUNNING'||row.status==='CLAIMED'){
    if(checkedAt>=row.created_at+110000)
     return wait('MAX2_CONTEXT_PREFLIGHT_EXPIRED',{commandId});
    return wait('MAX2_CONTEXT_PREFLIGHT_PENDING',{commandId});
   }
   if(row.status!=='SUCCEEDED'||typeof row.result_json!=='string')
    return wait(row.status==='FAILED'?'MAX2_CONTEXT_PREFLIGHT_FAILED':'MAX2_CONTEXT_PREFLIGHT_PENDING',{commandId});
   let result;
   try{result=JSON.parse(row.result_json);}catch{return wait('MAX2_CONTEXT_PREFLIGHT_UNVERIFIED',{commandId});}
   if(!Array.isArray(result.outputs)||result.outputs.length!==1)
    return wait('MAX2_CONTEXT_PREFLIGHT_UNVERIFIED',{commandId});
   const output=result.outputs[0];
   const allocation=output?.pre_inference_context_evidence;
   if(output.action!=='sovereignty.ai.context-preflight'||
      output.backend!=='ollama-localhost'||output.network_scope!=='localhost-only'||
      output.ollama_cloud_disabled!==true||output.preflight_id!==preflightId||
      output.request_digest!==operation.requestDigest||output.device_id!==operation.deviceId||
      output.model!==operation.model||output.model_digest!==operation.modelDigest||
      output.profile!==profile||!digest(output.template_digest)||!digest(output.options_digest)||
      !digest(output.prompt_digest)||!Number.isSafeInteger(output.prompt_bytes)||output.prompt_bytes<=0||
      !Number.isSafeInteger(output.prompt_tokens)||output.prompt_tokens<=0)
    return wait('MAX2_CONTEXT_PREFLIGHT_UNVERIFIED',{commandId});
   const requestedContextTokens={light:1024,balanced:2048,performance:4096}[profile];
   if(!Number.isSafeInteger(requestedContextTokens)||
      allocation?.status!=='OBSERVED'||allocation.source!=='ollama-localhost/api/ps'||
      allocation.model!==operation.model||allocation.model_digest!==operation.modelDigest||
      allocation.requested_context_tokens!==requestedContextTokens||
      !Number.isSafeInteger(allocation.observed_context_tokens)||
      allocation.observed_context_tokens<=0||allocation.observed_at!==output.observed_at)
    return wait('MAX2_CONTEXT_PREFLIGHT_ALLOCATION_UNVERIFIED',{commandId});
   const observedAt=typeof output.observed_at==='string'?Date.parse(output.observed_at):NaN;
   if(!Number.isSafeInteger(observedAt)||!Number.isSafeInteger(row.finished_at)||
      observedAt>row.finished_at||row.finished_at-observedAt>15000)
    return wait('MAX2_CONTEXT_DISPATCH_PROOF_STALE',{commandId});
   const expected={
    preflightId,deviceId:operation.deviceId,model:operation.model,
    modelDigest:operation.modelDigest,promptDigest:output.prompt_digest,
    templateDigest:output.template_digest,optionsDigest:output.options_digest,
    requestedContextTokens,
   };
   const observedAllocation={
    phase:'PREFLIGHT',preflightId,deviceId:operation.deviceId,model:operation.model,
    modelDigest:operation.modelDigest,requestedContextTokens:expected.requestedContextTokens,
    observedContextTokens:allocation?.observed_context_tokens,observedAt,
    optionsDigest:output.options_digest,status:'OBSERVED',
   };
   const tokenization={
    phase:'PREFLIGHT',preflightId,deviceId:operation.deviceId,model:operation.model,
    modelDigest:operation.modelDigest,promptDigest:output.prompt_digest,
    templateDigest:output.template_digest,optionsDigest:output.options_digest,
    promptBytes:output.prompt_bytes,promptTokens:output.prompt_tokens,observedAt,
    kind:'EXACT_RENDERED_PROMPT',truncated:false,
   };
   const budget=evaluateMax2PreflightContextBudget({
    expected,allocation:observedAllocation,tokenization,now:now(),
    outputTokens:payload.max_tokens,overheadTokens:128,
    promptBytes:output.prompt_bytes,transportLimitBytes:32000,
   });
   if(!['FITS','DECOMPOSE'].includes(budget.kind))return {...wait(budget.code,{commandId}),...budget};
   return {...budget,operationId:preflightId,requestDigest:operation.requestDigest,
    deviceId:operation.deviceId,modelDigest:operation.modelDigest,profile,
    outputTokens:payload.max_tokens,observedAt,
    admissionAuthorized:false,commandId};
  }catch(error){
   return wait(error?.code&&/^[A-Z0-9_]{1,120}$/.test(error.code)?error.code:'MAX2_CONTEXT_PREFLIGHT_PROVIDER_UNAVAILABLE');
  }
 };
}
