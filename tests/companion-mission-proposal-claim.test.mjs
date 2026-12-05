import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('mission-bound claim is one-use and blocked by owner STOP, stale heartbeat and competing claims',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('PRAGMA foreign_keys=ON');
  for(const p of ['migrations/0020_companion_proposal_queue.sql','migrations/0021_companion_mission_leases.sql','migrations/0023_companion_mission_proposal_bindings.sql'])db.exec(read(p));
  db.exec('CREATE TABLE computer_devices(id TEXT PRIMARY KEY, halted INTEGER NOT NULL, metadata TEXT NOT NULL, last_seen_at INTEGER NOT NULL)');
  const now=1800000000000,lease='lease-claim-000001',key='a'.repeat(64),nonce='e'.repeat(32);
  const metadata=JSON.stringify({remote_access_enabled:true,windows_session_id:1,windows_interactive:true});
  db.prepare('INSERT INTO computer_devices VALUES (?,?,?,?)').run('pc-1',0,metadata,now);
  db.prepare('INSERT INTO companion_mission_leases (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(lease,'pc-1','02',key,'ACTIVE',now,now+30000,now,now,now);
  const insertProposal=db.prepare('INSERT INTO computer_signed_proposals (nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES (?,?,?,?,?,?,?)');
  insertProposal.run(nonce,'pc-1','windows.input.click','{}',now/1000,now/1000+30,'PENDING');
  const args=[nonce,lease,'pc-1','02',key,now];
  const claim=()=>db.prepare(read('sql/companion-mission-proposal-claim.sql')).run(...args).changes;
  assert.equal(claim(),0,'unbound proposal cannot claim');
  assert.equal(db.prepare(read('sql/companion-mission-proposal-bind.sql')).run(...args).changes,1);
  db.prepare('UPDATE computer_devices SET halted=1').run();
  assert.equal(claim(),0,'owner STOP blocks claim');
  db.prepare('UPDATE computer_devices SET halted=0,last_seen_at=?').run(now-36000);
  assert.equal(claim(),0,'stale device blocks claim');
  db.prepare('UPDATE computer_devices SET last_seen_at=?').run(now);
  insertProposal.run('f'.repeat(32),'pc-1','windows.input.click','{}',now/1000,now/1000+30,'CLAIMED');
  assert.equal(claim(),0,'competing claim blocks claim');
  db.prepare("UPDATE computer_signed_proposals SET status='REVOKED' WHERE nonce=?").run('f'.repeat(32));
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.equal(claim(),0,'quarantined lease cannot claim');
  db.prepare("UPDATE companion_mission_leases SET state='ACTIVE', issued_at=?, heartbeat_at=?").run(now-40000,now-36000);
  assert.equal(claim(),0,'stale lease heartbeat cannot claim');
  db.prepare("UPDATE companion_mission_leases SET issued_at=?, heartbeat_at=?").run(now,now);
  assert.equal(claim(),1);
  assert.equal(claim(),0,'claim is one-use');
 }finally{db.close();}
});
