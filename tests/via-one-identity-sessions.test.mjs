import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto,createHash} from 'node:crypto';
import {createIdentitySessions} from '../src/via-one/identity-sessions.js';
import {createD1IdentityStore} from '../src/via-one/d1-identity-store.js';

function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},first(){return stmt.get(...args)??null}}}}}};
 const store=createD1IdentityStore(adapter);
 let time=1000000,member=true,lookup=null;
 const service=createIdentitySessions({store,cryptoProvider:webcrypto,now:()=>time,verifyAuthentication:async x=>x,checkMembership:async p=>{if(lookup)await lookup();return member}});
 const proof={authentication_id:'proof-a',tenant_id:'tenant-a',workspace_id:'workspace-a',owner_id:'owner-a',device_id:'device-a',edition:'founder',method:'password_totp',verified_at:time,temporary:true};
 return {db,store,service,proof,advance:n=>time+=n,deny:()=>member=false,onLookup:f=>lookup=f};
}
test('real opaque token, hashed storage and scoped resolution',async t=>{
 const f=fixture(t),r=await f.service.issue(f.proof);
 assert.match(r.token,/^[a-f0-9]{64}$/);
 const row=f.db.prepare('SELECT * FROM via_identity_sessions_v2').get();
 assert.equal(row.token_hash,createHash('sha256').update(r.token).digest('hex'));
 assert.notEqual(row.token_hash,r.token);assert.equal(r.session.expires_at-r.session.issued_at,900000);
 assert.equal(r.session.tenant_id,'tenant-a');assert.equal(r.session.device_id,'device-a');
 assert.deepEqual(await f.service.resolve(r.token),r.session);
 assert.equal(await f.service.resolve('0'.repeat(64)),null);
});
test('parallel replay allows exactly one issuance',async t=>{
 const f=fixture(t),results=await Promise.allSettled([f.service.issue(f.proof),f.service.issue(f.proof)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM via_identity_sessions_v2').get().n,1);
});
test('expired, revoked, or membership withdrawn sessions fail',async t=>{
 const f=fixture(t),a=await f.service.issue(f.proof);
 assert.equal(await f.service.revoke(a.token),true);
 assert.equal(await f.service.revoke(a.token),false);
 assert.equal(await f.service.resolve(a.token),null);
 const b=await f.service.issue({...f.proof,authentication_id:'proof-b'});
 f.advance(900000);assert.equal(await f.service.resolve(b.token),null);
 const c=await f.service.issue({...f.proof,authentication_id:'proof-c',verified_at:f.proof.verified_at+900000});
 f.deny();assert.equal(await f.service.resolve(c.token),null);
});
test('revocation during membership lookup is rechecked',async t=>{
 const f=fixture(t),a=await f.service.issue(f.proof);
 f.onLookup(()=>f.service.revoke(a.token));
 assert.equal(await f.service.resolve(a.token),null);
});
test('invalid authentication and membership fail before insert',async t=>{
 const f=fixture(t);
 for(const proof of [null,{...f.proof,method:'legacy_founder'},{...f.proof,verified_at:1},{...f.proof,device_id:'*'}])await assert.rejects(f.service.issue(proof));
 f.deny();await assert.rejects(f.service.issue(f.proof),{code:'VIA_SESSION_MEMBERSHIP_DENIED'});
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='via_identity_sessions_v2'").get().n,0);
});
test('separate commercial and founder contexts, no legacy credential',async t=>{
 const f=fixture(t),a=await f.service.issue(f.proof);
 const b=await f.service.issue({...f.proof,authentication_id:'proof-b',tenant_id:'tenant-b',workspace_id:'workspace-b',owner_id:'owner-b',edition:'commercial',method:'password_totp',temporary:false});
 assert.notEqual(a.token,b.token);
 assert.equal((await f.service.resolve(a.token)).owner_id,'owner-a');
 assert.equal((await f.service.resolve(b.token)).owner_id,'owner-b');
 assert.equal(b.session.expires_at-b.session.issued_at,3600000);
});
