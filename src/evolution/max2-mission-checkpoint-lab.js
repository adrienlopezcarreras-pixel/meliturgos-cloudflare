// Disposable SQL laboratory only. No production routes, mission mutations,
// dispatch, or authority. Keep the proof checkpoint and receipt snapshot CAS
// in the same SQL statement, so a stale ledger cannot admit a phase proof.
import {inspectReservationLedger} from './max2-reservation-lab.js';
import {projectMax2SyntheticMission} from './max2-mission-projection-lab.js';
const KEY='max2-lab:mission-checkpoint-v1', STATUS='MAX2_LAB_CHECKPOINT';
const LEDGER='max2-lab:reservation-v1', LEDGER_STATUS='MAX2_LAB_RESERVATION';
const SCHEMA='mel.max2.synthetic-checkpoint/v1';
const MAX=64*1024;
const uint=x=>Number.isSafeInteger(x)&&x>=0;
const wait=code=>({kind:'WAIT',code});
const ack=x=>x?.success===true&&x?.meta?.changes===1;
const accepted=p=>['NEXT_SYNTHETIC_STEP','AWAIT_SYNTHETIC_PROOF','SYNTHETIC_MISSION_QUALIFIED'].includes(p.kind)||p.code==='COMPLETION_BUDGET_OR_SLOT_UNAVAILABLE';
const pick=(o,keys)=>Object.fromEntries(keys.map(k=>[k,o[k]]));
function canonicalPlan(p){
 return {...pick(p,['schema','jobId','jobRevision','authorizedSha','inputDigest']),steps:p.steps.map(s=>pick(s,['phase','execution','requestDigest','estimate']))};
}
function canonicalProof(p){
 const keys=['schema','jobId','jobRevision','authorizedSha','phase','requestDigest','inputDigest','outputDigest','evidenceDigest','passed'];
 if(p.phase==='IMPLEMENT')keys.push('candidateSha','teacherApprovedPlanDigest');
 if(p.phase==='QUALIFY')keys.push('candidateSha','testedSha','councilApprovedSha','testsPassed','qualificationDigest');
 return pick(p,keys);
}
function decode(row,status,limit){
 if(!row||row.status!==status||!uint(row.last_seen)||typeof row.metadata_json!=='string'||row.metadata_json.length>limit)return null;
 try{return JSON.parse(row.metadata_json);}catch{return null;}
}
async function observe(db){
 if(!db?.prepare)return wait('CHECKPOINT_STORAGE_UNAVAILABLE');
 try{
  const result=await db.prepare('SELECT bridge_id,last_seen,status,metadata_json FROM dev_bridge_state WHERE bridge_id IN (?,?)').bind(KEY,LEDGER).all();
  if(!Array.isArray(result?.results)||result.results.length>2)return wait('CHECKPOINT_STORAGE_UNAVAILABLE');
  const row=result.results.find(x=>x.bridge_id===KEY), lr=result.results.find(x=>x.bridge_id===LEDGER);
  const ledger=decode(lr,LEDGER_STATUS,512*1024);
  if(!inspectReservationLedger(ledger))return wait('CHECKPOINT_LEDGER_UNAVAILABLE');
  if(!row)return {kind:'ABSENT',ledger,lr};
  const state=decode(row,STATUS,MAX);
  if(state?.schema!==SCHEMA||!uint(state.revision)||!Array.isArray(state.proofs)||state.revision!==state.proofs.length||state.ledgerDay!==ledger.utcDay)return wait('CHECKPOINT_INVALID');
  const projection=projectMax2SyntheticMission(state.plan,state.proofs,ledger);
  if(!accepted(projection))return wait('CHECKPOINT_PROOF_INVALID');
  return {kind:'OBSERVED',state,projection,ledger,lr,row};
 }catch{return wait('CHECKPOINT_STORAGE_UNAVAILABLE');}
}
export async function readMax2LabCheckpoint(db){
 const o=await observe(db);
 return o.kind==='OBSERVED'?{kind:o.kind,state:o.state,projection:o.projection}:o.kind==='ABSENT'?wait('CHECKPOINT_MISSING'):o;
}
export async function initializeMax2LabCheckpoint(db,plan,{now}={}){
 if(!uint(now))return wait('CHECKPOINT_CLOCK_INVALID');
 const o=await observe(db);
 if(o.kind!=='OBSERVED'&&o.kind!=='ABSENT')return o;
 const projection=projectMax2SyntheticMission(plan,[],o.ledger);
 if(projection.kind!=='NEXT_SYNTHETIC_STEP'||projection.phase!=='INSPECT')return wait('MISSION_PLAN_INVALID');
 const clean=canonicalPlan(plan);
 if(o.kind==='OBSERVED')return JSON.stringify(clean)===JSON.stringify(o.state.plan)?{kind:'OBSERVED',state:o.state,projection:o.projection}:wait('CHECKPOINT_PLAN_CONFLICT');
 const state={schema:SCHEMA,revision:0,ledgerDay:o.ledger.utcDay,plan:clean,proofs:[]};
 const payload=JSON.stringify(state);
 if(payload.length>MAX)return wait('CHECKPOINT_TOO_LARGE');
 try{
  const result=await db.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen=? AND metadata_json=?) ON CONFLICT(bridge_id) DO NOTHING')
   .bind(KEY,now,STATUS,payload,LEDGER,LEDGER_STATUS,o.lr.last_seen,o.lr.metadata_json).run();
  return ack(result)?{kind:'INITIALIZED',state}:wait('CHECKPOINT_CAS_NOT_CONFIRMED');
 }catch{return wait('CHECKPOINT_WRITE_UNCONFIRMED');}
}
export async function appendMax2LabProof(db,{expectedRevision,proof,now}={}){
 if(!uint(now))return wait('CHECKPOINT_CLOCK_INVALID');
 const o=await observe(db);
 if(o.kind!=='OBSERVED')return o.kind==='ABSENT'?wait('CHECKPOINT_MISSING'):o;
 if(expectedRevision!==o.state.revision)return wait('CHECKPOINT_STALE');
 if(!proof||typeof proof!=='object'||Array.isArray(proof))return wait('CHECKPOINT_PROOF_INVALID');
 const old=o.state.proofs.find(p=>p.phase===proof.phase);
 if(old)return JSON.stringify(old)===JSON.stringify(canonicalProof(proof))?{kind:'REPLAY',revision:o.state.revision}:wait('CHECKPOINT_PROOF_CONFLICT');
 const clean=canonicalProof(proof);
 const proofs=[...o.state.proofs,clean];
 const projection=projectMax2SyntheticMission(o.state.plan,proofs,o.ledger);
 if(!accepted(projection))return wait(projection.code||'CHECKPOINT_PROOF_INVALID');
 const next={...o.state,revision:o.state.revision+1,proofs};
 const payload=JSON.stringify(next),stamp=Math.max(now,o.row.last_seen+1);
 if(payload.length>MAX||!uint(stamp))return wait('CHECKPOINT_TOO_LARGE_OR_CLOCK_INVALID');
 try{
  const result=await db.prepare('UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id=? AND status=? AND last_seen=? AND metadata_json=? AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen=? AND metadata_json=?)')
   .bind(stamp,payload,KEY,STATUS,o.row.last_seen,o.row.metadata_json,LEDGER,LEDGER_STATUS,o.lr.last_seen,o.lr.metadata_json).run();
  return ack(result)?{kind:'COMMITTED',revision:next.revision,projection}:wait('CHECKPOINT_CAS_NOT_CONFIRMED');
 }catch{return wait('CHECKPOINT_WRITE_UNCONFIRMED');}
}
