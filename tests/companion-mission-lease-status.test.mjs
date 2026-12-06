import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const NOW=1800000000000;
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(read('migrations/0021_companion_mission_leases.sql'));
 const acquire=read('sql/companion-mission-lease-acquire.sql');
 const status=read('sql/companion-mission-lease-status.sql');
 const add=(id='lease-000000000001',device='pc-1',at=NOW)=>
  db.prepare(acquire).run(id,device,'01','a'.repeat(64),at,at+30000,60000);
 const check=(device='pc-1',at=NOW)=>db.prepare(status).get(device,at);
 return {db,add,check};
}
test('active exclusive Windows owner is visible without granting control',()=>{
 const {db,add,check}=fixture();try{
  assert.equal(check(),undefined);
  assert.equal(add().changes,1);
  const row=check();
  assert.equal(row.mission_id,'01');
  assert.equal(row.control_status,'OWNED');
  assert.equal(db.prepare('SELECT state FROM companion_mission_leases').get().state,'ACTIVE');
 }finally{db.close();}
});
test('expired lease remains locked until trusted reconciliation',()=>{
 const {db,add,check}=fixture();try{
  add();
  assert.equal(check('pc-1',NOW+30001).control_status,'EXPIRED_BUT_STILL_LOCKED');
  assert.equal(db.prepare('SELECT state FROM companion_mission_leases').get().state,'ACTIVE');
  assert.equal(add('lease-000000000002','pc-1',NOW+30002).changes,0);
 }finally{db.close();}
});
test('STOP quarantine never appears as a free slot',()=>{
 const {db,add,check}=fixture();try{
  add();
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.equal(check('pc-1',NOW+100000).control_status,'QUARANTINED');
  assert.equal(add('lease-000000000002','pc-1',NOW+100001).changes,0);
 }finally{db.close();}
});
test('device status is isolated and stale heartbeat remains locked',()=>{
 const {db,add,check}=fixture();try{
  add();
  assert.equal(check('pc-2'),undefined);
  assert.equal(check('pc-1',NOW+36000).control_status,'EXPIRED_BUT_STILL_LOCKED');
  db.prepare('UPDATE companion_mission_leases SET expires_at=?').run(NOW+200000);
  assert.equal(check('pc-1',NOW+36000).control_status,'HEARTBEAT_STALE_BUT_STILL_LOCKED');
 }finally{db.close();}
});

test('clock skew never makes a lease appear safely available',()=>{
 const {db,add,check}=fixture();try{
  add();
  assert.equal(check('pc-1',NOW-1).control_status,'CLOCK_BEFORE_ISSUE_BUT_STILL_LOCKED');
  db.prepare('UPDATE companion_mission_leases SET heartbeat_at=?').run(NOW+10000);
  assert.equal(check('pc-1',NOW+100).control_status,'FUTURE_HEARTBEAT_BUT_STILL_LOCKED');
  assert.equal(add('lease-000000000002','pc-1',NOW+101).changes,0);
 }finally{db.close();}
});

test('read-only diagnostics never claim native control or reassignment authority',()=>{
 const {db,add,check}=fixture();try{
  add();
  for(const now of [NOW-1,NOW,NOW+36000,NOW+100000]){
   const row=check('pc-1',now);
   assert.equal(row.native_control_verified,0);
   assert.equal(row.can_reassign,0);
  }
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  const quarantine=check('pc-1',NOW+100001);
  assert.equal(quarantine.native_control_verified,0);
  assert.equal(quarantine.can_reassign,0);
 }finally{db.close();}
});
