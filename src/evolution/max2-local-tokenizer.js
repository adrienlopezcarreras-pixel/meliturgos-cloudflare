// Boundary for an independently qualified local tokenizer. No provider is
// bundled here: the runtime must supply a trusted, installed implementation
// proven equivalent to the pinned Ollama model and its rendered chat template.
import {planSha256} from '../portability/atomic-dispatch.mjs';
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
const wait=code=>({kind:'WAIT',code,admissionAuthorized:false});
const MAX_BYTES=32000;
const TIMEOUT_MS=4000;

export async function acquireMax2LocalTokenization({request,tokenize,verifyAuthority,
 verifyProvider,signal,now=Date.now}={}){
 if(typeof tokenize!=='function'||typeof verifyAuthority!=='function'||typeof verifyProvider!=='function')
  return wait('MAX2_LOCAL_TOKENIZER_UNAVAILABLE');
 try{
  signal?.throwIfAborted();
  const r=structuredClone(request);
  if(!r||!id(r.preflightId)||!id(r.deviceId)||typeof r.model!=='string'||
     !/^[A-Za-z0-9_.:/-]{1,120}$/.test(r.model)||/cloud/i.test(r.model)||
     ![r.modelDigest,r.templateDigest,r.optionsDigest,r.promptDigest].every(digest)||
     typeof r.renderedPrompt!=='string'||!r.renderedPrompt.length||
     !Number.isSafeInteger(r.promptBytes)||r.promptBytes<=0||r.promptBytes>MAX_BYTES||
     new TextEncoder().encode(r.renderedPrompt).length!==r.promptBytes||
     await planSha256(r.renderedPrompt)!==r.promptDigest)
   return wait('MAX2_LOCAL_TOKENIZER_REQUEST_INVALID');
  const identity=Object.freeze({preflightId:r.preflightId,deviceId:r.deviceId,model:r.model,
   modelDigest:r.modelDigest,templateDigest:r.templateDigest,optionsDigest:r.optionsDigest,
   promptDigest:r.promptDigest,promptBytes:r.promptBytes});
  const controller=new AbortController();
  let resolveAbort;
  const aborted=new Promise(resolve=>{resolveAbort=resolve;});
  const abort=()=>{controller.abort();resolveAbort(null);};
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  let timer;
  try{
   const timeout=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null);},TIMEOUT_MS);});
   const check=fn=>Promise.race([Promise.resolve().then(()=>controller.signal.aborted?false:fn(identity,{signal:controller.signal})),timeout,aborted]);
   if(await check(verifyAuthority)!==true||await check(verifyProvider)!==true||controller.signal.aborted)
    return wait(controller.signal.aborted?'MAX2_LOCAL_TOKENIZER_TIMEOUT_OR_ABORT':'MAX2_LOCAL_TOKENIZER_UNVERIFIED');
   const result=await Promise.race([Promise.resolve().then(()=>controller.signal.aborted?null:tokenize({...identity,
    renderedPrompt:r.renderedPrompt,signal:controller.signal})),timeout,aborted]);
   if(controller.signal.aborted||signal?.aborted||!result)
    return wait('MAX2_LOCAL_TOKENIZER_TIMEOUT_OR_ABORT');
   if(result.kind!=='EXACT_RENDERED_PROMPT'||result.truncated!==false||
      Object.entries(identity).some(([k,v])=>result[k]!==v)||
      !Number.isSafeInteger(result.promptTokens)||result.promptTokens<=0)
    return wait('MAX2_LOCAL_TOKENIZER_RESULT_UNVERIFIED');
   const observedAt=now();
   if(!Number.isSafeInteger(observedAt)||observedAt<=0||
      await check(verifyAuthority)!==true||await check(verifyProvider)!==true||controller.signal.aborted||signal?.aborted)
    return wait('MAX2_LOCAL_TOKENIZER_UNVERIFIED');
   return {...identity,kind:'EXACT_RENDERED_PROMPT',phase:'PREFLIGHT',
    promptTokens:result.promptTokens,observedAt,admissionAuthorized:false};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
 }catch{return wait('MAX2_LOCAL_TOKENIZER_UNAVAILABLE');}
}
