import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
import {createTrustedDeviceEnrollmentHttp} from '../src/via-one/trusted-device-enrollment-http.mjs';
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE via_identity_accounts(tenant_id TEXT,owner_id TEXT,edition TEXT,disabled_at INTEGER);
 CREATE TABLE via_login_memberships(tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,granted_at INTEGER,revoked_at INTEGER);
 CREATE TABLE via_login_temporary_devices(tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,expires_at INTEGER);
 CREATE TABLE via_trusted_device_keys(key_id TEXT PRIMARY KEY,tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,public_key TEXT,registered_at INTEGER,revoked_at INTEGER,UNIQUE(tenant_id,workspace_id,owner_id,device_id,edition));
 CREATE TABLE sessions(session_id TEXT,tenant_id TEXT,workspace_id TEXT,owner_id TEXT,device_id TEXT,edition TEXT,method TEXT,temporary INTEGER,issued_at INTEGER,expires_at INTEGER,revoked_at INTEGER,credential_id TEXT,credential_rp_id TEXT);
 CREATE VIEW via_identity_live_sessions_v3 AS SELECT * FROM sessions WHERE revoked_at IS NULL;
 INSERT INTO via_identity_accounts VALUES('t','o','founder',NULL);
 INSERT INTO via_login_memberships VALUES('t','w','o','new','founder',0,NULL),('t','w','o','old','founder',0,NULL);
 INSERT INTO sessions VALUES('s','t','w','o','old','founder','passkey',0,0,9999999,NULL,'credential','example.invalid');`);
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const target={tenant_id:'t',workspace_id:'w',owner_id:'o',device_id:'new',edition:'founder'};
 let session={...target,device_id:'old',session_id:'s',method:'passkey',temporary:false,issued_at:0,expires_at:9999999},allow=true;const rows=new Map();let calls=0;
 const svc=createTrustedDeviceEnrollmentHttp({db:adapter,origin:'https://example.invalid',rpID:'example.invalid',cryptoProvider:webcrypto,now:()=>3000000,resolveSession:async()=>session,reserveAttempt:async()=>allow,
 challenges:{async create(r){rows.set(r.challenge_id,r);return true;},async consume(id,c){const r=rows.get(id);if(!r||JSON.stringify(r.context)!==JSON.stringify(c))return null;rows.delete(id);return r;}},
 credentials:{async find(c,id){return {id,owner_id:c.owner_id,tenant_id:c.tenant_id,active:true,publicKey:new Uint8Array([1]),counter:0,revision:'r',userHandle:'user'};},async advance(){return true;}},
 webAuthn:{async generateAuthenticationOptions(){return {challenge:'a'.repeat(43),rpId:'example.invalid',userVerification:'required'};},async verifyAuthenticationResponse({response}){calls++;return {verified:true,authenticationInfo:{userVerified:true,credentialID:response.id,origin:'https://example.invalid',rpID:'example.invalid',newCounter:0}};}}});
 const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']),raw=new Uint8Array(await webcrypto.subtle.exportKey('raw',pair.publicKey));
 const post=(phase,body,headers={})=>svc(new Request('https://example.invalid/api/via-one/identity/v1/devices/enrollment/'+phase,{method:'POST',headers:{origin:'https://example.invalid','content-type':'application/json',...headers},body:JSON.stringify(body)}));
 const begin=()=>post('begin',{target_device_id:target.device_id,public_key:Buffer.from(raw).toString('hex')}),sign=async r=>({challenge_id:r.challenge_id,signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(r.message))).toString('hex')});
 const evidence=(r,id='credential')=>({challenge_id:r.challenge_id,response:{id,rawId:id,type:'public-key',response:{userHandle:'user'}}});
 return {svc,db,begin,post,sign,evidence,patch:p=>session={...session,...p},deny:()=>allow=false,calls:()=>calls};
}
test('browser transport enrolls a pre-provisioned device with real P-256 proof and explicit consent',async t=>{const f=await fixture(t);const start=await f.begin();assert.equal(start.status,200);assert.equal(start.headers.get('cache-control'),'no-store');const r=await start.json();const a=await (await f.post('consent',{message:r.message})).json();const body={...await f.sign(r),consent:f.evidence(a)};const end=await f.post('finish',body);assert.equal(end.status,200);assert.equal(end.headers.get('set-cookie'),null);assert.deepEqual(await end.json(),{ok:true,key_id:r.key_id,session_issued:false,execution_authorized:false});assert.equal((await f.post('finish',body)).status,403);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_trusted_device_keys').get().n,1);});
test('rejects forged scope, foreign origin, authorization, missing media type and temporary sessions',async t=>{const f=await fixture(t);const r=await f.begin();assert.equal(r.status,200);const desc=await r.json();assert.equal((await f.post('consent',{message:desc.message,owner_id:'other'})).status,400);assert.equal((await f.post('consent',{message:desc.message},{origin:'https://evil.invalid'})).status,403);assert.equal((await f.post('consent',{message:desc.message},{authorization:'Bearer injected'})).status,403);assert.equal((await f.post('consent',{message:desc.message},{'sec-fetch-site':'cross-site'})).status,403);assert.equal((await f.post('consent',{message:desc.message},{'content-type':'text/plain'})).status,400);f.patch({temporary:true});assert.equal((await f.post('consent',{message:desc.message})).status,403);assert.equal(f.calls(),0);});
test('rejects revoked session at commit and oversized bodies',async t=>{const f=await fixture(t),r=await (await f.begin()).json();assert.equal((await f.post('consent',{message:'x'.repeat(3000)})).status,400);const a=await (await f.post('consent',{message:r.message})).json();f.db.exec('UPDATE sessions SET revoked_at=1');assert.equal((await f.post('finish',{...await f.sign(r),consent:f.evidence(a)})).status,403);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_trusted_device_keys').get().n,0);});
