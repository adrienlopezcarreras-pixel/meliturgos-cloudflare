// VIA ONE — native receipt transport, no browser credential transfer. Developed by Adrien Lopez.
const prefix='/api/via-one/native/v1/';
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const reply=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const deny=()=>reply(403,{ok:false,error:'NATIVE_RECEIPT_DENIED'});
async function read(request){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('BODY');let size=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2048){await reader.cancel();throw Error('BODY');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
 return JSON.parse(text);
}
export function createNativeHandoffHttp({origin,service,reserveAttempt,now=()=>Date.now()}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||!['exchange','resolve','revoke'].every(k=>typeof service?.[k]==='function')||typeof reserveAttempt!=='function'||typeof now!=='function')throw Error('VIA_NATIVE_HTTP_CONFIG_INVALID');
 return async request=>{
  const u=new URL(request.url);if(!u.pathname.startsWith(prefix))return null;
  const route=u.pathname.slice(prefix.length);if(!['exchange','status','revoke'].includes(route))return reply(404,{ok:false,error:'NOT_FOUND'});
  if(request.method!==(route==='status'?'GET':'POST'))return reply(405,{ok:false,error:'METHOD_DENIED'});
  // Native requests do not carry browser cookies, Origin or Fetch Metadata.
  if(u.origin!==origin||u.search||request.headers.has('cookie')||request.headers.has('origin')||request.headers.has('sec-fetch-site'))return deny();
  const auth=request.headers.get('authorization');
  try{
   if(route==='exchange'){
    if(auth!==null)return deny();let b;try{b=await read(request);}catch{return reply(400,{ok:false,error:'INVALID_REQUEST'});}
    if(!b||Array.isArray(b)||Object.keys(b).length!==2||!ref(b.code)||!ref(b.verifier))return reply(400,{ok:false,error:'INVALID_REQUEST'});
    if(await reserveAttempt(request)!==true)return deny();
    const r=await service.exchange(request,{code:b.code,verifier:b.verifier});if(!ref(r?.token)||r.identity_only!==true||r.execution_authorized!==false)return deny();
    return reply(200,{ok:true,token:r.token,identity_only:true,execution_authorized:false});
   }
   if(!auth||!/^Bearer [a-f0-9]{64}$/.test(auth)||auth.length!==71||await reserveAttempt(request)!==true)return deny();
   const token=auth.slice(7);
   if(route==='revoke'){let b;try{b=await read(request);}catch{return reply(400,{ok:false,error:'INVALID_REQUEST'});}if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).length!==0)return reply(400,{ok:false,error:'INVALID_REQUEST'});return await service.revoke(token)===true?reply(200,{ok:true,revoked:true,execution_authorized:false}):deny();}
   const r=await service.resolve(token),t=now();if(!r||!['founder','commercial'].includes(r.edition)||!['passkey','password_totp'].includes(r.method)||r.temporary!==true||r.identity_only!==true||r.execution_authorized!==false||!Number.isSafeInteger(t)||t<0||!Number.isSafeInteger(r.expires_at)||r.expires_at<=t)return deny();
   return reply(200,{ok:true,identity:{edition:r.edition,method:r.method,expires_at:r.expires_at,temporary:true,identity_only:true,execution_authorized:false}});
  }catch{return deny();}
 };
}
