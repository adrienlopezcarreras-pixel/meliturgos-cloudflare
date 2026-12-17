import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderPool } from '../src/augmentio/provider-pool.js';
import { ZERO_EURO_POLICY } from '../src/augmentio/zero-euro-governor.js';
import { COUNCIL_ROLES, REQUIRED_COUNCIL_ROLE_IDS, runAugmentioStateOfPlay, PROVIDER_CALL_TIMEOUT_MS, COUNCIL_REVIEW_MAX_MS } from '../src/teachers/augmentio-council.js';

function verifiedFree(id) {
  return Object.freeze({
    verified: true,
    addedCost: 0,
    source: 'test-fixture-no-external-billing',
    authorization: Object.freeze({
      approved: true,
      policy: ZERO_EURO_POLICY,
      authority: 'augmentio-council-test-suite',
      adapter_id: id,
      provider: 'test',
      model: id,
    }),
  });
}

function provider(id, cost, calls, { failSynthesis = false, failRole = '', provenance = undefined } = {}) {
  return {
    id,
    providerId: 'test',
    modelId: id,
    capabilities: ['GENERAL'],
    priority: id === 'a' ? 3 : id === 'b' ? 2 : 1,
    estimatedCost: cost,
    costProvenance: provenance === undefined ? (cost === 0 ? verifiedFree(id) : null) : provenance,
    enabled: true,
    healthStatus: 'HEALTHY',
    health: async () => 'HEALTHY',
    invoke: async ({ input, context = {} }) => {
      calls.push({ id, purpose: context.purpose || '', role: context.council_role || '', input });
      if (context.purpose === 'mel-council-synthesis') {
        if (failSynthesis) throw new Error('SYNTHESIS_TEMPORARY_FAILURE');
        return { text: `synthèse MEL par ${id}`, provenance: { provider: 'test', model: id } };
      }
      if (failRole && context.council_role === failRole) throw new Error('ROLE_REVIEW_FAILURE');
      return { text: `diagnostic ${id}`, provenance: { provider: 'test', model: id } };
    }
  };
}

test('state-of-play council asks every eligible authorized zero-cost provider and covers all mandatory independent roles before MEL synthesis', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls),
    provider('b', 0, calls),
    provider('c', 0, calls),
    provider('unknown', null, calls),
    provider('self-claimed', 0, calls, { provenance: { verified: true, addedCost: 0, source: 'self-claim' } }),
    provider('replayed', 0, calls, { provenance: verifiedFree('different-adapter') }),
  ]);

  const report = await runAugmentioStateOfPlay({ env: {}, goal: 'ajouter une compétence', pool, minResponses: 2 });
  assert.equal(report.status, 'COMPLETE');
  assert.equal(report.development_allowed, false);
  assert.equal(report.council_ready_for_teacher, true);
  assert.equal(report.budget_policy, 'ZERO_ADDED_COST_FAIL_CLOSED');
  assert.equal(report.zero_cost_provenance.length, 3);
  assert.deepEqual(report.zero_cost_provenance.map(row => row.provider_id), ['a', 'b', 'c']);
  assert.ok(report.zero_cost_provenance.every(row => row.verified === true && row.added_cost === 0));
  assert.ok(report.zero_cost_provenance.every(row => row.authorization.approved === true));
  assert.ok(report.zero_cost_provenance.every(row => row.authorization.policy === ZERO_EURO_POLICY));
  assert.ok(report.zero_cost_provenance.every(row => row.authorization.adapter_id === row.provider_id));
  assert.equal(report.responses.length, 4);
  assert.equal(report.roster.length, 4);
  assert.equal(report.all_eligible_attempted, true);
  assert.equal(report.all_required_roles_satisfied, true);
  assert.equal(report.teacher_required, true);
  assert.equal(report.teacher_role, 'CHATGPT_EXTERNAL_ARCHITECT_REVIEWER');
  assert.deepEqual(report.providers_attempted, ['a', 'b', 'c']);
  assert.deepEqual(report.providers_succeeded, ['a', 'b', 'c']);
  assert.deepEqual(report.providers_failed, []);
  assert.deepEqual(new Set(report.required_roles_succeeded), new Set(REQUIRED_COUNCIL_ROLE_IDS));
  assert.deepEqual(report.required_roles_missing, []);

  const specialistCalls = calls.filter(row => row.purpose === 'state-of-play-before-development');
  assert.deepEqual(specialistCalls.map(row => row.id), ['a', 'b', 'c', 'a']);
  assert.deepEqual(specialistCalls.map(row => row.role), REQUIRED_COUNCIL_ROLE_IDS);
  assert.ok(specialistCalls.every(row => row.input.includes('RÔLE:')));
  assert.ok(!calls.some(row => ['unknown', 'self-claimed', 'replayed'].includes(row.id)));

  const answerRoles = report.responses.map(row => row.answer.role);
  assert.deepEqual(answerRoles, REQUIRED_COUNCIL_ROLE_IDS);
  assert.ok(answerRoles.every(role => COUNCIL_ROLES.some(candidate => candidate.id === role)));
  assert.equal(report.synthesis.status, 'COMPLETE');
  assert.equal(report.synthesis.coordinator, 'MEL');
  assert.equal(report.synthesis.provider_id, 'a');
  assert.match(report.synthesis.text, /synthèse MEL/);
  assert.deepEqual(report.synthesis.attempted, ['a']);
});

test('two eligible models still produce four mandatory role reviews while both models are genuinely invoked', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls),
    provider('b', 0, calls),
  ]);
  const report = await runAugmentioStateOfPlay({ env: {}, goal: 'petit diff sûr', pool, minResponses: 2 });
  const specialistCalls = calls.filter(row => row.purpose === 'state-of-play-before-development');
  assert.equal(specialistCalls.length, 4);
  assert.deepEqual(specialistCalls.map(row => row.role), REQUIRED_COUNCIL_ROLE_IDS);
  assert.deepEqual(new Set(specialistCalls.map(row => row.id)), new Set(['a', 'b']));
  assert.equal(report.all_required_roles_satisfied, true);
  assert.deepEqual(report.providers_succeeded, ['a', 'b']);
});

test('mandatory role transparently falls back to another authorized zero-cost provider after a transient model failure', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls),
    provider('b', 0, calls, { failRole: 'SECURITY_GOVERNANCE' }),
  ]);
  const report = await runAugmentioStateOfPlay({ env: {}, goal: 'continuer le cycle sans perdre le rôle sécurité', pool, minResponses: 2 });
  assert.equal(report.status, 'COMPLETE');
  assert.equal(report.all_required_roles_satisfied, true);
  const security = report.responses.find(row => row.answer.role === 'SECURITY_GOVERNANCE');
  assert.ok(security);
  assert.equal(security.answer.assigned_provider_id, 'b');
  assert.equal(security.answer.provider_id, 'a');
  assert.equal(security.answer.provider_fallback_used, true);
  assert.deepEqual(security.answer.provider_attempts, ['b', 'a']);
  const securityCalls = calls.filter(row => row.purpose === 'state-of-play-before-development' && row.role === 'SECURITY_GOVERNANCE');
  assert.deepEqual(securityCalls.map(row => row.id), ['b', 'a']);
});

test('MEL synthesis falls back to another authorized zero-cost model without losing independent Council answers', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls, { failSynthesis: true }),
    provider('b', 0, calls),
  ]);
  const report = await runAugmentioStateOfPlay({ env: {}, goal: 'rendre la boucle plus robuste', pool, minResponses: 2 });
  assert.equal(report.responses.length, 4);
  assert.equal(report.synthesis.status, 'COMPLETE');
  assert.equal(report.synthesis.provider_id, 'b');
  assert.deepEqual(report.synthesis.attempted, ['a', 'b']);
});

test('Council fails closed when no authorized zero-cost provider can produce MEL synthesis', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls, { failSynthesis: true }),
    provider('b', 0, calls, { failSynthesis: true }),
  ]);
  await assert.rejects(
    () => runAugmentioStateOfPlay({ env: {}, goal: 'ne jamais sauter la synthèse MEL', pool, minResponses: 2 }),
    error => error.code === 'COUNCIL_MEL_SYNTHESIS_REQUIRED' && Array.isArray(error.attempted) && error.attempted.length === 2
  );
});

test('council still fails closed when every authorized zero-cost provider fails the same mandatory role', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls, { failRole: 'SECURITY_GOVERNANCE' }),
    provider('b', 0, calls, { failRole: 'SECURITY_GOVERNANCE' }),
  ]);
  await assert.rejects(
    () => runAugmentioStateOfPlay({ env: {}, goal: 'x', pool, minResponses: 2 }),
    error => error.code === 'COUNCIL_INSUFFICIENT_RESPONSES' || error.code === 'COUNCIL_REQUIRED_ROLE_RESPONSES_MISSING'
  );
});

test('state-of-play council fails closed when fewer than two authorized zero-cost providers are available', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('only', 0, calls),
    provider('unauthorized', 0, calls, { provenance: { verified: true, addedCost: 0, source: 'self-claim' } }),
  ]);
  await assert.rejects(() => runAugmentioStateOfPlay({ env: {}, goal: 'x', pool }), e => e.code === 'COUNCIL_NOT_ENOUGH_ZERO_COST_PROVIDERS');
});


test('Council exposes explicit critique provenance and binds MEL synthesis to the exact critique set', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls),
    provider('b', 0, calls),
    provider('c', 0, calls),
  ]);

  const report = await runAugmentioStateOfPlay({
    env: {},
    goal: 'documenter précisément les critiques utilisées',
    pool,
    minResponses: 2,
  });

  assert.equal(report.independent_critiques.length, REQUIRED_COUNCIL_ROLE_IDS.length);
  assert.equal(report.critique_provenance.review_count, REQUIRED_COUNCIL_ROLE_IDS.length);
  assert.equal(report.critique_provenance.required_role_count, REQUIRED_COUNCIL_ROLE_IDS.length);
  assert.equal(report.critique_provenance.all_required_roles_present, true);
  assert.deepEqual(
    new Set(report.critique_provenance.role_coverage),
    new Set(REQUIRED_COUNCIL_ROLE_IDS),
  );
  assert.deepEqual(
    new Set(report.critique_provenance.unique_assigned_providers),
    new Set(['a', 'b', 'c']),
  );
  assert.deepEqual(
    new Set(report.critique_provenance.unique_responding_providers),
    new Set(['a', 'b', 'c']),
  );
  assert.equal(report.critique_provenance.provider_reuse, true);
  assert.equal(report.critique_provenance.fallback_reviews, 0);
  assert.match(report.critique_provenance.critiques_digest, /^fnv1a-[a-f0-9]{8}$/);
  assert.equal(report.synthesis.input_digest, report.critique_provenance.critiques_digest);

  const synthesisCall = calls.find(row => row.purpose === 'mel-council-synthesis');
  assert.ok(synthesisCall);
  assert.ok(synthesisCall.input.includes(report.critique_provenance.critiques_digest));
});

test('Council provenance records fallback critics without pretending the assigned provider answered', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls),
    provider('b', 0, calls, { failRole: 'SECURITY_GOVERNANCE' }),
  ]);

  const report = await runAugmentioStateOfPlay({
    env: {},
    goal: 'prouver la provenance du fallback',
    pool,
    minResponses: 2,
  });

  const security = report.independent_critiques.find(row => row.role === 'SECURITY_GOVERNANCE');
  assert.ok(security);
  assert.equal(security.assigned_provider_id, 'b');
  assert.equal(security.responding_provider_id, 'a');
  assert.equal(security.provider_fallback_used, true);
  assert.deepEqual(security.provider_attempts, ['b', 'a']);
  assert.ok(report.critique_provenance.fallback_reviews >= 1);
  assert.deepEqual(
    new Set(report.critique_provenance.unique_responding_providers),
    new Set(['a', 'b']),
  );
});


test('shared Council deadline stops hung provider fallbacks without approving incomplete evidence', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const calls = [];
  const members = ['a', 'b', 'c', 'd'].map(id => ({ ...provider(id, 0, []), invoke: async () => {
    calls.push(id);
    return new Promise(() => {});
  } }));
  const started = Date.now();
  const rejection = assert.rejects(runAugmentioStateOfPlay({
    env: { MEL_COUNCIL_REVIEW_BUDGET_MS: 30 }, goal: 'bounded review', pool: new ProviderPool(members),
  }), { code: 'COUNCIL_INSUFFICIENT_RESPONSES' });
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(29);
  assert.deepEqual([...calls].sort(), ['a', 'b', 'c', 'd']);
  t.mock.timers.tick(1);
  await rejection;
  assert.equal(Date.now() - started, 30);
  assert.equal(calls.length, 4, 'each role starts once; deadline prohibits new fallback calls');

});


test('MEL synthesis shares the role review deadline and cannot restart the provider budget', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const calls = [];
  const members = ['a', 'b', 'c', 'd'].map(id => {
    const base = provider(id, 0, []);
    return { ...base, invoke: async args => {
      if (args.context.purpose !== 'mel-council-synthesis') return base.invoke(args);
      calls.push(id);
      return new Promise(() => {});
    } };
  });
  const rejection = assert.rejects(runAugmentioStateOfPlay({
    env: { MEL_COUNCIL_REVIEW_BUDGET_MS: 30 }, goal: 'bounded synthesis', pool: new ProviderPool(members),
  }), { code: 'COUNCIL_MEL_SYNTHESIS_REQUIRED' });
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(29);
  assert.deepEqual(calls, ['a']);
  t.mock.timers.tick(1);
  await rejection;
  assert.deepEqual(calls, ['a'], 'expired synthesis must not start another provider');
});


test('a live Council deadline bounds the whole review even if the host pauses during admission', async () => {
  const calls = [];
  const members = ['a', 'b', 'c', 'd'].map(id => ({ ...provider(id, 0, []), invoke: async () => {
    calls.push(id);
    return new Promise(() => {});
  } }));
  const started = Date.now();
  await assert.rejects(runAugmentioStateOfPlay({
    env: { MEL_COUNCIL_REVIEW_BUDGET_MS: 30 }, goal: 'bounded review', pool: new ProviderPool(members),
  }), { code: 'COUNCIL_INSUFFICIENT_RESPONSES' });
  assert.equal(new Set(calls).size, calls.length, 'no repeat after expiry');
  assert.ok(Date.now() - started >= 29, 'the real deadline must elapse');
  assert.ok(Date.now() - started < 1500, 'shared deadline must bound the full fallback sequence');
});

test('if the shared deadline expires during health checks, no role is started', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const calls = [];
  const pool = new ProviderPool(['a', 'b', 'c', 'd'].map(id => provider(id, 0, calls)));
  const refresh = pool.refreshHealth.bind(pool);
  pool.refreshHealth = async () => { await refresh(); t.mock.timers.tick(30); };
  await assert.rejects(runAugmentioStateOfPlay({
    env: { MEL_COUNCIL_REVIEW_BUDGET_MS: 30 }, goal: 'slow health', pool,
  }), { code: 'COUNCIL_INSUFFICIENT_RESPONSES' });
  assert.deepEqual(calls, []);
});

test('Council records every model outcome, drops a silent adapter, and proves two independent model responses under 60 seconds', async () => {
  const calls = [];
  const dead = {
    ...provider('a', 0, calls),
    invoke: async () => new Promise(() => {}),
  };
  const pool = new ProviderPool([
    dead, provider('b', 0, calls), provider('c', 0, calls),
  ]);
  const started = Date.now();
  const report = await runAugmentioStateOfPlay({
    env: { MEL_COUNCIL_REVIEW_BUDGET_MS: 400, MEL_COUNCIL_PROVIDER_TIMEOUT_MS: 20 },
    goal: 'prove the quorum without reusing the silent model',
    pool,
  });
  assert.ok(Date.now() - started < 1000);
  assert.equal(report.quorum_under_60s, true);
  assert.ok(report.council_elapsed_ms < 60_000);
  assert.ok(report.responding_model_count >= 2);
  assert.deepEqual(new Set(report.providers_succeeded), new Set(['b', 'c']));
  assert.ok(report.council_model_exclusions.includes('a'));
  assert.equal(report.all_required_roles_satisfied, true);
  const failures = report.council_model_attempts.filter(row => row.provider_id === 'a');
  assert.ok(failures.length >= 1);
  assert.ok(failures.every(row => row.status === 'TIMEOUT' && row.duration_ms >= 0 && row.error));
  assert.ok(report.council_model_attempts.some(row => row.provider_id === 'b' && row.status === 'OK' && row.error === null));
  assert.ok(report.council_model_attempts.some(row => row.provider_id === 'c' && row.status === 'OK' && row.error === null));
  assert.ok(!calls.some(row => row.id === 'a' && row.purpose === 'mel-council-synthesis'));
});

test('Council rejects false quorum and retains bounded model errors on failure', async () => {
  const calls = [];
  const bad = ['a', 'b'].map(id => ({
    ...provider(id, 0, calls),
    invoke: async () => { throw Object.assign(new Error('MODEL_UNAVAILABLE'), { code: 'MODEL_UNAVAILABLE' }); },
  }));
  await assert.rejects(
    () => runAugmentioStateOfPlay({
      env: { MEL_COUNCIL_REVIEW_BUDGET_MS: 250, MEL_COUNCIL_PROVIDER_TIMEOUT_MS: 20 },
      goal: 'do not treat provider errors as responses',
      pool: new ProviderPool(bad),
    }),
    error => {
      assert.equal(error.code, 'COUNCIL_INSUFFICIENT_RESPONSES');
      assert.ok(Array.isArray(error.council_model_attempts) && error.council_model_attempts.length >= 2);
      assert.ok(error.council_model_attempts.every(row => row.status === 'FAILED' && row.error === 'MODEL_UNAVAILABLE'));
      assert.deepEqual(new Set(error.council_model_exclusions), new Set(['a', 'b']));
      return true;
    },
  );
});


test('Council reports exact cooldown expiry without inventing failed model replies or re-invoking quarantined adapters', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls),
    provider('b', 0, calls),
    provider('c', 0, calls),
  ]);
  const now = Date.now();
  const firstExpiry = now + 61_000;
  const secondExpiry = now + 121_000;
  const context = { council_excluded_providers: [
    { id: 'a', until: firstExpiry },
    { id: 'b', until: secondExpiry },
  ] };
  await assert.rejects(
    () => runAugmentioStateOfPlay({ env: {}, goal: 'resume the same first job', pool, context }),
    error => {
      assert.equal(error.code, 'COUNCIL_PROVIDER_COOLDOWN_PENDING');
      assert.equal(error.authorized_count, 3);
      assert.equal(error.eligible_count, 1);
      assert.equal(error.retry_after, firstExpiry);
      assert.deepEqual(error.council_model_attempts, []);
      assert.deepEqual(new Set(error.council_model_exclusions), new Set(['a', 'b']));
      return true;
    },
  );
  assert.equal(calls.length, 0, 'a cooldown never pretends to contact a model');
  // If every model is still excluded, two providers must recover to form quorum.
  context.council_excluded_providers.push({ id: 'c', until: now + 181_000 });
  await assert.rejects(
    () => runAugmentioStateOfPlay({ env: {}, goal: 'wait for a real quorum', pool, context }),
    error => {
      assert.equal(error.code, 'COUNCIL_PROVIDER_COOLDOWN_PENDING');
      assert.equal(error.eligible_count, 0);
      assert.equal(error.retry_after, secondExpiry);
      return true;
    },
  );
  assert.equal(calls.length, 0);
});

test('measured production timeout diagnosis grants slower free models a bounded 20-second opportunity, not unlimited work', () => {
  // Live D1 recorded 81 COUNCIL_PROVIDER_TIMEOUT failures at exactly the
  // former 12000 ms cap. A model remains subject to the shorter 58-second
  // aggregate Council review and the existing zero-added-cost governor.
  assert.equal(PROVIDER_CALL_TIMEOUT_MS, 20_000);
  assert.equal(COUNCIL_REVIEW_MAX_MS, 58_000);
  assert.ok(PROVIDER_CALL_TIMEOUT_MS > 12_000 && PROVIDER_CALL_TIMEOUT_MS < COUNCIL_REVIEW_MAX_MS / 2);
});

test('Council requires at least two distinct providers for quorum', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls),
    provider('b', 0, calls),
  ]);
  const report = await runAugmentioStateOfPlay({
    env: { MEL_COUNCIL_REVIEW_BUDGET_MS: 400, MEL_COUNCIL_PROVIDER_TIMEOUT_MS: 20 },
    goal: 'ensure quorum with two distinct providers',
    pool,
  });
  assert.equal(report.all_required_roles_satisfied, true);
  assert.ok(report.quorum_under_60s);
  const succeeded = new Set(report.providers_succeeded);
  assert.ok(succeeded.has('a') && succeeded.has('b'));
});

test('Council context includes SHA when provided', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls),
    provider('b', 0, calls),
    provider('c', 0, calls),
  ]);
  const report = await runAugmentioStateOfPlay({
    env: { MEL_SHA: 'deadbeef1234567890abcdef', MEL_COUNCIL_REVIEW_BUDGET_MS: 400, MEL_COUNCIL_PROVIDER_TIMEOUT_MS: 20 },
    goal: 'verify sha propagation',
    pool,
  });
  assert.equal(report.context?.sha, 'deadbeef1234567890abcdef');
});

test('Council propagates SHA in context (additional verification)', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('x', 0, calls),
    provider('y', 0, calls),
  ]);
  const sha = 'cafebabef00ddeadbeef1234567890abcdefabcd';
  const report = await runAugmentioStateOfPlay({
    env: { MEL_SHA: sha, MEL_COUNCIL_REVIEW_BUDGET_MS: 400, MEL_COUNCIL_PROVIDER_TIMEOUT_MS: 20 },
    goal: 'ensure sha is attached to council context',
    pool,
  });
  assert.ok(report.context?.sha);
  assert.equal(report.context.sha, sha);
});

test('Report includes new governance fields', async () => {
  const calls = [];
  const pool = new ProviderPool([
    provider('a', 0, calls),
    provider('b', 0, calls),
  ]);
  const report = await runAugmentioStateOfPlay({
    env: { MEL_COUNCIL_REVIEW_BUDGET_MS: 400, MEL_COUNCIL_PROVIDER_TIMEOUT_MS: 20 },
    goal: 'verify new fields',
    pool,
  });
  assert.equal(report.all_required_roles_satisfied, true);
  assert.ok(report.quorum_under_60s);
  assert.deepEqual(new Set(report.providers_succeeded), new Set(['a', 'b']));
});