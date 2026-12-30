import { receiptBytes, receiptSha256, sameReceiptKeys, verifyIndependentSignature, checkReceiptLifetime, independentKeyIdentity } from '../security/independent-signed-receipt.js';

const DOMAIN='mel.teacher.independent-exchange/v1';
const SHA=/^[a-f0-9]{40}$/;
const HEX=/^[a-f0-9]{64}$/;
const ID=/^[a-zA-Z0-9_-]{1,80}$/;
const MAX_REQUEST=96*1024,MAX_RESPONSE=16*1024,MAX_TIME=30_000;
const fail=code=>{throw Object.assign(new Error(code),{code,status:409});};
const FIELDS=['schema','key_sha256','request_id','target_sha','request_sha256','verdict','feedback','evidence_sha256','issued_at','expires_at','signature'];
export function independentTeacherSigningTuple(r) {
  return [DOMAIN,r.key_sha256,r.request_id,r.target_sha,r.request_sha256,r.verdict,r.feedback,r.evidence_sha256,r.issued_at,r.expires_at];
}
async function boundedResponse(response,signal,status=200) {
  if(response.status!==status||response.redirected||!response.body?.getReader)fail('TEACHER_EXCHANGE_RESPONSE_INVALID');
  const reader=response.body.getReader(), bytes=new Uint8Array(MAX_RESPONSE);let total=0;
  // Abort must settle a pending read even if the underlying transport ignores
  // its signal. Do not await cancellation: its own cleanup may be stalled.
  const cancel=()=>{void reader.cancel(signal.reason).catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try{
    while(true){
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      signal.throwIfAborted();
      if(done)break;
      if(!(value instanceof Uint8Array)||!value.byteLength)fail('TEACHER_EXCHANGE_RESPONSE_INVALID');
      if(value.byteLength>MAX_RESPONSE-total)fail('TEACHER_EXCHANGE_RESPONSE_TOO_LARGE');
      bytes.set(value,total);total+=value.byteLength;
    }
  }finally{signal.removeEventListener('abort',cancel);void reader.cancel().catch(()=>{});reader.releaseLock();}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,total)));}
  catch{fail('TEACHER_EXCHANGE_RESPONSE_INVALID');}
}

// Private service binding only; no arbitrary URL, provider fallback or write.
// Trust anchor and explicit qualification switch are operator configurations,
// not fields of a request or proof. A successful exchange only reports review.
export async function requestIndependentTeacherReview({env={},request,signal,now=()=>Date.now(),timeoutMs=MAX_TIME,phase='sync'}={}) {
  if(!['sync','dispatch','complete'].includes(phase))fail('TEACHER_EXCHANGE_PHASE_INVALID');
  if(phase!=='sync'&&env.MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED!=='true')fail('TEACHER_EXCHANGE_ASYNC_NOT_CONFIGURED');
  const asyncFlag=env.MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED;
  const service=env.MEL_INDEPENDENT_TEACHER_SERVICE;
  if(env.MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED!=='true'||typeof service?.fetch!=='function'||
    !HEX.test(env.MEL_INDEPENDENT_TEACHER_KEY_SHA256||''))fail('TEACHER_EXCHANGE_NOT_CONFIGURED');
  const keyConfig=env.MEL_INDEPENDENT_TEACHER_PUBLIC_JWK;
  const keySha256=env.MEL_INDEPENDENT_TEACHER_KEY_SHA256;
  let jwk;
  try{jwk=JSON.parse(keyConfig);}catch{fail('TEACHER_EXCHANGE_NOT_CONFIGURED');}
  const requireCurrentTrust=()=>{
    if(env.MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED!=='true'||
      env.MEL_INDEPENDENT_TEACHER_SERVICE!==service||env.MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED!==asyncFlag||
      env.MEL_INDEPENDENT_TEACHER_PUBLIC_JWK!==keyConfig||
      env.MEL_INDEPENDENT_TEACHER_KEY_SHA256!==keySha256)
      fail('TEACHER_EXCHANGE_TRUST_CHANGED');
  };
  if(await independentKeyIdentity(jwk)!==keySha256)fail('INDEPENDENT_RECEIPT_KEY_MISMATCH');
  await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:jwk.x,y:jwk.y},{name:'ECDSA',namedCurve:'P-256'},false,['verify']).catch(()=>fail('INDEPENDENT_RECEIPT_KEY_INVALID'));
  const body=JSON.stringify(request);
  if(typeof body!=='string')fail('TEACHER_EXCHANGE_REQUEST_INVALID');
  request=JSON.parse(body);
  if(request?.type!=='MEL_TEACHER_REVIEW_REQUEST'||request.version!==2||!ID.test(request.request_id||'')||
    !SHA.test(request.target_sha||'')||request.inspection?.status!=='COMPLETE'||
    request.inspection?.candidate_sha!==request.target_sha||request.inspection?.candidate_remote_verified!==true||
    request.inspection?.candidate_head_after!==request.target_sha||!Array.isArray(request.inspection?.evidence)||!request.inspection.evidence.length)
    fail('TEACHER_EXCHANGE_REQUEST_INVALID');
  const bytes=new TextEncoder().encode(body);
  if(bytes.byteLength>MAX_REQUEST)fail('TEACHER_EXCHANGE_REQUEST_TOO_LARGE');
  const digest=await receiptSha256(bytes);
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||timeoutMs>MAX_TIME)fail('TEACHER_EXCHANGE_DEADLINE_INVALID');
  const started=now();
  const controller=new AbortController();
  const abort=()=>controller.abort(signal?.reason);
  signal?.throwIfAborted();signal?.addEventListener('abort',abort,{once:true});
  let timer;
  try{
    const veto=new Promise((_,reject)=>{
      controller.signal.addEventListener('abort',()=>reject(controller.signal.reason),{once:true});
      timer=setTimeout(()=>controller.abort(Object.assign(new Error('TEACHER_EXCHANGE_DEADLINE'),{code:'TEACHER_EXCHANGE_DEADLINE'})),timeoutMs);
    });
    const read=async()=>{
      controller.signal.throwIfAborted();
      requireCurrentTrust();
      const response=await service.fetch('https://teacher.internal/v1/review'+(phase==='sync'?'':'/'+phase),{
        method:'POST',headers:{'content-type':'application/json','x-mel-request-sha256':digest},body,
        signal:controller.signal,redirect:'manual'
      });
      const pending=response.status===202;
      if(pending&&phase==='sync'||!pending&&phase==='dispatch')fail('TEACHER_EXCHANGE_RESPONSE_INVALID');
      const r=await boundedResponse(response,controller.signal,pending?202:200);
      if(pending){
        if(!sameReceiptKeys(r,['status','request_id','target_sha','request_sha256'])||
          r.status!=='PENDING'||r.request_id!==request.request_id||r.target_sha!==request.target_sha||r.request_sha256!==digest)
          fail('TEACHER_EXCHANGE_PROOF_MISMATCH');
        controller.signal.throwIfAborted();requireCurrentTrust();
        if(now()-started>=timeoutMs)fail('TEACHER_EXCHANGE_DEADLINE');
        return {status:'PENDING',request_id:r.request_id,target_sha:r.target_sha,request_sha256:digest,
          development_allowed:false,activation_allowed:false,release_allowed:false};
      }
      if(!sameReceiptKeys(r,FIELDS)||r.schema!==DOMAIN||r.key_sha256!==keySha256||
        r.request_id!==request.request_id||r.target_sha!==request.target_sha||r.request_sha256!==digest||
        !['APPROVE_PLAN','NEEDS_CHANGES','REJECT'].includes(r.verdict)||typeof r.feedback!=='string'||
        r.feedback.length>4000||!HEX.test(r.evidence_sha256||''))fail('TEACHER_EXCHANGE_PROOF_MISMATCH');
      checkReceiptLifetime(r.issued_at,r.expires_at,now(),5*60_000);
      if(r.issued_at<started)fail('TEACHER_EXCHANGE_RECEIPT_STALE');
      await verifyIndependentSignature({jwk,expectedKeySha256:r.key_sha256,tuple:independentTeacherSigningTuple(r),signature:r.signature});
      const receiptDigest=await receiptSha256(receiptBytes([...independentTeacherSigningTuple(r),r.signature]));
      controller.signal.throwIfAborted();
      if(now()-started>=timeoutMs)fail('TEACHER_EXCHANGE_DEADLINE');
      requireCurrentTrust();
      checkReceiptLifetime(r.issued_at,r.expires_at,now(),5*60_000);
      return {status:'SIGNED_REVIEW_VERIFIED',request_id:r.request_id,target_sha:r.target_sha,
        request_sha256:digest,review_verdict:r.verdict,evidence_sha256:r.evidence_sha256,
        receipt_sha256:receiptDigest,
        development_allowed:false,activation_allowed:false,release_allowed:false};
    };
    return await Promise.race([read(),veto]);
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
