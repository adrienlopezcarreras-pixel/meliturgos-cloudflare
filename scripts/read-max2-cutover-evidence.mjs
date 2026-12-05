// Operator diagnostic only: no DDL, mutation, provider invocation or launch grant.
import {pathToFileURL} from 'node:url';
import {observeProductionProvenance} from './read-production-provenance.mjs';
import {readAutonomyD1Evidence} from './read-autonomy-d1-evidence.mjs';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from '../src/evolution/provider-exhaustion-rotation.js';
const schema='mel.max2.cutover-readonly.v1';
const wait=code=>({ok:false,schema,code,activation_authorized:false});
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const uint=x=>Number.isSafeInteger(x)&&x>=0;
const ownerSnapshot=x=>({paused:x.paused,max_autonomy:x.max_autonomy,pause_class:x.pause_class,control_version:x.control_version,owner_control_version:x.owner_control_version,launch_approved_sha:x.launch_approved_sha});
const CATALOG_SQL="SELECT name FROM sqlite_master WHERE type='table' AND name IN ('mel_neuron_meter_cutover','mel_neuron_legacy_inflight') ORDER BY name";
const STATE_SQL="SELECT phase,revision,worker_sha,(SELECT COUNT(*) FROM mel_neuron_legacy_inflight WHERE state='OPEN') AS open_count,(SELECT COUNT(*) FROM mel_neuron_legacy_inflight WHERE state='UNRESOLVED') AS unresolved_count FROM mel_neuron_meter_cutover WHERE id=1";
// Reuse the exact single-flight selector used by the autonomy runtime. Only a
// small allowlisted projection leaves D1; goal, plan, files, patch and results stay private.
export const ACTIVE_MISSION_SQL=`SELECT id,created_at,updated_at,status,requested_by,candidate_branch
 FROM dev_jobs WHERE id=(${SINGLE_FLIGHT_AUTONOMY_JOB_SQL}) LIMIT 1`;
const MISSION_STATUSES=new Set(['QUEUED','PLANNING','CLAIMED','COUNCIL_COMPLETE','TEACHER_APPROVED','REPAIR_REQUIRED','READY_FOR_REVIEW','WAITING_TEACHER']);
function sanitizeActiveMission(rows){
 if(!Array.isArray(rows)||rows.length>1)throw Error('MAX2_MISSION_AMBIGUOUS');
 if(rows.length===0)return null;
 const row=rows[0];
 const id=typeof row.id==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(row.id)?row.id:null;
 if(!id||row.requested_by!=='mel-autonomy'||!MISSION_STATUSES.has(row.status)||!uint(row.created_at)||!uint(row.updated_at))throw Error('MAX2_MISSION_INVALID');
 return {id,status:row.status,created_at:row.created_at,updated_at:row.updated_at,
  candidate_branch_is_canonical:row.candidate_branch==='candidate/mel-clean-autonomy'};
}
export async function readMax2CutoverEvidence({accountId,apiToken,databaseId,fetchImpl=fetch}={}){
 if(!/^[a-f0-9]{32}$/i.test(accountId||'')||!apiToken||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId||''))return wait('CUTOVER_READ_ACCESS_UNAVAILABLE');
 const access={accountId,apiToken,fetchImpl};
 async function select(sql){
  const res=await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`,{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+apiToken,'content-type':'application/json'},body:JSON.stringify({sql,params:[]})
  });
  if(!res.ok)throw Error('CUTOVER_QUERY_UNAVAILABLE');
  const body=await res.json(),r=body?.result?.[0];
  if(body?.success!==true||r?.success!==true||r.meta?.rows_written!==0||!Array.isArray(r.results))throw Error('CUTOVER_READ_ONLY_UNPROVEN');
  return r.results;
 }
 async function snapshot(){
  const tables=await select(CATALOG_SQL);
  const names=tables.map(x=>x.name);
  if(names.length===0)return {phase:'SCHEMA_ABSENT'};
  if(names.length!==2||!names.includes('mel_neuron_meter_cutover')||!names.includes('mel_neuron_legacy_inflight'))throw Error('CUTOVER_SCHEMA_INCOMPLETE');
  const rows=await select(STATE_SQL);
  if(rows.length===0){
   const counts=await select("SELECT COUNT(*) AS receipt_count FROM mel_neuron_legacy_inflight");
   if(counts.length!==1||!uint(counts[0]?.receipt_count))throw Error('CUTOVER_STATE_INVALID');
   if(counts[0].receipt_count!==0)throw Error('CUTOVER_ORPHAN_RECEIPTS');
   return {phase:'NOT_INITIALIZED'};
  }
  const r=rows[0];
  if(rows.length!==1||!['TRACKED_LEGACY','DRAINING','SHARED_READY'].includes(r.phase)||!uint(r.revision)||r.revision<1||!sha(r.worker_sha)||!uint(r.open_count)||!uint(r.unresolved_count))throw Error('CUTOVER_STATE_INVALID');
  return {phase:r.phase,revision:r.revision,worker_sha:r.worker_sha,open_count:r.open_count,unresolved_count:r.unresolved_count};
 }
 async function missionSnapshot(){return sanitizeActiveMission(await select(ACTIVE_MISSION_SQL));}
 try{
  const before=await observeProductionProvenance(access);
  const first=await snapshot();
  const firstMission=await missionSnapshot();
  const control=await readAutonomyD1Evidence({...access,databaseId});
  if(!control.ok)return wait('CUTOVER_OWNER_CONTROL_UNPROVEN');
  const second=await snapshot();
  const secondMission=await missionSnapshot();
  const controlAfter=await readAutonomyD1Evidence({...access,databaseId});
  if(!controlAfter.ok)return wait('CUTOVER_OWNER_CONTROL_UNPROVEN');
  if(JSON.stringify(ownerSnapshot(control))!==JSON.stringify(ownerSnapshot(controlAfter)))return wait('CUTOVER_OWNER_CONTROL_CHANGED');
  const after=await observeProductionProvenance(access);
  if(before.deployed_sha!==after.deployed_sha||before.cloudflare_version_id!==after.cloudflare_version_id||JSON.stringify(first)!==JSON.stringify(second))return wait('CUTOVER_OBSERVATION_CHANGED');
  if(JSON.stringify(firstMission)!==JSON.stringify(secondMission))return wait('CUTOVER_MISSION_CHANGED');
  const blockers=['INDEPENDENT_OLD_WORKER_DRAIN_PROOF_REQUIRED','SHARED_RUNTIME_NOT_ACTIVATED'];
  if(first.phase!=='SHARED_READY')blockers.push('TRACKED_DRAIN_NOT_COMPLETE');
  if(first.worker_sha&&first.worker_sha!==after.deployed_sha)blockers.push('CUTOVER_WORKER_SHA_MISMATCH');
  if(first.open_count||first.unresolved_count)blockers.push('UNRESOLVED_TRACKED_CALLS');
  if(control.paused||!control.max_autonomy)blockers.push('OWNER_CONTROL_NOT_RUNNING');
  if(!uint(control.owner_control_version)||control.owner_control_version===0||control.launch_approved_sha!==after.deployed_sha)blockers.push('OWNER_EXACT_SHA_APPROVAL_UNPROVEN');
  return {ok:true,schema,proof_source:'live-cloudflare-and-d1-readonly',deployed_sha:after.deployed_sha,cloudflare_version_id:after.cloudflare_version_id,cutover:second,owner_control:ownerSnapshot(controlAfter),active_mission:secondMission,rows_written:0,activation_authorized:false,blockers,observed_at:after.observed_at};
 }catch(e){return wait(['CUTOVER_SCHEMA_INCOMPLETE','CUTOVER_STATE_INVALID','CUTOVER_ORPHAN_RECEIPTS','CUTOVER_QUERY_UNAVAILABLE','CUTOVER_READ_ONLY_UNPROVEN','MAX2_MISSION_INVALID','MAX2_MISSION_AMBIGUOUS'].includes(e?.message)?e.message:'CUTOVER_OBSERVATION_UNAVAILABLE');}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let proof;
 try{
  const {unstable_readConfig}=await import('wrangler');
  const config=unstable_readConfig({config:'wrangler.jsonc'});
  proof=await readMax2CutoverEvidence({accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.MAX2_CLOUDFLARE_READONLY_TOKEN,databaseId:config.d1_databases?.find(x=>x.binding==='DB')?.database_id});
 }catch{proof=wait('CUTOVER_CONFIGURATION_UNAVAILABLE');}
 console.log(JSON.stringify(proof,null,2));
 if(!proof.ok)process.exitCode=1;
}
