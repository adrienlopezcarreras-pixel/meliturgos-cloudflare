import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyMax2AutonomyLeaseFence } from '../../src/evolution/max2-runtime-lease-fence.js';
import { AUTONOMY_RUNTIME_LEASE_KEY } from '../../src/evolution/autonomy-runtime-lease.js';
import { MAINTENANCE_FENCE_ID } from '../../src/maintenance/maintenance-gate.js';

const now = 1_800_000_000_000;
function dbFor({ status = 'LEASED:max2-owner', lastSeen = now + 60_000,
  metadata = { kind: 'AUTONOMY_RUNTIME_LEASE', expires_at: now + 60_000 },
  maintenance = 'CLEAR' } = {}) {
  return { prepare(sql) {
    return { bind(key) { return { first: async () => {
      if (key === AUTONOMY_RUNTIME_LEASE_KEY)
        return { status, last_seen: lastSeen, metadata_json: JSON.stringify(metadata) };
      if (key === MAINTENANCE_FENCE_ID) return { status: maintenance };
      return null;
    } }; } };
  } };
}

test('accepts exact live canonical lease owner and clear maintenance fence', async () => {
  assert.equal(await verifyMax2AutonomyLeaseFence({ db: dbFor(), owner: 'max2-owner', now }), true);
});
test('rejects another owner, expired or inconsistent lease proof', async () => {
  assert.equal(await verifyMax2AutonomyLeaseFence({ db: dbFor({ status: 'LEASED:other' }), owner: 'max2-owner', now }), false);
  assert.equal(await verifyMax2AutonomyLeaseFence({ db: dbFor({ lastSeen: now }), owner: 'max2-owner', now }), false);
  assert.equal(await verifyMax2AutonomyLeaseFence({ db: dbFor({ metadata: { kind: 'AUTONOMY_RUNTIME_LEASE', expires_at: now + 120_000 } }), owner: 'max2-owner', now }), false);
});
test('rejects paused maintenance fence and unavailable database', async () => {
  assert.equal(await verifyMax2AutonomyLeaseFence({ db: dbFor({ maintenance: 'PAUSED' }), owner: 'max2-owner', now }), false);
  assert.equal(await verifyMax2AutonomyLeaseFence({ db: null, owner: 'max2-owner', now }), false);
});

test('accepts a renewed lease whose authoritative last_seen exceeds acquisition metadata', async () => {
  const db = dbFor({ lastSeen: now + 180_000,
    metadata: { kind: 'AUTONOMY_RUNTIME_LEASE', expires_at: now - 1 } });
  assert.equal(await verifyMax2AutonomyLeaseFence({ db, owner: 'max2-owner', now }), true);
});

test('rejects malformed or future metadata beyond the renewed authoritative lease', async () => {
  assert.equal(await verifyMax2AutonomyLeaseFence({ db: dbFor({ metadata: { kind: 'AUTONOMY_RUNTIME_LEASE', expires_at: 'bad' } }), owner: 'max2-owner', now }), false);
  assert.equal(await verifyMax2AutonomyLeaseFence({ db: dbFor({ lastSeen: now + 60_000, metadata: { kind: 'AUTONOMY_RUNTIME_LEASE', expires_at: now + 90_000 } }), owner: 'max2-owner', now }), false);
});

test('fails closed on unknown or malformed maintenance status while accepting released status', async () => {
  for (const maintenance of ['UNKNOWN', 'PAUSED', '', 'RECOVERING']) {
    assert.equal(await verifyMax2AutonomyLeaseFence({
      db: dbFor({ maintenance }), owner: 'max2-owner', now,
    }), false, `maintenance status ${JSON.stringify(maintenance)} must not authorize work`);
  }
  assert.equal(await verifyMax2AutonomyLeaseFence({
    db: dbFor({ maintenance: 'RUNNING' }), owner: 'max2-owner', now,
  }), true);
});

test('lease rejects non-finite, non-integer and coerced timestamps',async()=>{
 for(const lastSeen of [NaN,Infinity,'not-a-time',String(now+60000),now+0.5]){
  assert.equal(await verifyMax2AutonomyLeaseFence({db:dbFor({lastSeen}),owner:'max2-owner',now}),false);
 }
 for(const at of [NaN,Infinity,0,String(now)]){
  assert.equal(await verifyMax2AutonomyLeaseFence({db:dbFor(),owner:'max2-owner',now:at}),false);
 }
 assert.equal(await verifyMax2AutonomyLeaseFence({db:dbFor({metadata:{kind:'AUTONOMY_RUNTIME_LEASE',expires_at:String(now+60000)}}),owner:'max2-owner',now}),false);
});
