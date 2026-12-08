// Dormant composition of the existing provider meter, canonical mission
// journal and runtime lease. No scheduler, endpoint, deployment or new quota.
// A separately verified owner cutover decision is mandatory. The caller must
// establish its authenticity; a normal MAX1 launch approval is not enough.
import { createMax2ProviderOperation,createMax2ProviderJournal } from './max2-provider-journal.js';
import { verifyMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';
import { assertMax2MeteredRuntimeBindings } from './max2-runtime-binding-guard.js';
import { SINGLE_FLIGHT_AUTONOMY_JOB_SQL } from './provider-exhaustion-rotation.js';
import { readAutonomyControl } from './autonomy-control.js';
import { readNeuronCutover } from '../augmentio/neuron-cutover.js';

const wait=code=>({kind:'WAIT',code,replayAllowed:false,activationAuthorized:false});
const safeCode=e=>typeof e?.code==='string'&&/^[A-Z0-9_]{1,120}$/.test(e.code)?e.code:'MAX2_PROVIDER_STEP_UNCONFIRMED';

export async function runMax2CandidateProviderStep({
 env,repository,leaseOwner,operation,inputs,executionPolicy,
 verifyOwnerCutover,verifyRuntimeFence,signal,now=Date.now
}={}){
 // An explicitly local-only task must never reach the cloud binding, even
 // when Ollama is unavailable. The local execution lane is separate.
 if(executionPolicy!=='METERED_CLOUD')return wait('MAX2_CLOUD_POLICY_DENIED');
 if(typeof verifyOwnerCutover!=='function'||typeof verifyRuntimeFence!=='function'||
    typeof now!=='function'||!env?.DB?.prepare||!repository?.get||
    typeof leaseOwner!=='string'||!leaseOwner.trim())return wait('MAX2_PROVIDER_AUTHORITY_REQUIRED');
 let op;
 try{
  const payload=structuredClone(inputs);
  op=await createMax2ProviderOperation({...operation,inputs:payload});
  // No inference on a merely caller-supplied receipt ID.
  if(operation.receiptId!==op.receiptId)return wait('MAX2_PROVIDER_OPERATION_MISMATCH');
  const db=env.DB;
  const fence=async()=>{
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
    if(job?.requested_by!=='mel-autonomy'||job.status!=='TEACHER_APPROVED'||
       bridge?.status!=='ANSWERED'||bridge.review?.development_allowed!==true||
       bridge.review?.verdict!=='APPROVE_PLAN'||
       bridge.review?.request_id!==op.teacherRequestId||bridge.request?.request_id!==op.teacherRequestId||
       bridge.request?.candidate?.branch!=='candidate/mel-clean-autonomy'||
       bridge.request?.candidate?.sha!==op.candidateSha)return false;
    if(await verifyOwnerCutover(op)!==true||await verifyRuntimeFence(op)!==true)return false;
    return !signal?.aborted;
   }catch{return false;}
  };
  if(!await fence())return wait('MAX2_PROVIDER_STEP_FENCE_LOST');
  const journal=createMax2ProviderJournal({db,repository,operation:op});
  const observed=await journal.observe();
  if(observed.kind==='MAX2_PROVIDER_RESULT_OBSERVED')
   return await fence()?observed:wait('MAX2_PROVIDER_STEP_FENCE_LOST');
  if(observed.code==='MAX2_PROVIDER_JOURNALED_UNSETTLED')
   return journal.reconcile({verifyFence:fence,now});
  if(observed.kind!=='NOT_STARTED')return observed;
  // Require the real background tracked binding and exact cutover SHA.
  // Never create another wrapper or call generic run as a fallback.
  assertMax2MeteredRuntimeBindings(env);
  const cloud=env.AI.__melLocalPc?env.MEL_CLOUD_AI:env.AI;
  const cutover=await readNeuronCutover(db);
  if(cutover.kind!=='OBSERVED'||cutover.phase!=='TRACKED_LEGACY'||
     cutover.workerSha!==op.workerSha||cutover.pending!==0||
     typeof cloud.runMax2Tracked!=='function')return wait('MAX2_PROVIDER_TRACKED_BINDING_UNAVAILABLE');
  if(!await fence())return wait('MAX2_PROVIDER_STEP_FENCE_LOST');
  // Job revision must match immediately before the first metered admission.
  const current=await repository.get(op.jobId);
  if(current?.updated_at!==op.jobRevision)return wait('MAX2_PROVIDER_JOB_REVISION_CHANGED');
  let journalConfirmed=false;
  await cloud.runMax2Tracked(op.model,payload,{
   receiptId:op.receiptId,reservedNeurons:op.reservedNeurons,
   verifyFence:async()=>{
    if(!await fence())return false;
    return journalConfirmed||(await repository.get(op.jobId))?.updated_at===op.jobRevision;
   },
   journalResult:async value=>{
    journalConfirmed=await journal.journalResult(value)===true;
    return journalConfirmed;
   },signal
  });
  if(!await fence())return wait('MAX2_PROVIDER_STEP_FENCE_LOST');
  return journal.observe();
 }catch(e){return wait(safeCode(e));}
}
