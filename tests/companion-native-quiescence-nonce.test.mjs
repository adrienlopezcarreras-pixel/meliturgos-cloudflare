import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const schema=read('migrations/0021_companion_mission_leases.sql');
const nonces=read('migrations/0022_companion_native_quiescence_nonces.sql');
const acquire=read('sql/companion-mission-lease-acquire.sql');
const record=read('sql/companion-native-quiescence-record-nonce.sql');
const NOW=1800000000000;
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec('PRAGMA foreign_keys=ON;');db.exec(schema);db.exec(nonces);
 db.prepare(acquire).run('lease-000000000001','pc-1','01','a'.repeat(64),NOW,NOW+30000,60000);
 const insert=(device='pc-1',nonce='b'.repeat(32),lease='lease-000000000001',at=NOW+2000)=>
  db.prepare(record).run(device,nonce,lease,NOW+1000,'c'.repeat(64),at).changes;
 return {db,insert};
}
test('only quarantined lease can record an attestation nonce',()=>{
 const {db,insert}=fixture();try{
  assert.equal(insert(),0);
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.equal(insert(),1);
  assert.equal(insert(),0);
 }finally{db.close();}
});
test('nonce is scoped to authenticated device and correct lease',()=>{
 const {db,insert}=fixture();try{
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.equal(insert('pc-2'),0);
  assert.equal(insert('pc-1','b'.repeat(32),'lease-000000000002'),0);
  assert.equal(insert('pc-1','b'.repeat(32)),1);
  assert.equal(insert('pc-1','d'.repeat(32)),1);
 }finally{db.close();}
});
test('invalid nonce, digest and impossible chronology are rejected',()=>{
 const {db,insert}=fixture();try{
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.equal(insert('pc-1','e'.repeat(32),'lease-000000000001',NOW),0);
  assert.throws(()=>insert('pc-1','bad'));
  assert.throws(()=>db.prepare(record).run('pc-1','f'.repeat(32),'lease-000000000001',NOW+1000,'bad',NOW+2000));
 }finally{db.close();}
});
