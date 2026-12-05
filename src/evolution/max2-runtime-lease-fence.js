import { AUTONOMY_RUNTIME_LEASE_KEY } from './autonomy-runtime-lease.js';
import { MAINTENANCE_FENCE_ID } from '../maintenance/maintenance-gate.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };

// Read-only proof that this invocation still owns the canonical autonomy lease
// and that the maintenance fence has not paused the runtime.
export async function verifyMax2AutonomyLeaseFence({ db, owner, now = Date.now() } = {}) {
  if (!db?.prepare || typeof owner !== 'string' || !owner.trim()) return false;
  try {
    const [lease, maintenance] = await Promise.all([
      db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
        .bind(AUTONOMY_RUNTIME_LEASE_KEY).first(),
      db.prepare('SELECT status FROM dev_bridge_state WHERE bridge_id=?')
        .bind(MAINTENANCE_FENCE_ID).first(),
    ]);
    if (!lease || lease.status !== `LEASED:${owner}`) return false;
    if (Number(lease.last_seen || 0) <= Number(now)) return false;
    let metadata;
    try { metadata = JSON.parse(lease.metadata_json || '{}'); } catch { return false; }
    if (metadata.kind !== 'AUTONOMY_RUNTIME_LEASE' ||
        !Number.isSafeInteger(Number(metadata.expires_at)) ||
        Number(metadata.expires_at) <= 0 ||
        Number(metadata.expires_at) > Number(lease.last_seen || 0)) return false;
    if (maintenance && !['CLEAR', 'RUNNING'].includes(String(maintenance.status || '').toUpperCase())) return false;
    return true;
  } catch {
    return false;
  }
}

export function createMax2AutonomyLeaseFence({ db, owner, now = Date.now } = {}) {
  if (!db?.prepare || typeof owner !== 'string' || !owner.trim())
    fail('MAX2_CANONICAL_LEASE_OWNER_REQUIRED');
  return async () => verifyMax2AutonomyLeaseFence({ db, owner, now: now() });
}
