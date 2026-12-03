// Disposable SQL lab only. Canonical read-only owner control and exact row
// fence. This cannot acquire a lease or authorize a real operation.
import {readAutonomyControl} from './autonomy-control.js';
import {readMax2SharedCheckpointFenceLab} from './max2-shared-checkpoint-lab.js';
import {tickMax2SharedQuotaLab} from './max2-shared-quota-tick-lab.js';
const wait=code=>({kind:'WAIT',code});
const positive=x=>Number.isSafeInteger(x)&&x>0;
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
export async function observeMax2OwnerControlLab(db,{runningSha,expectedOwnerVersion,jobId}={}){
 if(!db?.prepare||!sha(runningSha)||!positive(expectedOwnerVersion)||typeof jobId!=='string')return wait('LAB_OWNER_CONTEXT_INVALID');
 try{
  const row=await db.prepare("SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?").bind('mel-autonomy-control').first();
  if(!row||!['RUNNING','MAX_AUTONOMY'].includes(row.status)||!positive(row.last_seen)||typeof row.metadata_json!=='string'||row.metadata_json.length>65536)return wait('LAB_OWNER_STOP_OR_UNKNOWN');
  const meta=JSON.parse(row.metadata_json);
  if(!meta||typeof meta!=='object'||Array.isArray(meta))return wait('LAB_OWNER_STOP_OR_UNKNOWN');
  // Parse exactly the bytes already observed, using the existing canonical
  // reader. The adapter exposes no write or migration methods.
  const snapshotDb={prepare(sql){
   if(sql!=='SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')throw Error('READ_ONLY');
   return {bind(id){if(id!=='mel-autonomy-control')throw Error('READ_ONLY');return {first:async()=>row};}};
  }};
  const control=await readAutonomyControl(snapshotDb);
  if(control.paused!==false||control.max_autonomy!==true||control.owner_stopped===true||control.repair_invalid!==false)return wait('LAB_OWNER_STOP_OR_UNKNOWN');
  if(control.owner_control_version!==expectedOwnerVersion||control.launch_approved_sha!==runningSha)return wait('LAB_OWNER_AUTHORITY_CHANGED');
  if(control.repair&&control.repair.job_id!==jobId)return wait('LAB_OWNER_REPAIR_SCOPE_MISMATCH');
  return {kind:'OBSERVED_OWNER_CONTROL',control,fence:{lastSeen:row.last_seen,status:row.status,raw:row.metadata_json}};
 }catch{return wait('LAB_OWNER_CONTROL_UNAVAILABLE');}
}
export async function tickMax2OwnerGatedLab(db,s,{plan,cloudPlan,configuredCap,stepIndex,expectedOwnerVersion,runtimeLease,missionRow,providerProof,messagesByStep}={}){
 const x=await observeMax2OwnerControlLab(db,{runningSha:s?.runningSha,expectedOwnerVersion,jobId:s?.canonicalJob?.id});
 if(x.kind!=='OBSERVED_OWNER_CONTROL')return x;
 const observed={...s,control:x.control};
 const p=await readMax2SharedCheckpointFenceLab(db,observed,{plan,cloudPlan,configuredCap,messagesByStep,now:observed.now},stepIndex);
 if(p.kind!=='SYNTHETIC_CHECKPOINT_FENCE')return p;
 return tickMax2SharedQuotaLab(db,observed,{plan:cloudPlan,configuredCap,stepIndex,checkpointFence:{...p.fence,ownerControl:x.fence,runtimeLease,missionRow,providerProof}});
}
