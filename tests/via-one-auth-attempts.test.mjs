import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createD1AuthAttempts} from '../src/via-one/d1-auth-attempts.js';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {async run(){return {meta:{changes:Number(stmt.run().changes)}}},bind(...args){return {async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}}}}}}};
 let time=300000;const gate=createD1AuthAttempts(adapter,{now:()=>time,accountLimit:2,sourceLimit:3});
 const c={tenant_id:'tenant',edition:'founder',account_id:'account',source_id:'source'};
 return {db,gate,c,advance:n=>time+=n};
}
test('account budget holds under concurrent attempts from different sources',async t=>{const f=fixture(t);const r=await Promise.all(Array.from({length:10},(_,i)=>f.gate.reserve({...f.c,source_id:'s'+i})));assert.equal(r.filter(Boolean).length,2);assert.equal(f.db.prepare('SELECT SUM(attempts) n FROM via_auth_attempts').get().n,4);});
test('source budget spans accounts and editions',async t=>{const f=fixture(t);for(let i=0;i<3;i++)assert.equal(await f.gate.reserve({...f.c,account_id:'a'+i,edition:i%2?'commercial':'founder'}),true);assert.equal(await f.gate.reserve({...f.c,account_id:'other'}),false);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_auth_attempts').get().n,4);});
test('rejected source does not consume account allowance',async t=>{const f=fixture(t);for(let i=0;i<3;i++)await f.gate.reserve({...f.c,account_id:'a'+i});assert.equal(await f.gate.reserve(f.c),false);assert.equal(await f.gate.reserve({...f.c,source_id:'new'}),true);assert.equal(await f.gate.reserve({...f.c,source_id:'new'}),true);assert.equal(await f.gate.reserve({...f.c,source_id:'new'}),false);});
test('new window resets budgets and backward clock fails closed',async t=>{const f=fixture(t);await f.gate.reserve(f.c);await f.gate.reserve(f.c);assert.equal(await f.gate.reserve(f.c),false);f.advance(300000);assert.equal(await f.gate.reserve(f.c),true);f.advance(-300000);assert.equal(await f.gate.reserve(f.c),false);});
test('invalid context and unavailable database denied',async t=>{const f=fixture(t);assert.equal(await f.gate.reserve({...f.c,account_id:'*'}),false);const bad=createD1AuthAttempts({prepare(){throw Error('offline')}});assert.equal(await bad.reserve(f.c),false);});
