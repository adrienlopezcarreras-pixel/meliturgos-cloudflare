import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateMissionComplexity, assessLocalResources, selectAdaptiveLocalModel, recommendPinnedAdaptiveModel } from '../src/evolution/max2-adaptive-model-selector.js';
import { LOCAL_PC_MODEL, LOCAL_PC_CODER_MODEL } from '../src/models/local-pc-model.js';

test('complexity rises with code signals and length', () => {
  assert.equal(estimateMissionComplexity([{ role: 'user', content: 'hello' }], 'PLAN'), 'low');
  assert.equal(estimateMissionComplexity([{ role: 'user', content: 'function add(a,b){return a+b}' }], 'IMPLEMENT'), 'low');
  const longCode = 'function ' + 'x'.repeat(500) + ' import export ``` src/';
  assert.equal(estimateMissionComplexity([{ role: 'user', content: longCode }], 'IMPLEMENT'), 'medium');
  assert.equal(estimateMissionComplexity([{ role: 'user', content: 'x'.repeat(2000) + ' why how reason' }], 'PLAN'), 'high');
});

test('resources are insufficient when CPU is high or profile invalid', () => {
  assert.equal(assessLocalResources({ cpu_percent: 70 }, 'light').available, false);
  assert.equal(assessLocalResources({ cpu_percent: 20 }, 'light').available, true);
  assert.equal(assessLocalResources({ cpu_percent: 20 }, 'unknown').available, false);
  assert.equal(assessLocalResources({ cpu_percent: 10 }, 'light').load, 'low');
});

test('selects general model for low complexity when resources allow', async () => {
  const result = await selectAdaptiveLocalModel({
    messages: [{ role: 'user', content: 'continue the plan' }],
    phase: 'PLAN',
    telemetry: { cpu_percent: 15 },
    profile: 'light',
  });
  assert.equal(result.ok, true);
  assert.equal(result.model, LOCAL_PC_MODEL);
  assert.equal(result.localOnly, true);
  assert.equal(result.cloudFallbackAllowed, false);
});

test('selects coder model for IMPLEMENT phase when load is low', async () => {
  const result = await selectAdaptiveLocalModel({
    messages: [{ role: 'user', content: 'implement the function' }],
    phase: 'IMPLEMENT',
    telemetry: { cpu_percent: 10 },
    profile: 'light',
  });
  assert.equal(result.ok, true);
  assert.equal(result.model, LOCAL_PC_CODER_MODEL);
});

test('falls back to general model under medium load for non-high complexity', async () => {
  const result = await selectAdaptiveLocalModel({
    messages: [{ role: 'user', content: 'small patch' }],
    phase: 'IMPLEMENT',
    telemetry: { cpu_percent: 40 },
    profile: 'light',
  });
  assert.equal(result.ok, true);
  assert.equal(result.model, LOCAL_PC_MODEL);
});

test('refuses selection when resources are insufficient', async () => {
  const result = await selectAdaptiveLocalModel({
    messages: [{ role: 'user', content: 'code something' }],
    phase: 'IMPLEMENT',
    telemetry: { cpu_percent: 80 },
    profile: 'light',
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'MAX2_LOCAL_RESOURCES_INSUFFICIENT');
  assert.equal(result.cloudFallbackAllowed, false);
});

test('uses performance store ranking when provided', async () => {
  const store = {
    async rank(models, capability) {
      assert.equal(capability, 'CODE');
      assert.deepEqual(models.map(m => m.id), [LOCAL_PC_CODER_MODEL, LOCAL_PC_MODEL]);
      return models.slice().reverse();
    },
  };
  const result = await selectAdaptiveLocalModel({
    messages: [{ role: 'user', content: 'plan' }],
    phase: 'IMPLEMENT',
    telemetry: { cpu_percent: 10 },
    profile: 'light',
    performanceStore: store,
  });
  assert.equal(result.ok, true);
  assert.equal(result.model, LOCAL_PC_MODEL);
});

test('rejects malformed CPU telemetry without authorizing fallback', async () => {
  for (const cpu of [null, undefined, '', '0', false, true, NaN, Infinity, -1, 55]) {
    const result = await selectAdaptiveLocalModel({ telemetry: { cpu_percent: cpu } });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'MAX2_LOCAL_RESOURCES_INSUFFICIENT');
    assert.equal(result.cloudFallbackAllowed, false);
  }
  assert.equal(assessLocalResources({ cpu_percent: 0 }).available, true);
});

test('ranking cannot introduce an external model', async () => {
  const result = await selectAdaptiveLocalModel({ phase: 'IMPLEMENT', telemetry: { cpu_percent: 10 }, performanceStore: { async rank() { return [{ id: 'external-model' }]; } } });
  assert.equal(result.model, LOCAL_PC_CODER_MODEL);
  assert.equal(result.activationAuthorized, false);
});

test('adaptive recommendation preserves the exact owner model pin', async () => {
  const readiness = { ok: true, execution_policy: 'LOCAL_ONLY', device_id: 'pc-1', profile: 'light', adaptive_telemetry: { cpu_percent: 10 } };
  const spec = { model: LOCAL_PC_CODER_MODEL, deviceId: 'pc-1', modelDigest: 'a'.repeat(64) };
  const result = await recommendPinnedAdaptiveModel({ readiness, modelSpecs: [spec], phase: 'IMPLEMENT' });
  assert.equal(result.ok, true);
  assert.equal(result.modelDigest, spec.modelDigest);
  assert.equal(result.deviceId, spec.deviceId);
  assert.equal(result.activationAuthorized, false);
  for (const invalid of [{ ...spec, deviceId: 'pc-2' }, { ...spec, modelDigest: 'invalid' }]) {
    assert.equal((await recommendPinnedAdaptiveModel({ readiness, modelSpecs: [invalid], phase: 'IMPLEMENT' })).ok, false);
  }
  assert.equal((await recommendPinnedAdaptiveModel({ readiness: { ...readiness, ok: false }, modelSpecs: [spec], phase: 'IMPLEMENT' })).ok, false);
});

test('adaptive renewal preserves the reviewed owner pin and rejects substitutions', async () => {
  const { matchesOneClickImplementationPin } = await import('../src/evolution/max2-owner-cutover.js');
  const a = { model: LOCAL_PC_MODEL, modelDigest: 'a'.repeat(64), deviceId: 'pc-1', outputLimit: 256 };
  const b = { ...a, model: LOCAL_PC_CODER_MODEL, modelDigest: 'b'.repeat(64) };
  const policy = { adaptiveImplementation: true, modelSpecs: [a, b], implementationSpec: b };
  const review = { selectedImplementationSpec: a };
  const grant = { implementationSpec: a, localPublication: false };
  assert.equal(matchesOneClickImplementationPin(policy, review, grant), true);
  for (const altered of [b, { ...a, modelDigest: b.modelDigest }, { ...a, deviceId: 'pc-2' }, { ...a, outputLimit: 512 }]) {
    assert.equal(matchesOneClickImplementationPin(policy, review, { ...grant, implementationSpec: altered }), false);
  }
  assert.equal(matchesOneClickImplementationPin(policy, {}, grant), false);
  assert.equal(matchesOneClickImplementationPin(policy, review, { ...grant, localPublication: true }), false);
  assert.equal(matchesOneClickImplementationPin({ ...policy, adaptiveImplementation: false }, review, grant), false);
  assert.equal(matchesOneClickImplementationPin({ ...policy, adaptiveImplementation: false }, {}, { implementationSpec: b }), true);
  assert.equal(matchesOneClickImplementationPin(policy, {}, { implementationSpec: b, localPublication: true }), true);
});

test('comparable rejection history can change the implementation model', async () => {
  const stats = new Map([
    [LOCAL_PC_CODER_MODEL, { observations: 10, rejections: 9 }],
    [LOCAL_PC_MODEL, { observations: 10, rejections: 1 }],
  ]);
  const args = { phase: 'IMPLEMENT', telemetry: { cpu_percent: 10 }, coderIssueStats: stats };
  assert.equal((await selectAdaptiveLocalModel(args)).model, LOCAL_PC_MODEL);
  for (const insufficient of [
    { observations: 4, rejections: 0 },
    { observations: 10, rejections: -1 },
    { observations: 10, rejections: 11 },
    { observations: 10, rejections: 8 },
  ]) {
    const changed = new Map(stats);
    changed.set(LOCAL_PC_MODEL, insufficient);
    assert.equal((await selectAdaptiveLocalModel({ ...args, coderIssueStats: changed })).model, LOCAL_PC_CODER_MODEL);
  }
  const reversed = new Map([
    [LOCAL_PC_CODER_MODEL, { observations: 10, rejections: 0 }],
    [LOCAL_PC_MODEL, { observations: 10, rejections: 10 }],
  ]);
  assert.equal((await selectAdaptiveLocalModel({ ...args, telemetry: { cpu_percent: 40 }, coderIssueStats: reversed })).model, LOCAL_PC_MODEL);
  assert.equal((await selectAdaptiveLocalModel({ ...args, telemetry: { cpu_percent: 70 } })).ok, false);
});

test('pinned eligibility precedes adaptive ranking and never bypasses CPU restrictions', async () => {
  const readiness = { ok: true, execution_policy: 'LOCAL_ONLY', device_id: 'pc-1', profile: 'light', adaptive_telemetry: { cpu_percent: 10 } };
  const general = { model: LOCAL_PC_MODEL, deviceId: 'pc-1', modelDigest: 'a'.repeat(64) };
  const coder = { ...general, model: LOCAL_PC_CODER_MODEL, modelDigest: 'b'.repeat(64) };
  const args = { readiness, phase: 'IMPLEMENT' };
  for (const modelSpecs of [[general], [general, coder, { ...coder }], [general, { ...coder, deviceId: 'pc-2' }]]) {
    const result = await recommendPinnedAdaptiveModel({ ...args, modelSpecs });
    assert.equal(result.ok, true);
    assert.equal(result.model, general.model);
    assert.equal(result.modelDigest, general.modelDigest);
  }
  for (const modelSpecs of [[], [coder, { ...coder }]]) {
    const result = await recommendPinnedAdaptiveModel({ ...args, modelSpecs });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'MAX2_ADAPTIVE_MODEL_NOT_PINNED');
    assert.equal(result.cloudFallbackAllowed, false);
  }
  const blocked = await recommendPinnedAdaptiveModel({ ...args, modelSpecs: [coder],
    readiness: { ...readiness, adaptive_telemetry: { cpu_percent: 40 } } });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.cloudFallbackAllowed, false);
});

test('verified learning breaks comparable local coder ties without granting authority',async()=>{
 const coderIssueStats=new Map([[LOCAL_PC_CODER_MODEL,{observations:8,rejections:1}],[LOCAL_PC_MODEL,{observations:8,rejections:1}]]);
 const verifiedCoderSuccesses=new Map([[LOCAL_PC_CODER_MODEL,1],[LOCAL_PC_MODEL,4]]);
 const input={phase:'IMPLEMENT',telemetry:{cpu_percent:10},profile:'light',coderIssueStats,verifiedCoderSuccesses};
 const learned=await selectAdaptiveLocalModel(input);
 assert.equal(learned.model,LOCAL_PC_MODEL);
 assert.equal(learned.activationAuthorized,false);
 assert.equal(learned.cloudFallbackAllowed,false);
 assert.equal((await selectAdaptiveLocalModel({...input,verifiedCoderSuccesses:null})).model,LOCAL_PC_CODER_MODEL);
 assert.equal((await selectAdaptiveLocalModel({...input,eligibleModelIds:[LOCAL_PC_CODER_MODEL]})).model,LOCAL_PC_CODER_MODEL);
 assert.equal((await selectAdaptiveLocalModel({...input,telemetry:{cpu_percent:90}})).ok,false);
 for(const n of [3,8,-1,NaN]){
  assert.equal((await selectAdaptiveLocalModel({...input,verifiedCoderSuccesses:new Map([[LOCAL_PC_CODER_MODEL,1],[LOCAL_PC_MODEL,n]])})).model,LOCAL_PC_CODER_MODEL);
 }
});


test('complexity changes the selected pinned model under identical medium CPU load', async () => {
  const readiness = { ok: true, execution_policy: 'LOCAL_ONLY', device_id: 'pc-1', profile: 'light', adaptive_telemetry: { cpu_percent: 40 } };
  const general = { model: LOCAL_PC_MODEL, deviceId: 'pc-1', modelDigest: 'a'.repeat(64) };
  const coder = { ...general, model: LOCAL_PC_CODER_MODEL, modelDigest: 'b'.repeat(64) };
  for (const [content, expected] of [['small patch', general], ['function ' + 'x'.repeat(1300), coder]]) {
    const result = await recommendPinnedAdaptiveModel({ readiness, modelSpecs: [general, coder], phase: 'IMPLEMENT', messages: [{ role: 'user', content }] });
    assert.equal(result.ok, true);
    assert.equal(result.model, expected.model);
    assert.equal(result.modelDigest, expected.modelDigest);
    assert.equal(result.deviceId, expected.deviceId);
    assert.equal(result.cloudFallbackAllowed, false);
    assert.equal(result.activationAuthorized, false);
  }
});


test('adaptive resource checks reject invalid Companion observations', async () => {
  const telemetry = { cpu_percent: 10, free_ram_mb: 2048, active_jobs: 0, observed_at: Date.now(), gpu_available: false };
  assert.equal((await selectAdaptiveLocalModel({ phase: 'IMPLEMENT', telemetry })).ok, true);
  for (const invalid of [{ free_ram_mb: 2047 }, { free_ram_mb: null }, { free_ram_mb: '4096' }, { active_jobs: 1 }, { active_jobs: -1 }, { active_jobs: '0' }, { observed_at: Date.now() - 11000 }, { observed_at: Date.now() + 60000 }, { observed_at: null }]) {
    const result = await selectAdaptiveLocalModel({ phase: 'IMPLEMENT', telemetry: { ...telemetry, ...invalid } });
    assert.equal(result.ok, false, JSON.stringify(invalid));
    assert.equal(result.code, 'MAX2_LOCAL_RESOURCES_INSUFFICIENT');
    assert.equal(result.cloudFallbackAllowed, false);
  }
});


test('pinned adaptive recommendation rejects partial canonical resource snapshots', async () => {
  const snapshot = { cpu_percent: 10, free_ram_mb: 4096, active_jobs: 0, observed_at: Date.now(), gpu_available: false };
  const readiness = { ok: true, execution_policy: 'LOCAL_ONLY', device_id: 'pc-1', profile: 'light', adaptive_telemetry: snapshot };
  const modelSpecs = [{ model: LOCAL_PC_CODER_MODEL, deviceId: 'pc-1', modelDigest: 'a'.repeat(64) }];
  const recommend = adaptive_telemetry => recommendPinnedAdaptiveModel({ readiness: { ...readiness, adaptive_telemetry }, modelSpecs, phase: 'IMPLEMENT' });
  assert.equal((await recommend(snapshot)).ok, true);
  for (const key of ['free_ram_mb', 'active_jobs', 'observed_at', 'gpu_available']) {
    const partial = { ...snapshot };
    delete partial[key];
    const result = await recommend(partial);
    assert.equal(result.ok, false, key);
    assert.equal(result.cloudFallbackAllowed, false);
    assert.equal(result.activationAuthorized, false);
  }
  for (const gpu_available of [null, 0, 'false']) {
    const result = await recommend({ ...snapshot, gpu_available });
    assert.equal(result.ok, false);
    assert.equal(result.cloudFallbackAllowed, false);
  }
});


test('adaptive RAM admission follows canonical Companion profile boundaries', () => {
  for (const [profile, minimum] of [['light', 2048], ['balanced', 4096], ['performance', 7168], ['standard', 2048]]) {
    const telemetry = { cpu_percent: 5, active_jobs: 0, observed_at: Date.now(), gpu_available: false };
    const admitted = assessLocalResources({ ...telemetry, free_ram_mb: minimum }, profile);
    assert.equal(admitted.available, true, profile);
    assert.equal(admitted.requiredRamMb, minimum);
    assert.equal(assessLocalResources({ ...telemetry, free_ram_mb: minimum - 1 }, profile).available, false, profile);
  }
  for (const profile of ['off', 'unknown', '__proto__']) {
    assert.equal(assessLocalResources({ cpu_percent: 10, free_ram_mb: 65536 }, profile).available, false);
  }
});


test('adaptive CPU admission reserves the canonical profile budget', async () => {
  for (const [profile, budget, boundary] of [['light', 15, 55], ['balanced', 35, 35], ['performance', 60, 10], ['standard', 15, 55]]) {
    const telemetry = { free_ram_mb: 8192, active_jobs: 0, observed_at: Date.now(), gpu_available: false };
    const admitted = assessLocalResources({ ...telemetry, cpu_percent: boundary - 1 }, profile);
    assert.equal(admitted.available, true, profile);
    assert.equal(admitted.cpuBudgetPercent, budget);
    for (const cpu_percent of [boundary, boundary + 1]) {
      const result = await selectAdaptiveLocalModel({ profile, telemetry: { ...telemetry, cpu_percent } });
      assert.equal(result.ok, false, profile);
      assert.equal(result.cloudFallbackAllowed, false);
    }
  }
});


test('adaptive CPU threshold honors admitted contract without accepting arbitrary limits', async () => {
  const base = { free_ram_mb: 8192, active_jobs: 0, observed_at: Date.now(), gpu_available: false };
  for (const [profile, cpu_percent, boundary] of [['balanced', 40, 45], ['performance', 15, 20]]) {
    const telemetry = { ...base, cpu_percent };
    assert.equal(assessLocalResources(telemetry, profile).available, false);
    assert.equal(assessLocalResources({ ...telemetry, cpu_threshold_percent: 70 }, profile).available, false);
    assert.equal(assessLocalResources({ ...telemetry, cpu_threshold_percent: 80 }, profile).available, true);
    assert.equal(assessLocalResources({ ...telemetry, cpu_percent: boundary, cpu_threshold_percent: 80 }, profile).available, false);
  }
  assert.equal(assessLocalResources({ ...base, cpu_percent: 55, cpu_threshold_percent: 80 }, 'light').available, false);
  for (const cpu_threshold_percent of [null, undefined, '80', 75, 100, NaN, Infinity]) {
    const result = await selectAdaptiveLocalModel({ telemetry: { ...base, cpu_percent: 5, cpu_threshold_percent } });
    assert.equal(result.ok, false);
    assert.equal(result.cloudFallbackAllowed, false);
  }
});


test('verified functional outcomes influence adaptive selection only with comparable observations', async () => {
  const coderIssueStats = new Map([[LOCAL_PC_CODER_MODEL, { observations: 10, rejections: 1 }], [LOCAL_PC_MODEL, { observations: 10, rejections: 1 }]]);
  const args = { phase: 'IMPLEMENT', telemetry: { cpu_percent: 5 }, coderIssueStats };
  assert.equal((await selectAdaptiveLocalModel(args)).model, LOCAL_PC_CODER_MODEL);
  const successes = n => new Map([[LOCAL_PC_CODER_MODEL, 1], [LOCAL_PC_MODEL, n]]);
  assert.equal((await selectAdaptiveLocalModel({ ...args, verifiedCoderSuccesses: successes(4) })).model, LOCAL_PC_MODEL);
  for (const n of [0, 3, 10, -1, 4.5]) {
    assert.equal((await selectAdaptiveLocalModel({ ...args, verifiedCoderSuccesses: successes(n) })).model, LOCAL_PC_CODER_MODEL);
  }
  assert.equal((await selectAdaptiveLocalModel({ ...args, verifiedCoderSuccesses: successes(4), eligibleModelIds: [LOCAL_PC_CODER_MODEL] })).model, LOCAL_PC_CODER_MODEL);
  const unequal = new Map(coderIssueStats);
  unequal.set(LOCAL_PC_MODEL, { observations: 11, rejections: 1 });
  assert.equal((await selectAdaptiveLocalModel({ ...args, coderIssueStats: unequal, verifiedCoderSuccesses: successes(4) })).model, LOCAL_PC_CODER_MODEL);
});


test('verified outcome lead must remain material as observation count grows', async () => {
  for (const [observations, lead, expected] of [
    [10, 2, LOCAL_PC_CODER_MODEL], [10, 3, LOCAL_PC_MODEL],
    [20, 3, LOCAL_PC_CODER_MODEL], [20, 5, LOCAL_PC_MODEL],
    [100, 3, LOCAL_PC_CODER_MODEL], [100, 24, LOCAL_PC_CODER_MODEL], [100, 25, LOCAL_PC_MODEL],
  ]) {
    const coderIssueStats = new Map([LOCAL_PC_MODEL, LOCAL_PC_CODER_MODEL].map(id => [id, { observations, rejections: 0 }]));
    const verifiedCoderSuccesses = new Map([[LOCAL_PC_CODER_MODEL, 1], [LOCAL_PC_MODEL, 1 + lead]]);
    const result = await selectAdaptiveLocalModel({ phase: 'IMPLEMENT', telemetry: { cpu_percent: 5 }, coderIssueStats, verifiedCoderSuccesses });
    assert.equal(result.ok, true);
    assert.equal(result.model, expected, JSON.stringify({ observations, lead }));
    assert.equal(result.cloudFallbackAllowed, false);
  }
});


test('rejection history cannot override selection with severely imbalanced samples', async () => {
  for (const [coderCount, generalCount, expected] of [
    [100, 5, LOCAL_PC_CODER_MODEL], [5, 100, LOCAL_PC_CODER_MODEL],
    [50, 24, LOCAL_PC_CODER_MODEL], [24, 50, LOCAL_PC_CODER_MODEL],
    [50, 25, LOCAL_PC_MODEL], [25, 50, LOCAL_PC_MODEL],
    [100, 80, LOCAL_PC_MODEL], [100, 100, LOCAL_PC_MODEL],
  ]) {
    const coderIssueStats = new Map([
      [LOCAL_PC_CODER_MODEL, { observations: coderCount, rejections: coderCount }],
      [LOCAL_PC_MODEL, { observations: generalCount, rejections: 0 }],
    ]);
    const result = await selectAdaptiveLocalModel({ phase: 'IMPLEMENT', telemetry: { cpu_percent: 5 }, coderIssueStats });
    assert.equal(result.ok, true);
    assert.equal(result.model, expected, JSON.stringify({ coderCount, generalCount }));
    assert.equal(result.cloudFallbackAllowed, false);
  }
});


test('renewal keeps reviewed adaptive pin despite changed recommendation', async () => {
  const { matchesOneClickImplementationPin } = await import('../src/evolution/max2-owner-cutover.js');
  const a = { model: LOCAL_PC_MODEL, modelDigest: 'a'.repeat(64), deviceId: 'pc-1', outputLimit: 256 };
  const b = { ...a, model: LOCAL_PC_CODER_MODEL, modelDigest: 'b'.repeat(64) };
  const policy = { adaptiveImplementation: true, modelSpecs: [a, b], implementationSpec: b };
  const readiness = { ok: true, execution_policy: 'LOCAL_ONLY', device_id: 'pc-1', profile: 'light', adaptive_telemetry: { cpu_percent: 5, free_ram_mb: 4096, active_jobs: 0, observed_at: Date.now(), gpu_available: false } };
  const args = { readiness, modelSpecs: policy.modelSpecs, phase: 'IMPLEMENT' };
  const coderIssueStats = new Map([[a.model, { observations: 10, rejections: 0 }], [b.model, { observations: 10, rejections: 10 }]]);
  const initial = await recommendPinnedAdaptiveModel({ ...args, coderIssueStats });
  assert.equal(initial.model, a.model);
  const selectedImplementationSpec = policy.modelSpecs.find(s => s.model === initial.model && s.modelDigest === initial.modelDigest && s.deviceId === initial.deviceId);
  const review = { selectedImplementationSpec };
  const later = await recommendPinnedAdaptiveModel(args);
  assert.equal(later.model, b.model);
  assert.equal(matchesOneClickImplementationPin(policy, review, { implementationSpec: selectedImplementationSpec, localPublication: false }), true);
  assert.equal(matchesOneClickImplementationPin(policy, review, { implementationSpec: b, localPublication: false }), false);
});

test('GPU availability never proves GPU execution or relaxes adaptive CPU and RAM admission', () => {
  const base = { cpu_percent: 5, free_ram_mb: 4096, active_jobs: 0, observed_at: Date.now() };
  for (const gpu_available of [true, false, undefined, 'true']) {
    const telemetry = { ...base, gpu_available };
    const result = assessLocalResources(telemetry, 'light');
    assert.equal(result.gpuAvailable, typeof gpu_available === 'boolean' ? gpu_available : null);
    assert.equal(result.gpuComputeProven, false);
    assert.equal(result.available, true);
    assert.equal(assessLocalResources({ ...telemetry, cpu_percent: 55 }, 'light').available, false);
    assert.equal(assessLocalResources({ ...telemetry, free_ram_mb: 2047 }, 'light').available, false);
  }
});
