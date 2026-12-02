import test from 'node:test';
import assert from 'node:assert/strict';
import {createSupportService} from '../src/via-one/support-service.js';
import {createD1SupportStore} from '../src/via-one/d1-support-store.js';
import {sqliteD1} from './helpers/sqlite-d1.mjs';

const alice={tenant_id:'tenant',workspace_id:'workspace',owner_id:'alice',actor_id:'alice',role:'customer'};
const bob={...alice,owner_id:'bob',actor_id:'bob'};
const agent={...alice,actor_id:'agent',role:'agent'};
const diagnostic={version:'1.2.0',platform:'windows-x64',channel:'stable',module_id:'workbench',health:'degraded',failure_kind:'integrity'};
const initial={ticket_id:'ticket-1',operation_id:'op1',expected_revision:0,title:'Mise à jour impossible',category:'update',message:'La mise à jour est bloquée.',diagnostic,diagnostic_consent:true};
const change=(op,revision,status)=>({ticket_id:'ticket-1',operation_id:op,expected_revision:revision,status});
const reply=(op,revision,message='Merci')=>({ticket_id:'ticket-1',operation_id:op,expected_revision:revision,message});
function service(db,authorize=async c=>c){
 return createSupportService({store:createD1SupportStore(db),authorize,now:()=>1234});
}
test('ticket lifecycle, persisted history, idempotency and customer summary',async()=>{
 const db=sqliteD1();try{
  const s=service(db);
  assert.equal((await s.create(alice,initial)).state,'saved');
  const again=service(db);
  assert.equal((await again.create(alice,initial)).state,'replayed');
  assert.equal((await again.create(alice,{...initial,title:'Changed'})).state,'operation_conflict');
  await again.transition(agent,change('op2',1,'in_progress'));
  await again.reply(agent,reply('op3',2,'Correctif en préparation'));
  await again.transition(agent,change('op4',3,'resolved'));
  await again.transition(alice,change('op5',4,'closed'));
  const r=await again.get(alice,'ticket-1');
  assert.equal(r.ticket.status,'closed');assert.equal(r.events.length,5);
  assert.equal(r.events[0].diagnostic.failure_kind,'integrity');
  assert.equal(r.events[2].actor_id,'agent');
  assert.equal('fingerprint' in r.events[0],false);
  assert.equal('body' in (await again.list(alice))[0],false);
  assert.equal((await again.get(alice,'ticket-1',{after:2,limit:2})).events.length,2);
  await assert.rejects(again.reply(alice,reply('op6',5)),{code:'VIA_SUPPORT_TICKET_CLOSED'});
  await again.transition(alice,change('op7',5,'open'));
  assert.equal((await again.get(alice,'ticket-1')).ticket.status,'open');
 }finally{db.close();}
});
test('tenant, workspace, owner isolation and assignment-based agent denial',async()=>{
 const db=sqliteD1();try{
  const s=service(db,async(c,q)=>c.role==='agent'&&q.ticket_id!=='ticket-1'?null:c);
  await s.create(alice,initial);
  for(const scope of [bob,{...alice,tenant_id:'other'},{...alice,workspace_id:'other'}]){
   assert.equal(await s.get(scope,'ticket-1'),null);
   assert.deepEqual(await s.list(scope),[]);
   assert.equal((await s.create(scope,initial)).state,'saved');
  }
  await assert.rejects(s.get(agent,'unassigned'),{code:'VIA_SUPPORT_ACCESS_DENIED'});
  await assert.rejects(s.list(agent),{code:'VIA_SUPPORT_ACCESS_DENIED'});
  await assert.rejects(s.create({...alice,actor_id:'imposter'},initial),{code:'VIA_SUPPORT_ACCESS_DENIED'});
 }finally{db.close();}
});
test('diagnostic consent, schema and user input scope injection',async()=>{
 const db=sqliteD1();try{
  const s=service(db);
  await assert.rejects(s.create(alice,{...initial,diagnostic_consent:false}),{code:'VIA_SUPPORT_DIAGNOSTIC_CONSENT_REQUIRED'});
  await assert.rejects(s.create(alice,{...initial,diagnostic:{...diagnostic,token:'secret'}}),{code:'VIA_SUPPORT_DIAGNOSTIC_INVALID'});
  await assert.rejects(s.create(alice,{...initial,owner_id:'bob'}),{code:'VIA_SUPPORT_MUTATION_INVALID'});
  await assert.rejects(s.create(alice,{...initial,message:'a'.repeat(4001)}),{code:'VIA_SUPPORT_TEXT_INVALID'});
  assert.deepEqual(await s.list(alice),[]);
 }finally{db.close();}
});
test('role-specific transitions and concurrent replies preserve revisions',async()=>{
 const db=sqliteD1();try{
  const s=service(db);await s.create(alice,initial);
  await assert.rejects(s.transition(alice,change('bad',1,'resolved')),{code:'VIA_SUPPORT_TRANSITION_DENIED'});
  const results=await Promise.all([s.reply(alice,reply('op2',1)),s.reply(agent,reply('op3',1))]);
  assert.deepEqual(results.map(r=>r.state).sort(),['revision_conflict','saved']);
  assert.equal((await s.get(alice,'ticket-1')).events.length,2);
 }finally{db.close();}
});
test('revocation before append or read return fails closed',async()=>{
 const db=sqliteD1();try{
  await service(db).create(alice,initial);
  let calls=0;
  const s=service(db,async c=>++calls===1?c:null);
  await assert.rejects(s.reply(alice,reply('op2',1)),{code:'VIA_SUPPORT_ACCESS_DENIED'});
  calls=0;
  await assert.rejects(s.get(alice,'ticket-1'),{code:'VIA_SUPPORT_ACCESS_DENIED'});
  assert.equal((await service(db).get(alice,'ticket-1')).events.length,1);
 }finally{db.close();}
});
