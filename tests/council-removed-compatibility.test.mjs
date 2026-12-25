import test from 'node:test';
import assert from 'node:assert/strict';
import { isCouncilApproved, readCouncilStatus, reviewCandidate, reviewVerificationEvidence } from '../src/evolution/council-review.js';
import { planCouncilDiffBatches as planBatchReview, reviewBatch } from '../src/evolution/council-batch-review.js';
import { planCouncilDiffBatches } from '../src/evolution/council-diff-batches.js';
import { evaluateCouncilReleaseProof } from '../src/models/model-council-evidence.js';
import { requireStateOfPlayCouncil } from '../src/teachers/model-council.js';

test('removed Council compatibility exports never manufacture approval or proof', async () => {
  for (const result of [
    await reviewCandidate(),
    await reviewVerificationEvidence(),
    await readCouncilStatus(),
    await reviewBatch(),
    planBatchReview(),
    planCouncilDiffBatches(),
    evaluateCouncilReleaseProof(),
    requireStateOfPlayCouncil(),
  ]) {
    assert.equal(result.ok, false);
    assert.equal(result.removed, true);
    assert.equal(result.code, 'COUNCIL_REMOVED');
    assert.notEqual(result.approved, true);
  }
  assert.equal(isCouncilApproved({ approved: true }), false);
});
