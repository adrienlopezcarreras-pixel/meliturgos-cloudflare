// Disposable SQL lab only. Uses the same SQL single-flight selection as
// the canonical D1 claim, without claiming or mutating any dev_jobs row.
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {tickMax2LeaseGatedLab} from './max2-lease-gated-lab.js';
const wait=code=>({kind:'WAIT',code});
const cols=['goal','optional_context','plan_json','files_json','patch_json','tests_json','result_json','candidate_branch','approval_status','error'];
const active=new Set(['PLANNING','CLAIMED','COUNCIL_COMPLETE','TEACHER_APPROVED','REPAIR_REQUIRED','READY_FOR_REVIEW']);
export async function observeMax2CanonicalMissionLab(db,{jobId,revision}={}){
 if(!db?.prepare||typeof jobId!=='string'||!/^[A-Za-z0-9_.:-]{1,180}$/.test(jobId)||!Number.isSafeInteger(revision)||revision<=0)return wait('LAB_MISSION_CONTEXT_INVALID');
 try{
  const row=await db.prepare('SELECT id,created_at,updated_at,status,requested_by,'+cols.join(',')+' FROM dev_jobs WHERE id=('+SINGLE_FLIGHT_AUTONOMY_JOB_SQL+')').first();
  if(!row||row.id!==jobId||row.requested_by!=='mel-autonomy'||!active.has(row.status)||row.updated_at!==revision||!Number.isSafeInteger(row.created_at)||row.created_at<0)return wait('LAB_CANONICAL_MISSION_CHANGED_OR_PASSIVE');
  if(cols.some(k=>row[k]!==null&&(typeof row[k]!=='string'||row[k].length>262144)))return wait('LAB_MISSION_ROW_INVALID');
  for(const k of ['optional_context','plan_json','files_json','patch_json','tests_json','result_json'])if(row[k]!==null)JSON.parse(row[k]);
  return {kind:'OBSERVED_CANONICAL_MISSION',job:{id:row.id,updated_at:row.updated_at,status:row.status,requested_by:row.requested_by},fence:row};
 }catch{return wait('LAB_MISSION_REGISTRY_UNAVAILABLE');}
}
export async function tickMax2MissionGatedLab(db,s,{plan,...opts}={}){
 const x=await observeMax2CanonicalMissionLab(db,{jobId:plan?.jobId,revision:plan?.jobRevision});
 if(x.kind!=='OBSERVED_CANONICAL_MISSION')return x;
 // Keep the inspected operation unchanged so stale status/revision is
 // rejected by the existing snapshot policy, not silently rewritten.
 return tickMax2LeaseGatedLab(db,{...s,canonicalJob:x.job},{...opts,plan,missionRow:x.fence});
}
