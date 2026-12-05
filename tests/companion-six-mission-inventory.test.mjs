import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const NOW=1800000000000;
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(read('migrations/0021_companion_mission_leases.sql'));
 const acquire=db.prepare(read('sql/companion-mission-lease-acquire.sql'));
 const inventory=db.prepare(read('sql/companion-six-mission-inventory.sql'));
 return {db,acquire,rows:(device='pc-1',now=NOW)=>inventory.all(device,now)};
}
test('six mission inventory is explicit and never claims live conversation or Windows access',()=>{
 const {db,rows}=fixture();try{
  const result=rows();
  assert.deepEqual(result.map(r=>r.mission_id),['00','01','02','03','04','05']);
  for(const row of result){
   assert.equal(row.diagnostic_status,'NO_ACTIVE_LEASE_NOT_PROOF_OF_IDLE');
   assert.equal(row.conversation_alive_verified,0);
   assert.equal(row.native_control_verified,0);
   assert.equal(row.can_reassign,0);
  }
 }finally{db.close();}
});
test('only lease holder is marked owned and a stale slot remains locked',()=>{
 const {db,acquire,rows}=fixture();try{
  assert.equal(acquire.run('lease-000000000001','pc-1','03','a'.repeat(64),NOW,NOW+30000,60000).changes,1);
  const current=rows();
  assert.equal(current.find(r=>r.mission_id==='03').diagnostic_status,'OWNED');
  assert.equal(current.filter(r=>r.lease_id!==null).length,1);
  assert.equal(rows('pc-1',NOW+40000).find(r=>r.mission_id==='03').diagnostic_status,'EXPIRED_BUT_STILL_LOCKED');
  assert.equal(rows('pc-2').every(r=>r.lease_id===null),true);
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.equal(rows('pc-1',NOW+40000).find(r=>r.mission_id==='03').diagnostic_status,'QUARANTINED');
  assert.equal(rows('pc-1').every(r=>r.can_reassign===0),true);
 }finally{db.close();}
});
