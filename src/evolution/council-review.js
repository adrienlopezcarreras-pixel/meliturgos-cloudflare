// Council removed. Promotion no longer requires Council verdict.
export async function reviewCandidate() { return { ok: true, code: 'COUNCIL_REMOVED', approved: true }; }
export function isCouncilApproved() { return true; }
export async function reviewVerificationEvidence() { return { ok:false, removed:true, code:'COUNCIL_REMOVED', decision:'REMOVED' }; }
export async function readCouncilStatus() { return { removed: true, code: 'COUNCIL_REMOVED', ok: true }; }
export function approveCouncilReviewByOwner() { return { ok: false, code: 'COUNCIL_REMOVED' }; }
export function pendingOwnerCouncilApprovals() { return []; }
export async function handleCouncilReviewRequest() { return Response.json({ ok: false, code: 'COUNCIL_REMOVED' }, { status: 410 }); }
export async function runCouncilReview() { return { ok: false, removed: true, code: 'COUNCIL_REMOVED' }; }
export const PC_AFTER_ATTEMPTS = Object.freeze([]);
export function freeCouncilCatalog() { return { removed: true, code: 'COUNCIL_REMOVED', operations: [] }; }
