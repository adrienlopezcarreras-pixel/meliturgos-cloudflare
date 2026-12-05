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

test('unlisted mission holding device cannot masquerade as an idle PC',()=>{
 const {db,acquire,rows}=fixture();try{
  // Simulate a legacy/imported row; current acquisition must reject this owner.
  db.prepare("INSERT INTO companion_mission_leases (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run('lease-000000000099','pc-1','unexpected','b'.repeat(64),'ACTIVE',NOW,NOW+30000,NOW,NOW,NOW);
  const result=rows();
  assert.equal(result.length,6);
  for(const row of result){
   assert.equal(row.diagnostic_status,'UNLISTED_MISSION_HOLDS_DEVICE');
   assert.equal(row.device_locked_lease_count,1);
   assert.equal(row.can_reassign,0);
   assert.equal(row.native_control_verified,0);
  }
  assert.equal(rows('pc-2').every(row=>row.device_locked_lease_count===0),true);
 }finally{db.close();}
});
test('listed owner does not trigger an unlisted-owner warning',()=>{
 const {db,acquire,rows}=fixture();try{
  acquire.run('lease-000000000001','pc-1','03','a'.repeat(64),NOW,NOW+30000,60000);
  assert.equal(rows().every(row=>row.device_locked_lease_count===1),true);
  assert.ok(!rows().some(row=>row.diagnostic_status==='UNLISTED_MISSION_HOLDS_DEVICE'));
 }finally{db.close();}
});

test('new acquisitions reject noncanonical mission identifiers',()=>{
 const {db,acquire,rows}=fixture();try{
  for(const mission of ['unexpected','6','03-extra','']){
   assert.equal(acquire.run('lease-000000000099','pc-1',mission,'b'.repeat(64),NOW,NOW+30000,60000).changes,0,mission);
  }
  assert.equal(rows().every(row=>row.device_locked_lease_count===0),true);
  assert.equal(acquire.run('lease-000000000001','pc-1','03','a'.repeat(64),NOW,NOW+30000,60000).changes,1);
 }finally{db.close();}
});

test('non-owner missions see occupied device, never an apparently idle slot',()=>{
 const {db,acquire,rows}=fixture();
 try{
  assert.equal(acquire.run('lease-000000000001','pc-1','03','a'.repeat(64),NOW,NOW+30000,60000).changes,1);
  const inventory=rows();
  assert.equal(inventory.find(row=>row.mission_id==='03').diagnostic_status,'OWNED');
  for(const row of inventory.filter(row=>row.mission_id!=='03')){
   assert.equal(row.diagnostic_status,'OTHER_MISSION_HOLDS_DEVICE');
   assert.equal(row.device_locked_lease_count,1);
   assert.equal(row.can_reassign,0);
  }
  assert.equal(rows('pc-2').every(row=>row.diagnostic_status==='NO_ACTIVE_LEASE_NOT_PROOF_OF_IDLE'),true);
 }finally{db.close();}
});
