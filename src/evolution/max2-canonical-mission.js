// The single roadmap job this MAX2 owner mandate may authorize.
// Update only when the canonical mission is completed and the next roadmap job is selected.
export const MAX2_CANONICAL_JOB_ID='mel-autonomy-roadmap-proof-mel-evol-03-e1796999434456-14';

export function isMax2CanonicalJobId(value) {
  return typeof value === 'string' && value === MAX2_CANONICAL_JOB_ID;
}

export function isMax2CanonicalMission(value) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && value.requested_by === 'mel-autonomy'
    && isMax2CanonicalJobId(value.id);
}
