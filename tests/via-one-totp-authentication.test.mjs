import {provisionSessionFixture} from './via-one-session-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {hotp,createPasswordTotpAuthentication} from '../src/via-one/totp-authentication.js';
import {createD1TotpReplay} from '../src/via-one/d1-totp-replay.js';
import {createIdentitySessions} from '../src/via-one/identity-sessions.js';
import {createD1IdentityStore} from '../src/via-one/d1-identity-store.js';
const key=()=>webcrypto.subtle.importKey('raw',new TextEncoder().encode('12345678901234567890'),{name:'HMAC',hash:'SHA-1'},false,['sign']);
test('RFC 6238 SHA-1 published vectors',async()=>{
 const k=await key();for(const [sec,code] of [[59,'94287082'],[1111111109,'07081804'],[1111111111,'14050471'],[1234567890,'89005924'],[2000000000,'69279037'],[20000000000,'65353130']])assert.equal(await hotp(k,Math.floor(sec/30),{digits:8,cryptoProvider:webcrypto}),code);
});
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const replay=createD1TotpReplay(adapter),k=await key();let time=3000000,attempt=true,password=true,serial=0,loads=0;
 const c={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'device',edition:'founder',temporary:true};await provisionSessionFixture(adapter,c);
 const service=createPasswordTotpAuthentication({reserveAttempt:async()=>attempt,verifyPassword:async()=>password?{...c,authentication_id:'proof-'+(++serial),password_revision:1,verified_at:time}:null,loadFactor:async()=>{loads++;return {factor_id:'factor',active:true,key:k}},consumeStep:(c,f,s)=>replay.consume(c,f,s),cryptoProvider:webcrypto,now:()=>time});
 const code=await hotp(k,100,{cryptoProvider:webcrypto});return {db,adapter,replay,c,service,code,k,now:()=>time,advance:n=>time+=n,denyAttempt:()=>attempt=false,denyPassword:()=>password=false,loads:()=>loads};
}
test('attempt denial and bad password never load factor',async t=>{const f=await fixture(t);f.denyPassword();await assert.rejects(f.service.verify({}, {password:'fixture',code:f.code}),{code:'VIA_TOTP_PASSWORD_DENIED'});f.denyAttempt();await assert.rejects(f.service.verify({}, {password:'fixture',code:f.code}),{code:'VIA_TOTP_ATTEMPT_DENIED'});assert.equal(f.loads(),0);});
test('valid code yields one proof under concurrent requests',async t=>{const f=await fixture(t);const r=await Promise.allSettled([1,2].map(()=>f.service.verify({}, {password:'fixture',code:f.code})));assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(r.find(x=>x.status==='fulfilled').value.method,'password_totp');});
test('code outside accepted time window is rejected',async t=>{const f=await fixture(t);f.advance(60000);await assert.rejects(f.service.verify({}, {password:'fixture',code:f.code}),{code:'VIA_TOTP_CODE_DENIED'});});
test('scope isolation, monotone consumption and revocation',async t=>{const f=await fixture(t);assert.equal(await f.replay.consume({...f.c,owner_id:'other'},'factor',100),false);assert.equal(await f.replay.consume(f.c,'factor',100),true);assert.equal(await f.replay.consume(f.c,'factor',99),false);assert.equal(await f.replay.revoke(f.c,'factor'),true);assert.equal(await f.replay.activate(f.c,'factor'),false);assert.equal(await f.replay.consume(f.c,'factor',101),false);});
test('password and real TOTP verification create a revocable session',async t=>{const f=await fixture(t);const sessions=createIdentitySessions({store:createD1IdentityStore(f.adapter),verifyAuthentication:e=>f.service.verify({},e),checkMembership:async()=>true,cryptoProvider:webcrypto,now:f.now});const r=await sessions.issue({password:'fixture',code:f.code});assert.equal((await sessions.resolve(r.token)).method,'password_totp');await assert.rejects(sessions.issue({password:'fixture',code:f.code}),{code:'VIA_TOTP_REPLAY_OR_REVOKED'});assert.equal(await sessions.revoke(r.token),true);assert.equal(await sessions.resolve(r.token),null);});
