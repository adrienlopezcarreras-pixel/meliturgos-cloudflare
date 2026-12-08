// Dormant composition of the existing provider meter, canonical mission
// journal and runtime lease. No scheduler, endpoint, deployment or new quota.
// A separately verified owner cutover decision is mandatory. The caller must
// establish its authenticity; a normal MAX1 launch approval is not enough.
import { createMax2ProviderOperation,createMax2ProviderJournal } from './max2-provider-journal.js';
import { assertMax2MeteredRuntimeBindings } from './max2-runtime-binding-guard.js';
import { createMax2CanonicalFence } from './max2-canonical-fence.js';
import { isMax2LocalOnly, isMax2LocalMission } from './max2-local-only-policy.js';
import { readNeuronCutover } from '../augmentio/neuron-cutover.js';

const wait=code=>({kind:'WAIT',code,replayAllowed:false,activationAuthorized:false});
const safeCode=e=>typeof e?.code==='string'&&/^[A-Z0-9_]{1,120}$/.test(e.code)?e.code:'MAX2_PROVIDER_STEP_UNCONFIRMED';

export async function runMax2CandidateProviderStep({
 env,repository,leaseOwner,operation,inputs,executionPolicy,
 verifyOwnerCutover,verifyRuntimeFence,signal,now=Date.now,observeOnly=false
}={}){
 // An explicitly local-only task must never reach the cloud binding, even
 // when Ollama is unavailable. The local execution lane is separate.
 if(executionPolicy!=='METERED_CLOUD'||isMax2LocalOnly(env))return wait('MAX2_CLOUD_POLICY_DENIED');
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
  const fence=createMax2CanonicalFence({db,repository,leaseOwner,operation:op,verifyOwnerCutover,verifyRuntimeFence,signal,now});
  if(!await fence())return wait('MAX2_PROVIDER_STEP_FENCE_LOST');
  if(isMax2LocalMission(env,await repository.get(op.jobId)))return wait('MAX2_CLOUD_POLICY_DENIED');
  const journal=createMax2ProviderJournal({db,repository,operation:op});
  const observed=await journal.observe();
  if(observed.kind==='MAX2_PROVIDER_RESULT_OBSERVED')
   return await fence()?observed:wait('MAX2_PROVIDER_STEP_FENCE_LOST');
  // A read-only evidence consumer may neither settle a receipt nor dispatch.
  if(observeOnly===true)return observed.kind==='NOT_STARTED'?wait('MAX2_PROVIDER_RECEIPT_ABSENT'):observed;
  if(observed.code==='MAX2_PROVIDER_JOURNALED_UNSETTLED')
   return journal.reconcile({verifyFence:async()=>await fence()&&!isMax2LocalMission(env,await repository.get(op.jobId)),now});
  if(observed.kind!=='NOT_STARTED')return observed;
  // Require the real background tracked binding and exact cutover SHA.
  // Never create another wrapper or call generic run as a fallback.
  assertMax2MeteredRuntimeBindings(env);
  const cloud=env.AI;
  const cutover=await readNeuronCutover(db);
  if(cutover.kind!=='OBSERVED'||cutover.phase!=='TRACKED_LEGACY'||
     cutover.workerSha!==op.workerSha||cutover.pending!==0||
     typeof cloud.runMax2Tracked!=='function')return wait('MAX2_PROVIDER_TRACKED_BINDING_UNAVAILABLE');
  if(!await fence())return wait('MAX2_PROVIDER_STEP_FENCE_LOST');
  // Job revision must match immediately before the first metered admission.
  const current=await repository.get(op.jobId);
  if(isMax2LocalMission(env,current))return wait('MAX2_CLOUD_POLICY_DENIED');
  if(current?.updated_at!==op.jobRevision)return wait('MAX2_PROVIDER_JOB_REVISION_CHANGED');
  let journalConfirmed=false;
  await cloud.runMax2Tracked(op.model,payload,{
   receiptId:op.receiptId,reservedNeurons:op.reservedNeurons,
   verifyFence:async()=>{
    if(!await fence()||isMax2LocalMission(env,await repository.get(op.jobId)))return false;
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
