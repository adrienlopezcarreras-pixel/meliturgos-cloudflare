import {provisionSessionFixture} from './via-one-session-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
import {createD1PasskeyCredentials} from '../src/via-one/d1-passkey-credentials.js';
import {createD1IdentityStore} from '../src/via-one/d1-identity-store.js';
import {createIdentitySessions} from '../src/via-one/identity-sessions.js';
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const rpID='example.invalid',now=()=>1000000;
 const c={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'device',edition:'founder'};
 const credentials=createD1PasskeyCredentials(adapter,{rpID}),store=createD1IdentityStore(adapter);
 await provisionSessionFixture(adapter,c);
 for(const id of ['key-a','key-b'])await credentials.register(c,{id,userHandle:'handle',publicKey:new Uint8Array([1,2]),counter:0},now());
 let callback=null;
 const service=createIdentitySessions({store,verifyAuthentication:async x=>x,checkMembership:async()=>{if(callback)await callback();return true;},cryptoProvider:webcrypto,now});
 const proof={...c,method:'passkey',credential_id:'key-a',credential_rp_id:rpID,authentication_id:'proof-a',verified_at:now(),temporary:true};
 return {db,credentials,service,proof,c,now,onMembership:f=>callback=f};
}
test('revoked key invalidates every linked session but not other factors',async t=>{
 const f=await fixture(t);const a=await f.service.issue(f.proof),b=await f.service.issue({...f.proof,authentication_id:'proof-b',device_id:'other-device'});
 const other=await f.service.issue({...f.proof,credential_id:'key-b',authentication_id:'proof-c'});
 const password=await f.service.issue({...f.proof,method:'password_totp',credential_id:null,credential_rp_id:null,password_revision:1,totp_factor_id:'factor',authentication_id:'proof-d'});
 assert.equal(await f.credentials.revoke(f.c,'key-a',f.now()),true);
 for(const x of [a,b])assert.equal(await f.service.resolve(x.token),null);
 for(const x of [other,password])assert.ok(await f.service.resolve(x.token));
 assert.equal(await f.service.revoke(a.token),true);
});
test('revocation after authentication but before insert blocks issuance',async t=>{
 const f=await fixture(t);f.onMembership(()=>f.credentials.revoke(f.c,'key-a',f.now()));
 await assert.rejects(f.service.issue(f.proof),{code:'VIA_SESSION_ISSUE_DENIED'});
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM via_identity_sessions_v3').get().n,0);
});
test('revocation during session resolution is checked again',async t=>{
 const f=await fixture(t),r=await f.service.issue(f.proof);
 f.onMembership(()=>f.credentials.revoke(f.c,'key-a',f.now()));
 assert.equal(await f.service.resolve(r.token),null);
});
test('wrong account edition RP or missing credential cannot issue',async t=>{
 const f=await fixture(t);
 for(const change of [{owner_id:'other'},{tenant_id:'other'},{edition:'commercial'},{credential_rp_id:'other.invalid'},{credential_id:'missing'}])await assert.rejects(f.service.issue({...f.proof,...change}),{code:'VIA_SESSION_ISSUE_DENIED'});
 await assert.rejects(f.service.issue({...f.proof,credential_id:null}),{code:'VIA_SESSION_FACTOR_INVALID'});
 await assert.rejects(f.service.issue({...f.proof,method:'password_totp'}),{code:'VIA_SESSION_FACTOR_INVALID'});
});
test('legacy v1 token is not accepted by v3',async t=>{
 const f=await fixture(t);f.db.exec('CREATE TABLE via_identity_sessions(token_hash TEXT PRIMARY KEY)');
 const token='a'.repeat(64),hash=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
 f.db.prepare('INSERT INTO via_identity_sessions VALUES (?)').run(hash);
 assert.equal(await f.service.resolve(token),null);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM via_identity_sessions').get().n,1);
});
test('account disable invalidates passkey sessions even if membership port still allows',async t=>{
 const f=await fixture(t),r=await f.service.issue(f.proof);
 f.db.prepare('UPDATE via_identity_accounts SET disabled_at=1 WHERE tenant_id=? AND owner_id=? AND edition=?').run(f.c.tenant_id,f.c.owner_id,f.c.edition);
 assert.equal(await f.service.resolve(r.token),null);await assert.rejects(f.service.issue({...f.proof,authentication_id:'disabled'}),{code:'VIA_SESSION_ISSUE_DENIED'});
});
