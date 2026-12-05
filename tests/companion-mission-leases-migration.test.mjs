import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migration = readFileSync(new URL('../migrations/0021_companion_mission_leases.sql', import.meta.url), 'utf8');

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(migration);
  return db;
}

function insertLease(db, {
  leaseId = 'lease-000000000001',
  deviceId = 'windows-pc-1',
  missionId = '01',
  state = 'ACTIVE',
  now = 1_800_000_000_000
} = {}) {
  db.prepare(`INSERT INTO companion_mission_leases
    (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    leaseId, deviceId, missionId, 'a'.repeat(64), state,
    now, now + 60_000, now, now, now
  );
}

test('mission lease migration creates the audit registry and required indexes', () => {
  const db = createDb();
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='companion_mission_leases'").get();
    assert.ok(table);
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(row => row.name);
    assert.ok(indexes.includes('idx_companion_mission_leases_one_owner_per_device'));
    assert.ok(indexes.includes('idx_companion_mission_leases_expiry'));
    assert.ok(indexes.includes('idx_companion_mission_leases_mission_history'));
  } finally { db.close(); }
});

test('only one ACTIVE or RELEASING mission lease can own a device', () => {
  const db = createDb();
  try {
    insertLease(db);
    assert.throws(() => insertLease(db, { leaseId: 'lease-000000000002', missionId: '02' }), /UNIQUE constraint failed/);
    assert.throws(() => insertLease(db, { leaseId: 'lease-000000000003', missionId: '03', state: 'RELEASING' }), /UNIQUE constraint failed/);
  } finally { db.close(); }
});

test('expired and revoked leases remain auditable without blocking a new owner', () => {
  const db = createDb();
  try {
    insertLease(db, { state: 'EXPIRED' });
    insertLease(db, { leaseId: 'lease-000000000002', missionId: '02' });
    const rows = db.prepare('SELECT mission_id,state FROM companion_mission_leases ORDER BY mission_id').all();
    assert.deepEqual(rows, [{ mission_id: '01', state: 'EXPIRED' }, { mission_id: '02', state: 'ACTIVE' }]);
    db.prepare("UPDATE companion_mission_leases SET state='REVOKED',released_at=issued_at,release_reason='OWNER_STOP' WHERE lease_id=?")
      .run('lease-000000000002');
    insertLease(db, { leaseId: 'lease-000000000003', missionId: '03' });
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM companion_mission_leases').get().count, 3);
  } finally { db.close(); }
});

test('invalid capability hashes and inconsistent lease timestamps are rejected', () => {
  const db = createDb();
  try {
    assert.throws(() => db.prepare(`INSERT INTO companion_mission_leases
      (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run('lease-invalid-hash','pc','01','not-a-hash','ACTIVE',10,20,10,10,10), /CHECK constraint failed/);
    assert.throws(() => db.prepare(`INSERT INTO companion_mission_leases
      (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run('lease-invalid-time','pc','01','b'.repeat(64),'ACTIVE',20,10,20,20,20), /CHECK constraint failed/);
  } finally { db.close(); }
});
