import { MAINTENANCE_FENCE_ID } from '../maintenance/maintenance-gate.js';
const LEASE_KEY = 'runtime-lease:autonomy-heartbeat';
export const SELF_AUDIT_RUNTIME_LEASE_KEY = 'runtime-lease:self-audit';
// The heartbeat runs every minute; an invocation killed before release used to
// block the next 4 ticks (41 of 56 ticks LEASE_BUSY on 18/10). 90 s covers a
// normal tick and frees the lease for the next minute.
const DEFAULT_LEASE_MS = 90 * 1000;
const MIN_LEASE_MS = 60 * 1000;
const MAX_LEASE_MS = 10 * 60 * 1000;

function normalizedLeaseMs(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LEASE_MS;
  return Math.max(MIN_LEASE_MS, Math.min(MAX_LEASE_MS, Math.trunc(parsed)));
}

function changedRows(result) {
  return Number(result?.meta?.changes ?? result?.changes ?? 0);
}

function ownerStatus(owner) {
  return `LEASED:${String(owner)}`;
}

export async function tryAcquireAutonomyRuntimeLease({
  db = null,
  leaseKey = LEASE_KEY,
  owner = crypto.randomUUID(),
  leaseMs = DEFAULT_LEASE_MS,
  now = Date.now(),
  memoryStore = null,
} = {}) {
  const acquiredAt = Number(now);
  const expiresAt = acquiredAt + normalizedLeaseMs(leaseMs);
  const ownerId = String(owner);

  if (!db) {
    const store = memoryStore ?? new Map();
    if (store.get(MAINTENANCE_FENCE_ID)?.status === 'PAUSED') {
      return { acquired: false, key: leaseKey, expires_at: 0 };
    }
    const current = store.get(leaseKey) || null;
    if (current && Number(current.expires_at || 0) > acquiredAt) {
      return { acquired: false, key: leaseKey, expires_at: Number(current.expires_at || 0) };
    }
    store.set(leaseKey, { owner: ownerId, acquired_at: acquiredAt, expires_at: expiresAt });
    return { acquired: true, key: leaseKey, expires_at: expiresAt, owner: ownerId };
  }

  const metadata = JSON.stringify({
    kind: 'AUTONOMY_RUNTIME_LEASE',
    acquired_at: acquiredAt,
    expires_at: expiresAt,
  });
  const result = await db.prepare(`
    INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
    SELECT ?,?,?,?
    WHERE NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='PAUSED')
    ON CONFLICT(bridge_id) DO UPDATE SET
      last_seen=excluded.last_seen,
      status=excluded.status,
      metadata_json=excluded.metadata_json
    WHERE dev_bridge_state.last_seen <= ?
  `).bind(leaseKey, expiresAt, ownerStatus(ownerId), metadata, MAINTENANCE_FENCE_ID, acquiredAt).run();

  if (changedRows(result) === 1) {
    return { acquired: true, key: leaseKey, expires_at: expiresAt, owner: ownerId };
  }

  const current = await db.prepare('SELECT last_seen FROM dev_bridge_state WHERE bridge_id=?')
    .bind(leaseKey)
    .first();
  return { acquired: false, key: leaseKey, expires_at: Number(current?.last_seen || 0) };
}

export async function releaseAutonomyRuntimeLease({
  db = null,
  leaseKey = LEASE_KEY,
  owner,
  memoryStore = null,
} = {}) {
  const ownerId = String(owner || '');
  if (!ownerId) return false;

  if (!db) {
    if (!memoryStore) return false;
    const current = memoryStore.get(leaseKey) || null;
    if (!current || current.owner !== ownerId) return false;
    memoryStore.delete(leaseKey);
    return true;
  }

  const result = await db.prepare(`
    UPDATE dev_bridge_state
    SET last_seen=0,status='RELEASED',metadata_json='{}'
    WHERE bridge_id=? AND status=?
  `).bind(leaseKey, ownerStatus(ownerId)).run();
  return changedRows(result) === 1;
}

// A tick that waits on models for minutes outlived the 90 s lease: the next
// tick started on the same job and their writes collided (JOB_UPDATE_CONFLICT,
// TEACHER_REQUEST_ALREADY_PENDING on 25/10). The owner extends the lease while
// it is alive; a killed tick stops renewing and the lease still expires.
export async function renewAutonomyRuntimeLease({ db = null, leaseKey = LEASE_KEY, owner, leaseMs = DEFAULT_LEASE_MS, now = Date.now(), memoryStore = null } = {}) {
  const ownerId = String(owner || '');
  if (!ownerId) return false;
  const expiresAt = Number(now) + normalizedLeaseMs(leaseMs);
  if (!db) {
    if (memoryStore?.get(MAINTENANCE_FENCE_ID)?.status === 'PAUSED') return false;
    const current = memoryStore?.get(leaseKey) || null;
    if (!current || current.owner !== ownerId || Number(current.expires_at || 0) <= Number(now)) return false;
    memoryStore.set(leaseKey, { ...current, expires_at: Math.max(Number(current.expires_at), expiresAt) });
    return true;
  }
  const result = await db.prepare(`
    UPDATE dev_bridge_state SET last_seen=MAX(last_seen, ?)
    WHERE bridge_id=? AND status=? AND last_seen > ?
      AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='PAUSED')
  `).bind(expiresAt, leaseKey, ownerStatus(ownerId), Number(now), MAINTENANCE_FENCE_ID).run();
  return changedRows(result) === 1;
}

// A hung tick must not hold the lease forever (26/10: one tick renewed it for
// over an hour and MAX stayed LEASE_BUSY): renewal stops after maxHoldMs.
export function keepAutonomyRuntimeLeaseAlive(args, { everyMs = 30_000, maxHoldMs = MAX_LEASE_MS, now = Date.now,
  expiresAt = null, onLost = null } = {}) {
  const until = now() + maxHoldMs;
  let confirmedExpiry = Number(expiresAt) || null;
  let stopped = false;
  let renewing = false;
  let timer;
  const stop = () => { stopped = true; clearInterval(timer); };
  const lost = reason => {
    if (stopped) return;
    stop();
    onLost?.(reason);
  };
  timer = setInterval(async () => {
    if (stopped) return;
    const at = now();
    if (at >= until) { lost('LEASE_HOLD_LIMIT'); return; }
    // A hung renewal must not suppress the last confirmed expiry check.
    if (onLost && confirmedExpiry !== null && at >= confirmedExpiry) {
      lost('LEASE_CONFIRMATION_EXPIRED'); return;
    }
    if (renewing) return;
    renewing = true;
    try {
      const ok = await renewAutonomyRuntimeLease({ ...args, now: at });
      if (stopped) return;
      if (!ok) { lost('LEASE_RENEWAL_REFUSED'); return; }
      if (onLost && confirmedExpiry !== null && now() >= confirmedExpiry) {
        lost('LEASE_CONFIRMATION_EXPIRED'); return;
      }
      confirmedExpiry = Math.max(confirmedExpiry || 0, at + normalizedLeaseMs(args.leaseMs));
    } catch {
      // Opt-in owners fail closed on uncertainty. Historical callers retain
      // their existing retry-on-error behavior, without overlapping renewals.
      if (onLost) lost('LEASE_RENEWAL_UNCONFIRMED');
    } finally { renewing = false; }
  }, everyMs);
  return stop;
}

// MEL-MANIFEST-02: resume recipe. Each step of a mission records a durable
// checkpoint BEFORE its first write (status STARTED) and marks it DONE after
// its last write. A tick killed between two writes leaves STARTED: once the
// lease expires, the next owner resumes that same job and step — never a new
// job — and a step already DONE is skipped, so nothing runs twice.
const CHECKPOINT_KEY = 'runtime-checkpoint:autonomy';

const validId = value => typeof value === 'string' && value.length <= 512 && value.trim().length > 0;
const validTime = value => Number.isSafeInteger(value) && value >= 0;

async function readCheckpointRow(db, memoryStore) {
  const row = db
    ? await db.prepare('SELECT status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(CHECKPOINT_KEY).first()
    : memoryStore?.get(CHECKPOINT_KEY);
  if (!row) return null;
  let value;
  try { value = db ? JSON.parse(row.metadata_json) : row; } catch { /* fail closed below */ }
  // Old checkpoints have neither acquisition time nor attempt ID. They may
  // be resumed under a new claim, never completed with an unbound result.
  if (!value || !['STARTED', 'DONE'].includes(value.status) || value.status !== row.status
      || !validId(value.job_id) || !validId(value.step) || !validId(value.owner)
      || !validTime(value.started_at) || !Number.isSafeInteger(value.attempts) || value.attempts < 1
      || (value.status === 'DONE' && !validTime(value.done_at))
      || (('attempt_id' in value || 'lease_acquired_at' in value)
        && (!validId(value.attempt_id) || !validTime(value.lease_acquired_at)))) {
    throw new Error('AUTONOMY_CHECKPOINT_CORRUPT');
  }
  return { value, raw: db ? row.metadata_json : row };
}

async function currentLease({ db, memoryStore, owner, now }) {
  if (!validId(owner) || !validTime(now)) return null;
  if (!db) {
    const lease = memoryStore?.get(LEASE_KEY);
    return lease?.owner === owner && lease.expires_at > now && validTime(lease.acquired_at)
      && lease.acquired_at <= now ? lease : null;
  }
  const row = await db.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen>?')
    .bind(LEASE_KEY, ownerStatus(owner), now).first();
  if (!row) return null;
  const lease = JSON.parse(row.metadata_json);
  return validTime(lease?.acquired_at) && lease.acquired_at <= now
    ? { acquired_at: lease.acquired_at, raw: row.metadata_json } : null;
}

// Read checks alone cannot stop a takeover between await and write. Compare
// both the previous checkpoint and the lease generation in the write itself.
// Renewal only extends last_seen and keeps the original lease metadata.
async function writeCheckpointRow({ db, memoryStore, owner, now }, previous, lease, next) {
  const json = JSON.stringify(next);
  if (!db) {
    const live = memoryStore.get(LEASE_KEY);
    if (memoryStore.get(CHECKPOINT_KEY) !== previous?.raw || memoryStore.get(MAINTENANCE_FENCE_ID)?.status === 'PAUSED'
        || live?.owner !== owner || live.acquired_at !== lease.acquired_at || !(live.expires_at > now)) return false;
    memoryStore.set(CHECKPOINT_KEY, Object.freeze({ ...next }));
    return true;
  }
  const guard = `EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen>? AND metadata_json=?)
    AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='PAUSED')`;
  const args = [LEASE_KEY, ownerStatus(owner), now, lease.raw, MAINTENANCE_FENCE_ID];
  const result = previous
    ? await db.prepare(`UPDATE dev_bridge_state SET last_seen=?,status=?,metadata_json=?
        WHERE bridge_id=? AND status=? AND metadata_json=? AND ${guard}`)
      .bind(now, next.status, json, CHECKPOINT_KEY, previous.value.status, previous.raw, ...args).run()
    : await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
        SELECT ?,?,?,? WHERE ${guard} ON CONFLICT(bridge_id) DO NOTHING`)
      .bind(CHECKPOINT_KEY, now, next.status, json, ...args).run();
  return changedRows(result) === 1;
}

export async function beginAutonomyCheckpoint({ db, memoryStore, owner, jobId, step, now = Date.now() } = {}) {
  if (!validId(jobId) || !validId(step)) return { run: false, reason: 'CHECKPOINT_ID_REQUIRED' };
  const previous = await readCheckpointRow(db, memoryStore);
  const current = previous?.value;
  const same = current?.job_id === jobId && current.step === step;
  if (same && current.status === 'DONE') return { run: false, reason: 'STEP_ALREADY_DONE', checkpoint: current };
  const resumed = current?.status === 'STARTED';
  if (resumed && !same) return { run: false, reason: 'OTHER_STEP_PENDING' };
  const scope = { db, memoryStore, owner, now };
  const lease = await currentLease(scope);
  if (!lease) return { run: false, reason: 'LEASE_REQUIRED' };
  if (resumed && current.owner === owner && current.lease_acquired_at === lease.acquired_at) {
    return { run: false, reason: 'STEP_IN_PROGRESS' };
  }
  const next = { job_id: jobId, step, status: 'STARTED', owner,
    lease_acquired_at: lease.acquired_at, attempt_id: crypto.randomUUID(),
    started_at: resumed ? current.started_at : now, attempts: resumed ? current.attempts + 1 : 1 };
  if (!Number.isSafeInteger(next.attempts) || !await writeCheckpointRow(scope, previous, lease, next)) {
    return { run: false, reason: 'CHECKPOINT_WRITE_REFUSED' };
  }
  return { run: true, resumed, checkpoint: next };
}

export async function completeAutonomyCheckpoint({ db, memoryStore, owner, jobId, step, attemptId, now = Date.now() } = {}) {
  if (!validId(attemptId)) return false;
  const previous = await readCheckpointRow(db, memoryStore);
  const current = previous?.value;
  if (current?.status !== 'STARTED' || current.job_id !== jobId || current.step !== step
      || current.owner !== owner || current.attempt_id !== attemptId) return false;
  const scope = { db, memoryStore, owner, now };
  const lease = await currentLease(scope);
  if (!lease || lease.acquired_at !== current.lease_acquired_at) return false;
  return writeCheckpointRow(scope, previous, lease, { ...current, status: 'DONE', done_at: now });
}

// What the next lease owner must do first: the interrupted job/step, if any.
export async function pendingAutonomyCheckpoint({ db, memoryStore } = {}) {
  const current = (await readCheckpointRow(db, memoryStore))?.value;
  return current?.status === 'STARTED' ? { job_id: current.job_id, step: current.step, attempts: current.attempts } : null;
}

export const AUTONOMY_RUNTIME_CHECKPOINT_KEY = CHECKPOINT_KEY;
export const AUTONOMY_RUNTIME_LEASE_KEY = LEASE_KEY;
export const AUTONOMY_RUNTIME_LEASE_MS = DEFAULT_LEASE_MS;
