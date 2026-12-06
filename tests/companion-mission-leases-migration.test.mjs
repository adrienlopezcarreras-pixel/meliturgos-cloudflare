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
  now = 1_800_000_000_000,
  releasedAt = null,
  releaseReason = null,
  heartbeatAt = now,
  capabilityHash = 'a'.repeat(64)
} = {}) {
  db.prepare(`INSERT INTO companion_mission_leases
    (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,released_at,release_reason,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    leaseId, deviceId, missionId, capabilityHash, state,
    now, now + 60_000, heartbeatAt, releasedAt, releaseReason, now, now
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
    insertLease(db, { state: 'EXPIRED', releasedAt: 1_800_000_030_000, releaseReason: 'HEARTBEAT_EXPIRED' });
    insertLease(db, { leaseId: 'lease-000000000002', missionId: '02' });
    const rows = db.prepare('SELECT mission_id,state,release_reason FROM companion_mission_leases ORDER BY mission_id').all().map(row => ({...row}));
    assert.deepEqual(rows, [
      { mission_id: '01', state: 'EXPIRED', release_reason: 'HEARTBEAT_EXPIRED' },
      { mission_id: '02', state: 'ACTIVE', release_reason: null }
    ]);
    db.prepare("UPDATE companion_mission_leases SET state='REVOKED',released_at=issued_at,release_reason='OWNER_STOP' WHERE lease_id=?")
      .run('lease-000000000002');
    insertLease(db, { leaseId: 'lease-000000000003', missionId: '03' });
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM companion_mission_leases').get().count, 3);
  } finally { db.close(); }
});

test('invalid capability hashes, timestamps and terminal-state audit data are rejected', () => {
  const db = createDb();
  try {
    assert.throws(() => insertLease(db, { leaseId: 'lease-invalid-hash', now: 10, capabilityHash: 'not-a-hash' }), /CHECK constraint failed/);
    assert.throws(() => insertLease(db, { leaseId: 'lease-invalid-time', now: 20, heartbeatAt: 80_021 }), /CHECK constraint failed/);
    assert.throws(() => insertLease(db, { leaseId: 'lease-terminal-missing-audit', now: 30, state: 'EXPIRED' }), /CHECK constraint failed/);
    assert.throws(() => insertLease(db, { leaseId: 'lease-terminal-null-reason', now: 40, state: 'REVOKED', releasedAt: 40, releaseReason: null }), /CHECK constraint failed/);
    assert.throws(() => insertLease(db, { leaseId: 'lease-terminal-empty-reason', now: 50, state: 'EXPIRED', releasedAt: 50, releaseReason: '   ' }), /CHECK constraint failed/);
  } finally { db.close(); }
});
