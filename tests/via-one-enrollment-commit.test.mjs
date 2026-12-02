import {provisionSessionFixture} from './via-one-session-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createD1EnrollmentCommit} from '../src/via-one/d1-enrollment-commit.js';
import {createD1PasskeyCredentials} from '../src/via-one/d1-passkey-credentials.js';
import {createD1PasskeyChallenges} from '../src/via-one/d1-passkey-challenges.js';
import {createD1IdentityStore} from '../src/via-one/d1-identity-store.js';
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const rpID='example.invalid';let time=1000;
 const c={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'device',session_id:'session',approval_id:'approval',edition:'founder',method:'passkey',verified_at:1000,user_handle:'A'.repeat(43),purpose:'passkey_enrollment'};
 const keys=createD1PasskeyCredentials(adapter,{rpID}),challenges=createD1PasskeyChallenges(adapter),sessions=createD1IdentityStore(adapter);
 await provisionSessionFixture(adapter,c,{factor:null});
 await keys.register(c,{id:'old-key',userHandle:c.user_handle,publicKey:new Uint8Array([1]),counter:0},1000);
 await sessions.issue({...c,token_hash:'digest',authentication_id:'proof',credential_id:'old-key',credential_rp_id:rpID,issued_at:1000,expires_at:3601000,temporary:false});
 const store=createD1EnrollmentCommit(adapter,{rpID,now:()=>time});
 async function challenge(ctx=c,n='a'){const row={challenge_id:n.repeat(64),challenge:n.repeat(43),context:ctx,issued_at:time,expires_at:time+120000};await challenges.create(row);await challenges.consume(row.challenge_id,ctx,time);return {context:ctx,challenge_id:row.challenge_id,expires_at:row.expires_at,credential:{id:'new-key',userHandle:ctx.user_handle,publicKey:new Uint8Array([2]),counter:0}};}
 return {db,c,keys,sessions,store,challenge,advance:n=>time+=n};
}
test('atomic registration and one-time approval across challenges',async t=>{const f=await fixture(t);assert.equal(await f.store.approve(f.c),true);const a=await f.challenge(),b=await f.challenge(f.c,'b');b.credential.id='second-key';const r=await Promise.all([f.store.commitRegistration(a),f.store.commitRegistration(b)]);assert.equal(r.filter(Boolean).length,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_enrollment_receipts').get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_passkey_credentials').get().n,2);});
test('revoked approval, session or signing key blocks write',async t=>{for(const kind of ['approval','session','key']){const f=await fixture(t);await f.store.approve(f.c);const a=await f.challenge();if(kind==='approval')await f.store.revoke(f.c);if(kind==='session')await f.sessions.revoke('digest',1000);if(kind==='key')await f.keys.revoke(f.c,'old-key',1000);assert.equal(await f.store.commitRegistration(a),false);assert.equal(await f.keys.find(f.c,'new-key'),null);}});
test('wrong scope and absent approval do not register',async t=>{const f=await fixture(t);const a=await f.challenge();assert.equal(await f.store.commitRegistration(a),false);await f.store.approve(f.c);assert.equal(await f.store.commitRegistration({...a,context:{...f.c,device_id:'other'}}),false);assert.equal(await f.store.commitRegistration(a),true);});
test('expired or unconsumed challenge denied',async t=>{const f=await fixture(t);await f.store.approve(f.c);const a=await f.challenge();f.db.prepare('UPDATE via_passkey_challenges SET consumed_at=NULL').run();assert.equal(await f.store.commitRegistration(a),false);f.db.prepare('UPDATE via_passkey_challenges SET consumed_at=1000').run();f.advance(120000);assert.equal(await f.store.commitRegistration(a),false);});
test('duplicate credential does not burn approval',async t=>{const f=await fixture(t);await f.store.approve(f.c);const a=await f.challenge();assert.equal(await f.store.commitRegistration({...a,credential:{...a.credential,id:'old-key'}}),false);assert.equal(await f.store.commitRegistration(a),true);});
test('failed registry insertion rolls back the enrollment receipt',async t=>{const f=await fixture(t);await f.store.approve(f.c);const a=await f.challenge();f.db.exec("CREATE TRIGGER reject_test_key BEFORE INSERT ON via_passkey_credentials WHEN NEW.credential_id='new-key' BEGIN SELECT RAISE(ABORT,'test failure'); END");await assert.rejects(f.store.commitRegistration(a));assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_enrollment_receipts').get().n,0);assert.equal(await f.keys.find(f.c,'new-key'),null);f.db.exec('DROP TRIGGER reject_test_key');assert.equal(await f.store.commitRegistration(a),true);});
test('fresh challenge cannot extend expired authentication consent',async t=>{const f=await fixture(t);await f.store.approve(f.c);f.advance(299999);const a=await f.challenge();f.advance(1);assert.equal(await f.store.commitRegistration(a),false);assert.equal(await f.keys.find(f.c,'new-key'),null);});
