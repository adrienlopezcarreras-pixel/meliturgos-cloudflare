import { flattenRoadmap, ROADMAP_STATUSES } from './master-roadmap.js';

// Retired Council priority 3 is intentionally absent; do not transfer its proof.
// Founder priority 4 covers physical Companion/Android/MINI acceptance. It must
// remain honestly unverified while hardware is absent, but MUST NOT deadlock
// cloud development, MAX or the manifesto accounting job.
export const MANIFEST_01_FOUNDATION = Object.freeze([
  Object.freeze({ priority: 0, roadmap_id: 'MEL-FOUNDER-01', proof: 'REAL_TOOL_RESULT', blocking: true }),
  Object.freeze({ priority: 1, roadmap_id: 'MEL-FOUNDER-02', proof: 'PERSISTENT_RUNTIME_PROGRESS', blocking: true }),
  Object.freeze({ priority: 2, roadmap_id: 'MEL-FOUNDER-03', proof: 'MISSING_CAPABILITY_TO_VERIFIED_DELIVERY', blocking: true }),
  Object.freeze({ priority: 4, roadmap_id: 'MEL-FOUNDER-06', proof: 'REAL_DEVICE_ACCEPTANCE', blocking: false }),
]);

// MEL-MANIFEST-01: statuses come from proofs. `verifiedIds` are roadmap ids
// holding an accepted exact-SHA code receipt; business indicators (at most
// five) are report data only and can never become a priority.
export function manifest01FoundationPrerequisites(roadmap = flattenRoadmap(), { verifiedIds = [], businessIndicators = [] } = {}) {
  const proven = new Set(Array.isArray(verifiedIds) ? verifiedIds : []);
  const items = new Map((Array.isArray(roadmap) ? roadmap : []).map(item => [item?.id, item]));
  const priorities = MANIFEST_01_FOUNDATION.map(requirement => {
    const found = items.get(requirement.roadmap_id);
    const status = String((requirement.priority === 4 ? found?.external_acceptance?.status || (found ? ROADMAP_STATUSES.BLOCKED_HUMAN : 'NOT_FOUND') : found?.status) || 'NOT_FOUND').trim().toUpperCase();
    // Physical acceptance (P4) is never satisfied by a software receipt.
    const verified = status === ROADMAP_STATUSES.VERIFIED || (requirement.priority !== 4 && proven.has(requirement.roadmap_id));
    return {
      ...requirement,
      status,
      verified,
      // A nonblocking priority remains recorded as unverified, not passed.
      reason: !found ? 'FOUNDER_ROADMAP_ITEM_MISSING'
        : status === ROADMAP_STATUSES.BLOCKED_HUMAN ? 'PHYSICAL_DEVICE_PROOF_REQUIRED'
          : status === ROADMAP_STATUSES.BLOCKED_EXTERNAL ? 'EXTERNAL_PROOF_REQUIRED'
            : verified ? null : 'FOUNDER_REAL_EXECUTION_NOT_VERIFIED',
    };
  });
  // Reconcile the raw priority snapshot with its source before counting it.
  // A stale software receipt cannot certify a missing or regressed objective.
  const source = Array.isArray(roadmap) ? roadmap : [];
  for (const row of priorities) {
    const matches = source.filter(item => item?.id === row.roadmap_id);
    const external = row.priority === 4;
    row.code_receipt = proven.has(row.roadmap_id);
    if (matches.length !== 1) {
      row.verified = false;
      row.status = matches.length ? 'DUPLICATE' : 'NOT_FOUND';
      row.reason = matches.length ? 'FOUNDER_ROADMAP_ITEM_DUPLICATE' : 'FOUNDER_ROADMAP_ITEM_MISSING';
    } else if (row.verified && row.status !== ROADMAP_STATUSES.VERIFIED &&
        !['PLANNED','IN_PROGRESS','PARTIAL'].includes(row.status)) {
      row.verified = false;
      row.reason ||= 'FOUNDER_REAL_EXECUTION_NOT_VERIFIED';
    }
    row.acceptance_source = !row.verified ? null : external ? 'EXTERNAL_ACCEPTANCE'
      : row.code_receipt ? 'EXACT_SHA_RECEIPT' : 'ROADMAP_VERIFIED';
  }
  const pending = priorities.filter(row => !row.verified);
  const blockingPending = pending.filter(row => row.blocking);
  const nonblockingPending = pending.filter(row => !row.blocking);
  // MEL-MANIFEST-01 is a ledger/report about progress, not a dependency on
  // every reported task already being complete. Requiring all founder tasks
  // DONE_VERIFIED while this one holds the single-flight lock deadlocks the
  // actual founder jobs (including the Gmail proof).
  const allowed = new Set([...Object.values(ROADMAP_STATUSES), 'REGRESSED']);
  const reportable = priorities.every(row => allowed.has(row.status));
  return {
    schema: 'mel.manifest-01-foundation-prerequisites.v2',
    roadmap_id: 'MEL-MANIFEST-01',
    ready: blockingPending.length === 0,
    reportable,
    account_status: reportable ? (pending.length ? 'ACCOUNT_RECORDED_PENDING_PRIORITIES' : 'ALL_PRIORITIES_VERIFIED') : 'ACCOUNT_SOURCE_INCOMPLETE',
    source: 'src/roadmap/master-roadmap.js',
    all_verified: pending.length === 0,
    verified_count: priorities.length - pending.length,
    required_count: MANIFEST_01_FOUNDATION.length,
    blocking_required_count: priorities.filter(row => row.blocking).length,
    priorities,
    business_indicators: (Array.isArray(businessIndicators) ? businessIndicators : []).slice(0, 5)
      .map(row => ({ id: String(row?.id || ''), value: row?.value ?? null, kind: 'REPORT_DATA' })),
    pending: pending.map(({ priority, roadmap_id, reason, blocking }) => ({ priority, roadmap_id, reason, blocking })),
    blocking_pending: blockingPending.map(({ priority, roadmap_id, reason }) => ({ priority, roadmap_id, reason })),
    nonblocking_pending: nonblockingPending.map(({ priority, roadmap_id, reason }) => ({ priority, roadmap_id, reason })),
  };
}
