import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
import {createTrustedDeviceRevocation} from '../src/via-one/trusted-device-revocation.mjs';
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE via_identity_accounts(tenant_id TEXT,owner_id TEXT,edition TEXT,disabled_at INTEGER);
 CREATE TABLE via_login_memberships(tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,granted_at INTEGER,revoked_at INTEGER);
 CREATE TABLE via_login_temporary_devices(tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,expires_at INTEGER);
 CREATE TABLE via_trusted_device_keys(key_id TEXT PRIMARY KEY,tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,public_key TEXT,registered_at INTEGER,revoked_at INTEGER,UNIQUE(tenant_id,workspace_id,owner_id,device_id,edition));
 CREATE TABLE via_identity_sessions_v3(session_id TEXT,tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,method TEXT,temporary INTEGER,issued_at INTEGER,expires_at INTEGER,revoked_at INTEGER,credential_id TEXT,credential_rp_id TEXT);
 CREATE VIEW via_identity_live_sessions_v3 AS SELECT * FROM via_identity_sessions_v3 WHERE revoked_at IS NULL;
 CREATE TABLE via_login_bindings(token_hash TEXT,tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,revoked_at INTEGER);
 INSERT INTO via_identity_accounts VALUES('t','o','founder',NULL);
 INSERT INTO via_login_memberships VALUES('t','w','o','new','founder',0,NULL),('t','w','o','old','founder',0,NULL);
 INSERT INTO via_identity_sessions_v3 VALUES('s','t','w','o','old','founder','passkey',0,0,9999999,NULL,'credential','example.invalid');`);
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const target={tenant_id:'t',workspace_id:'w',owner_id:'o',device_id:'new',edition:'founder'};
 let time=3000000,session={...target,device_id:'old',session_id:'s',method:'passkey',temporary:false,issued_at:0,expires_at:9999999},allow=true;const rows=new Map();let calls=0;
 const svc=createTrustedDeviceRevocation({db:adapter,origin:'https://example.invalid',rpID:'example.invalid',cryptoProvider:webcrypto,now:()=>time,resolveSession:async()=>session,reserveAttempt:async()=>allow,
 challenges:{async create(r){rows.set(r.challenge_id,r);return true;},async consume(id,c){const r=rows.get(id);if(!r||JSON.stringify(r.context)!==JSON.stringify(c))return null;rows.delete(id);return r;}},
 credentials:{async find(c,id){return {id,owner_id:c.owner_id,tenant_id:c.tenant_id,active:true,publicKey:new Uint8Array([1]),counter:0,revision:'r',userHandle:'user'};},async advance(){return true;}},
 webAuthn:{async generateAuthenticationOptions(){return {challenge:'a'.repeat(43),rpId:'example.invalid',userVerification:'required'};},async verifyAuthenticationResponse({response}){calls++;return {verified:true,authenticationInfo:{userVerified:true,credentialID:response.id,origin:'https://example.invalid',rpID:'example.invalid',newCounter:0}};}}});
 const key_id='a'.repeat(64),other_id='b'.repeat(64),targetRef={device_id:'new',key_id};
 const insert=db.prepare('INSERT INTO via_trusted_device_keys VALUES (?,?,?,?,?,?,?,?,NULL)');
 insert.run(key_id,'t','w','o','new','founder','fixture',0);insert.run(other_id,'t','w','o','old','founder','fixture',0);
 db.exec("INSERT INTO via_identity_sessions_v3 VALUES('target-session','t','w','o','new','founder','passkey',0,0,9999999,NULL,'credential','example.invalid'); INSERT INTO via_login_bindings VALUES('target-binding','t','w','o','new','founder',NULL),('old-binding','t','w','o','old','founder',NULL)");
 const begin=()=>svc.begin({},targetRef);
 const evidence=(r,id='credential')=>({challenge_id:r.challenge_id,response:{id,rawId:id,type:'public-key',response:{userHandle:'user'}}});
 return {svc,db,begin,evidence,target:targetRef,other_id,advance:n=>time+=n,patch:p=>session={...session,...p},deny:()=>allow=false,calls:()=>calls};
}
test('exact consent revokes target key, membership, sessions and bindings atomically',async t=>{const f=await fixture(t),a=await f.begin();assert.ok(a);assert.deepEqual(await f.svc.finish({},f.target,f.evidence(a)),{...f.target,revoked_at:3000000,session_issued:false,execution_authorized:false});for(const table of ['via_trusted_device_keys','via_login_memberships','via_identity_sessions_v3','via_login_bindings']){assert.equal(f.db.prepare(`SELECT revoked_at FROM ${table} WHERE device_id='new'`).get().revoked_at,3000000);assert.equal(f.db.prepare(`SELECT revoked_at FROM ${table} WHERE device_id='old'`).get().revoked_at,null);}assert.equal(await f.svc.finish({},f.target,f.evidence(a)),null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_device_revocation_receipts').get().n,1);});
test('temporary, self, cross-scope, wrong credential and rate denied',async t=>{const f=await fixture(t);assert.equal(await f.svc.begin({},{device_id:'old',key_id:f.other_id}),null);f.patch({temporary:true});assert.equal(await f.begin(),null);f.patch({temporary:false,edition:'commercial'});assert.equal(await f.begin(),null);f.patch({edition:'founder'});const a=await f.begin();assert.ok(a);assert.equal(await f.svc.finish({},f.target,f.evidence(a,'different')),null);f.deny();assert.equal(await f.begin(),null);assert.equal(f.db.prepare("SELECT revoked_at FROM via_trusted_device_keys WHERE device_id='new'").get().revoked_at,null);});
test('approval cannot move to another device or survive approver revocation',async t=>{const f=await fixture(t),a=await f.begin();f.db.exec("INSERT INTO via_trusted_device_keys VALUES ('"+'c'.repeat(64)+"','t','w','o','third','founder','fixture',0,NULL)");assert.equal(await f.svc.finish({},{device_id:'third',key_id:'c'.repeat(64)},f.evidence(a)),null);assert.equal(f.calls(),0);f.db.exec("UPDATE via_identity_sessions_v3 SET revoked_at=1 WHERE device_id='old'");assert.equal(await f.svc.finish({},f.target,f.evidence(a)),null);assert.equal(f.db.prepare("SELECT revoked_at FROM via_trusted_device_keys WHERE device_id='new'").get().revoked_at,null);});
test('transaction failure rolls back the key and membership revocation',async t=>{const f=await fixture(t),a=await f.begin();f.db.exec("CREATE TRIGGER reject_binding BEFORE UPDATE ON via_login_bindings BEGIN SELECT RAISE(ABORT,'fixture'); END");assert.equal(await f.svc.finish({},f.target,f.evidence(a)),null);assert.equal(f.db.prepare("SELECT revoked_at FROM via_trusted_device_keys WHERE device_id='new'").get().revoked_at,null);assert.equal(f.db.prepare("SELECT revoked_at FROM via_login_memberships WHERE device_id='new'").get().revoked_at,null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_device_revocation_receipts').get().n,0);});
