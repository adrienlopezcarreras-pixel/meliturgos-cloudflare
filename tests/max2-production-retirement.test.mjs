import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX2_RETIRED, max2OnlyDisabledReason, max2ProductionRetired, max2LegacyExecutionRetired, runMax2RuntimeHandoff,
} from '../src/evolution/max2-runtime-handoff.js';
import { runAutonomyRuntimeTick } from '../src/evolution/autonomy-runtime.js';
import { runAutonomyRuntimeTick as runAutonomyRuntimeCoreTick } from '../src/evolution/autonomy-runtime-core.js';

import { readMax2LocalCommandClaimFence } from '../src/evolution/max2-local-command-fence.js';

const retiredEnv = {
  MEL_MAX2_RETIRED: 'true',
  MEL_AUTONOMY_ENGINE: 'MAX2_ONLY',
  MEL_MAX2_RUNTIME_ENABLED: 'true',
  MEL_MAX2_LOCAL_RUNTIME_ENABLED: 'true',
};

test('MAX2 retirement takes precedence over every runtime enable flag without selecting MAX3', () => {
  assert.equal(max2ProductionRetired(retiredEnv), true);
  assert.equal(max2OnlyDisabledReason(retiredEnv), MAX2_RETIRED);
  assert.equal(max2ProductionRetired({ ...retiredEnv, MEL_AUTONOMY_ENGINE: 'MAX3_ONLY' }), false);
});

test('retired public runtime returns before inspecting or mutating jobs and controls', async () => {
  const forbidden = new Proxy({}, { get() { throw new Error('retired runtime touched shared state'); } });
  let fetchCalls = 0;
  const result = await runAutonomyRuntimeTick({ ...retiredEnv, DB: forbidden }, {
    repository: forbidden,
    fetchImpl: async () => { fetchCalls++; throw new Error('retired runtime called a provider'); },
  });
  assert.equal(result.status, MAX2_RETIRED);
  assert.equal(result.advanced, false);
  assert.equal(result.max2.releaseAuthorized, false);
  assert.equal(result.max2.cloudFallbackAllowed, false);
  assert.equal(fetchCalls, 0);
});

test('retired core runtime and MAX2 handoff stop before provider or D1 access', async () => {
  const env = { ...retiredEnv, get DB() { throw new Error('retired runtime read D1'); } };
  const core = await runAutonomyRuntimeCoreTick(env);
  assert.equal(core.status, MAX2_RETIRED);
  const handoff = await runMax2RuntimeHandoff({ env, job: { id: 'legacy-job' } });
  assert.equal(handoff.handled, true);
  assert.equal(handoff.code, MAX2_RETIRED);
  assert.equal(handoff.releaseAuthorized, false);
  assert.equal(handoff.cloudFallbackAllowed, false);
});

test('selecting MAX3 never reopens a legacy MAX2 path even with stale enable flags', async () => {
  for (const retired of ['true', 'false', undefined]) {
    const env = { ...retiredEnv, MEL_AUTONOMY_ENGINE: 'MAX3_ONLY', MEL_MAX2_RETIRED: retired,
      MAX3_ASSIGNMENT_ENABLED: 'true', get DB() { throw new Error('legacy MAX2 read D1'); } };
    assert.equal(max2ProductionRetired(env), false, 'generic MAX3 routing remains available');
    assert.equal(max2LegacyExecutionRetired(env), true);
    assert.equal(max2OnlyDisabledReason(env), MAX2_RETIRED);
    const core = await runAutonomyRuntimeCoreTick(env);
    assert.equal(core.status, MAX2_RETIRED);
    assert.equal(core.advanced, false);
    const handoff = await runMax2RuntimeHandoff({env});
    assert.equal(handoff.code, MAX2_RETIRED);
    assert.equal(handoff.releaseAuthorized, false);
    assert.equal(handoff.cloudFallbackAllowed, false);
    const claim = await readMax2LocalCommandClaimFence({env,plan:{steps:[{action:'sovereignty.ai.invoke',payload:{model_digest:'a'.repeat(64)}}]}});
    assert.equal(claim.ok,false);
    assert.equal(claim.code,MAX2_RETIRED);
  }
});
