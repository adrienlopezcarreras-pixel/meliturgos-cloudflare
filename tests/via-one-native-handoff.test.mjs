import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createNativeHandoff} from '../src/via-one/native-handoff.js';
import {createD1IdentityStore} from '../src/via-one/d1-identity-store.js';
import {createD1LoginContext} from '../src/via-one/d1-login-context.js';
import {createIdentitySessions} from '../src/via-one/identity-sessions.js';
import {provisionSessionFixture} from './via-one-session-fixtures.mjs';
const verifier='a'.repeat(64),challenge=createHash('sha256').update(verifier).digest('hex');
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const c={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'device',edition:'founder',method:'password_totp',temporary:true};let time=3000000,approve=async()=>true,allowed=true;const now=()=>time;
 const {replay}=await provisionSessionFixture(adapter,c),ctx=createD1LoginContext(adapter,{now,cryptoProvider:webcrypto});await ctx.grant(c);
 const sessions=createIdentitySessions({store:createD1IdentityStore(adapter),verifyAuthentication:async()=>({...c,authentication_id:'proof',verified_at:now(),password_revision:1,totp_factor_id:'factor'}),checkMembership:ctx.checkMembership,now,cryptoProvider:webcrypto});const web=await sessions.issue({});
 const service=createNativeHandoff({db:adapter,resolveSession:sessions.resolve,authorizeHandoff:(...a)=>approve(...a),reserveAttempt:async()=>allowed,now,cryptoProvider:webcrypto});
 return {db,c,ctx,replay,sessions,web,service,advance:n=>time+=n,approve:f=>approve=f,deny:()=>allowed=false,issue:()=>service.issue({},web.token,{challenge}),exchange:code=>service.exchange({},{code,verifier})};
}
test('handoff has distinct token, hashed secrets and never grants execution',async t=>{const f=await fixture(t);let spec;f.approve(async(_,s)=>{spec=s;return true;});const i=await f.issue();assert.equal(spec.challenge,challenge);assert.equal(spec.session_id,f.web.session.session_id);assert.notEqual(f.db.prepare('SELECT code_hash FROM via_native_handoffs').get().code_hash,i.code);const n=await f.exchange(i.code);assert.notEqual(n.token,f.web.token);assert.equal(await f.sessions.resolve(n.token),null);assert.equal(await f.service.resolve(f.web.token),null);assert.deepEqual(await f.service.resolve(n.token),{edition:'founder',method:'password_totp',expires_at:3300000,temporary:true,identity_only:true,execution_authorized:false});assert.equal(await f.service.revoke(n.token),true);assert.equal(await f.service.resolve(n.token),null);assert.ok(await f.sessions.resolve(f.web.token));});
test('wrong verifier and concurrent replay never produce a second receipt',async t=>{const f=await fixture(t),i=await f.issue();assert.equal(await f.service.exchange({},{code:i.code,verifier:'b'.repeat(64)}),null);const r=await Promise.all([f.exchange(i.code),f.exchange(i.code)]);assert.equal(r.filter(Boolean).length,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_native_receipts').get().n,1);});
test('expired code and native identity expire independently',async t=>{const f=await fixture(t),i=await f.issue();f.advance(120000);assert.equal(await f.exchange(i.code),null);const j=await f.issue(),n=await f.exchange(j.code);assert.ok(n);f.advance(300000);assert.equal(await f.service.resolve(n.token),null);assert.ok(await f.sessions.resolve(f.web.token));});
test('parent session, membership and TOTP revocation invalidate native identity',async t=>{for(const kind of ['session','device','factor']){const f=await fixture(t),i=await f.issue(),n=await f.exchange(i.code),j=await f.issue();if(kind==='session')await f.sessions.revoke(f.web.token);if(kind==='device')await f.ctx.revokeMembership(f.c);if(kind==='factor')await f.replay.revoke(f.c,'factor');assert.equal(await f.service.resolve(n.token),null);assert.equal(await f.exchange(j.code),null);}});
test('approval and rate admission required, revocation during approval denies issue',async t=>{const f=await fixture(t);f.approve(async()=>false);assert.equal(await f.issue(),null);f.approve(async()=>{await f.sessions.revoke(f.web.token);return true;});assert.equal(await f.issue(),null);f.deny();assert.equal(await f.issue(),null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_native_handoffs').get().n,0);});
test('native HTTP exchange, status and revoke use only the distinct receipt',async t=>{
 const {createNativeHandoffHttp}=await import('../src/via-one/native-handoff-http.js');const f=await fixture(t),i=await f.issue(),origin='https://identity.invalid',base=origin+'/api/via-one/native/v1/';
 const h=createNativeHandoffHttp({origin,service:f.service,reserveAttempt:async()=>true,now:()=>3000000});
 const post=(route,b,headers={})=>h(new Request(base+route,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(b)}));const status=token=>h(new Request(base+'status',{headers:{authorization:'Bearer '+token}}));
 assert.equal((await post('issue',{challenge})).status,404);assert.equal((await post('exchange',{code:i.code,verifier},{cookie:'x=1'})).status,403);assert.equal((await post('exchange',{code:i.code,verifier},{origin})).status,403);assert.equal((await status(f.web.token)).status,403);
 const res=await post('exchange',{code:i.code,verifier});assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');const n=await res.json();assert.equal(n.identity_only,true);assert.equal(n.execution_authorized,false);assert.equal((await post('exchange',{code:i.code,verifier})).status,403);
 const s=await status(n.token);assert.equal(s.status,200);assert.deepEqual((await s.json()).identity,{edition:'founder',method:'password_totp',expires_at:3300000,temporary:true,identity_only:true,execution_authorized:false});
 assert.equal((await post('revoke',{}, {authorization:'Bearer '+n.token})).status,200);assert.equal((await status(n.token)).status,403);assert.ok(await f.sessions.resolve(f.web.token));
});
test('native HTTP refuses bad requests and rate denial before exchange',async t=>{
 const {createNativeHandoffHttp}=await import('../src/via-one/native-handoff-http.js');const f=await fixture(t),i=await f.issue(),origin='https://identity.invalid',base=origin+'/api/via-one/native/v1/';let allow=false;
 const h=createNativeHandoffHttp({origin,service:f.service,reserveAttempt:async()=>allow,now:()=>3000000});const post=(b,headers={})=>h(new Request(base+'exchange',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(b)}));
 assert.equal((await post({code:i.code,verifier})).status,403);allow=true;assert.equal((await post({code:i.code,verifier,extra:true})).status,400);assert.equal((await post({code:i.code,verifier:'a'.repeat(3000)})).status,400);assert.equal((await post({code:i.code,verifier},{authorization:'Bearer '+f.web.token})).status,403);assert.equal((await post({code:i.code,verifier},{'sec-fetch-site':'same-origin'})).status,403);assert.equal((await post({code:i.code,verifier})).status,200);
});
test('isolated Worker mount routes native receipts only to dedicated opt-in service',async t=>{
 const {createNativeHandoffHttp}=await import('../src/via-one/native-handoff-http.js');const {maybeHandleViaIdentity}=await import('../src/via-one/identity-mount.js');const f=await fixture(t),i=await f.issue(),origin='https://identity.invalid',base=origin+'/api/via-one/native/v1/';
 const native=createNativeHandoffHttp({origin,service:f.service,reserveAttempt:async()=>true,now:()=>3000000});let calls=0;
 const env={VIA_IDENTITY_ORIGIN:origin,MEL_PUBLIC_ORIGIN:'https://mel.invalid',VIA_IDENTITY_ENABLED:'true',VIA_IDENTITY_SERVICE:{fetch:async()=>{throw Error('wrong service');}},VIA_NATIVE_ENABLED:'true',VIA_NATIVE_SERVICE:{fetch:async request=>{calls++;assert.equal(request.headers.has('x-user'),false);return native(request);}}};
 const exchange=(headers={})=>new Request(base+'exchange',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({code:i.code,verifier})});
 assert.equal((await maybeHandleViaIdentity(exchange(),{...env,VIA_NATIVE_ENABLED:'false'})).status,503);assert.equal((await maybeHandleViaIdentity(exchange({cookie:'x=1'}),env)).status,403);assert.equal((await maybeHandleViaIdentity(exchange({origin}),env)).status,403);assert.equal(calls,0);
 const res=await maybeHandleViaIdentity(exchange({'x-user':'owner'}),env);assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');const n=await res.json();
 const status=(token,url=base+'status')=>new Request(url,{headers:{authorization:'Bearer '+token}});assert.equal((await maybeHandleViaIdentity(status(n.token,'https://mel.invalid/api/via-one/native/v1/status'),env)).status,404);assert.equal((await maybeHandleViaIdentity(status(n.token),env)).status,200);
 const bad={...env,VIA_NATIVE_SERVICE:{fetch:async()=>Response.json({ok:true},{headers:{'set-cookie':'bad=1'}})}};assert.equal((await maybeHandleViaIdentity(status(n.token),bad)).status,503);
 assert.equal((await maybeHandleViaIdentity(new Request(base+'issue',{method:'POST'}),env)).status,404);assert.equal(calls,2);
});
