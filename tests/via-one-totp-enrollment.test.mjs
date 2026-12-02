import {provisionSessionFixture} from './via-one-session-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createTotpEnrollment} from '../src/via-one/totp-enrollment.js';
import {createD1PasskeyCredentials} from '../src/via-one/d1-passkey-credentials.js';
import {createD1IdentityStore} from '../src/via-one/d1-identity-store.js';
import {createD1TotpReplay} from '../src/via-one/d1-totp-replay.js';
import {createD1TotpSecretStore,createTotpSecretVault} from '../src/via-one/totp-secret-vault.js';
import {hotp} from '../src/via-one/totp-authentication.js';
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const keys=createD1PasskeyCredentials(adapter,{rpID:'example.invalid'}),sessions=createD1IdentityStore(adapter),replay=createD1TotpReplay(adapter),store=createD1TotpSecretStore(adapter);
 let time=3000000,allowed=true,ctx={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'device',session_id:'session',approval_id:'approval',edition:'founder',method:'passkey',verified_at:time,temporary:false,approved:true};
 await provisionSessionFixture(adapter,ctx,{factor:null});
 await keys.register(ctx,{id:'passkey',userHandle:'handle',publicKey:new Uint8Array([1]),counter:0},time);
 await sessions.issue({...ctx,token_hash:'digest',authentication_id:'proof',credential_id:'passkey',credential_rp_id:'example.invalid',issued_at:time,expires_at:time+3600000});
 await replay.consume(ctx,'missing',0);await store.read(['tenant','owner','founder','missing']);
 const aes=await webcrypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 const config={activeKeyId:'v1',resolveKey:async()=>aes,cryptoProvider:webcrypto};
 const service=createTotpEnrollment({db:adapter,resolveEnrollment:async()=>ctx,reserveAttempt:async()=>allowed,now:()=>time,...config});
 const vault=createTotpSecretVault({store,...config});
 async function code(r){const secret=new URL(r.provisioning_uri).searchParams.get('secret');let n=0,bits=0,raw=[];for(const c of secret){n=(n<<5)|'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);bits+=5;if(bits>=8){bits-=8;raw.push((n>>>bits)&255);}}const key=await webcrypto.subtle.importKey('raw',new Uint8Array(raw),{name:'HMAC',hash:'SHA-1'},false,['sign']);return hotp(key,Math.floor(time/30000),{cryptoProvider:webcrypto});}
 return {db,keys,sessions,replay,service,vault,code,ctx,advance:n=>time+=n,change:p=>ctx={...ctx,...p},deny:()=>allowed=false};
}
test('provisioning URI, encrypted pending secret, verified activation and no reuse of first code',async t=>{const f=await fixture(t),r=await f.service.begin({});assert.match(r.provisioning_uri,/^otpauth:\/\/totp\//);assert.equal(new URL(r.provisioning_uri).searchParams.get('secret').length,32);assert.equal(await f.vault.load(f.ctx,r.factor_id),null);const code=await f.code(r);assert.equal((await f.service.confirm({},{factor_id:r.factor_id,code})).state,'activated');assert.ok(await f.vault.load(f.ctx,r.factor_id));assert.equal(await f.replay.consume(f.ctx,r.factor_id,100),false);await assert.rejects(f.service.confirm({},{factor_id:r.factor_id,code}));});
test('wrong code, changed owner or revoked session do not activate',async t=>{const f=await fixture(t),r=await f.service.begin({}),code=await f.code(r);const wrong=code==='000000'?'111111':'000000';await assert.rejects(f.service.confirm({},{factor_id:r.factor_id,code:wrong}),{code:'VIA_TOTP_ENROLL_CODE_DENIED'});f.change({owner_id:'other'});await assert.rejects(f.service.confirm({},{factor_id:r.factor_id,code}));f.change({owner_id:'owner'});await f.sessions.revoke('digest',3000000);await assert.rejects(f.service.confirm({},{factor_id:r.factor_id,code}));assert.equal(await f.vault.load(f.ctx,r.factor_id),null);});
test('expiry and temporary or unapproved session are refused',async t=>{const f=await fixture(t);for(const x of [{temporary:true},{temporary:false,approved:false}]){f.change(x);await assert.rejects(f.service.begin({}));}f.change({approved:true});const r=await f.service.begin({});f.advance(300000);await assert.rejects(f.service.confirm({},{factor_id:r.factor_id,code:await f.code(r)}));});
test('single activation under concurrent confirmation and no silent factor replacement',async t=>{const f=await fixture(t),r=await f.service.begin({}),code=await f.code(r);const results=await Promise.allSettled([1,2].map(()=>f.service.confirm({},{factor_id:r.factor_id,code})));assert.equal(results.filter(x=>x.status==='fulfilled').length,1);f.change({approval_id:'other'});await assert.rejects(f.service.begin({}));assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_totp_replay').get().n,1);});
test('rate limit and revoked originating passkey block enrollment',async t=>{const f=await fixture(t),r=await f.service.begin({}),code=await f.code(r);await f.keys.revoke(f.ctx,'passkey',3000000);await assert.rejects(f.service.confirm({},{factor_id:r.factor_id,code}));f.deny();await assert.rejects(f.service.begin({}),{code:'VIA_TOTP_ENROLL_RATE_DENIED'});});
