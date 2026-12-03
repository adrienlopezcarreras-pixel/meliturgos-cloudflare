// Rehearse the canonical Workers AI adapter inside the existing dispatch lab.
// No production env accepted, no network binding, no historical meter bypass.
// The transport is explicitly a test double; the receipt is its only meter.
import {createWorkersAIAdapter} from '../augmentio/workers-ai-adapter.js';
import {tickMax2MockDispatchLab} from './max2-mock-dispatch-lab.js';
const wait=code=>({kind:'WAIT',code});
export async function tickMax2CanonicalAdapterLab(db,s,{mockTransport,...opts}={}){
 if(typeof mockTransport!=='function')return wait('LAB_MOCK_TRANSPORT_REQUIRED');
 // Reject unsupported adapter bounds before acquiring a reservation or START.
 // Clone before validation so the inspected plan cannot change in flight.
 let safeOpts;
 try{safeOpts=structuredClone(opts);}catch{return wait('LAB_ADAPTER_CONTEXT_INVALID');}
 if(!Array.isArray(safeOpts.cloudPlan)||safeOpts.cloudPlan.length!==2||!safeOpts.cloudPlan.every(step=>Number.isSafeInteger(step?.bound?.outputTokens)&&step.bound.outputTokens>=1&&step.bound.outputTokens<=8192))return wait('LAB_ADAPTER_OUTPUT_LIMIT_INVALID');
 return tickMax2MockDispatchLab(db,s,{...safeOpts,mockInvoke:async(model,payload)=>{
  const input=structuredClone(payload);
  if(!Number.isSafeInteger(input.max_tokens)||input.max_tokens<1||input.max_tokens>8192)throw Error('LAB_ADAPTER_OUTPUT_LIMIT_INVALID');
  let captured,received=false,attempted=false;
  const adapter=createWorkersAIAdapter({modelId:model,env:{AI:{run:async(actualModel,actualInput)=>{
   if(attempted||actualModel!==model||JSON.stringify(actualInput.messages)!==JSON.stringify(input.messages)
    ||actualInput.max_tokens!==input.max_tokens||Object.keys(actualInput).some(k=>!['messages','max_tokens'].includes(k)))throw Error('LAB_ADAPTER_REQUEST_MISMATCH');
   attempted=true;
   const result=await mockTransport(actualModel,structuredClone(actualInput));
   captured=structuredClone(result);received=true;
   return structuredClone(captured);
  }}}});
  try{
   const output=await adapter.invoke({input:input.messages,context:{inference_settings:{max_tokens:input.max_tokens}}});
   if(!received||output.provenance?.provider!=='workers-ai'||output.provenance?.model!==model)throw Error('LAB_ADAPTER_PROVENANCE_INVALID');
  }catch(error){
   // Even if extraction rejects an empty answer, usage must be accounted.
   // Other adapter errors remain ambiguous: never fabricate success.
   if(!received||error?.code!=='EMPTY_WORKERS_AI_RESPONSE')throw error;
  }
  return captured;
 }});
}
