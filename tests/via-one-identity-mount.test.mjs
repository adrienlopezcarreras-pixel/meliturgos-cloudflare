import test from 'node:test';
import assert from 'node:assert/strict';
import {maybeHandleViaIdentity} from '../src/via-one/identity-mount.js';
import {createIdentityHttp} from '../src/via-one/identity-http.js';
const origin='https://identity.example.invalid',legacy='https://mel.example.invalid',prefix='/api/via-one/identity/v1/',token='a'.repeat(64);
const env={VIA_IDENTITY_ENABLED:'true',VIA_IDENTITY_ORIGIN:origin,MEL_PUBLIC_ORIGIN:legacy};
function req(path,{host=origin,method='GET',headers={},body}={}){return new Request(host+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});}
test('legacy MEL untouched and reserved identity paths fail closed without configuration',async()=>{
 assert.equal(await maybeHandleViaIdentity(req('/api/chat',{host:legacy}),{}),null);
 assert.equal((await maybeHandleViaIdentity(req('/via-one/login',{host:legacy}),{})).status,404);
 assert.equal((await maybeHandleViaIdentity(req('/via-one/login'),env)).status,503);
 assert.equal((await maybeHandleViaIdentity(req('/api/chat'),env)).status,404);
 assert.equal(await maybeHandleViaIdentity(req('/api/chat',{host:legacy}),{...env,VIA_IDENTITY_ORIGIN:legacy}),null);
 assert.equal((await maybeHandleViaIdentity(req('/via-one/login',{host:legacy}),{...env,VIA_IDENTITY_ORIGIN:legacy})).status,404);
});
test('page uses original strict CSP and never delegates assets',async()=>{
 const e={...env,VIA_IDENTITY_SERVICE:{fetch(){throw Error('not called');}}};
 const r=await maybeHandleViaIdentity(req('/via-one/login'),e);assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/script-src 'self'/);assert.doesNotMatch(r.headers.get('content-security-policy'),/unsafe-inline/);assert.match(await r.text(),/VIA ONE/);
 assert.equal((await maybeHandleViaIdentity(req('/via-one/login?next=evil'),e)).status,403);
 assert.equal((await maybeHandleViaIdentity(req('/api/permissions/v1/authorize'),e)).status,404);
});
test('only exact API methods and same-origin mutations reach service',async()=>{
 let calls=0;const e={...env,VIA_IDENTITY_SERVICE:{fetch(){calls++;return Response.json({ok:true});}}};
 for(const [path,options,status] of [[prefix+'unknown',{},404],[prefix+'password-totp',{},405],[prefix+'password-totp',{method:'POST',body:{}},403],[prefix+'session',{headers:{'sec-fetch-site':'cross-site'}},403],[prefix+'session?x=1',{},403]])assert.equal((await maybeHandleViaIdentity(req(path,options),e)).status,status);
 assert.equal(calls,0);
});
test('service receives only allowlisted headers and the isolated cookie',async()=>{
 let seen;const e={...env,VIA_IDENTITY_SERVICE:{async fetch(r){seen=r;return Response.json({ok:true},{headers:{'x-secret':'private','access-control-allow-origin':'*'}});}}};
 const r=await maybeHandleViaIdentity(req(prefix+'session',{headers:{authorization:'Bearer legacy','x-owner':'other','cf-connecting-ip':'fixture',cookie:'legacy=private; __Host-via_session='+token}}),e);
 assert.equal(r.status,200);assert.deepEqual([...seen.headers],[['cookie','__Host-via_session='+token]]);assert.equal(r.headers.get('x-secret'),null);assert.equal(r.headers.get('access-control-allow-origin'),null);
 assert.equal((await maybeHandleViaIdentity(req(prefix+'session',{headers:{cookie:'__Host-via_session='+token+'; __Host-via_session='+token}}),e)).status,503);
});
test('reject redirects, unexpected cookies, non-JSON and missing success cookie',async()=>{
 const request=()=>req(prefix+'password-totp',{method:'POST',headers:{origin,'content-type':'application/json'},body:{password:'fixture',code:'123456'}});
 for(const upstream of [()=>Response.redirect('https://evil.invalid'),()=>Response.json({ok:true},{headers:{'set-cookie':'legacy=bad'}}),()=>new Response('<html>bad'),()=>Response.json({ok:true}),()=>{throw Error('offline');}]){
  const r=await maybeHandleViaIdentity(request(),{...env,VIA_IDENTITY_SERVICE:{fetch:upstream}});assert.equal(r.status,503);assert.equal(r.headers.get('set-cookie'),null);assert.equal(r.headers.get('location'),null);
 }
});
test('mounted page and identity HTTP contract login, lookup, logout',async()=>{
 let active=false;const sessions={async issue(e){assert.equal(e.method,'password_totp');active=true;return {token,session:{edition:'founder',method:'password_totp',temporary:true,expires_at:900000}};},async resolve(t){return active&&t===token?{edition:'founder',method:'password_totp',temporary:true,expires_at:900000}:null;},async revoke(t){if(t!==token)return false;active=false;return true;}};
 const handler=createIdentityHttp({origin,sessions,passkeys:{async begin(){return {challenge_id:token,options:{challenge:'fixture'}};}},reservePasskeyAttempt:async()=>true});
 const e={...env,VIA_IDENTITY_SERVICE:{fetch:handler}};
 const post=(path,body,cookie)=>req(prefix+path,{method:'POST',headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{})},body});
 const login=await maybeHandleViaIdentity(post('password-totp',{password:'fixture',code:'123456'}),e);assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];assert.equal(cookie,'__Host-via_session='+token);
 assert.equal((await maybeHandleViaIdentity(req(prefix+'session',{headers:{cookie}}),e)).status,200);
 const logout=await maybeHandleViaIdentity(post('logout',{},cookie),e);assert.equal(logout.status,200);assert.match(logout.headers.get('set-cookie'),/Max-Age=0/);
 assert.equal((await maybeHandleViaIdentity(req(prefix+'session',{headers:{cookie}}),e)).status,401);
});
