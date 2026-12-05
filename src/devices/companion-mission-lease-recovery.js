// Read-only assessment for mission-lease recovery. This module NEVER
// authorizes native input or releases a Windows slot. In particular,
// a reported receipt and an empty proposal queue are not native proof.
const KNOWN_TERMINAL = new Set(['REVOKED']);
const OPEN = new Set(['PENDING', 'CLAIMED', 'AUTHORIZED_ONCE']);
const HAZARDOUS = new Set(['CLAIMED', 'AUTHORIZED_ONCE', 'REVOKED_AFTER_AUTHORIZATION']);

export function assessCompanionLeaseRecovery({ lease, proposals, ownerStopped } = {}) {
  const reasons = [];
  if (!lease || typeof lease !== 'object') reasons.push('LEASE_MISSING');
  else if (!['ACTIVE', 'RELEASING'].includes(lease.state)) reasons.push('LEASE_NOT_OWNING_SLOT');
  if (ownerStopped !== true) reasons.push('OWNER_STOP_NOT_CONFIRMED');
  if (!Array.isArray(proposals)) reasons.push('PROPOSAL_SNAPSHOT_UNAVAILABLE');
  else {
    for (const proposal of proposals) {
      const status = proposal?.status;
      if (typeof status !== 'string') {
        reasons.push('UNKNOWN_PROPOSAL_STATUS');
      } else if (HAZARDOUS.has(status)) {
        reasons.push('POSSIBLE_NATIVE_EXECUTION');
      } else if (OPEN.has(status)) {
        reasons.push('OUTSTANDING_PROPOSAL');
      } else if (status.startsWith('REPORTED_')) {
        reasons.push('DEVICE_RECEIPT_NOT_NATIVE_PROOF');
      } else if (!KNOWN_TERMINAL.has(status)) {
        reasons.push('UNKNOWN_PROPOSAL_STATUS');
      }
    }
  }
  // This can be used to prioritize diagnostics, never to grant control.
  // Native attestation, cryptographic binding to lease and reconciliation
  // are not implemented. Even an empty list must not release the slot.
  reasons.push('NATIVE_QUIESCENCE_PROOF_UNAVAILABLE');
  return Object.freeze({
    canRelease: false,
    canReassign: false,
    reasons: Object.freeze([...new Set(reasons)])
  });
}
