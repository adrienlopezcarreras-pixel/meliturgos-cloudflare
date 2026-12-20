import {aiIsolationKey} from './ai-isolation-key.js';
import { createCompanionSovereigntyExecutor, inspectCompanionSovereigntyReceipt } from './companion-sovereignty-executor.js';
import { isLocalSovereigntyAction } from './local-sovereignty-actions.js';
import { dispatchReservedCommand, settleExpiredReservation, planSha256 } from './atomic-dispatch.mjs';

// Fixed internal authorities, not caller-supplied storage keys or permissions.
// Retain the original Git receipt key/schema; all authorities use the same D1 table.
const AUTHORITIES=Object.freeze({
  source_control:Object.freeze({
    id:'companion-source-control-prevalidation:remote-receipt',
    schema:'mel.source-control.remote-receipt/v1',
    invalid:'SOURCE_CONTROL_RECEIPT_INVALID',
    layers:['source_control'], requiresSha:true,
  }),
  infrastructure:Object.freeze({
    id:'companion-infrastructure-prevalidation:remote-receipt',
    schema:'mel.infrastructure.remote-receipt/v1',
    invalid:'INFRASTRUCTURE_RECEIPT_INVALID',
    layers:['source_control','runtime','storage','database','ci','secrets','scheduler','observability'],
    requiresSha:false,
  }),
  ai:Object.freeze({
    id:'companion-ai-prevalidation:remote-receipt',
    schema:'mel.ai.remote-receipt/v1',
    invalid:'AI_RECEIPT_INVALID',
    layers:['ai'], requiresSha:false,
  }),
});
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=200&&value===value.trim();
const validSha=value=>typeof value==='string'&&/^[0-9a-f]{40}$/.test(value);
const CONTENTION_BACKOFF_MS=Object.freeze([250,500,1000,2000]);
function throwIfAborted(signal){
  if(signal?.aborted)throw signal.reason||Object.assign(new Error('OPERATION_ABORTED'),{name:'AbortError'});
}
function waitForContentionRetry(ms,signal){
  return new Promise(resolve=>{
    let timer;
    const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',finish);resolve();};
    if(signal?.aborted){resolve();return;}
    timer=setTimeout(finish,ms);
    signal?.addEventListener('abort',finish,{once:true});
  });
}

export function createPeriodicCompanionReceiptStore(db,authority){
  const config=Object.hasOwn(AUTHORITIES,authority)?AUTHORITIES[authority]:null;
  if(!config||!db?.prepare)throw Error('PERIODIC_COMPANION_RECEIPT_STORE_INVALID');
  const peers=Object.values(AUTHORITIES).filter(candidate=>candidate!==config);
  const fail=cfg=>Object.assign(new Error(cfg.invalid),{code:cfg.invalid});
  function validate(state,cfg=config){
    const receipt=state?.receipt;
    if(state?.schema!==cfg.schema||!['PREPARED','SETTLED'].includes(state.status)||
      (state.dispatch_phase!==undefined&&!['RESERVED','DISPATCHING'].includes(state.dispatch_phase))||
      !validId(receipt?.command_id)||!validId(receipt?.device_id)||
      !isLocalSovereigntyAction(receipt?.action)||
      !cfg.layers.includes(receipt.action.split('.')[1])||
      !Number.isSafeInteger(receipt.prepared_at)||receipt.prepared_at<=0||
      !Number.isSafeInteger(receipt.deadline_at)||receipt.deadline_at<=receipt.prepared_at||
      !(validSha(state.source_sha)||(!cfg.requiresSha&&state.source_sha===null)))
      throw fail(cfg);
    if(state.acquisition!==undefined&&(!state.acquisition||!validId(state.acquisition.attempt_id)||
      !Number.isSafeInteger(state.acquisition.attempt_number)||state.acquisition.attempt_number<1||
      state.acquisition.logical_operation_id!==receipt.command_id))throw fail(cfg);
    const bound=state.session_id!==undefined||state.plan_sha256!==undefined;
    if(bound&&(state.dispatch_phase!=='DISPATCHING'||!validId(state.session_id)||
      typeof state.plan_sha256!=='string'||!/^[0-9a-f]{64}$/.test(state.plan_sha256)))throw fail(cfg);
    if(state.status==='SETTLED'&&(!state.diagnosis||
      state.diagnosis.command_id!==receipt.command_id||state.diagnosis.device_id!==receipt.device_id||
      !['SUCCEEDED','FAILED','NOT_SUBMITTED'].includes(state.diagnosis.outcome)))
      throw fail(cfg);
  }
  async function read(cfg=config){
    await db.prepare(`CREATE TABLE IF NOT EXISTS mel_sovereignty_runtime_state (
      id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)`).run();
    const row=await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
      .bind(cfg.id).first();
    if(!row)return null;
    let state;try{state=JSON.parse(row.state_json);}catch{throw fail(cfg);}
    validate(state,cfg);
    return {state,raw:row.state_json};
  }
  async function prepare(receipt,sourceSha,acquisition=null,blockedKey=null){
    const state={schema:config.schema,status:'PREPARED',dispatch_phase:'RESERVED',
      source_sha:validSha(sourceSha)?sourceSha:null,receipt,
      ...(acquisition?{acquisition}: {})};
    validate(state);
    const previous=await read();
    if(previous&&previous.state.status!=='SETTLED')return false;
    const competing=await Promise.all(peers.map(peer=>read(peer)));
    if(competing.some(row=>row&&row.state.status!=='SETTLED'))return false;
    const peerFence=peers.map(()=>'(SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?) IS ?').join(' AND ');
    const peerBindings=peers.flatMap((peer,index)=>[peer.id,competing[index]?.raw??null]);
    // The peer snapshot must still be identical at the actual SQL write.
    // Two authorities observing idle slots cannot both acquire them.
    const result=await db.prepare(`INSERT INTO mel_sovereignty_runtime_state(id,state_json,updated_at)
      SELECT ?,?,? WHERE ${peerFence}${blockedKey?' AND NOT EXISTS (SELECT 1 FROM mel_sovereignty_runtime_state WHERE id=?)':''}
      ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at
      WHERE mel_sovereignty_runtime_state.state_json=?`)
      .bind(config.id,JSON.stringify(state),Date.now(),...peerBindings,...(blockedKey?[blockedKey]:[]),previous?.raw??null).run();
    return result?.success!==false&&result?.meta?.changes===1;
  }
  // The actual queue write is fenced by the identical reservation snapshot
  // inside the transaction. An absent batch capability must fail closed.
  async function dispatchReserved(receipt,{sessionId,planJson}){
    const current=await read();
    if(!current||current.state.status!=='PREPARED'||current.state.dispatch_phase!=='RESERVED'||
       JSON.stringify(current.state.receipt)!==JSON.stringify(receipt))return {confirmed:false};
    return dispatchReservedCommand(db,{slot:config.id,raw:current.raw,sessionId,planJson});
  }
  // Recover the existing timeout policy after a Worker restart. Never
  // cancel claimed/running work, infer absence, or enqueue from recovery.
  async function expirePending(receipt,raw,diagnosis,correlation,cfg){
    const bound=correlation.expectedSessionId!==null;
    const now=Date.now();
    if(now<receipt.deadline_at||diagnosis.status!=='PENDING')return diagnosis;
    try{
      const row=await db.prepare(`SELECT plan_json${bound?',session_id':''} FROM computer_commands
        WHERE id=? AND device_id=? AND status='PENDING'
          AND claimed_at IS NULL AND finished_at IS NULL`)
        .bind(receipt.command_id,receipt.device_id).first();
      if(row&&(!bound||(row.session_id===correlation.expectedSessionId&&
        typeof row.plan_json==='string'&&await planSha256(row.plan_json)===correlation.expectedPlanSha256))){
        let plan;try{plan=JSON.parse(row.plan_json);}catch{}
        if(plan?.schema==='mel.sovereignty.local-command/v1'&&
           plan.internal_executor===true&&plan.owner_authorized===true&&
           Array.isArray(plan.steps)&&plan.steps.length===1&&
           plan.steps[0]?.action===receipt.action&&isLocalSovereigntyAction(receipt.action)){
          const result=await db.prepare(`UPDATE computer_commands
            SET status='FAILED',finished_at=?,error_code='COMPANION_PERIODIC_RECEIPT_EXPIRED'
            WHERE id=? AND device_id=? AND status='PENDING'
              AND claimed_at IS NULL AND finished_at IS NULL AND plan_json=?
              ${bound?'AND session_id=?':''}
              AND EXISTS (SELECT 1 FROM mel_sovereignty_runtime_state WHERE id=? AND state_json=?)`)
            .bind(now,receipt.command_id,receipt.device_id,row.plan_json,...(bound?[correlation.expectedSessionId]:[]),cfg.id,raw).run();
          if(result?.success!==false&&result?.meta?.changes===1){
            return {...diagnosis,status:'FAILED',outcome:'FAILED',reason:'EXPIRED_PENDING_COMMAND_CANCELLED'};
          }
        }
      }
      // A claim or completion may have raced the conditional cancellation.
      return await inspectCompanionSovereigntyReceipt(db,{
        commandId:receipt.command_id,deviceId:receipt.device_id,expectedAction:receipt.action,...correlation,
      });
    }catch{
      return {...diagnosis,reason:'RECEIPT_EXPIRY_WRITE_UNVERIFIED'};
    }
  }
  async function reconcile(expectedCommandId=null,{repairExpired=false,cfg=config,terminalAiDevice=null}={}){
    const current=await read(cfg);
    if(!current)return {status:'ABSENT'};
    const {state,raw}=current;
    const receipt=state.receipt;
    // The minute lane can only observe an already dispatched inference
    // with a complete binding. Reservation expiry and all other slots
    // remain the responsibility of periodic maintenance.
    if(terminalAiDevice!==null&&(cfg!==AUTHORITIES.ai||repairExpired||state.status!=='PREPARED'||
       state.dispatch_phase!=='DISPATCHING'||!validId(state.session_id)||!state.plan_sha256||
       receipt.device_id!==terminalAiDevice||receipt.action!=='sovereignty.ai.invoke'))
      return {status:'PENDING'};
    if(expectedCommandId&&receipt.command_id!==expectedCommandId)return {status:'SUPERSEDED'};
    if(state.status==='SETTLED')return {status:'SETTLED',diagnosis:state.diagnosis};
    // A dispatching receipt without the durable binding cannot prove provenance.
    if(state.dispatch_phase==='DISPATCHING'&&state.session_id===undefined)
      return {status:'PENDING',diagnosis:{status:'UNKNOWN',outcome:'UNKNOWN',reason:'RECEIPT_CORRELATION_MISSING',replay_safe:false}};
    const correlation={expectedSessionId:state.session_id??null,expectedPlanSha256:state.plan_sha256??null};
    let diagnosis=await inspectCompanionSovereigntyReceipt(db,{
      commandId:receipt.command_id,deviceId:receipt.device_id,expectedAction:receipt.action,...correlation,
    });
    // Legacy receipts and DISPATCHING receipts may already have reached the
    // queue. Only a fenced RESERVED snapshot can prove non-submission.
    if(state.dispatch_phase==='RESERVED'&&Date.now()>=receipt.deadline_at&&
       diagnosis.reason==='RECEIPT_NOT_FOUND'){
      // CAS and global command-ID absence are checked in the same SQL write.
      // A late dispatcher or an ID collision cannot release this reservation.
      if(await settleExpiredReservation(db,{slot:cfg.id,raw})){
        return {status:'SETTLED',diagnosis:{command_id:receipt.command_id,device_id:receipt.device_id,
          status:'NOT_SUBMITTED',outcome:'NOT_SUBMITTED',reason:'EXPIRED_RESERVATION_NOT_DISPATCHED',replay_safe:false}};
      }
      return {status:'PENDING',diagnosis};
    }
    // An atomic RESERVED state cannot legitimately own a queued command.
    if(state.dispatch_phase==='RESERVED')return {status:'PENDING',diagnosis};
    if(repairExpired)diagnosis=await expirePending(receipt,raw,diagnosis,correlation,cfg);
    if(!['SUCCEEDED','FAILED','NOT_SUBMITTED'].includes(diagnosis.outcome))return {status:'PENDING',diagnosis};
    const settled={...state,status:'SETTLED',diagnosis,settled_at:Date.now()};
    const result=await db.prepare(`UPDATE mel_sovereignty_runtime_state SET state_json=?,updated_at=?
      WHERE id=? AND state_json=?`)
      .bind(JSON.stringify(settled),Date.now(),cfg.id,raw).run();
    if(result?.success===false||result?.meta?.changes!==1)return {status:'SUPERSEDED'};
    return {status:'SETTLED',diagnosis};
  }
  async function recoverAuthority(cfg){
    const outstanding=await read(cfg);
    if(outstanding?.state.status!=='PREPARED')return null;
    const recovered=await reconcile(outstanding.state.receipt.command_id,{repairExpired:true,cfg});
    return {ok:recovered.status==='SETTLED',skipped:true,
      ...(recovered.status==='PENDING'&&Date.now()>=outstanding.state.receipt.deadline_at&&
          ['CLAIMED','RUNNING'].includes(recovered.diagnosis?.status)?{expiredClaim:true}:{}),
      reason:recovered.status==='SETTLED'?'REMOTE_RECEIPT_RECONCILED':'REMOTE_RECEIPT_PENDING',
      receipt_status:recovered.status,remote_status:recovered.diagnosis?.status??'UNKNOWN',
      receipt_reason:recovered.diagnosis?.reason??'RECEIPT_STATE_CHANGED',replay_safe:false};
  }
  async function recoverOutstanding(){
    // Candidate validation retains its fail-closed admission behavior.
    for(const cfg of [config,...peers]){
      const recovered=await recoverAuthority(cfg);
      if(recovered)return recovered;
    }
    return null;
  }
  async function recoverAllOutstanding(){
    // A legacy or inconsistent database may contain multiple outstanding
    // slots. Never let an unresolved or unreadable slot starve its peers.
    // Each recovery still uses the original exact-command CAS, and admission
    // continues to fail closed while any slot is unresolved or invalid.
    const recoveries=[];
    for(const [authority,cfg] of Object.entries(AUTHORITIES)){
      try{
        const recovered=await recoverAuthority(cfg);
        if(recovered)recoveries.push({authority,...recovered});
      }catch{
        recoveries.push({authority,ok:false,skipped:true,
          reason:'REMOTE_RECEIPT_PENDING',receipt_status:'UNKNOWN',
          remote_status:'UNKNOWN',receipt_reason:'RECEIPT_RECOVERY_UNAVAILABLE',
          replay_safe:false});
      }
    }
    if(recoveries.length===0)return null;
    if(recoveries.length===1)return recoveries[0];
    const ok=recoveries.every(recovery=>recovery.ok);
    return {ok,skipped:true,reason:ok?'REMOTE_RECEIPTS_RECONCILED':'REMOTE_RECEIPTS_PENDING',
      receipt_status:ok?'SETTLED':'PENDING',
      receipt_reason:ok?'ALL_OBSERVED_RECEIPTS_SETTLED':'UNRESOLVED_RECEIPTS_REMAIN',
      replay_safe:false,recoveries};
  }
  function createExecutor(env,{sourceSha,deviceId,timeoutMs,beforeDispatch=null,retryPreAdmissionContention=false}={}){
    if(beforeDispatch!==null&&typeof beforeDispatch!=='function')throw Error('PERIODIC_DISPATCH_HOOK_INVALID');
    if(typeof retryPreAdmissionContention!=='boolean')throw Error('PERIODIC_CONTENTION_RETRY_POLICY_INVALID');
    return async input=>{
      let prepared=null;
      const transport=createCompanionSovereigntyExecutor(env,{
        deviceId,timeoutMs,
        persistReceipt:async (receipt,signal)=>{
          const blockedKey=receipt.action==='sovereignty.ai.invoke'?await aiIsolationKey(input.payload?.messages):null;
          let accepted=false;
          if(retryPreAdmissionContention){
            // A failed prepare is a proven pre-admission contention: the
            // exact-slot CAS did not reserve the receipt and no queue write
            // or device request has occurred. Each attempt gets its own ID;
            // the command ID remains the stable logical operation identity.
            const attemptIds=[];
            for(let attempt=1;attempt<=CONTENTION_BACKOFF_MS.length+1;attempt++){
              throwIfAborted(signal);
              const attemptId=crypto.randomUUID();
              attemptIds.push(attemptId);
              accepted=await prepare(receipt,sourceSha,{
                attempt_id:attemptId,attempt_number:attempt,logical_operation_id:receipt.command_id,
              },blockedKey);
              if(accepted)break;
              // Reconcile immediately after contention, before sleeping, so an
              // expired reservation is not left blocking the next scheduler tick.
              await recoverAllOutstanding();
              if(attempt<=CONTENTION_BACKOFF_MS.length){
                await waitForContentionRetry(CONTENTION_BACKOFF_MS[attempt-1],signal);
                throwIfAborted(signal);
                await recoverAllOutstanding();
              }
            }
            if(!accepted)throw Object.assign(new Error('MAX2 Companion contention retries exhausted'),{
              code:'MAX2_CONTENTION_RETRY_EXHAUSTED',
              attempts:CONTENTION_BACKOFF_MS.length+1,
              acquisition_attempt_ids:attemptIds,
            });
          }else{
            accepted=await prepare(receipt,sourceSha,null,blockedKey);
            if(!accepted){
              // Legacy authorities retain their existing one-shot recovery
              // behavior. MAX2 opts into the bounded five-attempt policy.
              await recoverAllOutstanding();
              accepted=await prepare(receipt,sourceSha,null,blockedKey);
            }
            if(!accepted)throw Object.assign(new Error('Companion receipt slot remains occupied'),{
              code:'COMPANION_RECEIPT_SLOT_BUSY',
            });
          }
          prepared=receipt;
          return true;
        },
        dispatchReserved:beforeDispatch===null?dispatchReserved:async(receipt,context)=>{
          // Optional internal mission binding must be durable before the
          // existing atomic queue transaction. No alternative queue on refusal.
          if(await beforeDispatch(receipt,context)!==true)return {confirmed:false};
          return dispatchReserved(receipt,context);
        },
      });
      const result=await transport(input);
      if(!prepared)return result;
      const recovered=await reconcile(prepared.command_id);
      if(recovered.status!=='SETTLED')return {ok:false,code:'PERIODIC_REMOTE_RECEIPT_PENDING',
        command_id:prepared.command_id,device_id:prepared.device_id};
      return result;
    };
  }
  async function observeTerminalAi({deviceId,commandId}={}){
    if(config!==AUTHORITIES.ai||!validId(deviceId)||!validId(commandId))return false;
    const result=await reconcile(commandId,{terminalAiDevice:deviceId});
    return result.status==='SETTLED';
  }
  // Check before allocating an operation. Expiry never cancels a claim.
  // A later heartbeat can settle a terminal result and use normal admission.
  async function checkMax2Slot(messages){
    const snapshot=await recoverAllOutstanding();
    const rows=snapshot?.recoveries??[snapshot];
    const key=await aiIsolationKey(messages);
    if(key&&await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?').bind(key).first())
      return 'MAX2_LOCAL_INFERENCE_REPLAY_BLOCKED';
    return rows.some(row=>row?.expiredClaim===true)?'MAX2_LOCAL_CLAIM_OVERDUE':null;
  }
  return Object.freeze({checkMax2Slot,recoverOutstanding,recoverAllOutstanding,createExecutor,observeTerminalAi});
}

// Scheduled recovery is independent of candidate validation, device liveness
// and source SHA. It never creates or replays a remote command.
export async function runPeriodicCompanionReceiptRecovery(env){
  if(!env?.DB)return {ok:true,skipped:true,reason:'DB_NOT_CONFIGURED'};
  const recovered=await createPeriodicCompanionReceiptStore(env.DB,'source_control').recoverAllOutstanding();
  return recovered??{ok:true,skipped:true,reason:'NO_OUTSTANDING_REMOTE_RECEIPT'};
}
