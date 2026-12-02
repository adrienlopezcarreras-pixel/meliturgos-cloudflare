// VIA ONE — native confirmation transport, no login binding. Developed by Adrien Lopez.
import {createTrustedDeviceConfirmation} from './trusted-device-confirmation.mjs';
const prefix='/api/via-one/native/v1/device/confirm/';
const hex=(x,n)=>typeof x==='string'&&x.length===n&&!/[^a-f0-9]/.test(x);
const reply=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const denied=()=>reply(403,{ok:false,error:'DEVICE_CONFIRMATION_DENIED'});
async function read(request){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('BODY');let size=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2048){await reader.cancel();throw Error('BODY');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}finally{reader.releaseLock();}
}
export function createTrustedDeviceConfirmationHttp(config){
 const service=createTrustedDeviceConfirmation(config),{origin}=config;
 return async request=>{
  const u=new URL(request.url);if(!u.pathname.startsWith(prefix))return null;
  const phase=u.pathname.slice(prefix.length),begin=phase==='begin';if(!begin&&phase!=='finish')return reply(404,{ok:false,error:'NOT_FOUND'});
  if(request.method!=='POST')return reply(405,{ok:false,error:'METHOD_DENIED'});
  if(u.origin!==origin||u.search||['cookie','origin','sec-fetch-site','authorization'].some(k=>request.headers.has(k)))return denied();
  try{
   let b;try{b=await read(request);}catch{return reply(400,{ok:false,error:'INVALID_REQUEST'});}
   const keys=begin?['key_id']:['challenge_id','signature'];if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).length!==keys.length||!keys.every(k=>Object.hasOwn(b,k)&&hex(b[k],k==='signature'?128:64)))return reply(400,{ok:false,error:'INVALID_REQUEST'});
   const result=begin?await service.begin(request,b.key_id):await service.finish(request,b);
   return result?.session_issued===false&&result.execution_authorized===false?reply(200,{ok:true,...result}):denied();
  }catch{return denied();}
 };
}
