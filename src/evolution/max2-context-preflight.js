// Candidate preflight composition only. The canonical caller must supply
// authenticated local allocation and an independently qualified tokenizer.
// No dispatch, scheduler mutation, model loading or fallback occurs here.
import {acquireMax2LocalTokenization} from './max2-local-tokenizer.js';
import {evaluateMax2PreflightContextBudget} from './max2-context-budget.js';
const wait=code=>({kind:'WAIT',code,admissionAuthorized:false});

export async function prepareMax2ContextPreflight({request,readAllocation,tokenize,
 verifyAuthority,verifyProvider,verifyAllocation,outputTokens,overheadTokens,
 transportLimitBytes,signal,now=Date.now}={}){
 if(typeof readAllocation!=='function'||typeof verifyAllocation!=='function'||
    typeof verifyAuthority!=='function'||typeof verifyProvider!=='function')
  return wait('MAX2_CONTEXT_PREFLIGHT_PROVIDER_REQUIRED');
 try{
  signal?.throwIfAborted();
  const r=structuredClone(request);
  if(!r||!Number.isSafeInteger(r.requestedContextTokens)||r.requestedContextTokens<=0||
     !Number.isSafeInteger(outputTokens)||outputTokens<=0||
     !Number.isSafeInteger(overheadTokens)||overheadTokens<0||
     !Number.isSafeInteger(transportLimitBytes)||transportLimitBytes<=0)
   return wait('MAX2_CONTEXT_PREFLIGHT_INPUT_INVALID');
  const expected=Object.freeze({preflightId:r.preflightId,deviceId:r.deviceId,model:r.model,
   modelDigest:r.modelDigest,promptDigest:r.promptDigest,templateDigest:r.templateDigest,
   optionsDigest:r.optionsDigest,requestedContextTokens:r.requestedContextTokens});
  const tokenization=await acquireMax2LocalTokenization({request:r,tokenize,verifyAuthority,
   verifyProvider,signal,now});
  if(tokenization.kind!=='EXACT_RENDERED_PROMPT')return tokenization;
  signal?.throwIfAborted();
  // Allocation is read after tokenization to minimize residency staleness.
  const controller=new AbortController();
  let resolveAbort;
  const aborted=new Promise(resolve=>{resolveAbort=resolve;});
  const abort=()=>{controller.abort();resolveAbort(null);};
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  let timer,allocation;
  try{
   const timeout=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null);},4000);});
   const check=fn=>Promise.race([Promise.resolve().then(()=>controller.signal.aborted?false:fn()),aborted,timeout]);
   if(await check(()=>verifyAuthority(expected,{signal:controller.signal}))!==true||controller.signal.aborted)
    return wait('MAX2_CONTEXT_PREFLIGHT_AUTHORITY_REVOKED');
   const observed=await Promise.race([Promise.resolve().then(()=>controller.signal.aborted?null:
    readAllocation(expected,{signal:controller.signal})),aborted,timeout]);
   if(controller.signal.aborted||!observed)return wait('MAX2_CONTEXT_PREFLIGHT_ALLOCATION_TIMEOUT_OR_ABORT');
   allocation=structuredClone(observed);
  signal?.throwIfAborted();
  if(await check(()=>verifyAllocation(allocation,expected,{signal:controller.signal}))!==true||controller.signal.aborted)
   return wait('MAX2_CONTEXT_PREFLIGHT_ALLOCATION_UNVERIFIED');
  if(await check(()=>verifyAuthority(expected,{signal:controller.signal}))!==true||await check(()=>verifyProvider(expected,{signal:controller.signal}))!==true||controller.signal.aborted||signal?.aborted)
   return wait('MAX2_CONTEXT_PREFLIGHT_AUTHORITY_REVOKED');
  const budget=evaluateMax2PreflightContextBudget({expected,allocation,tokenization,
   now:now(),outputTokens,overheadTokens,promptBytes:r.promptBytes,transportLimitBytes});
  return {...budget,admissionAuthorized:false};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
 }catch{return wait('MAX2_CONTEXT_PREFLIGHT_UNAVAILABLE');}
}
