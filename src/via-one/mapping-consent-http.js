// VIA ONE — two-phase Permission Center consent. Developed by Adrien Lopez.
const prefix='/api/via-one/identity/v1/permissions/consent/';
const fields=['tenant_id','workspace_id','owner_id','device_id','session_id','edition'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const reply=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const deny=()=>reply(403,{ok:false,error:'CONSENT_DENIED'});
async function read(request,max){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('BODY');let size=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw Error('BODY');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
 return JSON.parse(text);
}
function exact(o,keys){return !!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));}
export function mappingSessionToken(request){const c=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith('__Host-via_session='));return c.length===1&&/^__Host-via_session=[a-f0-9]{64}$/.test(c[0])?c[0].slice('__Host-via_session='.length):null;}
export function createMappingConsentHttp({origin,founder,resolveSession,consent,mappings,enableCreation=false,enableRevocation=false,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||!['tenant_id','workspace_id','owner_id','broker_owner'].every(k=>id(founder?.[k]))||typeof resolveSession!=='function'||typeof consent?.begin!=='function'||typeof consent?.verify!=='function'||typeof cryptoProvider?.getRandomValues!=='function'||(enableCreation===true&&typeof mappings?.createFromSession!=='function')||(enableRevocation===true&&typeof mappings?.revokeFromSession!=='function'))throw Error('VIA_CONSENT_HTTP_CONFIG_INVALID');
 const pinned=Object.freeze(Object.fromEntries(['tenant_id','workspace_id','owner_id','broker_owner'].map(k=>[k,founder[k]])));
 function session(s){const t=now();return s&&Number.isSafeInteger(t)&&t>=0&&fields.every(k=>id(s[k]))&&['tenant_id','workspace_id','owner_id'].every(k=>s[k]===pinned[k])&&s.edition==='founder'&&s.method==='passkey'&&s.temporary===false&&Number.isSafeInteger(s.issued_at)&&s.issued_at>=0&&s.issued_at<=t&&t-s.issued_at<300000&&Number.isSafeInteger(s.expires_at)&&s.expires_at>t?Object.freeze(Object.fromEntries([...fields,'method','temporary','issued_at','expires_at'].map(k=>[k,s[k]]))):null;}
 return async request=>{
  const u=new URL(request.url);if(!u.pathname.startsWith(prefix))return null;
  const phase=u.pathname.slice(prefix.length),finish=phase==='finish';if(!finish&&phase!=='begin')return reply(404,{ok:false,error:'NOT_FOUND'});
  if(request.method!=='POST')return reply(405,{ok:false,error:'METHOD_DENIED'});
  if(u.origin!==origin||u.search||request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return deny();
  if(enableCreation!==true&&enableRevocation!==true)return reply(503,{ok:false,error:'CONSENT_UNAVAILABLE'});
  try{
   const token=mappingSessionToken(request),s=token?session(await resolveSession(token)):null;if(!s)return deny();
   let b;try{b=await read(request,finish?65536:2048);}catch{return reply(400,{ok:false,error:'INVALID_REQUEST'});}
   const create=b?.operation==='create';if(!create&&b?.operation!=='revoke')return reply(400,{ok:false,error:'INVALID_REQUEST'});
   const keys=['operation','target_device_id','scope',create?'ttl_seconds':'mapping_id',...(finish?['challenge_id','response',...(create?['approval_id']:[])]:[])];
   if(!exact(b,keys)||!id(b.target_device_id)||!['mel:execute','companion:powershell'].includes(b.scope)||(create?(!Number.isSafeInteger(b.ttl_seconds)||b.ttl_seconds<60||b.ttl_seconds>2592000):!ref(b.mapping_id))||(finish&&(!ref(b.challenge_id)||!b.response||typeof b.response!=='object'||Array.isArray(b.response)||(create&&!ref(b.approval_id)))))return reply(400,{ok:false,error:'INVALID_REQUEST'});
   if(create?enableCreation!==true:enableRevocation!==true)return reply(503,{ok:false,error:'CONSENT_UNAVAILABLE'});
   const latest=session(await resolveSession(token));if(!latest||JSON.stringify(latest)!==JSON.stringify(s))return deny();
   const approval_id=create?(finish?b.approval_id:Array.from(cryptoProvider.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('')):null;
   const target={target_device_id:b.target_device_id,scope:b.scope};
   const spec=Object.freeze({action:create?'create_broker_mapping_from_session':'revoke_broker_mapping_from_session',...Object.fromEntries(fields.map(k=>[k,s[k]])),broker_owner:pinned.broker_owner,...target,...(create?{approval_id,ttl_seconds:b.ttl_seconds}:{mapping_id:b.mapping_id})});
   if(!finish){const challenge=await consent.begin(request,spec);if(!ref(challenge?.challenge_id)||!challenge.options)return deny();return reply(200,{ok:true,challenge_id:challenge.challenge_id,options:challenge.options,...(create?{approval_id}:{}),execution_authorized:false});}
   if(await consent.verify(request,spec,{challenge_id:b.challenge_id,response:b.response})!==true)return deny();
   // Same Request object consumes the internal one-use consent in the SQL mutation.
   const result=create?await mappings.createFromSession(request,s,target,{approval_id,ttl_seconds:b.ttl_seconds}):await mappings.revokeFromSession(request,s,target,b.mapping_id);
   if(create?!(result?.execution_authorized===false&&ref(result.mapping_id)&&Number.isSafeInteger(result.expires_at)):result!==true)return deny();
   return reply(200,{ok:true,state:create?'mapping_created':'mapping_revoked',execution_authorized:false});
  }catch{return deny();}
 };
}
