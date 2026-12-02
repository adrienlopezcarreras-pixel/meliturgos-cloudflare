import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createD1PasskeyCredentials} from '../src/via-one/d1-passkey-credentials.js';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const store=createD1PasskeyCredentials(adapter,{rpID:'example.invalid'});
 const c={tenant_id:'tenant',owner_id:'owner',edition:'founder'};
 const k={id:'credential',userHandle:'account-handle',publicKey:new Uint8Array([0,255,1,128]),counter:0};
 return {db,adapter,store,c,k};
}
test('public key round trip, no private key persisted',async t=>{
 const {db,store,c,k}=fixture(t);assert.equal(await store.register(c,k,100),true);
 const found=await store.find(c,k.id);assert.deepEqual(found.publicKey,k.publicKey);assert.equal(found.revision,'r1');assert.equal(found.userHandle,k.userHandle);
 assert.equal(db.prepare('SELECT public_key_hex FROM via_passkey_credentials').get().public_key_hex,'00ff0180');
});
test('credential cannot be claimed by another account or edition',async t=>{
 const {store,c,k}=fixture(t);await store.register(c,k,100);
 for(const field of ['tenant_id','owner_id','edition']){
  const other={...c,[field]:field==='edition'?'commercial':'other'};
  assert.equal(await store.find(other,k.id),null);assert.equal(await store.register(other,k,100),false);
  assert.equal(await store.advance(other,k.id,'r1',1),false);assert.equal(await store.revoke(other,k.id,101),false);
 }
});
test('atomic revision comparison for zero-counter passkeys',async t=>{
 const {store,c,k}=fixture(t);await store.register(c,k,100);
 const results=await Promise.all([store.advance(c,k.id,'r1',0),store.advance(c,k.id,'r1',0)]);
 assert.equal(results.filter(Boolean).length,1);assert.equal((await store.find(c,k.id)).revision,'r2');
});
test('counter must advance once nonzero',async t=>{
 const {store,c,k}=fixture(t);await store.register(c,k,100);
 assert.equal(await store.advance(c,k.id,'r1',8),true);
 for(const n of [0,7,8])assert.equal(await store.advance(c,k.id,'r2',n),false);
 assert.equal(await store.advance(c,k.id,'r2',9),true);assert.equal((await store.find(c,k.id)).counter,9);
});
test('revocation blocks stale verification and reuse permanently',async t=>{
 const {store,c,k}=fixture(t);await store.register(c,k,100);
 assert.equal(await store.revoke(c,k.id,99),false);assert.equal(await store.revoke(c,k.id,100),true);
 assert.equal(await store.find(c,k.id),null);assert.equal(await store.advance(c,k.id,'r1',1),false);
 assert.equal(await store.register(c,k,101),false);assert.equal(await store.revoke(c,k.id,101),false);
});
test('RP scope and malformed records',async t=>{
 const {adapter,store,c,k}=fixture(t);await store.register(c,k,100);
 const other=createD1PasskeyCredentials(adapter,{rpID:'other.invalid'});
 assert.equal(await other.find(c,k.id),null);assert.equal(await other.register(c,k,100),true);
 await assert.rejects(store.register(c,{...k,id:'*'},100));await assert.rejects(store.register(c,{...k,publicKey:new Uint8Array()},100));
 await assert.rejects(store.advance(c,k.id,'r1',-1));
});
