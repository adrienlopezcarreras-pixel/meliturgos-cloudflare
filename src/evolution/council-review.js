// Council removed. Promotion no longer requires Council verdict.
export async function reviewCandidate() { return { ok: true, code: 'COUNCIL_REMOVED', approved: true }; }
export function isCouncilApproved() { return true; }
