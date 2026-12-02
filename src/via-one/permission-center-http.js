// VIA ONE — scoped Permission Center. Developed by Adrien Lopez.
const PATH='/api/via-one/identity/v1/permissions';
const headers={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
const json=(body,status=200)=>Response.json(body,{status,headers});
const denied=()=>json({ok:false,error:'PERMISSION_VIEW_DENIED'},403);
const fields=['tenant_id','workspace_id','owner_id','device_id','edition','session_id','issued_at','expires_at','method','temporary'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
function snapshot(s,t){return s&&fields.slice(0,4).every(k=>id(s[k]))&&id(s.session_id)&&s.edition==='founder'&&s.method==='passkey'&&s.temporary===false&&Number.isSafeInteger(s.issued_at)&&s.issued_at<=t&&Number.isSafeInteger(s.expires_at)&&s.expires_at>t?Object.fromEntries(fields.map(k=>[k,s[k]])):null;}
function sessionToken(request){const c=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith('__Host-via_session='));return c.length===1&&/^__Host-via_session=[a-f0-9]{64}$/.test(c[0])?c[0].slice('__Host-via_session='.length):null;}
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
async function readRevoke(request){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('INVALID_BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('INVALID_BODY');const decoder=new TextDecoder('utf-8',{fatal:true});let text='',size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2048){await reader.cancel();throw Error('INVALID_BODY');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
 const b=JSON.parse(text);if(!b||Object.keys(b).length!==3||!ref(b.mapping_id)||!id(b.target_device_id)||!['companion:powershell','mel:execute'].includes(b.scope))throw Error('INVALID_BODY');return b;
}
export function createPermissionCenterHttp({origin,resolveSession,listMappings,revokeMapping,now=()=>Date.now()}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||typeof resolveSession!=='function'||typeof listMappings!=='function')throw Error('VIA_PERMISSION_VIEW_CONFIG_INVALID');
 return async request=>{const u=new URL(request.url);const revoke=u.pathname===PATH+'/revoke';if(u.pathname!==PATH&&!revoke)return null;if(u.origin!==origin||u.search||request.headers.get('sec-fetch-site')==='cross-site')return denied();if(request.method!==(revoke?'POST':'GET'))return json({ok:false,error:'METHOD_DENIED'},405);if(revoke&&request.headers.get('origin')!==origin)return denied();if(revoke&&typeof revokeMapping!=='function')return json({ok:false,error:'REVOCATION_UNAVAILABLE'},503);
  try{const t=now(),token=sessionToken(request);if(!token||!Number.isSafeInteger(t)||t<0)return denied();const s=snapshot(await resolveSession(token),t);if(!s)return denied();
   const canRevoke=typeof revokeMapping==='function'&&t-s.issued_at<300000;
   if(revoke){if(!canRevoke)return denied();let b;try{b=await readRevoke(request);}catch{return json({ok:false,error:'INVALID_REQUEST'},400);}const end=now(),latest=snapshot(await resolveSession(token),end);if(!Number.isSafeInteger(end)||end<t||!latest||JSON.stringify(s)!==JSON.stringify(latest)||end-s.issued_at>=300000)return denied();
    const changed=await revokeMapping(request,Object.freeze(s),{scope:b.scope,target_device_id:b.target_device_id},b.mapping_id);return changed===true?json({ok:true,state:'mapping_revoked',execution_authorized:false}):denied();}
   const result=await listMappings(Object.freeze(s),{includeReferences:canRevoke});if(!result||!Array.isArray(result.items)||result.items.length>20||typeof result.truncated!=='boolean')return denied();
   const items=result.items.map(m=>{if(!m||!id(m.target_device_id)||!['companion:powershell','mel:execute'].includes(m.scope)||!['configured','revoked','expired'].includes(m.state)||!Number.isSafeInteger(m.expires_at))throw Error('INVALID_MAPPING');return {target_device_id:m.target_device_id,scope:m.scope,state:m.state,expires_at:m.expires_at,...(canRevoke&&m.state==='configured'&&ref(m.mapping_id)?{mapping_id:m.mapping_id}:{})};});
   const end=now(),latest=snapshot(await resolveSession(token),end);if(!Number.isSafeInteger(end)||end<t||!latest||JSON.stringify(s)!==JSON.stringify(latest))return denied();
   return json({ok:true,items,truncated:result.truncated,observed_at:t,permission_verified:false,execution_authorized:false});
  }catch{return json({ok:false,error:'PERMISSION_VIEW_UNAVAILABLE'},503);}
 };
}
