import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const load=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const schema=load('migrations/0020_companion_proposal_queue.sql');
const query=load('sql/companion-mission-lease-reconciliation-diagnostic.sql');
test('diagnostic reports pending, claimed, authorized and unrecognized proposals',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(schema);
  const insert=db.prepare("INSERT INTO computer_signed_proposals VALUES(?,?,?, '{}',1,2,?)");
  for(const [nonce,device,status] of [
   ['a','pc-1','PENDING'],['b','pc-1','CLAIMED'],['c','pc-1','AUTHORIZED_ONCE'],
   ['d','pc-1','COMPLETED'],['e','pc-1','UNEXPECTED'],['f','pc-2','CLAIMED']
  ]) insert.run(nonce,device,'click',status);
  assert.deepEqual(db.prepare(query).get('pc-1'),{
   total_proposals:5,open_proposals:3,possibly_executing:2,unrecognized_statuses:1
  });
  assert.equal(db.prepare(query).get('pc-2').open_proposals,1);
 }finally{db.close();}
});
test('empty queue is only a diagnostic and not a release authorization',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(schema);
  assert.deepEqual(db.prepare(query).get('pc-1'),{
   total_proposals:0,open_proposals:0,possibly_executing:0,unrecognized_statuses:0
  });
  assert.match(query,/NOT a native-quiescence attestation/);
 }finally{db.close();}
});
