// VIA ONE — browser-only device revocation transport. Developed by Adrien Lopez.
import {createTrustedDeviceRevocation} from './trusted-device-revocation.mjs';
const prefix='/api/via-one/identity/v1/devices/revocation/';
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const reply=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const denied=()=>reply(403,{ok:false,error:'DEVICE_REVOCATION_DENIED'});
async function read(request,max){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('BODY');let size=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw Error('BODY');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}finally{reader.releaseLock();}
}
export function createTrustedDeviceRevocationHttp(config){
 const service=createTrustedDeviceRevocation(config),{origin}=config;
 return async request=>{
  const url=new URL(request.url);if(!url.pathname.startsWith(prefix))return null;
  const phase=url.pathname.slice(prefix.length),begin=phase==='begin';if(!begin&&phase!=='finish'&&phase!=='list')return reply(404,{ok:false,error:'NOT_FOUND'});
  if(request.method!=='POST')return reply(405,{ok:false,error:'METHOD_DENIED'});
  if(url.origin!==origin||url.search||request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site'||request.headers.has('authorization'))return denied();
  try{
   let b;try{b=await read(request,phase==='finish'?65536:2048);}catch{return reply(400,{ok:false,error:'INVALID_REQUEST'});}
   if(phase==='list'){if(!exact(b,['cursor'])||(b.cursor!==null&&!ref(b.cursor)))return reply(400,{ok:false,error:'INVALID_REQUEST'});const result=await service.list(request,b.cursor);return result?reply(200,{ok:true,...result}):denied();}
   if(!exact(b,begin?['device_id','key_id']:['device_id','key_id','challenge_id','response'])||!id(b.device_id)||!ref(b.key_id)||(!begin&&(!ref(b.challenge_id)||!b.response||typeof b.response!=='object'||Array.isArray(b.response))))return reply(400,{ok:false,error:'INVALID_REQUEST'});
   const target=Object.freeze({device_id:b.device_id,key_id:b.key_id});
   const result=begin?await service.begin(request,target):await service.finish(request,target,{challenge_id:b.challenge_id,response:b.response});
   if(!result)return denied();
   return reply(200,{ok:true,...result,session_issued:false,execution_authorized:false});
  }catch{return denied();}
 };
}
