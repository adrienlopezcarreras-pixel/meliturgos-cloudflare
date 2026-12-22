import { AUTONOMY_RUNTIME_LEASE_KEY } from './autonomy-runtime-lease.js';
import { MAINTENANCE_FENCE_ID } from '../maintenance/maintenance-gate.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };

// Read-only proof that this invocation still owns the canonical autonomy lease
// and that the maintenance fence has not paused the runtime.
export async function verifyMax2AutonomyLeaseFence({ db, owner, now = Date.now() } = {}) {
  if (!db?.prepare || typeof owner !== 'string' || !owner.trim() ||
      !Number.isSafeInteger(now) || now <= 0) return false;
  try {
    const [lease, maintenance] = await Promise.all([
      db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
        .bind(AUTONOMY_RUNTIME_LEASE_KEY).first(),
      db.prepare('SELECT status FROM dev_bridge_state WHERE bridge_id=?')
        .bind(MAINTENANCE_FENCE_ID).first(),
    ]);
    return validMax2LeaseRows({lease,maintenance,owner,now});
  } catch {
    return false;
  }
}

export function validMax2LeaseRows({lease,maintenance,owner,now}) {
    if (typeof owner !== 'string' || !owner.trim() || !Number.isSafeInteger(now) || now <= 0) return false;
    if (!lease || lease.status !== `LEASED:${owner}`) return false;
    if (!Number.isSafeInteger(lease.last_seen) || lease.last_seen <= now) return false;
    let metadata;
    try { metadata = JSON.parse(lease.metadata_json || '{}'); } catch { return false; }
    if (metadata?.kind !== 'AUTONOMY_RUNTIME_LEASE' ||
        !Number.isSafeInteger(metadata.expires_at) ||
        metadata.expires_at <= 0 ||
        metadata.expires_at > lease.last_seen) return false;
    if (maintenance && !['CLEAR', 'RUNNING'].includes(String(maintenance.status || '').toUpperCase())) return false;
    return true;
}

export function createMax2AutonomyLeaseFence({ db, owner, now = Date.now } = {}) {
  if (!db?.prepare || typeof owner !== 'string' || !owner.trim())
    fail('MAX2_CANONICAL_LEASE_OWNER_REQUIRED');
  return async () => verifyMax2AutonomyLeaseFence({ db, owner, now: now() });
}
