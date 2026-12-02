// VIA ONE — isolated Worker entry mount. Developed by Adrien Lopez.
// A trusted service binding must implement the identity HTTP contract.
import {createPermissionCenterPage} from './permission-center-page.js';
import {createNativeHandoffPage} from './native-handoff-page.js';
import {createIdentityPage} from './identity-page.js';
import {createDeviceEnrollmentPage} from './device-enrollment-page.mjs';
import {createTrustedDeviceManagementPage} from './trusted-device-management-page.mjs';
import {createDeviceBindingPage} from './device-binding-page.mjs';
const prefix='/api/via-one/identity/v1/';
const deviceAssets=new Set(['/via-one/devices','/via-one/devices.css','/via-one/devices.js']);
const managementAssets=new Set(['/via-one/trusted-devices','/via-one/trusted-devices.css','/via-one/trusted-devices.js']);
const bindingAssets=new Set(['/via-one/device-binding','/via-one/device-binding.js']);
const assets=new Set([...bindingAssets,...managementAssets,...deviceAssets,'/via-one/login','/via-one/login.css','/via-one/login.js','/via-one/permissions','/via-one/permissions.css','/via-one/permissions.js','/via-one/handoff','/via-one/handoff.css','/via-one/handoff.js']);
const routes=new Map([['session','GET'],['device-binding/exchange','POST'],['devices/revocation/list','POST'],['devices/revocation/begin','POST'],['devices/revocation/finish','POST'],['devices/enrollment/reserve','POST'],['devices/enrollment/begin','POST'],['devices/enrollment/consent','POST'],['devices/enrollment/finish','POST'],['handoff/begin','POST'],['handoff/finish','POST'],['permissions','GET'],['permissions/revoke','POST'],['permissions/create','POST'],['permissions/consent/begin','POST'],['permissions/consent/finish','POST'],['passkey/begin','POST'],['passkey/finish','POST'],['password-totp','POST'],['logout','POST']]);
const safeHeaders={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY','strict-transport-security':'max-age=31536000','content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"};
function httpsOrigin(value){try{const u=new URL(value);return u.protocol==='https:'&&u.origin===value?value:null;}catch{return null;}}
const reply=(status,error,extra={})=>Response.json({ok:false,error},{status,headers:{...safeHeaders,...extra}});
function identityCookies(value){
 const parts=(value||'').split(';').map(x=>x.trim()),out=[];
 for(const name of ['__Host-via_session','__Host-via_binding']){
  const found=parts.filter(x=>x.startsWith(name+'='));
  if(found.length>1||found.some(x=>!/^__Host-via_(session|binding)=[a-f0-9]{64}$/.test(x)))throw Error('INVALID_COOKIE');
  if(found.length)out.push(found[0]);
 }
 return out.join('; ')||null;
}
function secure(response){const headers=new Headers(response.headers);for(const [k,v] of Object.entries(safeHeaders))if(!headers.has(k))headers.set(k,v);return new Response(response.body,{status:response.status,headers});}
export async function maybeHandleViaIdentity(request,env={}){
 const u=new URL(request.url),origin=httpsOrigin(env.VIA_IDENTITY_ORIGIN),legacy=httpsOrigin(env.MEL_PUBLIC_ORIGIN);
 const isolated=!!origin&&!!legacy&&origin!==legacy&&new URL(origin).hostname!==new URL(legacy).hostname;
 const reserved=assets.has(u.pathname)||u.pathname.startsWith(prefix)||u.pathname.startsWith('/via-one/')||u.pathname.startsWith('/api/via-one/');
 if(!isolated||u.origin!==origin)return reserved?reply(404,'NOT_FOUND'):null;
 // A dedicated identity origin never falls through to MEL, even when disabled.
 if(!reserved)return reply(404,'NOT_FOUND');
 if(env.VIA_IDENTITY_ENABLED!=='true'||typeof env.VIA_IDENTITY_SERVICE?.fetch!=='function')return reply(503,'IDENTITY_UNAVAILABLE');
 if(u.search)return reply(403,'ORIGIN_DENIED');
 if(u.pathname.startsWith('/api/via-one/native/v1/')){
  const route=u.pathname.slice('/api/via-one/native/v1/'.length),device=['device/begin','device/finish','device/confirm/begin','device/confirm/finish'].includes(route),nativeMethod=route==='status'?'GET':['exchange','revoke'].includes(route)||device?'POST':null;
  if(!nativeMethod)return reply(404,'NOT_FOUND');
  if(request.method!==nativeMethod)return reply(405,'METHOD_DENIED',{allow:nativeMethod});
  const service=device?env.VIA_DEVICE_SERVICE:env.VIA_NATIVE_SERVICE;
  if((device?env.VIA_DEVICE_ENABLED:env.VIA_NATIVE_ENABLED)!=='true'||typeof service?.fetch!=='function')return reply(503,'NATIVE_UNAVAILABLE');
  if(request.headers.has('cookie')||request.headers.has('origin')||request.headers.has('sec-fetch-site'))return reply(403,'ORIGIN_DENIED');
  const auth=request.headers.get('authorization');
  if((route==='exchange'||device)?auth!==null:(!auth||auth.length!==71||!/^Bearer [a-f0-9]{64}$/.test(auth)))return reply(403,'NATIVE_RECEIPT_DENIED');
  try{
   const headers=new Headers();for(const name of ['content-type','content-length']){const value=request.headers.get(name);if(value!==null)headers.set(name,value);}
   if(auth!==null)headers.set('authorization',auth);
   const upstream=await service.fetch(new Request(request,{headers,redirect:'manual'}));
   if(!(upstream instanceof Response)||![200,400,403,404,405,429,503].includes(upstream.status)||!/^application\/json(?:\s*;|$)/i.test(upstream.headers.get('content-type')||'')||upstream.headers.has('set-cookie')||upstream.headers.has('location'))return reply(503,'NATIVE_UNAVAILABLE');
   return new Response(upstream.body,{status:upstream.status,headers:{...safeHeaders,'content-type':'application/json; charset=utf-8'}});
  }catch{return reply(503,'NATIVE_UNAVAILABLE');}
 }
 if((u.pathname.startsWith(prefix+'handoff/')||['/via-one/handoff','/via-one/handoff.css','/via-one/handoff.js'].includes(u.pathname))&&(env.VIA_NATIVE_ENABLED!=='true'||typeof env.VIA_NATIVE_SERVICE?.fetch!=='function'))return reply(503,'NATIVE_UNAVAILABLE');
 if(bindingAssets.has(u.pathname))return env.VIA_DEVICE_BROWSER_BINDING_ENABLED==='true'&&env.VIA_DEVICE_ENABLED==='true'?secure(createDeviceBindingPage({origin})(request)):reply(503,'DEVICE_BINDING_UNAVAILABLE');
 if(managementAssets.has(u.pathname))return env.VIA_DEVICE_REVOCATION_ENABLED==='true'?secure(createTrustedDeviceManagementPage({origin})(request)):reply(503,'DEVICE_REVOCATION_UNAVAILABLE');
 if(deviceAssets.has(u.pathname))return env.VIA_DEVICE_ENROLLMENT_ENABLED==='true'?secure(createDeviceEnrollmentPage({origin})(request)):reply(503,'DEVICE_ENROLLMENT_UNAVAILABLE');
 if(assets.has(u.pathname))return secure(createIdentityPage({origin,enableDeviceEnrollment:env.VIA_DEVICE_ENROLLMENT_ENABLED==='true',enableDeviceRevocation:env.VIA_DEVICE_REVOCATION_ENABLED==='true',enableDeviceBrowserBinding:env.VIA_DEVICE_BROWSER_BINDING_ENABLED==='true'&&env.VIA_DEVICE_ENABLED==='true'})(request)??createPermissionCenterPage({origin})(request)??createNativeHandoffPage({origin})(request));
 const method=routes.get(u.pathname.slice(prefix.length));
 if(!u.pathname.startsWith(prefix)||!method)return reply(404,'NOT_FOUND');
 if(request.method!==method)return reply(405,'METHOD_DENIED',{allow:method});
 if(u.pathname===prefix+'device-binding/exchange'){
  if(env.VIA_DEVICE_BROWSER_BINDING_ENABLED!=='true'||env.VIA_DEVICE_ENABLED!=='true')return reply(503,'DEVICE_BINDING_UNAVAILABLE');
  if(request.headers.has('authorization'))return reply(403,'ORIGIN_DENIED');
 }
 if(u.pathname.startsWith(prefix+'devices/revocation/')){
  if(env.VIA_DEVICE_REVOCATION_ENABLED!=='true')return reply(503,'DEVICE_REVOCATION_UNAVAILABLE');
  if(request.headers.has('authorization'))return reply(403,'ORIGIN_DENIED');
 }
 if(u.pathname.startsWith(prefix+'devices/enrollment/')){
  if(env.VIA_DEVICE_ENROLLMENT_ENABLED!=='true')return reply(503,'DEVICE_ENROLLMENT_UNAVAILABLE');
  if(request.headers.has('authorization'))return reply(403,'ORIGIN_DENIED');
 }
 if(request.headers.get('sec-fetch-site')==='cross-site'||(method==='POST'&&request.headers.get('origin')!==origin))return reply(403,'ORIGIN_DENIED');
 try{
  const headers=new Headers();
  for(const name of ['origin','content-type','content-length','sec-fetch-site']){const value=request.headers.get(name);if(value!==null)headers.set(name,value);}
  const cookie=identityCookies(request.headers.get('cookie'));if(cookie)headers.set('cookie',cookie);
  // Deliberately omit Authorization, legacy cookies, user/role and source headers.
  const upstream=await env.VIA_IDENTITY_SERVICE.fetch(new Request(request,{headers,redirect:'manual'}));
  if(!(upstream instanceof Response)||![200,400,401,403,404,405,409,429,503].includes(upstream.status)||!/^application\/json(?:\s*;|$)/i.test(upstream.headers.get('content-type')||''))return reply(503,'IDENTITY_UNAVAILABLE');
  const out=new Headers(safeHeaders);out.set('content-type','application/json; charset=utf-8');
  const set=upstream.headers.get('set-cookie');
  if(set!==null){
   const issue=/^__Host-via_session=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict$/;
   const bindingIssue=/^__Host-via_binding=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict$/;
   const clear='__Host-via_session=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0';
   if(upstream.status!==200||!((['password-totp','passkey/finish'].includes(u.pathname.slice(prefix.length))&&issue.test(set))||(u.pathname===prefix+'logout'&&set===clear)||(u.pathname===prefix+'device-binding/exchange'&&bindingIssue.test(set))))return reply(503,'IDENTITY_UNAVAILABLE');
   out.set('set-cookie',set);
  }
  if(upstream.status===200&&['password-totp','passkey/finish','logout','device-binding/exchange'].includes(u.pathname.slice(prefix.length))&&!set)return reply(503,'IDENTITY_UNAVAILABLE');
  return new Response(upstream.body,{status:upstream.status,headers:out});
 }catch{return reply(503,'IDENTITY_UNAVAILABLE');}
}
