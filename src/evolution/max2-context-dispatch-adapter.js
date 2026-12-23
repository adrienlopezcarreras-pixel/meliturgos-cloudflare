// Trusted runtime adapter. Rendering and tokenizer equivalence must be
// independently qualified; this module never substitutes estimated tokens.
import {createMax2LocalOperation} from './max2-local-step.js';
import {prepareMax2ContextPreflight} from './max2-context-preflight.js';
const wait=code=>({kind:'WAIT',code,admissionAuthorized:false});
export function createMax2ContextDispatchAdapter({renderExactRequest,verifyRenderedRequest,
 readAllocation,tokenize,verifyAuthority,verifyProvider,verifyAllocation,
 overheadTokens,transportLimitBytes,now=Date.now}={}){
 return async function contextPreflight({operation,inputs,profile,signal}={}){
  if(typeof renderExactRequest!=='function'||typeof verifyRenderedRequest!=='function')
   return wait('MAX2_CONTEXT_RENDERER_REQUIRED');
  try{
   signal?.throwIfAborted();
   const payload=structuredClone(inputs);
   const op=await createMax2LocalOperation({...structuredClone(operation),inputs:payload});
   if(op.operationId!==operation.operationId||op.requestDigest!==operation.requestDigest||
      !op.modelDigest||op.policy!=='LOCAL_ONLY')return wait('MAX2_CONTEXT_OPERATION_MISMATCH');
   const startedAt=now();
   const controller=new AbortController();
   let resolveAbort;
   const aborted=new Promise(resolve=>{resolveAbort=resolve;});
   const abort=()=>{controller.abort();resolveAbort(null);};
   signal?.addEventListener('abort',abort,{once:true});
   if(signal?.aborted)abort();
   let timer,rendered;
   try{
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null);},4000);});
    const call=fn=>Promise.race([Promise.resolve().then(()=>controller.signal.aborted?null:fn()),aborted,timeout]);
    rendered=structuredClone(await call(()=>renderExactRequest({operation:op,inputs:structuredClone(payload),profile,signal:controller.signal})));
    if(controller.signal.aborted)return wait('MAX2_CONTEXT_RENDERER_TIMEOUT_OR_ABORT');
   signal?.throwIfAborted();
   if(!rendered||rendered.preflightId!==op.operationId||rendered.requestDigest!==op.requestDigest||
      rendered.deviceId!==op.deviceId||rendered.model!==op.model||rendered.modelDigest!==op.modelDigest||
      rendered.profile!==profile||await call(()=>verifyRenderedRequest({operation:op,inputs:structuredClone(payload),profile,rendered:structuredClone(rendered),signal:controller.signal}))!==true||controller.signal.aborted)
    return wait('MAX2_CONTEXT_RENDERER_UNVERIFIED');
   }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
   const budget=await prepareMax2ContextPreflight({request:rendered,readAllocation,tokenize,
    verifyAuthority,verifyProvider,verifyAllocation,outputTokens:payload.max_tokens,
    overheadTokens,transportLimitBytes,signal,now});
   const finishedAt=now();
   if(signal?.aborted||!Number.isSafeInteger(startedAt)||startedAt<=0||
      !Number.isSafeInteger(finishedAt)||finishedAt<startedAt||finishedAt-startedAt>15000)
    return wait('MAX2_CONTEXT_DISPATCH_PROOF_STALE');
   if(!['FITS','DECOMPOSE'].includes(budget.kind))return budget;
   return {...budget,operationId:op.operationId,requestDigest:op.requestDigest,deviceId:op.deviceId,
    modelDigest:op.modelDigest,profile,outputTokens:payload.max_tokens,observedAt:startedAt,
    admissionAuthorized:false};
  }catch{return wait('MAX2_CONTEXT_DISPATCH_PREFLIGHT_UNAVAILABLE');}
 };
}
