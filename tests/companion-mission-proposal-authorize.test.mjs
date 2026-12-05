import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('one-use authorization rechecks live lease, capability and proposal status',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('PRAGMA foreign_keys=ON');
  for(const path of ['migrations/0020_companion_proposal_queue.sql','migrations/0021_companion_mission_leases.sql','migrations/0023_companion_mission_proposal_bindings.sql'])db.exec(read(path));
  const now=1800000000000,lease='lease-000000000003',nonce='d'.repeat(32),key='a'.repeat(64);
  db.prepare("INSERT INTO companion_mission_leases (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(lease,'pc-1','03',key,'ACTIVE',now,now+30000,now,now,now);
  db.prepare("INSERT INTO computer_signed_proposals (nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES (?,?,?,?,?,?,?)").run(nonce,'pc-1','windows.input.click','{}',Math.floor(now/1000),Math.floor(now/1000)+30,'PENDING');
  const args=[nonce,lease,'pc-1','03',key,now];
  assert.equal(db.prepare(read('sql/companion-mission-proposal-authorize.sql')).run(...args).changes,0);
  assert.equal(db.prepare(read('sql/companion-mission-proposal-bind.sql')).run(...args).changes,1);
  const authorize=(overrides={})=>db.prepare(read('sql/companion-mission-proposal-authorize.sql')).run(...args.map((v,i)=>Object.hasOwn(overrides,i)?overrides[i]:v)).changes;
  assert.equal(authorize(),0); // PENDING cannot authorize: native claim is required.
  db.prepare("UPDATE computer_signed_proposals SET status='CLAIMED'").run();
  assert.equal(authorize({4:'b'.repeat(64)}),0);
  db.prepare('UPDATE companion_mission_leases SET issued_at=?, heartbeat_at=?').run(now-40000,now-36000);
  assert.equal(authorize(),0,'stale heartbeat cannot authorize');
  db.prepare('UPDATE companion_mission_leases SET issued_at=?, heartbeat_at=?').run(now,now);
  assert.equal(authorize({5:now+30000}),0);
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.equal(authorize(),0);
  db.prepare("UPDATE companion_mission_leases SET state='ACTIVE'").run();
  assert.equal(authorize(),1);
  assert.equal(authorize(),0);
  assert.equal(db.prepare('SELECT status FROM computer_signed_proposals WHERE nonce=?').get(nonce).status,'AUTHORIZED_ONCE');
 }finally{db.close();}
});
