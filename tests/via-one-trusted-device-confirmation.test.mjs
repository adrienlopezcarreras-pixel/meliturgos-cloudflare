import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
import {createTrustedDeviceConfirmation} from '../src/via-one/trusted-device-confirmation.mjs';
const origin='https://example.invalid';
const message=(f,b)=>JSON.stringify(['via.device.confirmation.v1',origin,...Object.values(f.scope),f.key_id,b.challenge_id,b.expires_at]);
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE via_identity_accounts(tenant_id TEXT,owner_id TEXT,edition TEXT,disabled_at INTEGER);
 CREATE TABLE via_login_memberships(tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,granted_at INTEGER,revoked_at INTEGER);
 CREATE TABLE via_login_temporary_devices(tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,expires_at INTEGER);
 CREATE TABLE via_trusted_device_keys(key_id TEXT PRIMARY KEY,tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,public_key TEXT,registered_at INTEGER,revoked_at INTEGER);
 INSERT INTO via_identity_accounts VALUES('t','o','founder',NULL);
 INSERT INTO via_login_memberships VALUES('t','w','o','pc','founder',0,NULL);`);
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']),raw=new Uint8Array(await webcrypto.subtle.exportKey('raw',pair.publicKey)),key_id=Buffer.from(await webcrypto.subtle.digest('SHA-256',raw)).toString('hex');
 const scope={tenant_id:'t',workspace_id:'w',owner_id:'o',device_id:'pc',edition:'founder'};
 let now=3000000,allowed=true;const config={db:adapter,origin,cryptoProvider:webcrypto,now:()=>now,reserveAttempt:async()=>allowed};
 const service=createTrustedDeviceConfirmation(config),register=()=>db.prepare('INSERT INTO via_trusted_device_keys VALUES (?,?,?,?,?,?,?,?,NULL)').run(key_id,...Object.values(scope),Buffer.from(raw).toString('hex'),now);
 const sign=async(message,key=pair.privateKey)=>Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,new TextEncoder().encode(message))).toString('hex');
 return {db,config,service,scope,key_id,register,sign,advance:n=>now+=n,deny:()=>allowed=false};
}
test('only registered key is confirmed, exact scope and no binding or session',async t=>{const f=await fixture(t);assert.equal(await f.service.begin({},f.key_id),null);f.register();const b=await f.service.begin({},f.key_id);assert.ok(b);assert.deepEqual(Object.keys(b).sort(),['challenge_id','execution_authorized','expires_at','session_issued']);const proof={challenge_id:b.challenge_id,signature:await f.sign(message(f,b))};assert.deepEqual(await f.service.finish({},proof),{...f.scope,key_id:f.key_id,confirmed_at:3000000,session_issued:false,execution_authorized:false});assert.equal(await f.service.finish({},proof),null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_device_confirmation_challenges').get().n,0);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='via_login_bindings'").get().n,0);});
test('wrong signatures, login domain and foreign origin are rejected',async t=>{const f=await fixture(t);f.register();const b=await f.service.begin({},f.key_id),other=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);assert.equal(await f.service.finish({},{challenge_id:b.challenge_id,signature:await f.sign(message(f,b),other.privateKey)}),null);assert.equal(await f.service.finish({},{challenge_id:b.challenge_id,signature:await f.sign(JSON.stringify(['via.device.proof.v1',origin,f.key_id,b.challenge_id,b.expires_at]))}),null);assert.equal(await createTrustedDeviceConfirmation({...f.config,origin:'https://other.invalid'}).finish({},{challenge_id:b.challenge_id,signature:await f.sign(message(f,b))}),null);});
test('concurrent confirmation succeeds once; revocation, expiry and rate limits fail closed',async t=>{const f=await fixture(t);f.register();const b=await f.service.begin({},f.key_id),p={challenge_id:b.challenge_id,signature:await f.sign(message(f,b))};assert.equal((await Promise.all([f.service.finish({},p),f.service.finish({},p)])).filter(Boolean).length,1);const c=await f.service.begin({},f.key_id);f.db.exec('UPDATE via_login_memberships SET revoked_at=3000000');assert.equal(await f.service.finish({},{challenge_id:c.challenge_id,signature:await f.sign(message(f,c))}),null);assert.equal(await f.service.begin({},f.key_id),null);f.db.exec('UPDATE via_login_memberships SET revoked_at=NULL');const d=await f.service.begin({},f.key_id);f.advance(120000);assert.equal(await f.service.finish({},{challenge_id:d.challenge_id,signature:await f.sign(message(f,d))}),null);f.deny();assert.equal(await f.service.begin({},f.key_id),null);});
