import test from 'node:test';
import assert from 'node:assert/strict';
import { isCouncilApproved, readCouncilStatus, reviewCandidate, reviewVerificationEvidence } from '../src/evolution/council-review.js';
import { planCouncilDiffBatches as planBatchReview, reviewBatch } from '../src/evolution/council-batch-review.js';
import { planCouncilDiffBatches } from '../src/evolution/council-diff-batches.js';
import { evaluateCouncilReleaseProof } from '../src/models/model-council-evidence.js';
import { requireStateOfPlayCouncil } from '../src/teachers/model-council.js';
import { authorizeDevelopmentPlan, prepareDevelopmentRequest, prepareLocalDevelopmentRequest } from '../src/evolution/development-preflight.js';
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
    const result = await enterModuleLabForGap({ goal, capabilities: [], councilReport,
      moduleLab: { need: async input => { calls++; assert.equal(input.proposal_only,true); return { status:'NEED_CAPTURED', manifest_id: input.manifest.id }; } },
    });
    assert.equal(result.module_lab_entered, true);
    assert.equal(result.code_generation_allowed, false);
    assert.equal(result.activation_allowed, false);
    assert.equal(result.development_gate.authorized, false);
    await assert.rejects(enterModuleLabForGap({ goal, capabilities: [], councilReport,
      moduleLab: { need: async input => ({ status:'NEED_CAPTURED',manifest_id:input.manifest.id,authorized:true }) },
    }), { code: 'MODULE_LAB_NEED_EVIDENCE_INVALID' });
  }
  assert.equal(calls, 3);
});

test('preflight performs no provider invocation and cannot authorize generation even without an AI binding', async () => {
  const invalid = { run() { assert.fail('retired model provider must not run'); } };
  for (const preflight of [await prepareDevelopmentRequest({goal:'inspect'}), await prepareDevelopmentRequest({goal:'inspect',env:{AI:invalid}}), prepareLocalDevelopmentRequest({goal:'inspect'})]) {
    assert.equal(preflight.stage,'INDEPENDENT_AUTHORIZATION_REQUIRED');
    assert.equal(preflight.provider_invocation_attempted,false);
    assert.equal(preflight.code_inspection_allowed,true);
    assert.equal(preflight.code_generation_allowed,false);
    assert.equal(preflight.development_allowed,false);
    assert.equal(preflight.council.ok,false);
  }
});

test('native chat no longer advertises Council, applies obsolete Council tuning or certifies automatic review', async () => {
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../src/api/native-chat.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/le Council exige plusieurs modèles|automaticCouncil(?:Recovery|Accepted|Xp)|native-chat:council-recovery|activeInferenceSettings\?\.council_min_responses/);
  assert.match(source,/council: \[\], review_passes:/);
  assert.match(source,/body\.max_candidates \?\? env\.MEL_AUGMENTIO_MAX_CANDIDATES \?\? 4/);
  assert.match(source,/activeRuntime\.bus\.execute\('augmentio\.fanout'/);
  assert.match(source,/council_recovery: negativeFeedbackRecovery \? \{/);
  assert.match(source,/learning_validated:false,\s*xp_awarded:false/);
  assert.doesNotMatch(source,/ouvre une seule liste temporaire dans l’encart fixe du chat/);
});
