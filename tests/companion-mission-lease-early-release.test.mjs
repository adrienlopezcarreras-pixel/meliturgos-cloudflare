import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const load=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const schema=load('migrations/0021_companion_mission_leases.sql');
const acquire=load('sql/companion-mission-lease-acquire.sql');
const request=load('sql/companion-mission-lease-request-release.sql');
const release=load('sql/companion-mission-lease-release.sql');
const renew=load('sql/companion-mission-lease-renew.sql');
const start=1_800_000_000_000, end=start+1_800_000, early=start+120_000;
const lease='lease-000000000001', next='lease-000000000002', hash='a'.repeat(64);
function fixture(){
 const db=new DatabaseSync(':memory:');db.exec(schema);
 assert.equal(db.prepare(acquire).run(lease,'pc-1','01',hash,start,end,1_800_000).changes,1);
 return db;
}
const req=(db,now=early,id=lease,device='pc-1',mission='01',cap=hash)=>db.prepare(request).run(now,id,device,mission,cap).changes;
const row=db=>db.prepare('SELECT state,updated_at,expires_at,released_at FROM companion_mission_leases WHERE lease_id=?').get(lease);
test('two-minute completion initiates release immediately, no 30-minute wait',()=>{
 const db=fixture();try{
  assert.equal(req(db),1);
  assert.deepEqual({...row(db)},{state:'RELEASING',updated_at:early,expires_at:end,released_at:null});
  assert.equal(req(db,early+1),0,'duplicate cannot change timestamp');
  assert.equal(db.prepare(renew).run(early,early+30000,early,lease,'pc-1','01',hash,early,35000,1800000).changes,0);
 }finally{db.close();}
});
test('early release request cannot free slot until independent native proof',()=>{
 const db=fixture();try{
  assert.equal(req(db),1);
  assert.equal(db.prepare(release).run('REVOKED','MISSION_COMPLETE',early,lease,'pc-1','01',hash).changes,0);
  assert.equal(db.prepare(acquire).run(next,'pc-1','02',hash,early,early+30000,60000).changes,0);
  assert.equal(row(db).state,'RELEASING');
 }finally{db.close();}
});
test('wrong identity, capability, or stale/noninteger clock cannot begin release',()=>{
 const db=fixture();try{
  for(const args of [[early,next],[early,lease,'pc-2'],[early,lease,'pc-1','02'],[early,lease,'pc-1','01','b'.repeat(64)],[start-1],[early+0.5],[String(early)],[null]]){
   assert.equal(req(db,...args),0);
   assert.equal(row(db).state,'ACTIVE');
  }
  assert.equal(req(db),1);
 }finally{db.close();}
});
test('expiry is not automatic reassignment; valid late request starts reconciliation',()=>{
 const db=fixture();try{
  assert.equal(req(db,end+1),1);
  assert.equal(row(db).state,'RELEASING');
  assert.equal(db.prepare(acquire).run(next,'pc-1','02',hash,end+1,end+30001,60000).changes,0);
 }finally{db.close();}
});
