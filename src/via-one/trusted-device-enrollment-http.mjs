// VIA ONE — browser-only transport for reserved or pre-provisioned device enrollment. Developed by Adrien Lopez.
import {createTrustedDeviceEnrollmentWithConsent} from './trusted-device-enrollment-consent.mjs';
const prefix='/api/via-one/identity/v1/devices/enrollment/';
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const hex=(x,n)=>typeof x==='string'&&x.length===n&&!/[^a-f0-9]/.test(x);
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const reply=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const denied=()=>reply(403,{ok:false,error:'DEVICE_ENROLLMENT_DENIED'});
async function read(request,max){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('BODY');let size=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw Error('BODY');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}finally{reader.releaseLock();}
}
export function createTrustedDeviceEnrollmentHttp({origin,resolveSession,reserveAttempt,...ports}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||typeof resolveSession!=='function'||typeof reserveAttempt!=='function')throw Error('VIA_DEVICE_HTTP_CONFIG_INVALID');
 const service=createTrustedDeviceEnrollmentWithConsent({...ports,origin,resolveSession,reserveAttempt});
 return async request=>{
  const url=new URL(request.url);if(!url.pathname.startsWith(prefix))return null;
  const phase=url.pathname.slice(prefix.length);if(!['reserve','begin','consent','finish'].includes(phase))return reply(404,{ok:false,error:'NOT_FOUND'});
  if(request.method!=='POST')return reply(405,{ok:false,error:'METHOD_DENIED'});
  if(url.origin!==origin||url.search||request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site'||request.headers.has('authorization'))return denied();
  try{
   const s=await resolveSession(request);
   if(!s||s.method!=='passkey'||s.temporary!==false||!['founder','commercial'].includes(s.edition)||!['tenant_id','workspace_id','owner_id','device_id'].every(k=>id(s[k])))return denied();
   let b;try{b=await read(request,phase==='finish'?65536:2048);}catch{return reply(400,{ok:false,error:'INVALID_REQUEST'});}
   const invalid=()=>reply(400,{ok:false,error:'INVALID_REQUEST'});
   if(phase==='reserve'){
    if(!exact(b,[]))return invalid();
    const result=await service.reserveProfile(request);
    return result?reply(200,{ok:true,...result}):denied();
   }
   if(phase==='begin'){
    if(!exact(b,['target_device_id','public_key'])||!id(b.target_device_id)||!hex(b.public_key,130)||!b.public_key.startsWith('04'))return invalid();
    if(b.target_device_id===s.device_id)return denied();
    const target={tenant_id:s.tenant_id,workspace_id:s.workspace_id,owner_id:s.owner_id,edition:s.edition,device_id:b.target_device_id};
    const result=await service.begin(request,target,Uint8Array.from(b.public_key.match(/../g),x=>parseInt(x,16)));
    return result?reply(200,{ok:true,...result}):denied();
   }
   if(phase==='consent'){
    if(!exact(b,['message'])||typeof b.message!=='string'||b.message.length>1024)return invalid();
    const result=await service.beginApproval(request,b.message);
    return result?reply(200,{ok:true,...result,execution_authorized:false}):denied();
   }
   if(!exact(b,['challenge_id','signature','consent'])||!hex(b.challenge_id,64)||!hex(b.signature,128)||!exact(b.consent,['challenge_id','response'])||!hex(b.consent.challenge_id,64)||!b.consent.response||typeof b.consent.response!=='object'||Array.isArray(b.consent.response))return invalid();
   const result=await service.finish(request,{challenge_id:b.challenge_id,signature:b.signature},b.consent);
   return result?.session_issued===false&&result.execution_authorized===false?reply(200,{ok:true,...result}):denied();
  }catch{return denied();}
 };
}
