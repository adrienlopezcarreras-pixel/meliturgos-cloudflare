// VIA ONE — isolated browser identity HTTP boundary. Developed by Adrien Lopez.
// Mount only with qualified trusted identity/context ports. Never a MEL admin grant.
import {createIdentitySessions} from './identity-sessions.js';
const PREFIX='/api/via-one/identity/v1/';
const COOKIE='__Host-via_session';
const tokenOK=t=>typeof t==='string'&&t.length===64&&!/[^a-f0-9]/.test(t);
const headers={'cache-control':'no-store','pragma':'no-cache','x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
const json=(body,status=200,extra={})=>Response.json(body,{status,headers:{...headers,...extra}});
const denied=()=>json({ok:false,error:'AUTHENTICATION_DENIED'},401);
function token(request){const values=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(COOKIE+'=')).map(x=>x.slice(COOKIE.length+1));if(values.length>1)throw Error('AMBIGUOUS_SESSION_COOKIE');return values.length===1&&tokenOK(values[0])?values[0]:null;}
const cookie=t=>COOKIE+'='+t+'; Path=/; Secure; HttpOnly; SameSite=Strict';
const clear=()=>cookie('')+'; Max-Age=0';
async function body(request,max){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('INVALID_BODY');
 const size=request.headers.get('content-length');if(size!==null&&(!/^\d+$/.test(size)||Number(size)>max))throw Error('INVALID_BODY');
 const reader=request.body?.getReader();if(!reader)throw Error('INVALID_BODY');let n=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>max){await reader.cancel();throw Error('INVALID_BODY');}chunks.push(value);}}
 finally{reader.releaseLock();}
 const data=new Uint8Array(n);let offset=0;for(const c of chunks){data.set(c,offset);offset+=c.byteLength;}
 const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('INVALID_BODY');return parsed;
}
function exact(b,keys){return Object.keys(b).length===keys.length&&keys.every(k=>Object.hasOwn(b,k));}
function projection(s){if(!s||!['founder','commercial'].includes(s.edition)||!['passkey','password_totp'].includes(s.method)||typeof s.temporary!=='boolean'||!Number.isSafeInteger(s.expires_at))throw Error('INVALID_SESSION');return {edition:s.edition,method:s.method,temporary:s.temporary,expires_at:s.expires_at};}
export function createIdentityHttp({origin,sessions,passkeys,reservePasskeyAttempt}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||!['issue','resolve','revoke'].every(k=>typeof sessions?.[k]==='function')||typeof passkeys?.begin!=='function'||typeof reservePasskeyAttempt!=='function')throw Error('VIA_HTTP_CONFIG_INVALID');
 const routes=new Map([['session','GET'],['passkey/begin','POST'],['passkey/finish','POST'],['password-totp','POST'],['logout','POST']]);
 return async function handle(request){
  const url=new URL(request.url);if(!url.pathname.startsWith(PREFIX))return null;
  if(url.origin!==origin||url.search||request.headers.get('sec-fetch-site')==='cross-site')return json({ok:false,error:'ORIGIN_DENIED'},403);
  const route=url.pathname.slice(PREFIX.length),method=routes.get(route);if(!method)return json({ok:false,error:'NOT_FOUND'},404);
  if(request.method!==method)return json({ok:false,error:'METHOD_DENIED'},405,{allow:method});
  if(method==='POST'&&request.headers.get('origin')!==origin)return json({ok:false,error:'ORIGIN_DENIED'},403);
  try{
   if(route==='session'){const t=token(request),s=t?await sessions.resolve(t):null;return s?json({ok:true,session:projection(s)}):denied();}
   const b=await body(request,route==='passkey/finish'?65536:8192);
   if(route==='logout'){
    if(!exact(b,[]))return json({ok:false,error:'INVALID_REQUEST'},400);
    const t=token(request);if(t){const revoked=await sessions.revoke(t);if(!revoked&&await sessions.resolve(t))return json({ok:false,error:'LOGOUT_UNCONFIRMED'},503);}
    return json({ok:true},200,{'set-cookie':clear()});
   }
   if(route==='passkey/begin'){
    if(!exact(b,[]))return json({ok:false,error:'INVALID_REQUEST'},400);
    if(await reservePasskeyAttempt(request)!==true)return denied();
    const result=await passkeys.begin(request);return json({ok:true,challenge_id:result.challenge_id,options:result.options});
   }
   // Do not allow overwriting a live session. Log out explicitly first.
   const old=token(request);if(old&&await sessions.resolve(old))return json({ok:false,error:'ALREADY_AUTHENTICATED'},409);
   let evidence;
   if(route==='passkey/finish'){
    if(!exact(b,['challenge_id','response'])||!tokenOK(b.challenge_id)||!b.response||typeof b.response!=='object'||Array.isArray(b.response))return json({ok:false,error:'INVALID_REQUEST'},400);
    if(await reservePasskeyAttempt(request)!==true)return denied();evidence={method:'passkey',request,evidence:b};
   }else{
    if(!exact(b,['password','code'])||typeof b.password!=='string'||b.password.length<1||b.password.length>1024||typeof b.code!=='string'||b.code.length!==6||!/^\d{6}$/.test(b.code))return json({ok:false,error:'INVALID_REQUEST'},400);
    evidence={method:'password_totp',request,evidence:b};
   }
   const result=await sessions.issue(evidence);if(!tokenOK(result?.token))return denied();
   return json({ok:true,session:projection(result.session)},200,{'set-cookie':cookie(result.token)});
  }catch{return route==='logout'?json({ok:false,error:'LOGOUT_UNCONFIRMED'},503):denied();}
 };
}

// Compose only with server-owned ports; never dispatch to client-selected functions.
export function createIdentityBrowserRuntime({origin,store,passkeys,passwordTotp,checkMembership,reservePasskeyAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 if(typeof passkeys?.verify!=='function'||typeof passwordTotp?.verify!=='function')throw Error('VIA_HTTP_CONFIG_INVALID');
 const sessions=createIdentitySessions({store,checkMembership,cryptoProvider,now,verifyAuthentication:async ({method,request,evidence})=>{
  const proof=method==='passkey'?await passkeys.verify(request,evidence):method==='password_totp'?await passwordTotp.verify(request,evidence):null;
  if(!proof||proof.method!==method)throw Error('VIA_HTTP_PROOF_DENIED');return proof;
 }});
 return createIdentityHttp({origin,sessions,passkeys,reservePasskeyAttempt});
}
