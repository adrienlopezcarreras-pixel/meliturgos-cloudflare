// Shared candidate authority fence. This reads the existing owner control,
// runtime lease, canonical holder and exact Teacher approval. It cannot grant
// cutover or acquire a second lease. Runtime callback must prove the live SHA.
import {councilIndex,failureContext} from './max2-validation-council.js';
import { validMax2LeaseRows,verifyMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';
import { SINGLE_FLIGHT_AUTONOMY_JOB_SQL } from './provider-exhaustion-rotation.js';
import { autonomyControlFromRow } from './autonomy-control.js';

async function currentState(db,repository,leaseOwner,jobId,now){
 if(repository.db===db&&typeof repository.readMax2FenceRows==='function'){
  const rows=await repository.readMax2FenceRows(jobId,{canonical:true});
  if(!rows||!validMax2LeaseRows({...rows,owner:leaseOwner,now:now()}))return null;
  return rows;
 }
 if(!await verifyMax2AutonomyLeaseFence({db,owner:leaseOwner,now:now()}))return null;
 if((await db.prepare(SINGLE_FLIGHT_AUTONOMY_JOB_SQL).first())?.id!==jobId)return null;
 const control=await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
  .bind('mel-autonomy-control').first();
 return {control,job:await repository.get(jobId)};
}
export function createMax2CanonicalFence({db,repository,leaseOwner,operation:op,verifyOwnerCutover,verifyRuntimeFence,signal,now=Date.now}={}){
 return async()=>{
   try{
    if(signal?.aborted)return false;
    const rows=await currentState(db,repository,leaseOwner,op.jobId,now);
    if(!rows||signal?.aborted)return false;
    const {control:raw,job}=rows;
    if(!['RUNNING','MAX_AUTONOMY'].includes(raw?.status))return false;
    const metadata=JSON.parse(raw.metadata_json);
    if(metadata?.paused!==false||metadata.max_autonomy!==true||
       (metadata.owner_stopped!==undefined&&metadata.owner_stopped!==false)||
       metadata.owner_control_version!==op.ownerControlVersion||
       metadata.launch_approved_sha!==op.workerSha)return false;
    const c=autonomyControlFromRow(raw);
    if(c.paused!==false||c.owner_stopped===true||c.max_autonomy!==true||
       c.repair_invalid!==false||c.repair!==null||
       c.owner_control_version!==op.ownerControlVersion||c.launch_approved_sha!==op.workerSha)return false;
    const bridge=job?.result_json?.teacher_bridge;
    const council=councilIndex(op.nodeId)>=0;
    if(job?.requested_by!=='mel-autonomy'||(council?!failureContext(job,metadata):job.status!=='TEACHER_APPROVED')||
       bridge?.status!=='ANSWERED'||bridge.review?.development_allowed!==true||
       bridge.review?.verdict!=='APPROVE_PLAN'||
       bridge.review?.request_id!==op.teacherRequestId||bridge.request?.request_id!==op.teacherRequestId||
       bridge.request?.candidate?.branch!=='candidate/mel-clean-autonomy'||
       bridge.request?.candidate?.sha!==op.candidateSha)return false;
    if(await verifyOwnerCutover(op)!==true)return false;
    // The runtime supplies one joint verifier. DAG and node validators are
    // distinct callbacks and must still execute their own fresh checks.
    if(verifyRuntimeFence!==verifyOwnerCutover&&await verifyRuntimeFence(op)!==true)return false;
    return !signal?.aborted;
   }catch{return false;}
  };
}
