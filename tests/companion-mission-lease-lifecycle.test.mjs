import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const schema=readFileSync(new URL('../migrations/0021_companion_mission_leases.sql',import.meta.url),'utf8');
const acquireSql=readFileSync(new URL('../sql/companion-mission-lease-acquire.sql',import.meta.url),'utf8');
const releaseSql=readFileSync(new URL('../sql/companion-mission-lease-release.sql',import.meta.url),'utf8');
const NOW=1_800_000_000_000;
function fixture(){const db=new DatabaseSync(':memory:');db.exec(schema);return db;}
function acquire(db,{lease='lease-000000000001',device='pc-1',mission='01',hash='a'.repeat(64),now=NOW,expires=NOW+30000,max=60000}={}){
 return db.prepare(acquireSql).run(lease,device,mission,hash,now,expires,max).changes;
}
function release(db,{lease='lease-000000000001',device='pc-1',mission='01',hash='a'.repeat(64),state='REVOKED',reason='OWNER_RELEASE',now=NOW+1000}={}){
 return db.prepare(releaseSql).run(state,reason,now,lease,device,mission,hash).changes;
}
test('first acquisition wins, competing mission cannot take active slot',()=>{
 const db=fixture();try{
  assert.equal(acquire(db),1);
  assert.equal(acquire(db,{lease:'lease-000000000002',mission:'02'}),0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM companion_mission_leases WHERE state='ACTIVE'").get().n,1);
 }finally{db.close();}
});
test('releasing slot remains exclusive without native terminal proof',()=>{
 const db=fixture();try{
  assert.equal(acquire(db),1);
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.equal(acquire(db,{lease:'lease-000000000002',mission:'02'}),0);
  assert.equal(release(db),0);
  assert.equal(acquire(db,{lease:'lease-000000000002',mission:'02'}),0);
 }finally{db.close();}
});
test('same lease id cannot be duplicated and different devices can own slots',()=>{
 const db=fixture();try{
  assert.equal(acquire(db),1);
  assert.equal(acquire(db,{device:'pc-2'}),0);
  assert.equal(acquire(db,{lease:'lease-000000000002',device:'pc-2',mission:'02'}),1);
 }finally{db.close();}
});
test('acquisition refuses invalid or unbounded lease lifetime',()=>{
 for(const bad of [{expires:NOW},{expires:NOW+61000},{max:0},{max:3600001}]){
  const db=fixture();try{assert.equal(acquire(db,bad),0);}finally{db.close();}
 }
});
test('terminal release fails closed even with correct owner credentials',()=>{
 const db=fixture();try{
  assert.equal(acquire(db),1);
  for(const bad of [{mission:'02'},{device:'pc-2'},{lease:'lease-000000000002'},{hash:'b'.repeat(64)},{reason:''},{reason:null},{state:'ACTIVE'}]){
   assert.equal(release(db,bad),0);
  }
  assert.equal(release(db),0);
  assert.deepEqual({...db.prepare('SELECT state,release_reason FROM companion_mission_leases').get()},{state:'ACTIVE',release_reason:null});
  assert.equal(acquire(db,{lease:'lease-000000000002',mission:'02'}),0);
 }finally{db.close();}
});

test('acquisition refuses fractional, textual and nonpositive server timestamps',()=>{
 for(const bad of [
  {now:0,expires:30000},
  {now:-100,expires:29900},
  {now:NOW+0.5,expires:NOW+30000.5},
  {now:String(NOW),expires:NOW+30000},
  {expires:String(NOW+30000)},
  {max:'60000'}
 ]){
  const db=fixture();
  try{assert.equal(acquire(db,bad),0,JSON.stringify(bad));}
  finally{db.close();}
 }
});
