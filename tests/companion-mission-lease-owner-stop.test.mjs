import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const load = name => readFileSync(new URL('../'+name,import.meta.url),'utf8');
const schema=load('migrations/0021_companion_mission_leases.sql');
const acquire=load('sql/companion-mission-lease-acquire.sql');
const stop=load('sql/companion-mission-lease-owner-stop.sql');
const finalize=load('sql/companion-mission-lease-owner-stop-finalize.sql');
const NOW=1_800_000_000_000;
function fixture(){
 const db=new DatabaseSync(':memory:');db.exec(schema);
 const insert=(lease,device,mission)=>db.prepare(acquire).run(lease,device,mission,'a'.repeat(64),NOW,NOW+30000,60000).changes;
 return {db,insert};
}
test('owner STOP quarantines active slot and blocks other missions',()=>{
 const {db,insert}=fixture();try{
  assert.equal(insert('lease-000000000001','pc-1','01'),1);
  assert.equal(db.prepare(stop).run(NOW+1000,'pc-1').changes,1);
  assert.equal(db.prepare("SELECT state FROM companion_mission_leases WHERE device_id='pc-1'").get().state,'RELEASING');
  assert.equal(insert('lease-000000000002','pc-1','02'),0);
 }finally{db.close();}
});
test('STOP finalization requires exact lease and quarantined state',()=>{
 const {db,insert}=fixture();try{
  assert.equal(insert('lease-000000000001','pc-1','01'),1);
  assert.equal(db.prepare(finalize).run(NOW+1000,'pc-1','lease-000000000001').changes,0);
  assert.equal(db.prepare(stop).run(NOW+1000,'pc-1').changes,1);
  assert.equal(db.prepare(finalize).run(NOW+2000,'pc-1','lease-000000000002').changes,0);
  assert.equal(db.prepare(finalize).run(NOW+2000,'pc-2','lease-000000000001').changes,0);
  assert.equal(db.prepare(finalize).run(NOW+2000,'pc-1','lease-000000000001').changes,1);
  assert.equal(db.prepare(finalize).run(NOW+2000,'pc-1','lease-000000000001').changes,0);
  assert.deepEqual(db.prepare("SELECT state,release_reason FROM companion_mission_leases").get(),{state:'REVOKED',release_reason:'OWNER_STOP'});
  assert.equal(insert('lease-000000000002','pc-1','02'),1);
 }finally{db.close();}
});
test('STOP cannot mutate another device and is idempotent',()=>{
 const {db,insert}=fixture();try{
  assert.equal(insert('lease-000000000001','pc-1','01'),1);
  assert.equal(insert('lease-000000000002','pc-2','02'),1);
  assert.equal(db.prepare(stop).run(NOW+1000,'pc-1').changes,1);
  assert.equal(db.prepare(stop).run(NOW+1000,'pc-1').changes,0);
  assert.equal(db.prepare("SELECT state FROM companion_mission_leases WHERE device_id='pc-2'").get().state,'ACTIVE');
 }finally{db.close();}
});
