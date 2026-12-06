import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const schema = readFileSync(new URL('../migrations/0021_companion_mission_leases.sql', import.meta.url), 'utf8');
const renewSql = readFileSync(new URL('../sql/companion-mission-lease-renew.sql', import.meta.url), 'utf8');

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  const now = 1_800_000_000_000;
  db.prepare(`INSERT INTO companion_mission_leases
    (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
      'lease-000000000001', 'pc-1', '01', 'a'.repeat(64), 'ACTIVE',
      now, now + 30_000, now, now, now
    );
  return { db, now };
}

function renew(db, now, overrides = {}) {
  const o = {
    heartbeat: now + 10_000, expiry: now + 50_000, updated: now + 10_000,
    lease: 'lease-000000000001', device: 'pc-1', mission: '01',
    hash: 'a'.repeat(64), current: now + 10_000, age: 30_000,
    lifetime: 60_000, ...overrides
  };
  return db.prepare(renewSql).run(
    o.heartbeat, o.expiry, o.updated, o.lease, o.device,
    o.mission, o.hash, o.current, o.age, o.lifetime
  ).changes;
}

test('fresh authenticated owner can renew within bounded lifetime', () => {
  const { db, now } = fixture();
  try {
    assert.equal(renew(db, now), 1);
    assert.equal(db.prepare('SELECT expires_at AS expiry FROM companion_mission_leases').get().expiry, now + 50_000);
  } finally { db.close(); }
});

test('wrong mission, device, lease and capability cannot renew', () => {
  for (const bad of [{mission:'02'}, {device:'pc-2'}, {lease:'lease-000000000002'}, {hash:'b'.repeat(64)}]) {
    const { db, now } = fixture();
    try { assert.equal(renew(db, now, bad), 0); }
    finally { db.close(); }
  }
});

test('expired or stale heartbeat cannot renew', () => {
  for (const bad of [
    {current: 1_800_000_031_000, heartbeat:1_800_000_031_000, updated:1_800_000_031_000},
    {current: 1_800_000_020_000, heartbeat:1_800_000_020_000, updated:1_800_000_020_000, age: 5_000}
  ]) {
    const { db, now } = fixture();
    try { assert.equal(renew(db, now, bad), 0); }
    finally { db.close(); }
  }
});

test('renewal cannot extend past original maximum lifetime or move heartbeat backward', () => {
  for (const bad of [
    {expiry: 1_800_000_061_000},
    {heartbeat: 1_799_999_999_999},
    {updated: 1_799_999_999_999}
  ]) {
    const { db, now } = fixture();
    try { assert.equal(renew(db, now, bad), 0); }
    finally { db.close(); }
  }
});

test('revoked or releasing lease cannot renew', () => {
  for (const state of ['REVOKED', 'RELEASING']) {
    const { db, now } = fixture();
    try {
      if (state === 'REVOKED') {
        db.prepare("UPDATE companion_mission_leases SET state='REVOKED', released_at=?, release_reason='OWNER_STOP'").run(now);
      } else {
        db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
      }
      assert.equal(renew(db, now), 0);
    } finally { db.close(); }
  }
});

test('renewal rejects unbounded heartbeat and lease policies',()=>{
 for(const bad of [{age:0},{age:35001},{lifetime:0},{lifetime:3600001}]){
  const {db,now}=fixture();
  try{assert.equal(renew(db,now,bad),0,JSON.stringify(bad));}
  finally{db.close();}
 }
});
test('renewal rejects a server clock earlier than issue or stored heartbeat',()=>{
 for(const bad of [
  {current:1_799_999_999_999,heartbeat:1_799_999_999_999,updated:1_800_000_000_001},
  {current:1_799_999_999_999,heartbeat:1_800_000_000_000,updated:1_800_000_000_001}
 ]){
  const {db,now}=fixture();
  try{assert.equal(renew(db,now,bad),0);}
  finally{db.close();}
 }
});
