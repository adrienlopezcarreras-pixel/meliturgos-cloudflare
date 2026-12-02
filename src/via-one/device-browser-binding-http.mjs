// VIA ONE — explicit browser binding exchange. Developed by Adrien Lopez.
import {createDeviceBrowserBinding} from './device-browser-binding.mjs';
const route='/api/via-one/identity/v1/device-binding/exchange';
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const json=(status,body,extra={})=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',...extra}});
const denied=()=>json(403,{ok:false,error:'DEVICE_BINDING_DENIED'});
async function read(request){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('BODY');let size=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>512){await reader.cancel();throw Error('BODY');}text+=decoder.decode(value,{stream:true});}return JSON.parse(text+decoder.decode());}finally{reader.releaseLock();}
}
export function createDeviceBrowserBindingHttp(config){
 const {origin}=config,service=createDeviceBrowserBinding(config);
 return async request=>{
  const u=new URL(request.url);if(u.pathname!==route)return null;
  if(request.method!=='POST')return json(405,{ok:false,error:'METHOD_DENIED'},{allow:'POST'});
  if(u.origin!==origin||u.search||request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site'||request.headers.has('authorization'))return denied();
  // Never switch an existing authenticated browser to a different device context.
  if((request.headers.get('cookie')||'').split(';').some(c=>c.trim().startsWith('__Host-via_session=')))return denied();
  let body;try{body=await read(request);}catch{return json(400,{ok:false,error:'INVALID_REQUEST'});}
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||!Object.hasOwn(body,'binding_token')||!ref(body.binding_token))return json(400,{ok:false,error:'INVALID_REQUEST'});
  const r=await service.exchange(request,body.binding_token);
  if(!r||!ref(r.token)||r.session_issued!==false||r.execution_authorized!==false)return denied();
  return json(200,{ok:true,session_issued:false,execution_authorized:false},{'set-cookie':'__Host-via_binding='+r.token+'; Path=/; Secure; HttpOnly; SameSite=Strict'});
 };
}
