import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createD1BrokerMappings} from '../src/via-one/d1-broker-mappings.js';
import {createD1LoginContext} from '../src/via-one/d1-login-context.js';
import {createD1IdentityStore} from '../src/via-one/d1-identity-store.js';
import {createD1PasskeyCredentials} from '../src/via-one/d1-passkey-credentials.js';
import {provisionSessionFixture} from './via-one-session-fixtures.mjs';
const s={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'logical',edition:'founder',method:'passkey',temporary:false,session_id:'session',issued_at:100,expires_at:900000};
const q={scope:'companion:powershell',target_device_id:'pc'};
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null},async all(){return {results:stmt.all(...args)}}}}}}};
 let time=200,approve=async()=>true;const now=()=>time;
 await provisionSessionFixture(adapter,s);const ctx=createD1LoginContext(adapter,{cryptoProvider:webcrypto,now});await ctx.grant(s);
 db.prepare('INSERT INTO via_trusted_device_keys(key_id,tenant_id,workspace_id,owner_id,device_id,edition,public_key,registered_at) VALUES (?,?,?,?,?,?,?,?)').run('device-key',s.tenant_id,s.workspace_id,s.owner_id,s.device_id,s.edition,'fixture',time);
 const keys=createD1PasskeyCredentials(adapter,{rpID:'example.invalid'});await keys.register(s,{id:'key',userHandle:'handle',publicKey:new Uint8Array([1]),counter:0},time);
 const sessions=createD1IdentityStore(adapter);assert.equal(await sessions.issue({...s,authentication_id:'proof',token_hash:'digest',credential_id:'key',credential_rp_id:'example.invalid'}),true);
 const store=createD1BrokerMappings(adapter,{founder:{...s,broker_owner:'legacy'},authorizeChange:(...a)=>approve(...a),cryptoProvider:webcrypto,now});
 const map=await store.create({},s,q,{approval_id:'approval',ttl_seconds:3600});assert.ok(map);
 return {db,store,map,ctx,sessions,keys,change:x=>approve=x,advance:n=>time+=n,run:(p=s,target=q,ref=map.mapping_id)=>store.revokeFromSession({},p,target,ref)};
}
test('current fresh session and exact approval revoke only VIA mapping once',async t=>{const f=await fixture(t);let approval;f.change(async(_,spec)=>{approval=spec;return true;});assert.equal(await f.run(),true);assert.equal(approval.action,'revoke_broker_mapping_from_session');assert.equal(approval.session_id,s.session_id);assert.equal(approval.mapping_id,f.map.mapping_id);assert.equal(await f.store.resolve(s,q),null);assert.equal(await f.run(),false);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='permission_grants'").get().n,0);});
test('temporary or stale sessions, wrong target, wrong reference and denied consent fail closed',async t=>{const f=await fixture(t);for(const p of [{...s,temporary:true},{...s,edition:'commercial'},{...s,session_id:'other'},{...s,owner_id:'other'}])assert.equal(await f.run(p),false);assert.equal(await f.run(s,{...q,target_device_id:'other'}),false);assert.equal(await f.run(s,q,'a'.repeat(64)),false);f.change(async()=>false);assert.equal(await f.run(),false);f.change(async()=>true);f.advance(300000);assert.equal(await f.run(),false);assert.equal(f.db.prepare('SELECT revoked_at FROM via_broker_mappings').get().revoked_at,null);});
test('revoked session or device or passkey during approval cannot commit',async t=>{for(const kind of ['session','device','passkey']){const f=await fixture(t);f.change(async()=>{if(kind==='session')await f.sessions.revoke('digest',200);if(kind==='device')await f.ctx.revokeMembership(s);if(kind==='passkey')await f.keys.revoke(s,'key',200);return true;});assert.equal(await f.run(),false);assert.equal(f.db.prepare('SELECT revoked_at FROM via_broker_mappings').get().revoked_at,null);}});
test('concurrent revocations change exactly one row',async t=>{const f=await fixture(t);const result=await Promise.all([f.run(),f.run()]);assert.equal(result.filter(Boolean).length,1);});
test('HTTP invokes real transactional revoke and refresh reports revoked',async t=>{const f=await fixture(t);const {createPermissionCenterHttp}=await import('../src/via-one/permission-center-http.js');const origin='https://example.invalid',path='/api/via-one/identity/v1/permissions',cookie='__Host-via_session='+'a'.repeat(64);const h=createPermissionCenterHttp({origin,resolveSession:async()=>s,listMappings:f.store.list,revokeMapping:f.store.revokeFromSession,now:()=>200});const read=()=>h(new Request(origin+path,{headers:{cookie}}));assert.equal((await (await read()).json()).items[0].mapping_id,f.map.mapping_id);const request=()=>new Request(origin+path+'/revoke',{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify({...q,mapping_id:f.map.mapping_id})});assert.equal((await h(request())).status,200);assert.equal((await h(request())).status,403);const item=(await (await read()).json()).items[0];assert.equal(item.state,'revoked');assert.equal(item.mapping_id,undefined);});
