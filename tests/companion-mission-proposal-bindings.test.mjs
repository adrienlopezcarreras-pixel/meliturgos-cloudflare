import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('proposal provenance is unique, identity-matched and immutable',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(read('migrations/0020_companion_proposal_queue.sql'));
  db.exec(read('migrations/0021_companion_mission_leases.sql'));
  db.exec(read('migrations/0023_companion_mission_proposal_bindings.sql'));
  const now=1800000000000;
  db.prepare("INSERT INTO companion_mission_leases (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run('lease-000000000001','pc-1','01','a'.repeat(64),'ACTIVE',now,now+30000,now,now,now);
  db.prepare("INSERT INTO computer_signed_proposals (nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES (?,?,?,?,?,?,?)").run('b'.repeat(32),'pc-1','windows.input.click','{}',Math.floor(now/1000),Math.floor(now/1000)+30,'PENDING');
  const insert=(device,mission,nonce='b'.repeat(32))=>db.prepare('INSERT INTO companion_mission_proposal_bindings (proposal_nonce,lease_id,device_id,mission_id,bound_at) VALUES (?,?,?,?,?)').run(nonce,'lease-000000000001',device,mission,now);
  assert.throws(()=>insert('pc-2','01'),/COMPANION_BINDING_IDENTITY_MISMATCH/);
  assert.throws(()=>insert('pc-1','02'),/COMPANION_BINDING_IDENTITY_MISMATCH/);
  assert.throws(()=>insert('pc-1','99'),/COMPANION_BINDING_IDENTITY_MISMATCH|CHECK constraint failed/);
  assert.equal(insert('pc-1','01').changes,1);
  assert.throws(()=>insert('pc-1','01'),/UNIQUE constraint failed/);
  assert.throws(()=>db.prepare("UPDATE companion_mission_proposal_bindings SET mission_id='02'").run(),/COMPANION_BINDING_IMMUTABLE/);
  assert.throws(()=>db.prepare('DELETE FROM companion_mission_proposal_bindings').run(),/COMPANION_BINDING_DELETE_FORBIDDEN/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM companion_mission_proposal_bindings').get().n,1);
 }finally{db.close();}
});

test('guarded binding rejects stale lease, wrong capability, and already authorized proposal',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('PRAGMA foreign_keys=ON');
  for(const path of ['migrations/0020_companion_proposal_queue.sql','migrations/0021_companion_mission_leases.sql','migrations/0023_companion_mission_proposal_bindings.sql'])db.exec(read(path));
  const now=1800000000000;
  db.prepare("INSERT INTO companion_mission_leases (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run('lease-000000000002','pc-1','02','a'.repeat(64),'ACTIVE',now,now+30000,now,now,now);
  db.prepare("INSERT INTO computer_signed_proposals (nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES (?,?,?,?,?,?,?)").run('c'.repeat(32),'pc-1','windows.input.click','{}',Math.floor(now/1000),Math.floor(now/1000)+30,'PENDING');
  const sql=read('sql/companion-mission-proposal-bind.sql');
  const bind=(key,at=now,state='ACTIVE')=>{
   db.prepare('UPDATE companion_mission_leases SET state=? WHERE lease_id=?').run(state,'lease-000000000002');
   return db.prepare(sql).run('c'.repeat(32),'lease-000000000002','pc-1','02',key,at).changes;
  };
  assert.equal(bind('b'.repeat(64)),0);
  assert.equal(bind('a'.repeat(64),now+30000),0);
  assert.equal(bind('a'.repeat(64),now,'RELEASING'),0);
  db.prepare("UPDATE computer_signed_proposals SET status='AUTHORIZED_ONCE'").run();
  assert.equal(bind('a'.repeat(64)),0);
  db.prepare("UPDATE computer_signed_proposals SET status='PENDING'").run();
  db.prepare('UPDATE companion_mission_leases SET expires_at=?').run(now+3600001);
  assert.equal(bind('a'.repeat(64)),0,'overlong ACTIVE lease must not bind an otherwise PENDING proposal');
  db.prepare('UPDATE companion_mission_leases SET expires_at=?, issued_at=?, heartbeat_at=?').run(now+30000,now,now);

  assert.equal(bind('a'.repeat(64)),1);
  assert.equal(bind('a'.repeat(64)),0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM companion_mission_proposal_bindings').get().n,1);
 }finally{db.close();}
});
