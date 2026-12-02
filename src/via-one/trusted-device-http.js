// VIA ONE — device possession transport, not account authentication. Developed by Adrien Lopez.
import {createTrustedDevices} from './d1-trusted-devices.js';
import {createTrustedDeviceConfirmationHttp} from './trusted-device-confirmation-http.mjs';
const prefix='/api/via-one/native/v1/device/';
const hex=(x,n)=>typeof x==='string'&&x.length===n&&!/[^a-f0-9]/.test(x);
const reply=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const deny=()=>reply(403,{ok:false,error:'DEVICE_PROOF_DENIED'});
async function read(request){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('BODY');let size=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2048){await reader.cancel();throw Error('BODY');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
 return JSON.parse(text);
}
export function createTrustedDeviceHttp({db,origin,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 // Registration and revocation are deliberately absent from this public transport.
 const service=createTrustedDevices({db,origin,reserveAttempt,cryptoProvider,now,authorizeRegistration:async()=>false});
 const confirmation=createTrustedDeviceConfirmationHttp({db,origin,reserveAttempt,cryptoProvider,now});
 return async request=>{
  const u=new URL(request.url);if(!u.pathname.startsWith(prefix))return null;
  if(u.pathname.startsWith(prefix+'confirm/'))return confirmation(request);
  const route=u.pathname.slice(prefix.length),begin=route==='begin';if(!begin&&route!=='finish')return reply(404,{ok:false,error:'NOT_FOUND'});
  if(request.method!=='POST')return reply(405,{ok:false,error:'METHOD_DENIED'});
  if(u.origin!==origin||u.search||['cookie','origin','sec-fetch-site','authorization'].some(k=>request.headers.has(k)))return deny();
  try{
   let b;try{b=await read(request);}catch{return reply(400,{ok:false,error:'INVALID_REQUEST'});}
   const keys=begin?['key_id']:['challenge_id','signature'];
   if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).length!==keys.length||!keys.every(k=>Object.hasOwn(b,k)&&hex(b[k],k==='signature'?128:64)))return reply(400,{ok:false,error:'INVALID_REQUEST'});
   const r=begin?await service.begin(request,b.key_id):await service.finish(request,b),t=now();
   if(!r||!Number.isSafeInteger(t)||t<0||!Number.isSafeInteger(r.expires_at)||r.expires_at<=t)return deny();
   if(begin){if(!hex(r.challenge_id,64)||r.expires_at>t+120000||r.message!==JSON.stringify(['via.device.proof.v1',origin,b.key_id,r.challenge_id,r.expires_at]))return deny();return reply(200,{ok:true,challenge_id:r.challenge_id,expires_at:r.expires_at,message:r.message,session_issued:false,execution_authorized:false});}
   if(!hex(r.token,64)||r.expires_at>t+300000||r.session_issued!==false||r.execution_authorized!==false)return deny();
   return reply(200,{ok:true,binding_token:r.token,expires_at:r.expires_at,session_issued:false,execution_authorized:false});
  }catch{return deny();}
 };
}
