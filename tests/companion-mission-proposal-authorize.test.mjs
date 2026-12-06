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
  db.exec("CREATE TABLE computer_devices(id TEXT PRIMARY KEY, halted INTEGER NOT NULL, metadata TEXT NOT NULL, last_seen_at INTEGER NOT NULL)");
  const now=1800000000000,lease='lease-000000000003',nonce='d'.repeat(32),key='a'.repeat(64);
  db.prepare("INSERT INTO companion_mission_leases (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(lease,'pc-1','03',key,'ACTIVE',now,now+30000,now,now,now);
  db.prepare("INSERT INTO computer_signed_proposals (nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES (?,?,?,?,?,?,?)").run(nonce,'pc-1','windows.input.click','{}',Math.floor(now/1000),Math.floor(now/1000)+30,'PENDING');
  const goodMetadata=JSON.stringify({remote_access_enabled:true,windows_session_id:1,windows_interactive:true});
  db.prepare('INSERT INTO computer_devices(id,halted,metadata,last_seen_at) VALUES (?,?,?,?)').run('pc-1',0,goodMetadata,now);
  const args=[nonce,lease,'pc-1','03',key,now];
  assert.equal(db.prepare(read('sql/companion-mission-proposal-authorize.sql')).run(...args).changes,0);
  assert.equal(db.prepare(read('sql/companion-mission-proposal-bind.sql')).run(...args).changes,1);
  const authorize=(overrides={})=>db.prepare(read('sql/companion-mission-proposal-authorize.sql')).run(...args.map((v,i)=>Object.hasOwn(overrides,i)?overrides[i]:v)).changes;
  assert.equal(authorize(),0); // PENDING cannot authorize: native claim is required.
  db.prepare("UPDATE computer_signed_proposals SET status='CLAIMED'").run();
  assert.equal(authorize({4:'b'.repeat(64)}),0);
  db.prepare('UPDATE computer_devices SET halted=1').run();
  assert.equal(authorize(),0,'owner STOP must block authorization');
  db.prepare('UPDATE computer_devices SET halted=0, metadata=?').run(JSON.stringify({remote_access_enabled:false,windows_session_id:1,windows_interactive:true}));
  assert.equal(authorize(),0,'remote access opt-out must block');
  db.prepare('UPDATE computer_devices SET metadata=?').run(JSON.stringify({remote_access_enabled:true,windows_session_id:0,windows_interactive:true}));
  assert.equal(authorize(),0,'missing Windows session must block');
  db.prepare('UPDATE computer_devices SET metadata=?, last_seen_at=?').run(goodMetadata,now-36000);
  assert.equal(authorize(),0,'stale device heartbeat must block');
  db.prepare('UPDATE computer_devices SET last_seen_at=?').run(now-35000);
  assert.equal(authorize(),0,'exact 35-second heartbeat boundary is stale');
  db.prepare('UPDATE computer_devices SET last_seen_at=?').run(now+1);
  assert.equal(authorize(),0,'future device heartbeat must block');
  db.prepare('UPDATE computer_devices SET last_seen_at=?').run(now);
  db.prepare('UPDATE companion_mission_leases SET issued_at=?, heartbeat_at=?').run(now-40000,now-36000);
  assert.equal(authorize(),0,'stale heartbeat cannot authorize');
  db.prepare('UPDATE companion_mission_leases SET issued_at=?, heartbeat_at=?').run(now,now);
  assert.equal(authorize({5:now+30000}),0);
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.equal(authorize(),0);
  db.prepare("UPDATE companion_mission_leases SET state='ACTIVE'").run();

  db.prepare('UPDATE companion_mission_leases SET expires_at=?').run(now+3600001);
  assert.equal(authorize(),0,'overlong lease must not authorize even if D1 row exists');
  db.prepare('UPDATE companion_mission_leases SET expires_at=?').run(now+30000);

  const competing='e'.repeat(32);
  db.prepare("INSERT INTO computer_signed_proposals (nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES (?,?,?,?,?,?,?)").run(competing,'pc-1','windows.input.click','{}',Math.floor(now/1000),Math.floor(now/1000)+30,'CLAIMED');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM computer_signed_proposals WHERE device_id=? AND nonce<>? AND status IN ('CLAIMED','AUTHORIZED_ONCE') AND expires_at>?").get('pc-1',nonce,Math.floor(now/1000)).n,1,'competing proposal fixture must be active');
  assert.equal(authorize(),0,'competing in-flight claim blocks pre-input authorization');
  db.prepare("DELETE FROM computer_signed_proposals WHERE nonce=?").run(competing);
  assert.equal(authorize(),1);
  assert.equal(authorize(),0);
  assert.equal(db.prepare('SELECT status FROM computer_signed_proposals WHERE nonce=?').get(nonce).status,'AUTHORIZED_ONCE');
 }finally{db.close();}
});
