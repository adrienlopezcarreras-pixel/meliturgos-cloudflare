import { companionTaskIntervalOpen } from '../evolution/companion-proof-policy.js';
import { createCompanionSovereigntyExecutor, inspectCompanionSovereigntyReceipt } from './companion-sovereignty-executor.js';
import { createCompanionSourceControlAdapter } from './companion-source-control-adapter.js';
import { SovereigntyCandidateStore, scopeSovereigntyCandidateStore } from './sovereignty-candidate-store.js';
import { D1AlternativeRegistryStore } from './d1-alternative-registry-store.js';
import { validateSovereigntyCandidates } from './sovereignty-candidate-validator.js';

const STATE_ID='companion-source-control-prevalidation';
const DEFAULT_INTERVAL_MS=60*60*1000;
const RECEIPT_ID=STATE_ID+':remote-receipt';

async function ensureState(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS mel_sovereignty_runtime_state (
    id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`).run();
}

async function loadState(db){
  await ensureState(db);
  const row=await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
    .bind(STATE_ID).first();
  if(!row?.state_json)return{last_run_at:0};
  try{return JSON.parse(row.state_json);}catch{return{last_run_at:0};}
}

async function saveState(db,state){
  await ensureState(db);
  await db.prepare(`INSERT INTO mel_sovereignty_runtime_state(id,state_json,updated_at)
    VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at`)
    .bind(STATE_ID,JSON.stringify(state),Date.now()).run();
}

// The existing runtime state table holds one outstanding remote receipt for
// this authority. Its exact serialized state is the write fence, not a clock.
// Never use a receipt supplied by an HTTP client as authority.
async function readRemoteReceipt(db){
  await ensureState(db);
  const row=await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
    .bind(RECEIPT_ID).first();
  if(!row)return null;
  let state;
  try{state=JSON.parse(row.state_json);}catch{}
  const receipt=state?.receipt;
  if(state?.schema!=='mel.source-control.remote-receipt/v1'||
     !['PREPARED','SETTLED'].includes(state.status)||
     typeof receipt?.command_id!=='string'||!receipt.command_id||
     typeof receipt?.device_id!=='string'||!receipt.device_id||
     !/^sovereignty\.source_control\./.test(receipt?.action||'')||
     !/^[0-9a-f]{40}$/.test(state.source_sha||''))
    throw Object.assign(new Error('SOURCE_CONTROL_RECEIPT_INVALID'),{code:'SOURCE_CONTROL_RECEIPT_INVALID'});
  return {state,raw:row.state_json};
}

async function prepareRemoteReceipt(db,receipt,sourceSha){
  const previous=await readRemoteReceipt(db);
  if(previous&&previous.state.status!=='SETTLED')return false;
  const state={schema:'mel.source-control.remote-receipt/v1',status:'PREPARED',
    source_sha:sourceSha,receipt};
  const result=await db.prepare(`INSERT INTO mel_sovereignty_runtime_state(id,state_json,updated_at)
    VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at
    WHERE mel_sovereignty_runtime_state.state_json=?`)
    .bind(RECEIPT_ID,JSON.stringify(state),Date.now(),previous?.raw??null).run();
  return result?.success!==false&&result?.meta?.changes===1;
}

async function reconcileRemoteReceipt(db,expectedCommandId=null){
  const current=await readRemoteReceipt(db);
  if(!current)return {status:'ABSENT'};
  const {state,raw}=current;
  const receipt=state.receipt;
  if(expectedCommandId&&receipt.command_id!==expectedCommandId)return {status:'SUPERSEDED'};
  if(state.status==='SETTLED')return {status:'SETTLED',diagnosis:state.diagnosis};
  const diagnosis=await inspectCompanionSovereigntyReceipt(db,{
    commandId:receipt.command_id,deviceId:receipt.device_id,expectedAction:receipt.action,
  });
  // A missing row is not proof of no dispatch: an acknowledgement may have
  // been lost. Only a verified terminal result releases this slot.
  if(!['SUCCEEDED','FAILED'].includes(diagnosis.outcome))return {status:'PENDING',diagnosis};
  const settled={...state,status:'SETTLED',diagnosis,settled_at:Date.now()};
  const result=await db.prepare(`UPDATE mel_sovereignty_runtime_state SET state_json=?,updated_at=?
    WHERE id=? AND state_json=?`)
    .bind(JSON.stringify(settled),Date.now(),RECEIPT_ID,raw).run();
  if(result?.success===false||result?.meta?.changes!==1)return {status:'SUPERSEDED'};
  return {status:'SETTLED',diagnosis};
}

async function latestOnlineWindows(db,{now=Date.now(),onlineWithinMs=35000}={}){
  const rows=await db.prepare(`SELECT id,last_seen_at,halted,platform,metadata
    FROM computer_devices
    WHERE lower(platform)='windows' AND halted=0 AND last_seen_at>=?
    ORDER BY last_seen_at DESC LIMIT 5`)
    .bind(now-onlineWithinMs).all();
  return (rows?.results||[]).find(row=>{
    try{
      const metadata=JSON.parse(row.metadata||'{}');
      const engineHeartbeatAt=Number(metadata.engine_heartbeat_at||0);
      return engineHeartbeatAt>0&&now-engineHeartbeatAt<onlineWithinMs;
    }catch{return false;}
  })||null;
}

export async function runCompanionSourceControlPrevalidationRuntime(env,{
  now=Date.now(),
  force=false,
  intervalMs=Number(env?.MEL_LOCAL_GIT_REVALIDATE_INTERVAL_MS)||DEFAULT_INTERVAL_MS,
  repository=String(env?.MEL_SOVEREIGNTY_LOCAL_REPOSITORY||'meliturgos-cloudflare').trim(),
  sourceSha=String(env?.MEL_DEPLOYED_GIT_SHA||env?.MEL_SOURCE_SHA||'').trim().toLowerCase(),
}={}){
  if(!env?.DB)return{ok:true,skipped:true,reason:'DB_NOT_CONFIGURED'};
  // Run reconciliation even while Windows is offline or the deployed SHA is
  // temporarily unavailable. This tick is read-only with respect to commands.
  const outstanding=await readRemoteReceipt(env.DB);
  if(outstanding?.state.status==='PREPARED'){
    const recovered=await reconcileRemoteReceipt(env.DB,outstanding.state.receipt.command_id);
    return {ok:recovered.status==='SETTLED',skipped:true,
      reason:recovered.status==='SETTLED'?'REMOTE_RECEIPT_RECONCILED':'REMOTE_RECEIPT_PENDING',
      receipt_status:recovered.status};
  }
  if(!/^[0-9a-f]{40}$/.test(sourceSha)){
    return{ok:true,skipped:true,reason:'SOURCE_SHA_UNAVAILABLE'};
  }

  const prior=await loadState(env.DB);
  const last=Number(prior.last_run_at||0);
  // Parked only while the companion is absent. The next call retries at once
  // when it comes back online; a completed run still waits out the interval.
  if(!force&&!companionTaskIntervalOpen(prior, now, intervalMs)&&last>0&&now-last<intervalMs){
    return{ok:true,skipped:true,reason:'INTERVAL_NOT_DUE',next_due_at:last+intervalMs};
  }

  const candidateStore=new SovereigntyCandidateStore(env.DB);
  await candidateStore.upsertFromWatch({
    results:[{
      layer:'source_control',
      candidate_hints:[{
        id:'companion-local-git',
        provider_hint:'local-companion-git',
        source_url:null,
        source_title:'Paired Windows MEL Companion local Git',
        status:'UNVERIFIED',
      }],
    }],
  },{now});
  // A forced or due revalidation must exercise this exact local adapter again.
  // PREVALIDATED candidates are otherwise intentionally preserved by the shared
  // store and would disappear from the validator's UNVERIFIED queue.
  await candidateStore.setStatus({
    layer:'source_control',
    id:'companion-local-git',
    status:'UNVERIFIED',
    metadata:{prevalidated:false,activation_allowed:false,revalidation_requested:true,source_sha:sourceSha},
  });
  const scopedCandidateStore=scopeSovereigntyCandidateStore(candidateStore,{
    keys:['source_control::companion-local-git'],
  });

  let device;
  try{device=await latestOnlineWindows(env.DB,{now});}catch{}
  if(!device){
    await saveState(env.DB,{
      last_run_at:now,
      status:'WAITING_FOR_COMPANION',
      candidate_count:1,
    });
    return{ok:true,skipped:true,reason:'COMPANION_OFFLINE',candidate_count:1};
  }

  const registryStore=new D1AlternativeRegistryStore(env.DB);

  const execute=async input=>{
    let prepared=null;
    const transport=createCompanionSovereigntyExecutor(env,{
      deviceId:device.id,
      timeoutMs:Number(env?.MEL_LOCAL_SOVEREIGNTY_COMMAND_TIMEOUT_MS)||90000,
      persistReceipt:async receipt=>{
        const accepted=await prepareRemoteReceipt(env.DB,receipt,sourceSha);
        if(accepted)prepared=receipt;
        return accepted;
      },
    });
    const result=await transport(input);
    if(!prepared)return result;
    const recovered=await reconcileRemoteReceipt(env.DB,prepared.command_id);
    if(recovered.status!=='SETTLED')return {ok:false,code:'SOURCE_CONTROL_REMOTE_RECEIPT_PENDING',
      command_id:prepared.command_id,device_id:prepared.device_id};
    // Receipt settlement is not a successful Git proof. The existing
    // validator still checks the original operation's full evidence.
    return result;
  };

  const validation=await validateSovereigntyCandidates({
    candidateStore:scopedCandidateStore,
    registryStore,
    env,
    now,
    limit:1,
    resolveCandidate:async candidate=>{
      if(candidate.layer!=='source_control'||candidate.id!=='companion-local-git'){
        return{descriptor:null,adapter:null};
      }

      const seeded=await execute({
        capability:'sovereignty.source_control',
        action:'sovereignty.source_control.seed',
        repository,
        payload:{expected_sha:sourceSha},
      });
      if(seeded?.ok!==true){
        throw Object.assign(new Error(seeded?.code||'LOCAL_GIT_SEED_FAILED'),{
          code:seeded?.code||'LOCAL_GIT_SEED_FAILED',
        });
      }

      const descriptor={
        id:'companion-local-git',
        provider:'local-companion-git',
        adapter_id:'companion-local-git',
        added_cost_eur:0,
        cost_provenance:{
          verified:true,
          addedCost:0,
          source:'existing-owner-hardware-no-added-service-cost',
          authorization:{
            approved:true,
            policy:'ZERO_EURO',
            authority:'owner',
          },
        },
      };

      return{
        descriptor,
        adapter:createCompanionSourceControlAdapter({
          execute,
          repository,
        }),
        context:{
          sourceSha,
          scratchPrefix:'mel-local-sovereignty-proof',
        },
      };
    },
  });

  const blockedResult=(validation.results||[]).find(row=>row?.status==='BLOCKED')||null;
  const blockedReason=blockedResult
    ? String(blockedResult.code||blockedResult.validation_status||blockedResult.reason||'SOURCE_CONTROL_PREVALIDATION_BLOCKED').slice(0,180)
    : null;
  const state={
    last_run_at:now,
    status:validation.prevalidated>0?'PREVALIDATED':validation.blocked>0?'BLOCKED':'NOOP',
    reason:validation.prevalidated>0?null:blockedReason,
    device_id:device.id,
    source_sha:sourceSha,
    processed:validation.processed,
    prevalidated:validation.prevalidated,
    blocked:validation.blocked,
  };
  await saveState(env.DB,state);

  return{
    ok:true,
    skipped:false,
    ...state,
    results:validation.results,
  };
}

export const COMPANION_SOURCE_CONTROL_PREVALIDATION_STATE_ID=STATE_ID;
