import { ISOLATED_CONTRACT_SAMPLES } from '../src/diagnostics/isolated-contract-samples.js';
import { summarizeStressCoverage } from '../scripts/persistent-capability-stress-live-proof.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGen2Runtime } from '../src/core/orchestrator/gen2-runtime.js';
import { auditRuntimeCapabilities } from '../src/diagnostics/capability-truth-audit.js';

function context() {
  return { owner: 'audit-owner', permissions: [], requestId: crypto.randomUUID() };
}

function offlineRuntime() {
  // This unit harness has no external accounts. Exercise GitHub dependency
  // refusals through the existing reader hook, rather than a live network
  // request whose duration can exceed the audit budget. Live proofs are separate.
  return createGen2Runtime({
    env: {
      MEL_GITHUB_FETCH: async () => new Response('GitHub unavailable in offline audit fixture', { status: 503 }),
    },
  });
}

test('every registered runtime capability is unique, inventoried and truth-classified', async () => {
  const runtime = offlineRuntime();
  const records = runtime.bus.list();
  const ids = records.map(row => row.id);
  assert.equal(new Set(ids).size, ids.length, 'capability ids must be unique');
  assert.ok(ids.length >= 25, 'runtime capability inventory unexpectedly shrank');

  const report = await auditRuntimeCapabilities(runtime, { deep: false, context: context() });
  assert.equal(report.ok, true);
  assert.equal(report.total, records.length);
  assert.deepEqual(new Set(report.capabilities.map(row => row.id)), new Set(ids));

  for (const row of report.capabilities) {
    assert.ok(row.truth_status, 'missing truth status for ' + row.id);
    assert.ok(['LOW','MEDIUM','HIGH'].includes(row.risk), 'invalid risk for ' + row.id);
    assert.equal(typeof row.enabled, 'boolean', 'invalid enabled flag for ' + row.id);
    assert.ok(row.provider, 'missing provider for ' + row.id);
  }
});

test('deep capability audit executes every automatically-safe sample and none may fail silently', async () => {
  const runtime = offlineRuntime();
  const report = await auditRuntimeCapabilities(runtime, { deep: true, context: context() });

  assert.equal(report.total, runtime.bus.list().length);
  const attempted = report.capabilities.filter(row => row.tested_now);
  assert.ok(attempted.length >= 5, 'deep audit should exercise several bounded LOW-risk capabilities');

  const failed = attempted.filter(row => row.execution?.ok !== true);
  // This unit harness deliberately has no DB binding. Unlike the deployed
  // Worker, the two new read-only autonomy observations cannot connect to D1.
  // Demand an explicit dependency error, never disguise it as execution proof.
  // Their successful execution WITH SQLite D1 is separately tested by
  // tests/autonomy-capabilities.test.mjs.
  const offlineDependencyFailures = failed.map(row => ({
    id: row.id,
    code: row.execution?.code,
  })).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(offlineDependencyFailures, [
    { id: 'autonomy.activity', code: 'DB_BINDING_MISSING' },
    { id: 'autonomy.bridge.status', code: 'DB_BINDING_MISSING' },
    { id: 'device.sync', code: 'DB_BINDING_MISSING' },
  ]);
  for (const id of ['media.audio.analyze', 'media.music.analyze', 'melwork.practice', 'melwork.compute.chunk', 'backup.patrimony.compare']) {
    const row = report.capabilities.find(item => item.id === id);
    assert.equal(row?.execution?.ok, true, id);
    assert.equal(row.truth_status, 'EXISTANT_ET_TESTE', id);
  }
  assert.ok(failed.every(row => row.truth_status === 'EXISTANT_MAIS_ECHEC_RUNTIME'),
    'missing offline dependencies must never be presented as executed successfully');

  for (const row of report.capabilities) {
    if (row.risk !== 'LOW') {
      assert.equal(row.tested_now, false, 'non-LOW capability auto-executed: ' + row.id);
      assert.equal(row.auto_execution_blocked, 'RISK_NOT_LOW', 'non-LOW capability missing risk gate: ' + row.id);
    } else if (!row.tested_now) {
      assert.ok(row.auto_execution_blocked, 'untested LOW capability must explain why: ' + row.id);
    }
  }
});

test('isolated diagnostics run through actual handlers without invoking live services', async t => {
  const ids = Object.keys(ISOLATED_CONTRACT_SAMPLES);
  const external = [];
  const reject = async () => { external.push(true); throw Error('UNEXPECTED_NETWORK'); };
  t.mock.method(globalThis, 'fetch', reject);
  const runtime = createGen2Runtime({ env: { MEL_GITHUB_FETCH: reject } });
  const executed = [];
  const execute = runtime.bus.execute.bind(runtime.bus);
  t.mock.method(runtime.bus, 'execute', async (id, input, ctx) => {
    executed.push(id);
    return execute(id, input, ctx);
  });
  const audit = await auditRuntimeCapabilities(runtime, {
    deep: true, context: context(), recordIds: ids,
  });
  assert.equal(ids.length, 27);
  for (const id of [
    'teacher.escalation.verify', 'evolution.proof-loop.verify', 'identity.portability.verify',
    'continuity.life-contingency.verify', 'audit.development.verify',
    'audit.domain-findings.verify', 'audit.architecture-report.verify',
    'audit.core-clock.verify', 'audit.new-model.verify', 'audit.outcome-loop.verify',
    'autonomy.runtime-lease.verify', 'backup.isolated-restore.verify',
  ]) assert.ok(ids.includes(id), id);
  assert.deepEqual(executed, ids);
  assert.deepEqual(external, []);
  for (const row of audit.capabilities) {
    assert.equal(row.risk, 'LOW', row.id);
    assert.equal(row.contract_valid, true, row.id);
    assert.equal(row.execution?.ok, true, row.id + ' ' + row.execution?.code);
    assert.equal(row.truth_status, 'EXISTANT_ET_TESTE', row.id);
  }
  const progress = { total: ids.length };
  const coverage = summarizeStressCoverage({ report: audit, progress });
  assert.equal(coverage.in_memory_contract_checks_passed, ids.length);
  assert.equal(coverage.runtime_tested, ids.length);
  const capabilities = structuredClone(audit.capabilities);
  capabilities[0].tested_now = false;
  delete capabilities[1].execution;
  capabilities[2] = capabilities[3];
  assert.equal(summarizeStressCoverage({
    report: { ...audit, capabilities }, progress,
  }).in_memory_contract_checks_passed, ids.length - 3);
  assert.equal(summarizeStressCoverage({
    report: { ...audit, capabilities: undefined }, progress,
  }).in_memory_contract_checks_passed, null);
});

test('isolated diagnostics keep the risk gates and never authorize a suffix or a live action', async () => {
  const runtime = offlineRuntime();
  const entries = [
    ['models.registry.verify', 'HIGH'],
    ['context.long-decisions.verify', 'LOW', true],
    ['other.verify', 'LOW'],
    ['code.pinned-read.verify', 'LOW'],
    ['model.council', 'LOW'],
    ['code.read', 'LOW'],
    ['autonomy.tick', 'LOW'],
    ['memory.exchange-sync.verify', 'LOW'],
  ];
  const calls = [];
  const bus = {
    list: () => entries.map(([id, risk, approval = false]) => ({
      ...(Object.hasOwn(ISOLATED_CONTRACT_SAMPLES, id) ? runtime.bus.describe(id) : {}),
      id, risk, approval: { required: approval }, enabled: true, health: 'HEALTHY',
    })),
    contract: () => ({ valid: true }),
    execute: async id => { calls.push(id); return { ok: false }; },
  };
  const audit = await auditRuntimeCapabilities({ bus }, { deep: true, context: context() });
  assert.deepEqual(calls, ['memory.exchange-sync.verify']);
  assert.ok(audit.capabilities.slice(0, -1).every(row => !row.tested_now && row.auto_execution_blocked));
  assert.equal(audit.capabilities.at(-1).truth_status, 'EXISTANT_MAIS_ECHEC_RUNTIME');
  const metrics = summarizeStressCoverage({ report: audit, progress: { total: entries.length } });
  assert.equal(metrics.in_memory_contract_checks_passed, 0);
  assert.equal(metrics.runtime_tested, 0);
});

test('isolated diagnostics cannot inherit modified contracts or a caller’s privileges', async () => {
  const runtime = offlineRuntime();
  const id = 'memory.exchange-sync.verify';
  const record = runtime.bus.describe(id);
  const run = async (change, valid = true, sample = ISOLATED_CONTRACT_SAMPLES[id], receipt = {}) => {
    const calls = [];
    const bus = {
      list: () => [{ ...record, ...change }],
      contract: () => ({ valid }),
      execute: async (_, input, ctx) => { calls.push([input, ctx.permissions]); return receipt; },
    };
    const report = await auditRuntimeCapabilities({ bus }, {
      deep: true, samples: { [id]: sample }, context: { ...context(), permissions: ['work.write'] },
    });
    return { row: report.capabilities[0], calls };
  };
  for (const args of [
    [{ provider: 'external' }], [{ category: 'work' }], [{ version: '2.0.0' }],
    [{ permissions: ['work.write'] }], [{ output_schema: {} }], [{ input_schema: {} }],
    [{}, false], [{}, true, { live: true }], [{}, true, () => { throw Error('must not run'); }],
  ]) {
    const { row, calls } = await run(...args);
    assert.deepEqual(calls, []);
    assert.equal(row.auto_execution_blocked, 'ISOLATED_CONTRACT_CHANGED');
    assert.notEqual(row.truth_status, 'EXISTANT_ET_TESTE');
  }
  for (const missing of [{}, { ok: 'true' }, null, [], true]) {
    const { row, calls } = await run({}, true, undefined, missing);
    assert.deepEqual(calls, [[{}, []]]);
    assert.equal(row.execution?.code, 'ISOLATED_RECEIPT_INVALID');
    assert.notEqual(row.truth_status, 'EXISTANT_ET_TESTE');
  }
});
