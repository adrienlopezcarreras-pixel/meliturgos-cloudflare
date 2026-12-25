import test from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultCapabilityBus} from '../src/capabilities/default-bus.js';
import {sqliteD1} from './helpers/sqlite-d1.mjs';

test('roadmap.evidence.read returns the unverified registry when DB is missing',async()=>{
 const bus=createDefaultCapabilityBus({env:{}});
 const ledger=await bus.execute('roadmap.evidence.read',{}, {owner:'test',permissions:[]});
 assert.equal(ledger.summary.total,170);
 assert.equal(ledger.production_truth_available,false);
 assert.equal(ledger.summary.verified_live,0);
 assert.equal(ledger.summary.production_not_evaluated,170);
});
test('roadmap.evidence.read joins recorded D1 capability executions by item ID',async()=>{
 const db=sqliteD1();
 await db.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,timestamp INTEGER,action TEXT,path TEXT,details_json TEXT,client_ip TEXT,user_agent TEXT,request_method TEXT,response_status INTEGER,error_message TEXT,duration_ms INTEGER,created_at INTEGER)').run();
 await db.prepare('CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)').run();
 await db.prepare('INSERT INTO audit_logs(action,details_json,created_at) VALUES(?,?,?)').bind('capability_bus',JSON.stringify({capability:'code.read',status:'SUCCEEDED'}),Date.now()-1000).run();
 const bus=createDefaultCapabilityBus({env:{DB:db}});
 const ledger=await bus.execute('roadmap.evidence.read',{}, {owner:'test',permissions:[]});
 assert.equal(ledger.production_truth_available,true);
 assert.equal(ledger.summary.total,170);
 assert.equal(ledger.items.find(x=>x.id==='MEL-CODE-01').verified_live,true);
 assert.equal(ledger.items.find(x=>x.id==='MEL-CODE-02').verified_live,false);
 assert.equal(ledger.items.find(x=>x.id==='MEL-CODE-01').production_receipt.proofs[0].id,'code.read');
});

test('roadmap questions use current audit evidence even with no inference available', async t => {
  const { handleNativeChat } = await import('../src/api/native-chat.js');
  const db = sqliteD1();
  t.after(() => db.close());
  await db.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,timestamp INTEGER,action TEXT,path TEXT,details_json TEXT,client_ip TEXT,user_agent TEXT,request_method TEXT,response_status INTEGER,error_message TEXT,duration_ms INTEGER,created_at INTEGER)').run();
  await db.prepare('INSERT INTO audit_logs(action,details_json,created_at) VALUES(?,?,?)')
    .bind('capability_bus', JSON.stringify({ capability:'augmentio.fanout',status:'FAILED',error_code:'PRIVATE_DETAIL' }),Date.now()-1000).run();
  let calls = 0;
  const response = await handleNativeChat(new Request('https://mel.test/api/chat', {method:'POST',
    headers:{'content-type':'application/json'}, body:JSON.stringify({text:'Où en est la roadmap ?',stream:true})}),
    {DB:db, AI:{ run(){ calls++; throw Error('offline'); } }},{authorized:true});
  const data = await response.json();
  assert.equal(data.roadmap.available,true);
  assert.equal(data.roadmap.counts.BROKEN,1);
  assert.match(data.text,/MEL-AUG-01/);
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE_DETAIL/);
  assert.equal(calls,0);
});

test('missing evidence never becomes a percentage and an action is never swallowed', async () => {
  const { isRoadmapStatusQuestion, roadmapChatStatus } = await import('../src/diagnostics/roadmap-chat.js');
  for(const q of ['la roadmap','feuille de route MEL','Quel est l’avancement de la roadmap ?']) assert.ok(isRoadmapStatusQuestion(q));
  for(const q of ['déploie toute la roadmap','roadmap et corrige tout','fais la roadmap du projet X']) assert.equal(isRoadmapStatusQuestion(q),false);
  for(const bus of [createDefaultCapabilityBus({env:{}}), {execute(){throw Error('private');}}]) {
    const result = await roadmapChatStatus(bus,{owner:'test'});
    assert.equal(result.available,false);
    assert.doesNotMatch(result.text,/private|\d/);
  }
});
