import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createD1PasskeyChallenges} from '../src/via-one/d1-passkey-challenges.js';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)??null}}}}}};
 const store=createD1PasskeyChallenges(adapter);
 const context={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner',device_id:'device',binding_id:'binding',edition:'founder',temporary:true};
 const row={challenge_id:'a'.repeat(64),challenge:'b'.repeat(43),context,issued_at:100,expires_at:120100};
 return {store,row};
}
test('atomic challenge consumption returns exactly one result',async t=>{
 const {store,row}=fixture(t);assert.equal(await store.create(row),true);
 assert.equal(await store.create(row),false);
 const results=await Promise.all([store.consume(row.challenge_id,row.context,100),store.consume(row.challenge_id,row.context,100)]);
 assert.equal(results.filter(Boolean).length,1);assert.deepEqual(results.find(Boolean),row);
});
test('wrong account, device or binding cannot consume challenge',async t=>{
 const {store,row}=fixture(t);await store.create(row);
 for(const key of ['owner_id','device_id','binding_id','tenant_id','workspace_id','edition']){
  assert.equal(await store.consume(row.challenge_id,{...row.context,[key]:'other'},100),null);
 }
 assert.deepEqual(await store.consume(row.challenge_id,row.context,100),row);
});
test('expired or not yet valid challenge and duplicate challenge value are refused',async t=>{
 const {store,row}=fixture(t);await store.create(row);
 assert.equal(await store.create({...row,challenge_id:'c'.repeat(64)}),false);
 assert.equal(await store.consume(row.challenge_id,row.context,99),null);
 assert.equal(await store.consume(row.challenge_id,row.context,120100),null);
});
