import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareDevelopmentRequest, prepareLocalDevelopmentRequest, authorizeDevelopmentPlan } from '../src/evolution/development-preflight.js';

test('removed Council makes no provider calls and does not authorize development', async () => {
  const pool = new Proxy({}, { get() { throw new Error('PROVIDER_MUST_NOT_BE_ACCESSED'); } });
  const preflight = await prepareDevelopmentRequest({ env: {}, goal: 'Créer une nouvelle compétence calendrier', pool });
  assert.deepEqual(preflight.council, { ok: false, code: 'COUNCIL_REMOVED', removed: true });
  assert.equal(preflight.code_inspection_allowed, true);
  assert.equal(preflight.code_generation_allowed, false);
  assert.equal(preflight.development_allowed, false);
});

test('development plan requires inspection and remains blocked without independent authorization', async () => {
  const preflight = await prepareDevelopmentRequest({ env: {}, goal: 'Ajouter une compétence' });
  assert.throws(() => authorizeDevelopmentPlan(preflight, null), e => e.code === 'CODE_INSPECTION_REQUIRED');
  assert.throws(() => authorizeDevelopmentPlan(preflight, { status: 'COMPLETE', evidence: [{ path: 'src/router.js', line: 1 }] }),
    { code: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED' });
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
