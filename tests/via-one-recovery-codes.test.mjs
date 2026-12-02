import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createRecoveryCodes} from '../src/via-one/recovery-codes.js';
import {createD1IdentityStore} from '../src/via-one/d1-identity-store.js';
import {createD1PasskeyCredentials} from '../src/via-one/d1-passkey-credentials.js';
import {createD1IdentityAccounts} from '../src/via-one/d1-identity-accounts.js';
import {provisionSessionFixture} from './via-one-session-fixtures.mjs';
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 let time=3000000,allowed=true,passwordOK=true,serial=0,revision=1;
 let c={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'device',edition:'founder',session_id:'session',approval_id:'approval',approved:true,temporary:false,method:'passkey',verified_at:time};
 await provisionSessionFixture(adapter,c);
 const accounts=createD1IdentityAccounts(adapter),keys=createD1PasskeyCredentials(adapter,{rpID:'example.invalid'}),sessions=createD1IdentityStore(adapter);
 await keys.register(c,{id:'key',userHandle:'handle',publicKey:new Uint8Array([1]),counter:0},time);
 assert.equal(await sessions.issue({...c,authentication_id:'initial',token_hash:'digest',credential_id:'key',credential_rp_id:'example.invalid',issued_at:time,expires_at:time+3600000}),true);
 const service=createRecoveryCodes({db:adapter,resolveEnrollment:async()=>c,verifyPassword:async()=>passwordOK?{...c,password_revision:revision,authentication_id:'proof-'+(++serial),verified_at:time}:null,reserveAttempt:async()=>allowed,cryptoProvider:webcrypto,now:()=>time});
 return {db,adapter,service,keys,sessions,accounts,c,change:x=>c={...c,...x},advance:n=>time+=n,deny:()=>allowed=false,badPassword:()=>passwordOK=false};
}
test('eight independent codes stored as digests, no session emitted',async t=>{const f=await fixture(t),r=await f.service.generate({});assert.equal(r.codes.length,8);assert.equal(new Set(r.codes).size,8);const row=f.db.prepare('SELECT codes_json FROM via_recovery_batches').get();assert.equal(Object.keys(JSON.parse(row.codes_json)).length,8);for(const code of r.codes){assert.match(code,/^[A-F0-9]{4}(?:-[A-F0-9]{4}){7}$/);assert.ok(!row.codes_json.includes(code.replaceAll('-','').toLowerCase()));}const receipt=await f.service.consume({},{password:'fixture',code:r.codes[0]});assert.equal(receipt.session_issued,false);assert.equal(receipt.execution_authorized,false);assert.equal(Object.keys(JSON.parse(f.db.prepare('SELECT codes_json FROM via_recovery_batches').get().codes_json)).length,7);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_identity_sessions_v3').get().n,1);});
test('concurrent consumption permits only one receipt',async t=>{const f=await fixture(t),r=await f.service.generate({});const attempts=await Promise.allSettled([1,2].map(()=>f.service.consume({},{password:'fixture',code:r.codes[0]})));assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_recovery_receipts').get().n,1);});
test('rotation invalidates previous batch and approval is single use',async t=>{const f=await fixture(t),a=await f.service.generate({});await assert.rejects(f.service.generate({}));f.change({approval_id:'new'});const b=await f.service.generate({});await assert.rejects(f.service.consume({},{password:'fixture',code:a.codes[0]}),{code:'VIA_RECOVERY_CODE_DENIED'});assert.equal((await f.service.consume({},{password:'fixture',code:b.codes[0]})).state,'recovery_code_consumed');});
test('wrong account and stale password revision deny consumption',async t=>{const f=await fixture(t),r=await f.service.generate({});f.change({owner_id:'other'});await assert.rejects(f.service.consume({},{password:'fixture',code:r.codes[0]}),{code:'VIA_RECOVERY_CODE_DENIED'});f.change({owner_id:'owner'});f.db.prepare('UPDATE via_identity_accounts SET revision=2').run();await assert.rejects(f.service.consume({},{password:'fixture',code:r.codes[0]}),{code:'VIA_RECOVERY_CODE_DENIED'});});
test('temporary, stale, unapproved and revoked passkey cannot generate',async t=>{const f=await fixture(t);for(const x of [{temporary:true},{temporary:false,approved:false},{approved:true,verified_at:0}]){f.change(x);await assert.rejects(f.service.generate({}));}f.change({verified_at:3000000});await f.keys.revoke(f.c,'key',3000000);await assert.rejects(f.service.generate({}));assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_recovery_batches').get().n,0);});
test('invalid password, rate denial and account disable never consume code',async t=>{const f=await fixture(t),r=await f.service.generate({});await f.accounts.disable(f.c,3000000);await assert.rejects(f.service.consume({},{password:'fixture',code:r.codes[0]}));f.badPassword();await assert.rejects(f.service.consume({},{password:'wrong',code:r.codes[0]}));f.deny();await assert.rejects(f.service.consume({},{password:'fixture',code:r.codes[0]}),{code:'VIA_RECOVERY_RATE_DENIED'});assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_recovery_receipts').get().n,0);});
test('real password verifier and persistent rate limit gate recovery',async t=>{
 const {hashPassword}=await import('../src/via-one/node-password-verifier.js');
 const {createNodeAccountAuthentication}=await import('../src/via-one/node-account-authentication.js');
 const {createD1AuthAttempts}=await import('../src/via-one/d1-auth-attempts.js');
 const f=await fixture(t),now=()=>3000000,r=await f.service.generate({});
 assert.equal(await f.accounts.replacePassword(f.c,1,await hashPassword('fixture-long-password'),now()),true);
 const auth=createNodeAccountAuthentication({accounts:f.accounts,resolveContext:async()=>f.c,now});
 const budget=createD1AuthAttempts(f.adapter,{now,accountLimit:2});
 const service=createRecoveryCodes({db:f.adapter,resolveEnrollment:async()=>f.c,verifyPassword:auth.verifyPassword,reserveAttempt:()=>budget.reserve({...f.c,account_id:'owner',source_id:'source'}),cryptoProvider:webcrypto,now});
 await assert.rejects(service.consume({},{password:'wrong',code:r.codes[0]}));
 const receipt=await service.consume({},{password:'fixture-long-password',code:r.codes[0]});assert.equal(receipt.session_issued,false);
 assert.equal(f.db.prepare('SELECT password_revision FROM via_recovery_receipts').get().password_revision,2);
 await assert.rejects(service.consume({},{password:'fixture-long-password',code:r.codes[1]}),{code:'VIA_RECOVERY_RATE_DENIED'});
});

async function resetFixture(t){
 const {createRecoveryReset}=await import('../src/via-one/recovery-reset.js');
 const f=await fixture(t),batch=await f.service.generate({}),receipt=await f.service.consume({},{password:'fixture',code:batch.codes[0]});
 let c=f.c,time=3000000,allowed=true,approved=true,revision=1,serial=0,passwordOK=true;
 const reset=createRecoveryReset({db:f.adapter,resolveConsent:async()=>({...c,approved,action:'reset_totp',receipt_id:receipt.receipt_id}),verifyPassword:async()=>passwordOK?{...c,password_revision:revision,authentication_id:'reset-proof-'+(++serial),verified_at:time}:null,reserveAttempt:async()=>allowed,now:()=>time});
 return {...f,batch,receipt,reset,changeReset:x=>c={...c,...x},advanceReset:n=>time+=n,denyReset:()=>allowed=false,denyConsent:()=>approved=false,badResetPassword:()=>passwordOK=false,run:()=>reset.reset({},{receipt_id:receipt.receipt_id,password:'fixture'})};
}
test('lost TOTP reset revokes factors, sessions and codes without issuing session',async t=>{
 const f=await resetFixture(t);const result=await f.run();assert.deepEqual(result,{state:'totp_reset',reauthentication_required:true,session_issued:false,execution_authorized:false});
 assert.equal(f.db.prepare('SELECT revoked FROM via_totp_replay').get().revoked,1);
 assert.equal(await f.sessions.find('digest'),null);assert.ok(await f.keys.find(f.c,'key'));
 assert.equal(f.db.prepare('SELECT used_at FROM via_recovery_receipts').get().used_at,3000000);
 await assert.rejects(f.service.consume({},{password:'fixture',code:f.batch.codes[1]}),{code:'VIA_RECOVERY_CODE_DENIED'});
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_totp_reset_events').get().n,1);
});
test('concurrent reset only succeeds once',async t=>{const f=await resetFixture(t),r=await Promise.allSettled([f.run(),f.run()]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1);});
test('expired, rotated or stale receipt cannot reset',async t=>{for(const kind of ['expiry','rotation','revision']){const f=await resetFixture(t);if(kind==='expiry')f.advanceReset(300000);if(kind==='rotation'){f.change({approval_id:'replacement'});await f.service.generate({});}if(kind==='revision')f.db.prepare('UPDATE via_identity_accounts SET revision=2').run();await assert.rejects(f.run(),{code:'VIA_RESET_DENIED'});assert.equal(f.db.prepare('SELECT revoked FROM via_totp_replay').get().revoked,0);}});
test('wrong device and absent consent or password or rate admission denied',async t=>{const f=await resetFixture(t);f.changeReset({device_id:'other'});await assert.rejects(f.run(),{code:'VIA_RESET_DENIED'});f.changeReset({device_id:'device'});f.badResetPassword();await assert.rejects(f.run());f.denyConsent();await assert.rejects(f.run(),{code:'VIA_RESET_CONSENT_DENIED'});f.denyReset();await assert.rejects(f.run(),{code:'VIA_RESET_RATE_DENIED'});assert.equal(f.db.prepare('SELECT revoked FROM via_totp_replay').get().revoked,0);});
test('no registered active passkey means no reset',async t=>{const f=await resetFixture(t);await f.keys.revoke(f.c,'key',3000000);await assert.rejects(f.run(),{code:'VIA_RESET_DENIED'});assert.equal(f.db.prepare('SELECT revoked FROM via_totp_replay').get().revoked,0);});
test('failure inside reset trigger rolls back all effects',async t=>{const f=await resetFixture(t);f.db.exec("CREATE TRIGGER reject_test_reset BEFORE UPDATE OF revoked_at ON via_recovery_batches BEGIN SELECT RAISE(ABORT,'test failure'); END");await assert.rejects(f.run());assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_totp_reset_events').get().n,0);assert.equal(f.db.prepare('SELECT used_at FROM via_recovery_receipts').get().used_at,null);assert.equal(f.db.prepare('SELECT revoked FROM via_totp_replay').get().revoked,0);assert.ok(await f.sessions.find('digest'));});
