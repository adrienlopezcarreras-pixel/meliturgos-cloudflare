import { createCompanionSovereigntyExecutor, inspectCompanionSovereigntyReceipt } from './companion-sovereignty-executor.js';
import { isLocalSovereigntyAction } from './local-sovereignty-actions.js';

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

export function createPeriodicCompanionReceiptStore(db,authority){
  const config=Object.hasOwn(AUTHORITIES,authority)?AUTHORITIES[authority]:null;
  if(!config||!db?.prepare)throw Error('PERIODIC_COMPANION_RECEIPT_STORE_INVALID');
  const peers=Object.values(AUTHORITIES).filter(candidate=>candidate!==config);
  const fail=cfg=>Object.assign(new Error(cfg.invalid),{code:cfg.invalid});
  function validate(state,cfg=config){
    const receipt=state?.receipt;
    if(state?.schema!==cfg.schema||!['PREPARED','SETTLED'].includes(state.status)||
      !validId(receipt?.command_id)||!validId(receipt?.device_id)||
      !isLocalSovereigntyAction(receipt?.action)||
      !cfg.layers.includes(receipt.action.split('.')[1])||
      !Number.isSafeInteger(receipt.prepared_at)||receipt.prepared_at<=0||
      !Number.isSafeInteger(receipt.deadline_at)||receipt.deadline_at<=receipt.prepared_at||
      !(validSha(state.source_sha)||(!cfg.requiresSha&&state.source_sha===null)))
      throw fail(cfg);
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
  async function prepare(receipt,sourceSha){
    const state={schema:config.schema,status:'PREPARED',
      source_sha:validSha(sourceSha)?sourceSha:null,receipt};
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
      SELECT ?,?,? WHERE ${peerFence}
      ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at
      WHERE mel_sovereignty_runtime_state.state_json=?`)
      .bind(config.id,JSON.stringify(state),Date.now(),...peerBindings,previous?.raw??null).run();
    return result?.success!==false&&result?.meta?.changes===1;
  }
  async function reconcile(expectedCommandId=null,{notSubmitted=false}={}){
    const current=await read();
    if(!current)return {status:'ABSENT'};
    const {state,raw}=current;
    const receipt=state.receipt;
    if(expectedCommandId&&receipt.command_id!==expectedCommandId)return {status:'SUPERSEDED'};
    if(state.status==='SETTLED')return {status:'SETTLED',diagnosis:state.diagnosis};
    // NOT_SUBMITTED is allowed only from this invocation's executor, never
    // inferred from a missing row or supplied by a remote result.
    const diagnosis=notSubmitted&&expectedCommandId===receipt.command_id
      ? {command_id:receipt.command_id,device_id:receipt.device_id,status:'NOT_SUBMITTED',
         outcome:'NOT_SUBMITTED',reason:'LOCAL_PREPARATION_EXPIRED',replay_safe:false}
      : await inspectCompanionSovereigntyReceipt(db,{
        commandId:receipt.command_id,deviceId:receipt.device_id,expectedAction:receipt.action,
      });
    if(!['SUCCEEDED','FAILED','NOT_SUBMITTED'].includes(diagnosis.outcome))return {status:'PENDING',diagnosis};
    const settled={...state,status:'SETTLED',diagnosis,settled_at:Date.now()};
    const result=await db.prepare(`UPDATE mel_sovereignty_runtime_state SET state_json=?,updated_at=?
      WHERE id=? AND state_json=?`)
      .bind(JSON.stringify(settled),Date.now(),config.id,raw).run();
    if(result?.success===false||result?.meta?.changes!==1)return {status:'SUPERSEDED'};
    return {status:'SETTLED',diagnosis};
  }
  async function recoverOutstanding(){
    const outstanding=await read();
    if(outstanding?.state.status!=='PREPARED')return null;
    const recovered=await reconcile(outstanding.state.receipt.command_id);
    return {ok:recovered.status==='SETTLED',skipped:true,
      reason:recovered.status==='SETTLED'?'REMOTE_RECEIPT_RECONCILED':'REMOTE_RECEIPT_PENDING',
      receipt_status:recovered.status};
  }
  function createExecutor(env,{sourceSha,deviceId,timeoutMs}={}){
    return async input=>{
      let prepared=null;
      const transport=createCompanionSovereigntyExecutor(env,{
        deviceId,timeoutMs,
        persistReceipt:async receipt=>{
          const accepted=await prepare(receipt,sourceSha);
          if(accepted)prepared=receipt;
          return accepted;
        },
      });
      const result=await transport(input);
      if(!prepared)return result;
      // Only a positively confirmed pre-dispatch expiry may release an
      // absent command. An uncertain insertion never releases the slot.
      const notSubmitted=result?.code==='COMPANION_RECEIPT_PREPARATION_EXPIRED'&&
        result.execution_outcome==='NOT_SUBMITTED'&&result.command_id===prepared.command_id;
      const recovered=await reconcile(prepared.command_id,{notSubmitted});
      if(recovered.status!=='SETTLED')return {ok:false,code:'PERIODIC_REMOTE_RECEIPT_PENDING',
        command_id:prepared.command_id,device_id:prepared.device_id};
      return result;
    };
  }
  return Object.freeze({recoverOutstanding,createExecutor});
}
