import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {planCommandConflictSql} from '../../src/evolution/max2-plan-command-history.js';

const start=1797600000000, end=start+120000, now=end+1000;
const snapshot={action:'ui.snapshot'};
const model={action:'sovereignty.ai.invoke'};
const plan=(...steps)=>JSON.stringify({steps});
function conflict({status='SUCCEEDED',payload=plan(snapshot),created=start,device='pc'}={}){
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('CREATE TABLE computer_commands(device_id TEXT,status TEXT,created_at INTEGER,plan_json TEXT)');
  db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?)').run(device,status,created,payload);
  return Boolean(db.prepare(planCommandConflictSql).get('pc',start,now,start,end));
 }finally{db.close();}
}

test('terminal commands inside the plan window must prove every step independent',()=>{
 for(const status of ['SUCCEEDED','FAILED','CANCELLED']){
  for(const payload of [plan(model),plan(snapshot,model),plan(snapshot,{action:'ui.snapshot',payload:{model_digest:'x'}}),
    plan(snapshot,{action:'ui.snapshot',payload:{owner_inference_deadline_ms:1}}),plan({}),plan(),plan(null),'{}','{']){
   assert.equal(conflict({status,payload}),true,`${status} ${payload}`);
  }
  assert.equal(conflict({status,payload:plan(snapshot,snapshot)}),false,status);
 }
});

test('preserve the existing window, device and live command fences',()=>{
 assert.equal(conflict({created:start-1,payload:plan(model)}),false);
 assert.equal(conflict({created:end+1,payload:plan(model)}),false);
 assert.equal(conflict({device:'other',payload:plan(model)}),false);
 assert.equal(conflict({status:'RUNNING',created:start-3600000}),false);
 assert.equal(conflict({status:'RUNNING',created:start-3600000,payload:plan(snapshot,model)}),true);
 assert.equal(conflict({status:'RUNNING'}),true);
 assert.equal(conflict({status:'PENDING',created:start-3600000}),true);
});
