import test from 'node:test';
import assert from 'node:assert/strict';
import { isCouncilApproved, readCouncilStatus, reviewCandidate, reviewVerificationEvidence } from '../src/evolution/council-review.js';
import { planCouncilDiffBatches as planBatchReview, reviewBatch } from '../src/evolution/council-batch-review.js';
import { planCouncilDiffBatches } from '../src/evolution/council-diff-batches.js';
import { evaluateCouncilReleaseProof } from '../src/models/model-council-evidence.js';
import { requireStateOfPlayCouncil } from '../src/teachers/model-council.js';
import { authorizeDevelopmentPlan, prepareDevelopmentRequest } from '../src/evolution/development-preflight.js';
import { runModuleLabPipeline } from '../src/modules/module-development-pipeline.js';
import { enterModuleLabForGap, proposeModuleDraft } from '../src/capabilities/module-proposal-capability.js';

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

test('absent or historical Council evidence cannot authorize a development plan', () => {
  const inspection = { status: 'COMPLETE', evidence: [{ path: 'fixture.js' }] };
  for (const council of [undefined, {}, { status: 'COMPLETE', approved: true }]) {
    const preflight = {
      stage: 'AI_STATE_OF_PLAY_COMPLETE',
      code_inspection_allowed: true,
      council,
    };
    assert.throws(() => authorizeDevelopmentPlan(preflight, inspection),
      { code: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED' });
  }
});

test('a removed or fabricated Council result cannot authorize the Module Lab need adapter', async () => {
  let calls = 0;
  const goal = 'analyser automatiquement un format stellaire totalement nouveau';
  const draft = proposeModuleDraft({ goal, capabilities: [] });
  assert.ok(draft.activation_requirements.includes('INDEPENDENT_DEVELOPMENT_AUTHORIZATION'));
  assert.ok(!draft.activation_requirements.includes('AI_COUNCIL_BEFORE_CODE'));
  for (const councilReport of [null, { ok: false, removed: true }, { status: 'COMPLETE', approved: true }]) {
    await assert.rejects(enterModuleLabForGap({ goal, capabilities: [], councilReport,
      moduleLab: { need: async () => { calls++; } },
    }), { code: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED' });
  }
  assert.equal(calls, 0);
});
