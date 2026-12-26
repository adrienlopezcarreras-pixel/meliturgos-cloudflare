// Council removed.
export async function reviewBatch() { return { ok: false, removed: true, code: 'COUNCIL_REMOVED' }; }
export function planCouncilDiffBatches() { return { ok: false, removed: true, code: 'COUNCIL_REMOVED', batches: [] }; }
