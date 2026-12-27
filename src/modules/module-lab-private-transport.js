// Fixed private service-binding protocol. This module is not a public route,
// an inference provider, or a credential/consent issuer.
const URL='https://module-lab.internal/v1/generate';
const DIGEST_HEADER='x-mel-module-lab-request-sha256';
const ADMISSION_MS=15_000, MAX_GRANT_MS=15*60*1000;
const LIMIT=5*1024*1024; // Worst-case JSON escaping of the 720 kB source budget.
const encoder=new TextEncoder();
const fail=code=>{throw Object.assign(new Error(code),{code,status:409});};
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  b=>b.toString(16).padStart(2,'0')).join('');

async function withAbort(promise,signal){
  if(!signal)return promise;
  if(signal.aborted){
    // The operation may have been started just before a synchronous abort.
    void Promise.resolve(promise).catch(()=>{});
    signal.throwIfAborted();
  }
  let onAbort;
  try{
    const veto=new Promise((_,reject)=>{
      onAbort=()=>reject(signal.reason);
      signal.addEventListener('abort',onAbort,{once:true});
      if(signal.aborted)onAbort();
    });
    return await Promise.race([promise,veto]);
  }finally{if(onAbort)signal.removeEventListener('abort',onAbort);}
}
function encode(value,code){
  const body=JSON.stringify(value);
  if(typeof body!=='string')fail(code);
  const bytes=encoder.encode(body);
  if(bytes.length>LIMIT)fail(code);
  return bytes;
}
async function readBounded(message,signal){
  if(message.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
    fail('MODULE_LAB_PRIVATE_TRANSPORT_FORMAT');
  const length=message.headers.get('content-length');
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>LIMIT))
    fail('MODULE_LAB_PRIVATE_TRANSPORT_BUDGET');
  if(!message.body?.getReader)fail('MODULE_LAB_PRIVATE_TRANSPORT_FORMAT');
  const reader=message.body.getReader();
  // Retain a single bounded byte buffer, not an array of transport fragments.
  let bytes=new Uint8Array(8192),total=0;
  try{
    while(true){
      signal?.throwIfAborted();
      const {done,value}=await withAbort(reader.read(),signal);
      signal?.throwIfAborted();
      if(done)break;
      if(!(value instanceof Uint8Array)||!value.byteLength)fail('MODULE_LAB_PRIVATE_TRANSPORT_FORMAT');
      if(value.byteLength>LIMIT-total)fail('MODULE_LAB_PRIVATE_TRANSPORT_BUDGET');
      const needed=total+value.byteLength;
      if(needed>bytes.length){
        const grown=new Uint8Array(Math.min(LIMIT,Math.max(needed,bytes.length*2)));
        grown.set(bytes.subarray(0,total));bytes=grown;
      }
      bytes.set(value,total);total=needed;
    }
  }finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
  bytes=bytes.subarray(0,total);
  let value;
  try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{fail('MODULE_LAB_PRIVATE_TRANSPORT_FORMAT');}
  return {bytes,value};
}
function requireRequest(request){
  if(request?.schema!=='mel.module-lab.isolated-generation/v1'||
    !Number.isSafeInteger(request.expires_at)||Date.now()>=request.expires_at||
    request.expires_at-Date.now()>MAX_GRANT_MS||
    request.cloud_fallback_allowed!==false)
    fail('MODULE_LAB_PRIVATE_TRANSPORT_REQUEST_INVALID');
}
export function createModuleLabPrivateTransport(binding){
  if(typeof binding?.fetch!=='function')fail('MODULE_LAB_PRIVATE_TRANSPORT_NOT_CONFIGURED');
  return Object.freeze({async generateCandidate(request,{signal}={}){
    signal?.throwIfAborted();requireRequest(request);
    const bytes=encode(request,'MODULE_LAB_PRIVATE_TRANSPORT_BUDGET');
    const digest=await hash(bytes);
    signal?.throwIfAborted();requireRequest(request);
    const response=await withAbort(binding.fetch(URL,{method:'POST',
      headers:{'content-type':'application/json',[DIGEST_HEADER]:digest},
      body:bytes,signal,redirect:'manual'}),signal);
    signal?.throwIfAborted();requireRequest(request);
    if(response?.status!==200||response.redirected||response.headers.get(DIGEST_HEADER)!==digest)
      fail('MODULE_LAB_PRIVATE_TRANSPORT_RESPONSE_INVALID');
    const {value}=await readBounded(response,signal);
    signal?.throwIfAborted();requireRequest(request);
    return value;
  }});
}

// Only the dedicated private service composition may call this factory.
// authorize must be the independent server-side transport/owner-control gate;
// no request header, digest or claimed identity is sufficient on its own.
// The generator still verifies the signed proof and durable dispatch CAS.
export function createModuleLabPrivateEndpoint({generator,authorize}={}){
  if(typeof generator?.generateCandidate!=='function'||typeof authorize!=='function')
    fail('MODULE_LAB_PRIVATE_TRANSPORT_NOT_CONFIGURED');
  return Object.freeze({async fetch(request){
    if(!(request instanceof Request)||request.url!==URL||request.method!=='POST')
      return new Response(null,{status:404});
    const admissionSignal=AbortSignal.any([request.signal,AbortSignal.timeout(ADMISSION_MS)]);
    try{
      admissionSignal.throwIfAborted();
      if(await withAbort(authorize(request),admissionSignal)!==true)return new Response(null,{status:403});
      admissionSignal.throwIfAborted();
      const {bytes,value}=await readBounded(request,admissionSignal);
      const digest=await hash(bytes);
      if(request.headers.get(DIGEST_HEADER)!==digest)fail('MODULE_LAB_PRIVATE_TRANSPORT_REQUEST_INVALID');
      requireRequest(value);admissionSignal.throwIfAborted();
      const signal=AbortSignal.any([request.signal,AbortSignal.timeout(Math.max(1,value.expires_at-Date.now()))]);
      signal.throwIfAborted();
      const result=await withAbort(generator.generateCandidate(value,{signal}),signal);
      signal.throwIfAborted();requireRequest(value);
      const body=encode(result,'MODULE_LAB_PRIVATE_TRANSPORT_BUDGET');
      return new Response(body,{status:200,headers:{'content-type':'application/json',[DIGEST_HEADER]:digest}});
    }catch{
      // This is an uncertain consumed attempt for the coordinator. Never
      // return an internal error, source excerpt, proof, or retry instruction.
      return new Response(null,{status:409});
    }
  }});
}
