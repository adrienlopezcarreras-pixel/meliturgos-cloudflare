// VIA ONE — read-only Permission Center. Developed by Adrien Lopez.
const PATH='/api/via-one/identity/v1/permissions';
const headers={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
const json=(body,status=200)=>Response.json(body,{status,headers});
const denied=()=>json({ok:false,error:'PERMISSION_VIEW_DENIED'},403);
const fields=['tenant_id','workspace_id','owner_id','device_id','edition','session_id','issued_at','expires_at','method','temporary'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
function snapshot(s,t){return s&&fields.slice(0,4).every(k=>id(s[k]))&&id(s.session_id)&&s.edition==='founder'&&s.method==='passkey'&&s.temporary===false&&Number.isSafeInteger(s.issued_at)&&s.issued_at<=t&&Number.isSafeInteger(s.expires_at)&&s.expires_at>t?Object.fromEntries(fields.map(k=>[k,s[k]])):null;}
function sessionToken(request){const c=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith('__Host-via_session='));return c.length===1&&/^__Host-via_session=[a-f0-9]{64}$/.test(c[0])?c[0].slice('__Host-via_session='.length):null;}
export function createPermissionCenterHttp({origin,resolveSession,listMappings,now=()=>Date.now()}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||typeof resolveSession!=='function'||typeof listMappings!=='function')throw Error('VIA_PERMISSION_VIEW_CONFIG_INVALID');
 return async request=>{const u=new URL(request.url);if(u.pathname!==PATH)return null;if(u.origin!==origin||u.search||request.headers.get('sec-fetch-site')==='cross-site')return denied();if(request.method!=='GET')return json({ok:false,error:'METHOD_DENIED'},405);
  try{const t=now(),token=sessionToken(request);if(!token||!Number.isSafeInteger(t)||t<0)return denied();const s=snapshot(await resolveSession(token),t);if(!s)return denied();
   const result=await listMappings(Object.freeze(s));if(!result||!Array.isArray(result.items)||result.items.length>20||typeof result.truncated!=='boolean')return denied();
   const items=result.items.map(m=>{if(!m||!id(m.target_device_id)||!['companion:powershell','mel:execute'].includes(m.scope)||!['configured','revoked','expired'].includes(m.state)||!Number.isSafeInteger(m.expires_at))throw Error('INVALID_MAPPING');return {target_device_id:m.target_device_id,scope:m.scope,state:m.state,expires_at:m.expires_at};});
   const end=now(),latest=snapshot(await resolveSession(token),end);if(!Number.isSafeInteger(end)||end<t||!latest||JSON.stringify(s)!==JSON.stringify(latest))return denied();
   return json({ok:true,items,truncated:result.truncated,observed_at:t,permission_verified:false,execution_authorized:false});
  }catch{return json({ok:false,error:'PERMISSION_VIEW_UNAVAILABLE'},503);}
 };
}
