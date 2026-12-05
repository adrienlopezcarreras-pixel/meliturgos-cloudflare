import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const load=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const schema=load('migrations/0020_companion_proposal_queue.sql');
const query=load('sql/companion-mission-lease-reconciliation-diagnostic.sql');
test('diagnostic recognizes actual Companion receipt and STOP statuses',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(schema);
  const insert=db.prepare("INSERT INTO computer_signed_proposals VALUES(?,?,?, '{}',1,2,?)");
  for(const [nonce,device,status] of [
   ['a','pc-1','PENDING'],['b','pc-1','CLAIMED'],['c','pc-1','AUTHORIZED_ONCE'],
   ['d','pc-1','REPORTED_COMPLETED_WINDOW_MATCHED'],
   ['e','pc-1','REVOKED_AFTER_AUTHORIZATION'],['f','pc-1','REVOKED'],
   ['g','pc-1','UNEXPECTED'],['h','pc-2','CLAIMED']
  ]) insert.run(nonce,device,'click',status);
  assert.deepEqual({...db.prepare(query).get('pc-1')},{
   total_proposals:7,open_proposals:3,possibly_executing:3,
   device_reported:1,revoked_after_authorization:1,unrecognized_statuses:1
  });
  assert.equal(db.prepare(query).get('pc-2').open_proposals,1);
 }finally{db.close();}
});
test('reported completion does not prove native quiescence',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(schema);
  db.prepare("INSERT INTO computer_signed_proposals VALUES('a','pc-1','click','{}',1,2,'REPORTED_COMPLETED')").run();
  const result=db.prepare(query).get('pc-1');
  assert.equal(result.open_proposals,0);
  assert.equal(result.device_reported,1);
  assert.match(query,/not independent proof of quiescence/i);
 }finally{db.close();}
});
test('empty queue is only a diagnostic and not a release authorization',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(schema);
  assert.deepEqual({...db.prepare(query).get('pc-1')},{
   total_proposals:0,open_proposals:0,possibly_executing:0,
   device_reported:0,revoked_after_authorization:0,unrecognized_statuses:0
  });
  assert.match(query,/No result of this query authorizes lease release/);
 }finally{db.close();}
});

test('receipt prefix must contain literal underscore, not SQL LIKE wildcard',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(schema);
  const insert=db.prepare("INSERT INTO computer_signed_proposals VALUES(?,?,?, '{}',1,2,?)");
  insert.run('x','pc-1','click','REPORTEDXCOMPLETED');
  insert.run('y','pc-1','click','REPORTED_COMPLETED');
  const result=db.prepare(query).get('pc-1');
  assert.equal(result.device_reported,1);
  assert.equal(result.unrecognized_statuses,1);
 }finally{db.close();}
});
