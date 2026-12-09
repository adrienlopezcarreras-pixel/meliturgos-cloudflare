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

test('release fences binding, claim and one-use authorization in the actual SQL chain',()=>{
 for(const phase of ['before-bind','before-claim','before-authorize','after-authorize']){
  const db=fixture();try{
   db.exec('PRAGMA foreign_keys=ON');
   for(const p of ['migrations/0020_companion_proposal_queue.sql','migrations/0023_companion_mission_proposal_bindings.sql'])db.exec(load(p));
   db.exec('CREATE TABLE computer_devices(id TEXT PRIMARY KEY, halted INTEGER NOT NULL, metadata TEXT NOT NULL, last_seen_at INTEGER NOT NULL)');
   const t=start+2000,nonce='e'.repeat(32);
   db.prepare('INSERT INTO computer_devices VALUES(?,?,?,?)').run('pc-1',0,JSON.stringify({remote_access_enabled:true,windows_session_id:1,windows_interactive:true}),t);
   db.prepare("INSERT INTO computer_signed_proposals (nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES (?,?,?,?,?,?,?)").run(nonce,'pc-1','windows.input.click','{}',t/1000,t/1000+30,'PENDING');
   const args=[nonce,lease,'pc-1','01',hash,t];
   const step=name=>db.prepare(load('sql/companion-mission-proposal-'+name+'.sql')).run(...args).changes;
   if(phase!=='before-bind')assert.equal(step('bind'),1);
   if(['before-authorize','after-authorize'].includes(phase))assert.equal(step('claim'),1);
   if(phase==='after-authorize')assert.equal(step('authorize'),1);
   assert.equal(req(db,t),1);
   const other='f'.repeat(32);
   db.prepare("INSERT INTO computer_signed_proposals (nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES (?,?,?,?,?,?,?)").run(other,'pc-1','windows.input.click','{}',t/1000,t/1000+30,'PENDING');
   assert.equal(db.prepare(load('sql/companion-mission-proposal-bind.sql')).run(other,...args.slice(1)).changes,0);
   assert.equal(step('bind'),0);
   assert.equal(step('claim'),0);
   assert.equal(step('authorize'),0);
   assert.equal(db.prepare(acquire).run(next,'pc-1','02',hash,t,t+30000,60000).changes,0);
   assert.equal(db.prepare(release).run('REVOKED','MISSION_COMPLETE',t,lease,'pc-1','01',hash).changes,0);
   const expected={'before-bind':'PENDING','before-claim':'PENDING','before-authorize':'CLAIMED','after-authorize':'AUTHORIZED_ONCE'}[phase];
   assert.equal(db.prepare('SELECT status FROM computer_signed_proposals WHERE nonce=?').get(nonce).status,expected);
   assert.equal(row(db).state,'RELEASING');
  }finally{db.close();}
 }
});
