// Disposable SQL lab only. Uses the shared quota receipts, never the older
// reservation ledger. No dispatch, real authorization, or mission mutations.
import {deriveMax2SharedQuotaLabContext} from './max2-shared-quota-tick-lab.js';
import {readMax2SharedMissionProofLab} from './max2-shared-mission-proof-lab.js';
import {readMax2MeasuredMissionProofLab} from './max2-measured-mission-proof-lab.js';
async function project(db,s,opts){
 if(opts.messagesByStep===undefined)return readMax2SharedMissionProofLab(db,s,opts);
 const x=await readMax2MeasuredMissionProofLab(db,s,{...opts,now:opts.now??s.now});
 return x.kind==='MEASURED_LAB_PREFIX_VERIFIED'?{...x,kind:'VERIFIED_PREFIX'}:x.kind==='MEASURED_LAB_MISSION_QUALIFIED'?{...x,kind:'SYNTHETIC_MISSION_QUALIFIED'}:x;
}
const STATUS='MAX2_LAB_SHARED_CHECKPOINT',SCHEMA='mel.max2.shared-checkpoint/v1';
const wait=code=>({kind:'WAIT',code});
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const accepted=x=>['VERIFIED_PREFIX','SYNTHETIC_MISSION_QUALIFIED'].includes(x?.kind);
const ack=x=>x?.success===true&&x?.meta?.changes===1;
const pick=(x,keys)=>Object.fromEntries(keys.map(k=>[k,x[k]]));
const cleanPlan=p=>({...pick(p,['schema','jobId','jobRevision','authorizedSha','inputDigest']),steps:p.steps.map(s=>pick(s,['phase','execution','requestDigest','estimate']))});
function cleanProof(p){
 const keys=['schema','jobId','jobRevision','authorizedSha','phase','requestDigest','inputDigest','outputDigest','evidenceDigest','passed'];
 if(p.phase==='IMPLEMENT')keys.push('candidateSha','teacherApprovedPlanDigest');
 if(p.phase==='QUALIFY')keys.push('candidateSha','testedSha','councilApprovedSha','testsPassed','qualificationDigest');
 return pick(p,keys);
}
async function context(db,s,opts){
 if(!db?.prepare)return wait('SHARED_CHECKPOINT_STORAGE_UNAVAILABLE');
 const empty=await project(db,s,{...opts,proofs:[]});
 if(!accepted(empty))return empty;
 const c=await deriveMax2SharedQuotaLabContext(s,{plan:opts.cloudPlan,configuredCap:opts.configuredCap});
 if(c.kind!=='SYNTHETIC_CONTEXT')return c;
 return {...c,key:'max2-lab:shared-proof:'+c.missionId,plan:cleanPlan(opts.plan),day:c.requests[0].day};
}
async function observe(db,s,opts,c){
 try{
  const row=await db.prepare('SELECT last_seen,status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(c.key).first();
  if(!row)return {kind:'ABSENT'};
  if(row.status!==STATUS||!uint(row.last_seen)||typeof row.metadata_json!=='string'||row.metadata_json.length>65536)return wait('SHARED_CHECKPOINT_INVALID');
  const state=JSON.parse(row.metadata_json);
  if(state?.schema!==SCHEMA||state.day!==c.day||state.missionId!==c.missionId||!uint(state.revision)
   ||!Array.isArray(state.proofs)||state.revision!==state.proofs.length||JSON.stringify(state.plan)!==JSON.stringify(c.plan))return wait('SHARED_CHECKPOINT_CONTEXT_CHANGED');
  const projection=await project(db,s,{...opts,proofs:state.proofs});
  if(!accepted(projection))return projection;
  return {kind:'OBSERVED',state,projection,row};
 }catch{return wait('SHARED_CHECKPOINT_STORAGE_UNAVAILABLE');}
}
// Every cloud proof in the prefix must still have its exact settled receipt.
// The cancellation predicate and proof CAS are in the same SQL statement.
function fence(c,proofs,journals=[]){
 let sql='NOT EXISTS(SELECT 1 FROM max2_lab_chain_cancellations WHERE mission_id=?)';
 const args=[c.missionId];
 for(let i=1;i<=2&&i<proofs.length;i++){
  const r=c.requests[i-1];
  sql+=" AND EXISTS(SELECT 1 FROM max2_lab_global_receipts WHERE id=? AND day=? AND estimate=? AND reserve=? AND cap=? AND mission_id=? AND predecessor IS ? AND status='SETTLED' AND evidence=? AND typeof(actual)='integer' AND actual>=0 AND actual<=9007199254740991)";
  args.push(r.id,r.day,r.estimate,r.reserve,r.cap,r.missionId,r.predecessor,proofs[i].evidenceDigest);
 }
 for(const j of journals){
  sql+=" AND EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='MAX2_LAB_MOCK_RESULT' AND metadata_json=?)";
  args.push('max2-lab:mock-result:'+j.id,j.raw);
 }
 return {sql,args};
}
export async function readMax2SharedCheckpointLab(db,s,opts={}){
 const c=await context(db,s,opts);if(c.kind!=='SYNTHETIC_CONTEXT')return c;
 const o=await observe(db,s,opts,c);
 return o.kind==='OBSERVED'?{kind:o.kind,state:o.state,projection:o.projection}:o.kind==='ABSENT'?wait('SHARED_CHECKPOINT_MISSING'):o;
}
export async function initializeMax2SharedCheckpointLab(db,s,opts={}){
 const c=await context(db,s,opts);if(c.kind!=='SYNTHETIC_CONTEXT')return c;
 const o=await observe(db,s,opts,c);
 if(o.kind==='OBSERVED')return {kind:o.kind,state:o.state,projection:o.projection};
 if(o.kind!=='ABSENT')return o;
 const state={schema:SCHEMA,day:c.day,missionId:c.missionId,revision:0,plan:c.plan,proofs:[]};
 const raw=JSON.stringify(state),g=fence(c,[]);
 if(raw.length>65536)return wait('SHARED_CHECKPOINT_TOO_LARGE');
 try{
  const x=await db.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) SELECT ?,?,?,? WHERE '+g.sql+' ON CONFLICT(bridge_id) DO NOTHING')
   .bind(c.key,s.now,STATUS,raw,...g.args).run();
  return ack(x)?{kind:'INITIALIZED',state}:wait('SHARED_CHECKPOINT_CAS_NOT_CONFIRMED');
 }catch{return wait('SHARED_CHECKPOINT_WRITE_UNCONFIRMED');}
}
export async function appendMax2SharedCheckpointLab(db,s,opts={},command={}){
 const c=await context(db,s,opts);if(c.kind!=='SYNTHETIC_CONTEXT')return c;
 const o=await observe(db,s,opts,c);
 if(o.kind!=='OBSERVED')return o.kind==='ABSENT'?wait('SHARED_CHECKPOINT_MISSING'):o;
 const {expectedRevision,proof}=command;
 if(expectedRevision!==o.state.revision)return wait('SHARED_CHECKPOINT_STALE');
 if(!proof||typeof proof!=='object'||Array.isArray(proof))return wait('PHASE_PROOF_INVALID');
 const p=cleanProof(proof),old=o.state.proofs.find(x=>x.phase===p.phase);
 if(old)return JSON.stringify(old)===JSON.stringify(p)?{kind:'REPLAY',revision:o.state.revision}:wait('SHARED_CHECKPOINT_PROOF_CONFLICT');
 const proofs=[...o.state.proofs,p],projection=await project(db,s,{...opts,proofs});
 if(!accepted(projection))return projection;
 const raw=JSON.stringify({...o.state,proofs,revision:proofs.length}),stamp=Math.max(s.now,o.row.last_seen+1),g=fence(c,proofs,projection.journals);
 if(raw.length>65536||!uint(stamp))return wait('SHARED_CHECKPOINT_TOO_LARGE_OR_CLOCK_INVALID');
 try{
  const x=await db.prepare('UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id=? AND status=? AND last_seen=? AND metadata_json=? AND '+g.sql)
   .bind(stamp,raw,c.key,STATUS,o.row.last_seen,o.row.metadata_json,...g.args).run();
  return ack(x)?{kind:'COMMITTED',revision:proofs.length,projection}:wait('SHARED_CHECKPOINT_CAS_NOT_CONFIRMED');
 }catch{return wait('SHARED_CHECKPOINT_WRITE_UNCONFIRMED');}
}

// Reads and verifies the entire durable prefix, then exposes exact bytes for
// the SQL compare-and-swap on the next quota reservation or start.
export async function readMax2SharedCheckpointFenceLab(db,s,opts={},stepIndex){
 if(![0,1].includes(stepIndex))return wait('LAB_CHECKPOINT_STEP_INVALID');
 const c=await context(db,s,opts);if(c.kind!=='SYNTHETIC_CONTEXT')return c;
 const o=await observe(db,s,opts,c);
 if(o.kind!=='OBSERVED')return o.kind==='ABSENT'?wait('SHARED_CHECKPOINT_MISSING'):o;
 const expected=stepIndex+1,phase=c.plan.steps[expected].phase;
 if(o.state.revision!==expected||o.projection.nextPhase!==phase)return wait('LAB_CHECKPOINT_PREDECESSOR_REQUIRED');
 return {kind:'SYNTHETIC_CHECKPOINT_FENCE',fence:{id:c.requests[stepIndex].id,missionId:c.missionId,day:c.day,lastSeen:o.row.last_seen,raw:o.row.metadata_json,journals:o.projection.journals}};
}
