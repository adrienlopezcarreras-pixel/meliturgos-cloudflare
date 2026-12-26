export const COUNCIL_REVIEW_BATCH_LIMIT_BYTES = 44000;
export const COUNCIL_REVIEW_TOTAL_LIMIT_BYTES = 512000;
export function planCouncilDiffBatches() { return { ok: false, removed: true, code: 'COUNCIL_REMOVED', batches: [] }; }
