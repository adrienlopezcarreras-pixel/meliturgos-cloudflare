import { planSha256 } from './atomic-dispatch.mjs';
import { isLocalSovereigntyAction } from './local-sovereignty-actions.js';
import {evaluateMeasuredOptionalCompute,supportsMax2ObservedCpuGuard,pinnedMax2Compute,matchesMax2Profile} from '../devices/companion-compute-admission.js';

function clean(v,max=300){return String(v||'').trim().slice(0,max);}
const sleep=(ms,signal)=>new Promise(resolve=>{
  if(signal?.aborted)return resolve();
  const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',finish);resolve();};
  const timer=setTimeout(finish,ms);
  signal?.addEventListener('abort',finish,{once:true});
});
const MIN_LOCAL_AI_ENGINE_VERSION='1.3.2';

function versionAtLeast(actual,required){
  const a=String(actual||'').match(/^\d+(?:\.\d+){0,3}/)?.[0]?.split('.').map(Number)||[];
  const r=String(required||'').match(/^\d+(?:\.\d+){0,3}/)?.[0]?.split('.').map(Number)||[];
  if(!a.length||!r.length)return false;
  for(let i=0;i<Math.max(a.length,r.length);i++){
    const av=Number(a[i]||0),rv=Number(r[i]||0);
    if(av>rv)return true;
    if(av<rv)return false;
  }
  return true;
}

// A fresh D1 CREATE TABLE check on every chat adds avoidable round-trips,
// even if Windows is offline. Cache only a *successful* schema check per D1
// binding, and share in-flight initialization between simultaneous requests.
// Weak keys allow a new/rotated binding to initialize its own schema.
const initializedCompanionTables=new WeakMap();
export async function ensureCompanionSovereigntyTables(db){
  if(!db||typeof db.prepare!=='function')
    throw new TypeError('COMPANION_SOVEREIGNTY_DB_REQUIRED');
  const existing=initializedCompanionTables.get(db);
  if(existing)return existing;
  const initialization=(async()=>{
    await db.prepare(`CREATE TABLE IF NOT EXISTS computer_devices(
      id TEXT PRIMARY KEY,token_hash TEXT NOT NULL,name TEXT NOT NULL,platform TEXT NOT NULL,
      capabilities TEXT NOT NULL,allowed_apps TEXT NOT NULL,halted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,metadata TEXT NOT NULL DEFAULT "{}"
    )`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS computer_commands(
      id TEXT PRIMARY KEY,device_id TEXT NOT NULL,session_id TEXT NOT NULL,plan_json TEXT NOT NULL,
      status TEXT NOT NULL,created_at INTEGER NOT NULL,claimed_at INTEGER,finished_at INTEGER,
      result_json TEXT,error_code TEXT
    )`).run();
  })();
  initializedCompanionTables.set(db,initialization);
  try{
    await initialization;
  }catch(error){
    // Never cache a rejected D1 operation as a permanent offline status.
    if(initializedCompanionTables.get(db)===initialization)
      initializedCompanionTables.delete(db);
    throw error;
  }
}

function engineHeartbeatFresh(row,{now=Date.now(),onlineWithinMs=35000}={}){
  if(!row||Number(row.halted)===1||String(row.platform||'').toLowerCase()!=='windows')return false;
  // Both server-recorded timestamps must be finite and in the past.
  // A future/invalid timestamp is not evidence that the remote engine is online.
  const fresh=value=>{
    const at=Number(value);
    return Number.isFinite(at)&&at>0&&at<=now&&now-at<onlineWithinMs;
  };
  if(!fresh(row.last_seen_at))return false;
  try{
    const metadata=JSON.parse(row.metadata||'{}');
    return fresh(metadata.engine_heartbeat_at);
  }catch{return false;}
}

/**
 * Prefer a PC that has actually authorized local inference and supplied fresh
 * CPU/RAM evidence. A more recently seen Windows PC with no consent must not
 * mask another owner-paired, capable PC. Explicit pinned devices are never
 * replaced behind the owner's back.
 */
export function chooseReadyCompanionDevice(rows,{
 now=Date.now(),onlineWithinMs=35000,requireReadyLocalAi=false
}={}){
 const list=Array.isArray(rows)?rows:[];
 return list.find(row=>{
   if(!engineHeartbeatFresh(row,{now,onlineWithinMs}))return false;
   if(!requireReadyLocalAi)return true;
   const metadata=parseJson(row.metadata,{})||{};
   if(metadata.local_compute_enabled!==true||
      !versionAtLeast(metadata.engine_version,MIN_LOCAL_AI_ENGINE_VERSION))
     return false;
   const admission=evaluateMeasuredOptionalCompute({
     enabled:true,profile:metadata.local_compute_profile||'off',
     online:true,halted:Number(row.halted)===1,
     telemetry:metadata.local_compute_telemetry,now
   });
   return admission.allowed===true;
 })||null;
}

async function chooseDevice(db,{deviceId=null,now=Date.now(),onlineWithinMs=35000,requireReadyLocalAi=false}={}){
  if(deviceId){
    const row=await db.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(clean(deviceId,200)).first();
    return engineHeartbeatFresh(row,{now,onlineWithinMs})?row:null;
  }
  const rows=await db.prepare(`SELECT * FROM computer_devices
    WHERE lower(platform)='windows' AND halted=0 AND last_seen_at>=?
    ORDER BY last_seen_at DESC LIMIT 20`)
    .bind(now-onlineWithinMs).all();
  return chooseReadyCompanionDevice(rows?.results,{now,onlineWithinMs,requireReadyLocalAi});
}

function parseJson(v,fallback=null){
  try{return JSON.parse(String(v||''));}catch{return fallback;}
}

// Internal read-only diagnostic: callers must obtain these identifiers from a
// previously authorized execution receipt, never from untrusted client input.
// Do not expose this helper as a public capability or return remote payloads.
// Each admitted sovereignty plan has exactly one step. Legacy Windows
// output may omit ok, but a present flag must be a boolean.
function singleSovereigntyOutput(result){
  if(!Array.isArray(result?.outputs)||result.outputs.length!==1)return null;
  const output=result.outputs[0];
  if(!output||typeof output!=='object'||Array.isArray(output)||!Object.keys(output).length||
     (Object.hasOwn(output,'ok')&&typeof output.ok!=='boolean'))return null;
  return output;
}

export async function inspectCompanionSovereigntyReceipt(db,{commandId,deviceId,expectedAction=null,expectedSessionId=null,expectedPlanSha256=null}={}){
  const valid=value=>typeof value==='string'&&value.length>0&&value.length<=200&&value===value.trim();
  if(!db||typeof db.prepare!=='function'||!valid(commandId)||!valid(deviceId))
    throw Object.assign(new Error('COMPANION_RECEIPT_IDENTITY_REQUIRED'),{code:'COMPANION_RECEIPT_IDENTITY_REQUIRED'});
  const unknown=reason=>({command_id:commandId,device_id:deviceId,
    status:'UNKNOWN',outcome:'UNKNOWN',reason,replay_safe:false});
  const bound=expectedSessionId!==null||expectedPlanSha256!==null;
  if(bound&&(!valid(expectedSessionId)||typeof expectedPlanSha256!=='string'||!/^[0-9a-f]{64}$/.test(expectedPlanSha256)))
    return unknown('RECEIPT_CORRELATION_INVALID');
  let row;
  try{
    row=await db.prepare(`SELECT status,plan_json,result_json,error_code${bound?',session_id':''}
      FROM computer_commands WHERE id=? AND device_id=? LIMIT 1`)
      .bind(commandId,deviceId).first();
  }catch{return unknown('RECEIPT_READ_UNAVAILABLE');}
  if(!row)return unknown('RECEIPT_NOT_FOUND');
  if(bound&&(row.session_id!==expectedSessionId||typeof row.plan_json!=='string'||
    await planSha256(row.plan_json)!==expectedPlanSha256))return unknown('RECEIPT_CORRELATION_MISMATCH');
  const plan=parseJson(row.plan_json,null);
  if(plan?.schema!=='mel.sovereignty.local-command/v1'||plan.internal_executor!==true||
     plan.owner_authorized!==true||!Array.isArray(plan.steps)||plan.steps.length!==1||
     !isLocalSovereigntyAction(plan.steps[0]?.action)||
     (expectedAction!==null&&plan.steps[0]?.action!==expectedAction))
    return unknown('RECEIPT_PROVENANCE_INVALID');
  const status=String(row.status||'');
  const base={command_id:commandId,device_id:deviceId,status,outcome:'UNKNOWN',replay_safe:false};
  if(status==='SUCCEEDED'){
    const result=parseJson(row.result_json,null);
    const output=singleSovereigntyOutput(result);
    if(!output)
      return {...base,reason:'RESULT_UNVERIFIED'};
    return {...base,outcome:output.ok===false?'FAILED':'SUCCEEDED',reason:'TERMINAL_RESULT_RECORDED'};
  }
  if(status==='FAILED')return {...base,outcome:'FAILED',reason:'TERMINAL_FAILURE_RECORDED'};
  if(['PENDING','RUNNING','CLAIMED'].includes(status))return {...base,reason:'COMMAND_NOT_TERMINAL'};
  return unknown('RECEIPT_STATUS_UNRECOGNIZED');
}

export function createCompanionSovereigntyExecutor(env,{
  deviceId=null,
  pollIntervalMs=300,
  timeoutMs=12000,
  onlineWithinMs=35000,
  persistReceipt=null,
  authorizeDispatch=null,
  dispatchReserved=null,
  bindReceiptToPlan=false,
  originEngine=null,
}={}){
  if(!env?.DB)throw Object.assign(new Error('COMPANION_SOVEREIGNTY_DB_REQUIRED'),{code:'COMPANION_SOVEREIGNTY_DB_REQUIRED'});

  if(bindReceiptToPlan===true&&typeof persistReceipt!=='function')throw new TypeError('COMPANION_RECEIPT_PERSISTENCE_INVALID');
  if(authorizeDispatch!==null&&(typeof authorizeDispatch!=='function'||typeof persistReceipt!=='function'))
    throw new TypeError('COMPANION_DISPATCH_FENCE_INVALID');
  if(dispatchReserved!==null&&(typeof dispatchReserved!=='function'||typeof persistReceipt!=='function'||authorizeDispatch!==null))
    throw new TypeError('COMPANION_ATOMIC_DISPATCH_INVALID');
  if(originEngine!==null&&originEngine!=='MAX3')throw new TypeError('COMPANION_ORIGIN_ENGINE_INVALID');

  return async function execute({capability,action,repository=null,namespace=null,database=null,service=null,payload={},signal}={}){
    signal?.throwIfAborted();
    const capabilityId=String(capability||'').trim();
    if(!capabilityId.startsWith('sovereignty.')){
      return{ok:false,code:'SOVEREIGNTY_CAPABILITY_REQUIRED'};
    }
    const rawAction=String(action||'').trim();
    const qualifiedAction=rawAction.startsWith('sovereignty.')
      ? rawAction
      : capabilityId+'.'+rawAction;
    // The namespace used for admission must match the dispatched action.
    if(!qualifiedAction.startsWith(capabilityId+'.')||!isLocalSovereigntyAction(qualifiedAction)){
      return{ok:false,code:'SOVEREIGNTY_ACTION_NOT_ALLOWED'};
    }
    if(qualifiedAction==='sovereignty.source_control.max3_audit'&&originEngine!=='MAX3')
      return{ok:false,code:'MAX3_GIT_AUTHORITY_REQUIRED'};

    await ensureCompanionSovereigntyTables(env.DB);
    signal?.throwIfAborted();
    const now=Date.now();
    // Only opt-in AI inference needs a machine with a fresh compute budget.
    // Keep the established choice policy for all other sovereignty actions.
    const needsReadyLocalAi=qualifiedAction==='sovereignty.ai.invoke';
    const device=await chooseDevice(env.DB,{
      deviceId,now,onlineWithinMs,requireReadyLocalAi:needsReadyLocalAi
    });
    signal?.throwIfAborted();
    if(!device)return{ok:false,code:'COMPUTER_OFFLINE'};
    if(Number(device.halted)===1)return{ok:false,code:'OWNER_HALT_ACTIVE'};
    if(String(device.platform||'').toLowerCase()!=='windows')return{ok:false,code:'SOVEREIGNTY_WINDOWS_REQUIRED'};
    if(capabilityId==='sovereignty.ai'){
      const metadata=parseJson(device.metadata,{})||{};
      // A paired PC is NOT by itself an inference authorization. The
      // owner-controlled, fail-closed compute opt-in is mandatory.
      if(metadata.local_compute_enabled!==true)
        return {ok:false,code:'LOCAL_COMPUTE_DISABLED'};
      if(qualifiedAction==='sovereignty.ai.invoke'){
        if(payload?.local_only===true&&metadata.local_only_ollama_contract!=='v1')
          return {ok:false,code:'LOCAL_AI_STRICT_ENGINE_REQUIRED'};
        if(payload?.model_digest!==undefined&&(payload.local_only!==true||
          typeof payload.model_digest!=='string'||!/^[a-f0-9]{64}$/.test(payload.model_digest)||
          metadata.local_only_model_digest_contract!=='v1'||!versionAtLeast(metadata.engine_version,'1.5.44')))
          return {ok:false,code:'LOCAL_AI_MODEL_DIGEST_CONTRACT_REQUIRED'};
        if(payload?.required_compute_profile!==undefined&&!supportsMax2ObservedCpuGuard(metadata))
          return {ok:false,code:'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED'};
        const pinned=pinnedMax2Compute(metadata,payload);
        if(payload?.required_compute_profile!==undefined&&
           (!matchesMax2Profile(metadata,payload.required_compute_profile)||
            (payload.required_compute_profile!=='light'&&!pinned)))
          return {ok:false,code:'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE'};
        const admission=evaluateMeasuredOptionalCompute({
          max2Device:pinned?metadata:null,
          enabled:true,profile:metadata.local_compute_profile||'off',
          online:true,halted:Number(device.halted)===1,
          telemetry:metadata.local_compute_telemetry,now
        });
        if(admission.allowed!==true)
          return {ok:false,code:'LOCAL_COMPUTE_'+admission.reason};
      }
      const engineVersion=clean(metadata.engine_version,80);
      if(!versionAtLeast(engineVersion,MIN_LOCAL_AI_ENGINE_VERSION)){
        return{
          ok:false,
          code:'COMPANION_ENGINE_UPDATE_REQUIRED:'+MIN_LOCAL_AI_ENGINE_VERSION,
          native_version:clean(metadata.version,80)||null,
          engine_version:engineVersion||null,
          required_engine_version:MIN_LOCAL_AI_ENGINE_VERSION,
          refresh_status:clean(metadata.engine_refresh_status,80)||null,
          refresh_at:Number(metadata.engine_refresh_at||0)||null,
          refresh_error:clean(metadata.engine_refresh_error,180)||null,
        };
      }
    }

    const commandId=crypto.randomUUID();
    const sessionId=crypto.randomUUID();
    const stepPayload={
      ...(payload&&typeof payload==='object'?payload:{}),
    };
    // Server-authoritative deadline prevents a queued AI inference from
    // continuing long after the native chat caller has already fallen back.
    const boundedWaitMs=Math.max(1000,Math.min(120000,Number(timeoutMs)||12000));
    if(qualifiedAction==='sovereignty.ai.invoke'||(originEngine==='MAX3'&&qualifiedAction==='sovereignty.source_control.max3_audit'))
      stepPayload.owner_inference_deadline_ms=now+boundedWaitMs;
    if(repository)stepPayload.repository=clean(repository,200);
    if(namespace)stepPayload.namespace=clean(namespace,200);
    if(database)stepPayload.database=clean(database,240);
    if(service)stepPayload.service=clean(service,180);

    const plan={
      schema:'mel.sovereignty.local-command/v1',
      owner_authorized:true,
      internal_executor:true,
      ...(originEngine?{origin_engine:originEngine}:{}),
      steps:[{id:'sovereignty-1',action:qualifiedAction,payload:stepPayload}],
    };

    const planJson=JSON.stringify(plan);
    const atomicDispatch=dispatchReserved!==null;
    const exactCorrelation=atomicDispatch||bindReceiptToPlan===true;
    // Internal callers may durably record correlation before any command can run.
    let durableReceipt=null;
    if(persistReceipt!==null){
      if(typeof persistReceipt!=='function')throw new TypeError('COMPANION_RECEIPT_PERSISTENCE_INVALID');
      const receipt=Object.freeze({
        command_id:commandId,device_id:device.id,action:qualifiedAction,
        prepared_at:now,deadline_at:now+boundedWaitMs,
        ...(bindReceiptToPlan===true?{session_id:sessionId,plan_sha256:await planSha256(planJson)}:{}),
      });
      durableReceipt=receipt;
      try{
        if(await persistReceipt(receipt,signal,Object.freeze({sessionId,planJson}))!==true)throw Error('receipt not confirmed');
      }catch(error){
        if(error?.code==='MAX2_CONTENTION_RETRY_EXHAUSTED'){
          return{ok:false,code:'MAX2_CONTENTION_RETRY_EXHAUSTED',
            command_id:commandId,device_id:device.id,execution_outcome:'NOT_SUBMITTED',
            executed:false,device_reported:false,admitted:false,
            attempts:Number.isSafeInteger(error.attempts)?error.attempts:5,
            acquisition_attempt_ids:Array.isArray(error.acquisition_attempt_ids)
              ?error.acquisition_attempt_ids.slice(0,5):[]};
        }
        const code=error?.code==='COMPANION_RECEIPT_SLOT_BUSY'
          ?'COMPANION_RECEIPT_SLOT_BUSY':'COMPANION_RECEIPT_PERSISTENCE_UNVERIFIED';
        return{ok:false,code,
          command_id:commandId,device_id:device.id,execution_outcome:'NOT_SUBMITTED'};
      }
      signal?.throwIfAborted();
      if(Date.now()>=receipt.deadline_at)return{ok:false,code:'COMPANION_RECEIPT_PREPARATION_EXPIRED',
        command_id:commandId,device_id:device.id,execution_outcome:'NOT_SUBMITTED'};
      if(authorizeDispatch!==null){
        try{
          if(await authorizeDispatch(receipt)!==true)throw Error('dispatch fence not confirmed');
        }catch{
          return{ok:false,code:'COMPANION_DISPATCH_FENCE_UNVERIFIED',
            command_id:commandId,device_id:device.id,execution_outcome:'NOT_SUBMITTED'};
        }
        // An acknowledged fence is not permission to dispatch after expiry.
        if(Date.now()>=receipt.deadline_at)return{ok:false,code:'COMPANION_RECEIPT_PREPARATION_EXPIRED',
          command_id:commandId,device_id:device.id,execution_outcome:'NOT_SUBMITTED'};
      }
    }

    // Once submitted, cancellation must reconcile this exact command, not replay it.
    signal?.throwIfAborted();
    let enqueueUnverified=false;
    try{
      if(dispatchReserved!==null){
        // Transaction owns both insertion and receipt transition. Never fall
        // back to ordinary insertion if the transaction acknowledgement fails.
        const inserted=await dispatchReserved(durableReceipt,{sessionId,planJson});
        enqueueUnverified=inserted?.confirmed!==true;
      }else{
        const inserted=await env.DB.prepare(`INSERT INTO computer_commands(
          id,device_id,session_id,plan_json,status,created_at
        ) VALUES(?,?,?,?,?,?)`)
          .bind(commandId,device.id,sessionId,planJson,'PENDING',now).run();
        enqueueUnverified=inserted?.meta?.changes!==1;
      }
    }catch{
      // The write may have committed before its acknowledgement was lost.
      // Do not insert again or choose a replacement device.
      enqueueUnverified=true;
    }

    const deadline=now+boundedWaitMs;
    const pollDelay=Math.max(100,Math.min(1000,Number(pollIntervalMs)||300));
    let pollFailures=0;
    while(!signal?.aborted&&Date.now()<deadline){
      let row;
      try{
        row=await env.DB.prepare(`SELECT status,result_json,error_code${exactCorrelation?',session_id,plan_json':''}
          FROM computer_commands WHERE id=? AND device_id=? LIMIT 1`)
          .bind(commandId,device.id).first();
      }catch{
        // A temporary read outage must not abandon or replay an admitted
        // remote command. Resume polling the same device and command ID.
        pollFailures++;
        const remaining=deadline-Date.now();
        if(remaining>0)await sleep(Math.min(pollDelay,remaining),signal);
        continue;
      }

      if(signal?.aborted)break;
      // A lost batch acknowledgement can coexist with an unrelated row using
      // the same command identity. Match the durable session and exact plan
      // before accepting any status or result, even in the live polling path.
      if(exactCorrelation&&row&&(row.session_id!==sessionId||row.plan_json!==planJson)){
        return {ok:false,code:'COMPANION_SOVEREIGNTY_RECEIPT_CORRELATION_MISMATCH',
          command_id:commandId,device_id:device.id,execution_outcome:'UNKNOWN',
          work_may_still_run:true,poll_failures:pollFailures};
      }
      const status=String(row?.status||'');
      if(status==='SUCCEEDED'){
        const result=parseJson(row?.result_json,null);
        const output=singleSovereigntyOutput(result);
        if(!output){
          // A terminal queue status alone cannot prove the action's result.
          // Keep the command identity for reconciliation; never enqueue again here.
          return{ok:false,code:'COMPANION_SOVEREIGNTY_RESULT_UNVERIFIED',
            command_id:commandId,device_id:device.id,last_known_status:'SUCCEEDED',
            execution_outcome:'UNKNOWN',poll_failures:pollFailures};
        }
        return{
          ok:true,
          ...output,
          // Correlation is server-owned, not supplied by the device output.
          command_id:commandId,
          device_id:device.id,
        };
      }
      if(status==='FAILED'){
        return{
          ok:false,
          code:clean(row?.error_code,240)||'COMPANION_SOVEREIGNTY_FAILED',
          command_id:commandId,
          device_id:device.id,
        };
      }
      const remaining=deadline-Date.now();
      if(remaining>0)await sleep(Math.min(pollDelay,remaining),signal);
    }

    // Revoke a still-pending command when the caller gives up. Otherwise a
    // sleeping Companion might execute a stale request long after fallback.
    // Already-claimed work is NOT labelled cancelled: we cannot attest a
    // running local model has stopped without an explicit local stop proof.
    const stopCode=signal?.aborted?'COMPANION_SOVEREIGNTY_CANCELLED':'COMPANION_SOVEREIGNTY_TIMEOUT';
    let pendingCancelled=false;
    let finalStatus='UNKNOWN';
    let receiptDiagnosis=null;
    try{
      const cancelled=await env.DB.prepare(`UPDATE computer_commands
        SET status='FAILED',finished_at=?,error_code='${stopCode}'
        WHERE id=? AND device_id=? AND status='PENDING'
          ${exactCorrelation?'AND session_id=? AND plan_json=? AND claimed_at IS NULL AND finished_at IS NULL':''}`)
        .bind(Date.now(),commandId,device.id,...(exactCorrelation?[sessionId,planJson]:[])).run();
      pendingCancelled=cancelled?.success!==false&&cancelled?.meta?.changes===1;
      if(pendingCancelled)finalStatus='FAILED';
      else{
        receiptDiagnosis=await inspectCompanionSovereigntyReceipt(env.DB,{commandId,deviceId:device.id,
          ...(exactCorrelation?{expectedAction:qualifiedAction,expectedSessionId:sessionId,
            expectedPlanSha256:await planSha256(planJson)}:{})});
        finalStatus=receiptDiagnosis.status;
      }
    }catch{finalStatus='UNKNOWN';}
    return{
      ok:false,
      code:enqueueUnverified&&!pendingCancelled&&finalStatus==='UNKNOWN'
        ?'COMPANION_SOVEREIGNTY_ENQUEUE_UNVERIFIED':stopCode,
      enqueue_unverified:enqueueUnverified,
      command_id:commandId,
      device_id:device.id,
      pending_cancelled:pendingCancelled,
      work_may_still_run:!pendingCancelled,
      last_known_status:finalStatus,
      poll_failures:pollFailures,
      receipt_diagnosis:receiptDiagnosis,
    };
  };
}
