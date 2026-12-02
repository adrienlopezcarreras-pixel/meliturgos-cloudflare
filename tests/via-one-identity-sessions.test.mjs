import {provisionSessionFixture} from './via-one-session-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto,createHash} from 'node:crypto';
import {createIdentitySessions} from '../src/via-one/identity-sessions.js';
import {createD1IdentityStore} from '../src/via-one/d1-identity-store.js';

async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const store=createD1IdentityStore(adapter);
 let time=1000000,member=true,lookup=null;
 const service=createIdentitySessions({store,cryptoProvider:webcrypto,now:()=>time,verifyAuthentication:async x=>x,checkMembership:async p=>{if(lookup)await lookup();return member}});
 const proof={authentication_id:'proof-a',tenant_id:'tenant-a',workspace_id:'workspace-a',owner_id:'owner-a',device_id:'device-a',edition:'founder',method:'password_totp',password_revision:1,totp_factor_id:'factor',verified_at:time,temporary:true};
 await provisionSessionFixture(adapter,proof);
 await provisionSessionFixture(adapter,{...proof,tenant_id:'tenant-b',owner_id:'owner-b',edition:'commercial'},{handle:'B'.repeat(42)+'A'});
 return {db,store,service,proof,advance:n=>time+=n,deny:()=>member=false,onLookup:f=>lookup=f};
}
test('real opaque token, hashed storage and scoped resolution',async t=>{
 const f=await fixture(t),r=await f.service.issue(f.proof);
 assert.match(r.token,/^[a-f0-9]{64}$/);
 const row=f.db.prepare('SELECT * FROM via_identity_sessions_v3').get();
 assert.equal(row.token_hash,createHash('sha256').update(r.token).digest('hex'));
 assert.notEqual(row.token_hash,r.token);assert.equal(r.session.expires_at-r.session.issued_at,900000);
 assert.equal(r.session.tenant_id,'tenant-a');assert.equal(r.session.device_id,'device-a');
 assert.deepEqual(await f.service.resolve(r.token),r.session);
 assert.equal(await f.service.resolve('0'.repeat(64)),null);
});
test('parallel replay allows exactly one issuance',async t=>{
 const f=await fixture(t),results=await Promise.allSettled([f.service.issue(f.proof),f.service.issue(f.proof)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM via_identity_sessions_v3').get().n,1);
});
test('expired, revoked, or membership withdrawn sessions fail',async t=>{
 const f=await fixture(t),a=await f.service.issue(f.proof);
 assert.equal(await f.service.revoke(a.token),true);
 assert.equal(await f.service.revoke(a.token),false);
 assert.equal(await f.service.resolve(a.token),null);
 const b=await f.service.issue({...f.proof,authentication_id:'proof-b'});
 f.advance(900000);assert.equal(await f.service.resolve(b.token),null);
 const c=await f.service.issue({...f.proof,authentication_id:'proof-c',verified_at:f.proof.verified_at+900000});
 f.deny();assert.equal(await f.service.resolve(c.token),null);
});
test('revocation during membership lookup is rechecked',async t=>{
 const f=await fixture(t),a=await f.service.issue(f.proof);
 f.onLookup(()=>f.service.revoke(a.token));
 assert.equal(await f.service.resolve(a.token),null);
});
test('invalid authentication and membership fail before insert',async t=>{
 const f=await fixture(t);
 for(const proof of [null,{...f.proof,method:'legacy_founder'},{...f.proof,verified_at:1},{...f.proof,device_id:'*'}])await assert.rejects(f.service.issue(proof));
 f.deny();await assert.rejects(f.service.issue(f.proof),{code:'VIA_SESSION_MEMBERSHIP_DENIED'});
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='via_identity_sessions_v3'").get().n,0);
});
test('separate commercial and founder contexts, no legacy credential',async t=>{
 const f=await fixture(t),a=await f.service.issue(f.proof);
 const b=await f.service.issue({...f.proof,authentication_id:'proof-b',tenant_id:'tenant-b',workspace_id:'workspace-b',owner_id:'owner-b',edition:'commercial',method:'password_totp',temporary:false});
 assert.notEqual(a.token,b.token);
 assert.equal((await f.service.resolve(a.token)).owner_id,'owner-a');
 assert.equal((await f.service.resolve(b.token)).owner_id,'owner-b');
 assert.equal(b.session.expires_at-b.session.issued_at,3600000);
});
test('password revision changes invalidate issued tokens and stale proofs',async t=>{
 const f=await fixture(t),a=await f.service.issue(f.proof);
 f.db.prepare('UPDATE via_identity_accounts SET revision=revision+1 WHERE tenant_id=? AND owner_id=? AND edition=?').run(f.proof.tenant_id,f.proof.owner_id,f.proof.edition);
 assert.equal(await f.service.resolve(a.token),null);
 await assert.rejects(f.service.issue({...f.proof,authentication_id:'stale'}),{code:'VIA_SESSION_ISSUE_DENIED'});
 const fresh=await f.service.issue({...f.proof,authentication_id:'fresh',password_revision:2});assert.ok(await f.service.resolve(fresh.token));
});
test('revoked TOTP factor rejects prior sessions and in-flight proof',async t=>{
 const f=await fixture(t),a=await f.service.issue(f.proof);
 f.onLookup(()=>{f.db.prepare('UPDATE via_totp_replay SET revoked=1 WHERE tenant_id=? AND owner_id=? AND edition=? AND factor_id=?').run(f.proof.tenant_id,f.proof.owner_id,f.proof.edition,'factor');});
 assert.equal(await f.service.resolve(a.token),null);
 await assert.rejects(f.service.issue({...f.proof,authentication_id:'stale'}),{code:'VIA_SESSION_ISSUE_DENIED'});
});
test('disabled account cannot issue or resolve even with a valid second factor',async t=>{
 const f=await fixture(t),a=await f.service.issue(f.proof);
 f.db.prepare('UPDATE via_identity_accounts SET disabled_at=1 WHERE tenant_id=? AND owner_id=? AND edition=?').run(f.proof.tenant_id,f.proof.owner_id,f.proof.edition);
 assert.equal(await f.service.resolve(a.token),null);
 await assert.rejects(f.service.issue({...f.proof,authentication_id:'stale'}),{code:'VIA_SESSION_ISSUE_DENIED'});
});
test('unbound proof and legacy v2 token cannot be accepted',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.service.issue({...f.proof,totp_factor_id:null}),{code:'VIA_SESSION_FACTOR_INVALID'});
 await assert.rejects(f.service.issue({...f.proof,password_revision:null}),{code:'VIA_SESSION_FACTOR_INVALID'});
 const token='a'.repeat(64),digest=createHash('sha256').update(token).digest('hex');
 f.db.exec('CREATE TABLE via_identity_sessions_v2(token_hash TEXT PRIMARY KEY)');f.db.prepare('INSERT INTO via_identity_sessions_v2 VALUES (?)').run(digest);
 assert.equal(await f.service.resolve(token),null);
});
