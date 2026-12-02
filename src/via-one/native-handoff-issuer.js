// VIA ONE — browser consent for native identity only. Developed by Adrien Lopez.
import {createPasskeyAuthentication} from './passkey-authentication.js';
import {createNativeHandoff} from './native-handoff.js';
import {mappingSessionToken} from './mapping-consent-http.js';
const prefix='/api/via-one/identity/v1/handoff/';
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const keys=['tenant_id','workspace_id','owner_id','device_id','edition','session_id','issued_at','expires_at','method','temporary'];
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const reply=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const deny=()=>reply(403,{ok:false,error:'HANDOFF_DENIED'});
async function read(request,max){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('BODY');let size=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw Error('BODY');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
 return JSON.parse(text);
}
export function createNativeHandoffIssuer({db,origin,resolveSession,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now(),...ports}={}){
 if(typeof resolveSession!=='function'||typeof reserveAttempt!=='function'||!cryptoProvider?.subtle||typeof now!=='function')throw Error('VIA_HANDOFF_ISSUER_CONFIG_INVALID');
 const tickets=new WeakMap();
 function snapshot(s){const t=now();return s&&Number.isSafeInteger(t)&&t>=0&&keys.slice(0,4).every(k=>id(s[k]))&&id(s.session_id)&&['founder','commercial'].includes(s.edition)&&['passkey','password_totp'].includes(s.method)&&typeof s.temporary==='boolean'&&Number.isSafeInteger(s.issued_at)&&s.issued_at>=0&&s.issued_at<=t&&Number.isSafeInteger(s.expires_at)&&s.expires_at>t?Object.freeze(Object.fromEntries(keys.map(k=>[k,s[k]]))):null;}
 async function context({request,challenge}){
  const token=mappingSessionToken(request),s=token?snapshot(await resolveSession(token)):null;if(!s||!ref(challenge))throw Error('HANDOFF_CONTEXT');
  const binding_id=hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['via.native.handoff.consent.v1',s,challenge])))));
  return {...Object.fromEntries(keys.slice(0,5).map(k=>[k,s[k]])),binding_id,temporary:s.temporary};
 }
 const passkeys=createPasskeyAuthentication({...ports,origin,cryptoProvider,now,resolveContext:context});
 const service=createNativeHandoff({db,resolveSession,cryptoProvider,now,reserveAttempt:async request=>tickets.has(request),authorizeHandoff:async(request,spec)=>{
  const ticket=tickets.get(request);tickets.delete(request);if(!ticket||spec.action!=='native_identity_readonly'||!ref(spec.challenge))return false;
  const t=now();if(!Number.isSafeInteger(t)||t<ticket.at||t-ticket.at>=30000)return false;
  try{const c=await context({request,challenge:spec.challenge});const current=snapshot(spec),end=now();return Number.isSafeInteger(end)&&end>=t&&end-ticket.at<30000&&!!current&&JSON.stringify(current)===JSON.stringify(ticket.session)&&c.binding_id===ticket.binding_id;}catch{return false;}
 }});
 return async request=>{
  const u=new URL(request.url);if(!u.pathname.startsWith(prefix))return null;
  const phase=u.pathname.slice(prefix.length),finish=phase==='finish';if(!finish&&phase!=='begin')return reply(404,{ok:false,error:'NOT_FOUND'});
  if(request.method!=='POST')return reply(405,{ok:false,error:'METHOD_DENIED'});
  if(u.origin!==origin||u.search||request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site'||request.headers.has('authorization'))return deny();
  try{
   const token=mappingSessionToken(request),s=token?snapshot(await resolveSession(token)):null;if(!s)return deny();
   let b;try{b=await read(request,finish?65536:2048);}catch{return reply(400,{ok:false,error:'INVALID_REQUEST'});}
   const expected=finish?['challenge','challenge_id','response']:['challenge'];
   if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).length!==expected.length||!expected.every(k=>Object.hasOwn(b,k))||!ref(b.challenge)||(finish&&(!ref(b.challenge_id)||!b.response||typeof b.response!=='object'||Array.isArray(b.response))))return reply(400,{ok:false,error:'INVALID_REQUEST'});
   if(await reserveAttempt(request)!==true)return deny();
   const args={request,challenge:b.challenge},before=await context(args);
   if(!finish){const r=await passkeys.begin(args);return reply(200,{ok:true,...r,execution_authorized:false});}
   const proof=await passkeys.verify(args,{challenge_id:b.challenge_id,response:b.response}),after=await context(args),latest=snapshot(await resolveSession(token));
   if(!latest||JSON.stringify(latest)!==JSON.stringify(s)||before.binding_id!==after.binding_id||proof.method!=='passkey'||proof.temporary!==s.temporary)return deny();
   tickets.set(request,{session:s,binding_id:after.binding_id,at:proof.verified_at});
   try{const result=await service.issue(request,token,{challenge:b.challenge});return result?.execution_authorized===false&&ref(result.code)&&Number.isSafeInteger(result.expires_at)?reply(200,{ok:true,code:result.code,expires_at:result.expires_at,identity_only:true,execution_authorized:false}):deny();}finally{tickets.delete(request);}
  }catch{return deny();}
 };
}
