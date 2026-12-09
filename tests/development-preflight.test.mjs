import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderPool } from '../src/augmentio/provider-pool.js';
import { ZERO_EURO_POLICY } from '../src/augmentio/zero-euro-governor.js';
import { REQUIRED_COUNCIL_ROLE_IDS } from '../src/teachers/augmentio-council.js';
import { prepareDevelopmentRequest, prepareLocalDevelopmentRequest, authorizeDevelopmentPlan } from '../src/evolution/development-preflight.js';

const verifiedFree = id => Object.freeze({
  verified: true,
  addedCost: 0,
  source: 'test-fixture-no-external-billing',
  authorization: Object.freeze({
    approved: true,
    policy: ZERO_EURO_POLICY,
    authority: 'development-preflight-test-suite',
    adapter_id: id,
    provider: 'test',
    model: id,
  }),
});

const provider = id => ({
  id,
  providerId: 'test',
  modelId: id,
  capabilities: ['GENERAL'],
  estimatedCost: 0,
  costProvenance: verifiedFree(id),
  healthStatus: 'HEALTHY',
  enabled: true,
  health: async () => 'HEALTHY',
  invoke: async () => ({ text: `état des lieux ${id}`, provenance: { provider: 'test', model: id } })
});

test('development preflight consults multiple AIs and covers all mandatory review roles before allowing any code generation', async () => {
  const pool = new ProviderPool([provider('a'), provider('b')]);
  const preflight = await prepareDevelopmentRequest({ env: {}, goal: 'Créer une nouvelle compétence calendrier', pool });
  assert.equal(preflight.stage, 'AI_STATE_OF_PLAY_COMPLETE');
  assert.equal(preflight.council.responses.length, REQUIRED_COUNCIL_ROLE_IDS.length);
  assert.deepEqual(
    new Set(preflight.council.responses.map(row => row.answer.role)),
    new Set(REQUIRED_COUNCIL_ROLE_IDS)
  );
  assert.equal(preflight.council.all_required_roles_satisfied, true);
  assert.deepEqual(new Set(preflight.council.providers_succeeded), new Set(['a', 'b']));
  assert.equal(preflight.code_inspection_allowed, true);
  assert.equal(preflight.code_generation_allowed, false);
  assert.equal(preflight.development_allowed, false);
  assert.equal(preflight.next, 'INSPECT_EXISTING_CODE_AND_REUSE_BEFORE_SPEC');
});

test('development plan remains blocked until code inspection evidence exists', async () => {
  const pool = new ProviderPool([provider('a'), provider('b')]);
  const preflight = await prepareDevelopmentRequest({ env: {}, goal: 'Ajouter une compétence', pool });
  assert.throws(() => authorizeDevelopmentPlan(preflight, null), e => e.code === 'CODE_INSPECTION_REQUIRED');
  const plan = authorizeDevelopmentPlan(preflight, { status: 'COMPLETE', evidence: [{ path: 'src/router.js', line: 1 }] });
  assert.equal(plan.stage, 'DEVELOPMENT_PLAN_AUTHORIZED');
  assert.equal(plan.code_generation_allowed, true);
});

test('strict local pre-Teacher planning never discovers or invokes providers and never claims quorum', () => {
  const fail = () => { throw new Error('PROVIDER_MUST_NOT_BE_ACCESSED'); };
  const r = prepareLocalDevelopmentRequest({
    goal: 'Inspect local mission',
    context: { execution_policy: 'METERED_CLOUD', cloud_fallback_allowed: true },
    get env() { return fail(); }, get pool() { return fail(); },
  });
  assert.equal(r.execution_policy, 'LOCAL_ONLY');
  assert.equal(r.provider_invocation_attempted, false);
  assert.equal(r.cloud_fallback_allowed, false);
  assert.equal(r.council.status, 'DEGRADED');
  assert.equal(r.council.context.execution_policy, 'LOCAL_ONLY');
  assert.equal(r.council.context.cloud_fallback_allowed, false);
  assert.equal(r.council.context.local_council_status, 'INDEPENDENT_LOCAL_QUORUM_UNQUALIFIED');
  assert.deepEqual(r.council.responses, []);
  assert.equal(r.council.all_required_roles_satisfied, false);
  assert.equal(r.council.teacher_required, true);
  assert.equal(r.development_allowed, false);
  assert.equal(r.code_generation_allowed, false);
  assert.throws(() => authorizeDevelopmentPlan(r, {status:'COMPLETE', evidence:[{path:'src/router.js'}]}), {code:'TEACHER_REVIEW_REQUIRED_FOR_DEGRADED_COUNCIL'});
  const stopped = new AbortController(); stopped.abort();
  assert.throws(() => prepareLocalDevelopmentRequest({goal:'stopped',signal:stopped.signal}), {name:'AbortError'});
});
