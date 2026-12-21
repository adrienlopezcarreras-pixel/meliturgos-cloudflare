// Shared candidate authority fence. This reads the existing owner control,
// runtime lease, canonical holder and exact Teacher approval. It cannot grant
// cutover or acquire a second lease. Runtime callback must prove the live SHA.
import {councilIndex,failureContext} from './max2-validation-council.js';
import { verifyMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';
import { SINGLE_FLIGHT_AUTONOMY_JOB_SQL } from './provider-exhaustion-rotation.js';
import { readAutonomyControl } from './autonomy-control.js';
export function createMax2CanonicalFence({db,repository,leaseOwner,operation:op,verifyOwnerCutover,verifyRuntimeFence,signal,now=Date.now}={}){
 return async()=>{
   try{
    if(signal?.aborted)return false;
    if(await verifyMax2AutonomyLeaseFence({db,owner:leaseOwner,now:now()})!==true)return false;
    const raw=await db.prepare('SELECT status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first();
    if(!['RUNNING','MAX_AUTONOMY'].includes(raw?.status))return false;
    const metadata=JSON.parse(raw.metadata_json);
    if(metadata?.paused!==false||metadata.max_autonomy!==true||
       (metadata.owner_stopped!==undefined&&metadata.owner_stopped!==false)||
       metadata.owner_control_version!==op.ownerControlVersion||
       metadata.launch_approved_sha!==op.workerSha)return false;
    const c=await readAutonomyControl(db);
    if(c.paused!==false||c.owner_stopped===true||c.max_autonomy!==true||
       c.repair_invalid!==false||c.repair!==null||
       c.owner_control_version!==op.ownerControlVersion||c.launch_approved_sha!==op.workerSha)return false;
    // The existing selector, not a local UI list or a second queue.
    const holder=await db.prepare(SINGLE_FLIGHT_AUTONOMY_JOB_SQL).first();
    if(holder?.id!==op.jobId)return false;
    const job=await repository.get(op.jobId);
    const bridge=job?.result_json?.teacher_bridge;
    const council=councilIndex(op.nodeId)>=0;
    if(job?.requested_by!=='mel-autonomy'||(council?!failureContext(job,metadata):job.status!=='TEACHER_APPROVED')||
       bridge?.status!=='ANSWERED'||bridge.review?.development_allowed!==true||
       bridge.review?.verdict!=='APPROVE_PLAN'||
       bridge.review?.request_id!==op.teacherRequestId||bridge.request?.request_id!==op.teacherRequestId||
       bridge.request?.candidate?.branch!=='candidate/mel-clean-autonomy'||
       bridge.request?.candidate?.sha!==op.candidateSha)return false;
    if(await verifyOwnerCutover(op)!==true||await verifyRuntimeFence(op)!==true)return false;
    return !signal?.aborted;
   }catch{return false;}
  };
}
