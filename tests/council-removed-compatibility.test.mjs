import test from 'node:test';
import assert from 'node:assert/strict';
import { isCouncilApproved, readCouncilStatus, reviewCandidate, reviewVerificationEvidence } from '../src/evolution/council-review.js';
import { planCouncilDiffBatches as planBatchReview, reviewBatch } from '../src/evolution/council-batch-review.js';
import { planCouncilDiffBatches } from '../src/evolution/council-diff-batches.js';
import { evaluateCouncilReleaseProof } from '../src/models/model-council-evidence.js';
import { requireStateOfPlayCouncil } from '../src/teachers/model-council.js';
import { authorizeDevelopmentPlan, prepareDevelopmentRequest } from '../src/evolution/development-preflight.js';
import { runModuleLabPipeline } from '../src/modules/module-development-pipeline.js';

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

test('removed Council cannot authorize generation merely because inspection was supplied', async () => {
  const preflight = await prepareDevelopmentRequest({ goal: 'fixture' });
  const inspection = { status: 'COMPLETE', evidence: [{ path: 'fixture.js' }] };
  assert.throws(() => authorizeDevelopmentPlan(preflight, inspection),
    { code: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED' });
  let generated = false;
  await assert.rejects(runModuleLabPipeline({
    goal: 'fixture',
    inspect: async () => inspection,
    spec: async () => { generated = true; },
  }), { code: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED' });
  assert.equal(generated, false);
});
