import { MAINTENANCE_FENCE_ID } from '../maintenance/maintenance-gate.js';
// An atomic D1 lease prevents a manual resume and the periodic open-loop
// worker from running the same persistent DAG node concurrently.
// A Worker that crashes leaves a bounded lease; the next invocation may
// recover an idempotent RUNNING node once the lease expires.
export const WORK_RUN_LEASE_TTL_MS = 15 * 60 * 1000;

function leaseError(code) {
  return Object.assign(new Error(code), { code });
}

function assertLeaseInput(db, dagId) {
  if (!db || typeof db.prepare !== 'function') throw leaseError('WORK_DAG_LEASE_DB_REQUIRED');
  if (!String(dagId || '').trim() || String(dagId).length > 200) throw leaseError('WORK_DAG_LEASE_ID_INVALID');
}

async function ensureRunLeaseTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS work_dag_run_leases (
    dag_id TEXT PRIMARY KEY,
    lease_token TEXT NOT NULL,
    lease_until INTEGER NOT NULL
  )`).run();
}

export async function acquireD1WorkRunLease(db, dagId, {
  now = Date.now(),
  ttlMs = WORK_RUN_LEASE_TTL_MS,
  token = crypto.randomUUID(),
} = {}) {
  assertLeaseInput(db, dagId);
  const timestamp = Number(now);
  const ttl = Number(ttlMs);
  if (!Number.isFinite(timestamp) || !Number.isFinite(ttl) || ttl < 1_000 || ttl > WORK_RUN_LEASE_TTL_MS) {
    throw leaseError('WORK_DAG_LEASE_TIME_INVALID');
  }
  if (!String(token || '').trim()) throw leaseError('WORK_DAG_LEASE_TOKEN_INVALID');
  await ensureRunLeaseTable(db);
  // One SQLite statement performs the test-and-set atomically across Workers:
  // a second worker cannot replace an unexpired lease.
  const result = await db.prepare(`INSERT INTO work_dag_run_leases
    (dag_id, lease_token, lease_until) SELECT ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='PAUSED')
    ON CONFLICT(dag_id) DO UPDATE SET
      lease_token=excluded.lease_token,
      lease_until=excluded.lease_until
    WHERE work_dag_run_leases.lease_until <= ?`)
    .bind(String(dagId), String(token), timestamp + ttl, MAINTENANCE_FENCE_ID, timestamp).run();
  const changes = Number(result?.meta?.changes);
  if (!Number.isFinite(changes)) throw leaseError('WORK_DAG_LEASE_WRITE_UNVERIFIED');
  if (changes !== 1) return null;
  return { dagId: String(dagId), token: String(token), until: timestamp + ttl };
}

// A heartbeat must prove live ownership at the instant of renewal. It cannot
// resurrect an expired lease, shorten a newer renewal or bypass maintenance.
export async function renewD1WorkRunLease(db, lease, {
  now = Date.now(),
  ttlMs = WORK_RUN_LEASE_TTL_MS,
} = {}) {
  assertLeaseInput(db, lease?.dagId);
  if (!String(lease?.token || '').trim()) throw leaseError('WORK_DAG_LEASE_TOKEN_INVALID');
  const timestamp = Number(now);
  const ttl = Number(ttlMs);
  if (!Number.isFinite(timestamp) || !Number.isFinite(ttl) || ttl < 1_000 || ttl > WORK_RUN_LEASE_TTL_MS ||
      !Number.isFinite(timestamp + ttl)) throw leaseError('WORK_DAG_LEASE_TIME_INVALID');
  const until = timestamp + ttl;
  const result = await db.prepare(`UPDATE work_dag_run_leases
    SET lease_until=MAX(lease_until, ?)
    WHERE dag_id=? AND lease_token=? AND lease_until>?
      AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='PAUSED')`)
    .bind(until, lease.dagId, lease.token, timestamp, MAINTENANCE_FENCE_ID).run();
  const changes = Number(result?.meta?.changes);
  if (!Number.isFinite(changes) || (changes !== 0 && changes !== 1)) {
    throw leaseError('WORK_DAG_LEASE_RENEW_UNVERIFIED');
  }
  // The boolean is the only evidence returned; a concurrent heartbeat may
  // have set a later expiry, so do not claim an exact expiry from this write.
  return changes === 1;
}

export async function releaseD1WorkRunLease(db, lease) {
  if (!lease) return false;
  assertLeaseInput(db, lease.dagId);
  if (!String(lease.token || '').trim()) throw leaseError('WORK_DAG_LEASE_TOKEN_INVALID');
  // An old worker must never release a replacement worker's lease.
  const result = await db.prepare('DELETE FROM work_dag_run_leases WHERE dag_id=? AND lease_token=?')
    .bind(lease.dagId, lease.token).run();
  const changes = Number(result?.meta?.changes);
  if (!Number.isFinite(changes)) throw leaseError('WORK_DAG_LEASE_RELEASE_UNVERIFIED');
  return changes === 1;
}

// One timer per active invocation, never overlapping renewal writes. The
// scheduler is injectable for deterministic lifecycle tests.
export function startD1WorkRunHeartbeat(db, lease, {
  intervalMs = WORK_RUN_LEASE_TTL_MS / 3,
  clock = Date.now,
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  assertLeaseInput(db, lease?.dagId);
  if (!String(lease?.token || '').trim()) throw leaseError('WORK_DAG_LEASE_TOKEN_INVALID');
  if (!Number.isFinite(intervalMs) || intervalMs < 1_000 || intervalMs >= WORK_RUN_LEASE_TTL_MS ||
      !Number.isFinite(lease.until)) throw leaseError('WORK_DAG_LEASE_TIME_INVALID');
  let expiry = lease.until;
  let stopped = false;
  let lost = false;
  let timer = null;
  let pending = null;
  function assertActive() {
    if (stopped || lost || clock() >= expiry) throw leaseError('WORK_DAG_LEASE_LOST');
  }
  function arm() {
    if (!stopped && !lost) timer = schedule(tick, Math.min(intervalMs, Math.max(0, expiry - clock())));
  }
  function tick() {
    timer = null;
    if (stopped || lost || pending) return;
    const now = clock();
    if (now >= expiry) { lost = true; return; }
    pending = (async () => {
      try {
        if (!await renewD1WorkRunLease(db, lease, { now })) lost = true;
        else expiry = Math.max(expiry, now + WORK_RUN_LEASE_TTL_MS);
      } catch {
        lost = true;
      }
    })().finally(() => { pending = null; arm(); });
    return pending;
  }
  assertActive();
  arm();
  return {
    assertActive,
    async stop() {
      stopped = true;
      if (timer !== null) { cancel(timer); timer = null; }
      await pending;
    },
  };
}
