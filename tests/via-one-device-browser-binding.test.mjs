import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto,createHash} from 'node:crypto';
import {createDeviceBrowserBinding} from '../src/via-one/device-browser-binding.mjs';
const token='a'.repeat(64),hash=s=>createHash('sha256').update(s).digest('hex'),origin='https://identity.invalid';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE via_login_bindings(token_hash TEXT PRIMARY KEY,tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,issued_at INTEGER,expires_at INTEGER,revoked_at INTEGER);
 CREATE TABLE via_trusted_device_bindings(token_hash TEXT PRIMARY KEY,key_id TEXT);
 CREATE TABLE via_trusted_device_proofs(token_hash TEXT PRIMARY KEY,key_id TEXT,committed_at INTEGER);
 CREATE TABLE via_trusted_device_keys(key_id TEXT PRIMARY KEY,tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,revoked_at INTEGER,registered_at INTEGER);
 CREATE TABLE via_login_memberships(tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,revoked_at INTEGER,granted_at INTEGER);
 CREATE TABLE via_identity_accounts(tenant_id TEXT,owner_id TEXT,edition TEXT,disabled_at INTEGER);
 CREATE TABLE via_login_temporary_devices(tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT);
 INSERT INTO via_trusted_device_keys VALUES('k','t','w','o','pc','founder',NULL,0);
 INSERT INTO via_login_memberships VALUES('t','w','o','pc','founder',NULL,0);
 INSERT INTO via_identity_accounts VALUES('t','o','founder',NULL);`);
 db.prepare("INSERT INTO via_login_bindings VALUES (?,'t','w','o','pc','founder',1000,301000,NULL)").run(hash(token));
 db.prepare("INSERT INTO via_trusted_device_bindings VALUES (?,'k')").run(hash(token));
 db.prepare("INSERT INTO via_trusted_device_proofs VALUES (?,'k',1000)").run(hash(token));
 const adapter={prepare(q){const s=db.prepare(q);const run=(...args)=>({meta:{changes:Number(s.run(...args).changes)}});return {async run(){return run()},bind(...args){return {async run(){return run(...args)}}}}}};
 let now=2000,allowed=true;const svc=createDeviceBrowserBinding({db:adapter,origin,cryptoProvider:webcrypto,now:()=>now,reserveAttempt:async()=>allowed});
 return {db,svc,advance:n=>now+=n,deny:()=>allowed=false};
}
test('native binding rotates atomically with original scope and deadline; no session',async t=>{const f=fixture(t),r=await f.svc.exchange({},token);assert.ok(r);assert.notEqual(r.token,token);assert.equal(r.session_issued,false);assert.equal(r.execution_authorized,false);const row=f.db.prepare('SELECT * FROM via_login_bindings WHERE token_hash=?').get(hash(r.token));assert.equal(row.device_id,'pc');assert.equal(row.edition,'founder');assert.equal(row.expires_at,301000);assert.equal(row.issued_at,2000);assert.equal(f.db.prepare('SELECT revoked_at FROM via_login_bindings WHERE token_hash=?').get(hash(token)).revoked_at,2000);assert.equal(await f.svc.exchange({},token),null);assert.equal(await f.svc.exchange({},r.token),null);});
test('concurrent exchange succeeds exactly once',async t=>{const f=fixture(t);assert.equal((await Promise.all([f.svc.exchange({},token),f.svc.exchange({},token)])).filter(Boolean).length,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_device_browser_transfers').get().n,1);});
test('expired, revoked, temporary, foreign and unproven bindings fail closed',async t=>{const f=fixture(t);for(const [deny,undo] of [["UPDATE via_trusted_device_keys SET revoked_at=1","UPDATE via_trusted_device_keys SET revoked_at=NULL"],["UPDATE via_login_memberships SET revoked_at=1","UPDATE via_login_memberships SET revoked_at=NULL"],["UPDATE via_identity_accounts SET disabled_at=1","UPDATE via_identity_accounts SET disabled_at=NULL"],["INSERT INTO via_login_temporary_devices VALUES('t','w','o','pc','founder')","DELETE FROM via_login_temporary_devices"],["UPDATE via_trusted_device_keys SET owner_id='foreign'","UPDATE via_trusted_device_keys SET owner_id='o'"],["UPDATE via_trusted_device_proofs SET committed_at=2","UPDATE via_trusted_device_proofs SET committed_at=1000"]]){f.db.exec(deny);assert.equal(await f.svc.exchange({},token),null);f.db.exec(undo);}f.advance(299000);assert.equal(await f.svc.exchange({},token),null);f.deny();assert.equal(await f.svc.exchange({},token),null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_device_browser_transfers').get().n,0);});
test('failure in transfer trigger preserves original binding',async t=>{const f=fixture(t);f.db.exec("CREATE TRIGGER reject_target BEFORE INSERT ON via_trusted_device_bindings BEGIN SELECT RAISE(ABORT,'fixture'); END");assert.equal(await f.svc.exchange({},token),null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_login_bindings').get().n,1);assert.equal(f.db.prepare('SELECT revoked_at FROM via_login_bindings').get().revoked_at,null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_device_browser_transfers').get().n,0);});
