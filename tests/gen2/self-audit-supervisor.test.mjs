import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  D1SelfAuditStateStore,
  MEL_SELF_AUDIT_CADENCE_MS,
  buildCapabilityHealthLedger,
  capabilityLedgerSummary,
  capabilityUsageEvidenceFromAuditRows,
  dueSelfAuditLevels,
  persistentStressFailures,
  runMelSelfAuditSupervisor,
  readSelfAuditRepairAdmission,
} from '../../src/diagnostics/self-audit-supervisor.js';

class MemoryStateStore {
  constructor(state = null) {
    this.state = state || {
      schema: 'mel.self-audit-supervisor/v1',
      last_runs: { HEARTBEAT: 0, DAILY: 0, WEEKLY: 0, MONTHLY: 0 },
      failure_streaks: {},
      repair_fingerprints: [],
      last_report: null,
      updated_at: 0,
    };
  }
  async load() { return structuredClone(this.state); }
  async save(value) { this.state = structuredClone(value); return this.state; }
}

function baseDeps(overrides = {}) {
  return {
    getAutonomyControl: async () => ({ max_autonomy: false, paused: false }),
    readLatestStress: async () => null,
    runLoraTrainingHeartbeat: async () => ({ ok: true, status: 'TRAINING_CHAIN_ACTIVE' }),
    runEcosystemCapabilityWatch: async () => ({ ok: true, status: 'RAN' }),
    runDependencyLongevityWatchRuntime: async () => ({ ok: true, status: 'WATCHED' }),
    runSovereigntyReplacementWatchRuntime: async () => ({ ok: true, status: 'WATCHED' }),
    runConfiguredAiCandidateValidationRuntime: async () => ({ ok: true, status: 'AI_SOVEREIGNTY_NOOP', prevalidated: 0, blocked: 0 }),
    runCompanionSourceControlPrevalidationRuntime: async () => ({ ok: true, skipped: false, status: 'PREVALIDATED', prevalidated: 1, blocked: 0 }),
    runCompanionInfrastructurePrevalidationRuntime: async () => ({ ok: true, skipped: false, status: 'PREVALIDATED_ALL', prevalidated: 8, blocked: 0 }),
    runScheduledSystemBackup: async () => ({ ok: true, status: 'CREATED_VERIFIED', id: 'system-proof' }),
    readRepairAdmission: async () => ({ available: true }),
    enqueueDevelopment: async () => ({ job_id: 'repair-job', status: 'WAITING_TEACHER' }),
    ...overrides,
  };
}

function fakeBus(overrides = {}) {
  const calls = [];
  const rows = [
    { id: 'echo', health: 'HEALTHY', enabled: true },
    { id: 'system.integrity', health: 'HEALTHY', enabled: true },
    { id: 'system.maturity', health: 'HEALTHY', enabled: true },
    { id: 'capability.audit', health: 'HEALTHY', enabled: true },
    { id: 'model.council', health: 'HEALTHY', enabled: true },
  ];
  return {
    calls,
    list: () => rows.map(row => ({ ...row })),
    refreshHealthAll: async () => rows.map(row => ({ ...row })),
    execute: async (id, input) => {
      calls.push({ id, input });
      if (id === 'system.integrity') return { ok: true };
      if (id === 'system.maturity') return { ok: true };
      if (id === 'capability.audit') return { job_id: 'cap-stress-weekly', status: 'RUNNING' };
      if (id === 'resilience.recovery.drill.latest') return {
        ok:true,
        state:'PASSED',
        production_access_used:false,
        activation_performed:false,
        teardown_completed:true,
      };
      if (id === 'model.council') return {
        status: 'COMPLETE',
        critiques: ['first', 'second'].map(model => ({
          identity: 'workers-ai::' + model,
          provenance: { provider: 'workers-ai', model },
          cost: { allowed: true, policy: 'MEL_ZERO_EURO_V1' },
        })),
        independent_response_count: 2,
        unique_model_count: 2,
        synthesis: { status: 'COMPLETE', text: 'Verified safe corrective analysis.' },
      };
      throw new Error('UNEXPECTED_CAPABILITY:' + id);
    },
    ...overrides,
  };
}

test('self-audit cadence escalates from hourly to daily, weekly and monthly', () => {
  const now = Date.UTC(2026, 9, 1, 12, 0, 0);
  const state = {
    last_runs: {
      HEARTBEAT: now - MEL_SELF_AUDIT_CADENCE_MS.HEARTBEAT - 1,
      DAILY: now - MEL_SELF_AUDIT_CADENCE_MS.DAILY - 1,
      WEEKLY: now - MEL_SELF_AUDIT_CADENCE_MS.WEEKLY - 1,
      MONTHLY: now - MEL_SELF_AUDIT_CADENCE_MS.MONTHLY - 1,
    },
  };
  assert.deepEqual(dueSelfAuditLevels(state, now), ['HEARTBEAT','DAILY','WEEKLY','MONTHLY']);
  assert.deepEqual(dueSelfAuditLevels(state, now, { maxLevel: 'HEARTBEAT' }), ['HEARTBEAT']);
  assert.deepEqual(dueSelfAuditLevels(state, now, { maxLevel: 'WEEKLY', forceLevel: 'WEEKLY' }), ['HEARTBEAT','DAILY','WEEKLY']);
});



test('CapabilityBus audit history distinguishes real executions from stress-test evidence', () => {
  const rows = [
    {
      timestamp:3000,
      details_json:JSON.stringify({ capability:'alpha', status:'SUCCEEDED', duration_ms:12 }),
    },
    {
      timestamp:2500,
      details_json:JSON.stringify({ capability:'beta', status:'FAILED', duration_ms:21, error_code:'BETA_DOWN' }),
    },
    {
      timestamp:2000,
      details_json:JSON.stringify({ capability:'alpha', status:'FAILED', duration_ms:33, error_code:'OLD_ALPHA_FAILURE' }),
    },
    {
      timestamp:1000,
      details_json:JSON.stringify({ capability:'beta', status:'SUCCEEDED', duration_ms:8 }),
    },
    {
      timestamp:900,
      details_json:JSON.stringify({ capability:'ignored', status:'STARTED' }),
    },
  ];
  const evidence = capabilityUsageEvidenceFromAuditRows(rows);
  assert.equal(evidence.alpha.last_execution_at, 3000);
  assert.equal(evidence.alpha.last_execution_status, 'SUCCEEDED');
  assert.equal(evidence.alpha.last_execution_duration_ms, 12);
  assert.equal(evidence.alpha.last_execution_error, null);
  assert.equal(evidence.alpha.last_execution_success_at, 3000);
  assert.equal(evidence.alpha.last_execution_failure_at, 2000);
  assert.equal(evidence.beta.last_execution_status, 'FAILED');
  assert.equal(evidence.beta.last_execution_error, 'BETA_DOWN');
  assert.equal(evidence.beta.last_execution_success_at, 1000);
  assert.equal(evidence.ignored, undefined);
});

test('capability health ledger persists provider, tests, failure evidence, latency and next check', () => {
  const now = Date.UTC(2026, 9, 8, 12, 0, 0);
  const stressAt = now - 60_000;
  const ledger = buildCapabilityHealthLedger({}, [
    { id:'healthy.cap', name:'Healthy', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'broken.cap', name:'Broken', category:'test', provider:'external', risk:'LOW', enabled:true, health:'DEGRADED' },
  ], {
    job_id:'cap-stress-ledger',
    completed_at:stressAt,
    report:{
      capabilities:[
        {
          id:'healthy.cap', tested_now:true, truth_status:'EXISTANT_ET_TESTE',
          contract_valid:true, auto_execution_blocked:null,
          execution:{ok:true,duration_ms:17},
        },
        {
          id:'broken.cap', tested_now:true, truth_status:'EXISTANT_MAIS_ECHEC_RUNTIME',
          contract_valid:true, auto_execution_blocked:null,
          execution:{ok:false,code:'BROKEN_RUNTIME',duration_ms:29},
        },
      ],
    },
  }, {
    now,
    heartbeatMs:3_600_000,
    weeklyMs:604_800_000,
    usageEvidence:{
      'healthy.cap':{
        last_execution_at:now-10_000,
        last_execution_status:'SUCCEEDED',
        last_execution_duration_ms:7,
        last_execution_success_at:now-10_000,
        last_execution_failure_at:0,
        last_execution_error:null,
      },
      'broken.cap':{
        last_execution_at:now-5_000,
        last_execution_status:'FAILED',
        last_execution_duration_ms:14,
        last_execution_success_at:0,
        last_execution_failure_at:now-5_000,
        last_execution_error:'LIVE_BROKEN',
      },
    },
  });

  assert.equal(ledger['healthy.cap'].provider, 'core');
  assert.equal(ledger['healthy.cap'].last_test_success_at, stressAt);
  assert.equal(ledger['healthy.cap'].latency_ms, 17);
  assert.equal(ledger['healthy.cap'].next_check_at, now + 3_600_000);
  assert.equal(ledger['healthy.cap'].last_execution_status, 'SUCCEEDED');
  assert.equal(ledger['healthy.cap'].last_execution_duration_ms, 7);
  assert.equal(ledger['healthy.cap'].last_execution_error, null);
  assert.equal(ledger['healthy.cap'].stale_test, false);
  assert.equal(ledger['broken.cap'].last_test_failure_at, stressAt);
  assert.equal(ledger['broken.cap'].last_error, 'BROKEN_RUNTIME');
  assert.equal(ledger['broken.cap'].latency_ms, 29);
  assert.equal(ledger['broken.cap'].last_execution_status, 'FAILED');
  assert.equal(ledger['broken.cap'].last_execution_error, 'LIVE_BROKEN');
  assert.equal(ledger['broken.cap'].last_execution_duration_ms, 14);

  assert.deepEqual(capabilityLedgerSummary(ledger), {
    total:2,
    healthy:1,
    degraded:1,
    unavailable:0,
    stale_tests:0,
    last_test_failures:1,
  });
});

test('persistent stress failures expose only real runtime failures', () => {
  assert.deepEqual(persistentStressFailures({
    report: {
      capabilities: [
        { id: 'ok', truth_status: 'EXISTANT_OPERATIONNEL', execution: { ok: true } },
        { id: 'broken', truth_status: 'EXISTANT_MAIS_ECHEC_RUNTIME', execution: { ok: false, code: 'BROKEN' }, risk: 'LOW' },
      ],
    },
  }), [{ id: 'broken', code: 'BROKEN', risk: 'LOW' }]);
});

test('hourly heartbeat is lightweight and persistent', async () => {
  const store = new MemoryStateStore();
  const bus = fakeBus();
  const now = Date.UTC(2026, 9, 1, 12, 0, 0);
  const result = await runMelSelfAuditSupervisor({}, {
    bus,
    stateStore: store,
    maxLevel: 'HEARTBEAT',
    forceLevel: 'HEARTBEAT',
    now,
    deps: baseDeps(),
  });

  assert.equal(result.status, 'SELF_AUDIT_OK');
  assert.deepEqual(result.report.levels, ['HEARTBEAT']);
  // Heartbeat + golden-rule error ledger (no DB here: skipped, no bus call).
  assert.equal(result.report.task_count, 2);
  assert.ok(result.report.tasks['error-ledger']);
  assert.equal(result.report.policy.hourly_lightweight_heartbeat, true);
  assert.equal(store.state.last_runs.HEARTBEAT, now);
  assert.equal(bus.calls.length, 0);
});

test('weekly audit refreshes daily controls and starts durable full stress', async () => {
  const store = new MemoryStateStore();
  const bus = fakeBus();
  const result = await runMelSelfAuditSupervisor({}, {
    bus,
    stateStore: store,
    maxLevel: 'WEEKLY',
    forceLevel: 'WEEKLY',
    now: Date.UTC(2026, 9, 1, 12, 0, 0),
    deps: baseDeps(),
  });

  assert.equal(result.report.policy.weekly_full_capability_stress, true);
  assert.equal(result.report.started_stress.job_id, 'cap-stress-weekly');
  assert.ok(bus.calls.some(row => row.id === 'system.integrity'));
  assert.ok(bus.calls.some(row => row.id === 'system.maturity'));
  assert.ok(bus.calls.some(row => row.id === 'capability.audit' && row.input.deep === true));
});

test('two consecutive anomalies trigger Council and one idempotent MAX repair handoff', async () => {
  const store = new MemoryStateStore({
    schema: 'mel.self-audit-supervisor/v1',
    last_runs: { HEARTBEAT: 0, DAILY: 0, WEEKLY: Date.now(), MONTHLY: Date.now() },
    failure_streaks: { 'lora-heartbeat': 1 },
    repair_fingerprints: [],
    last_report: null,
    updated_at: 0,
  });
  const bus = fakeBus();
  let queued = 0;
  const deps = baseDeps({
    getAutonomyControl: async () => ({ max_autonomy: true, paused: false }),
    runLoraTrainingHeartbeat: async () => ({ ok: false, status: 'HEARTBEAT_ERROR', error: 'TRAINING_CHAIN_DOWN' }),
    enqueueDevelopment: async input => {
      queued += 1;
      assert.equal(input.requestedBy, 'mel-autonomy');
      assert.equal(input.source, 'self-audit-supervisor');
      assert.equal(input.roadmapId, 'MEL-AUDIT-01', 'CODEX: repair jobs must remain bounded by their canonical roadmap scope');
      return { job_id: 'repair-job', status: 'WAITING_TEACHER' };
    },
  });

  const first = await runMelSelfAuditSupervisor({}, {
    bus,
    stateStore: store,
    maxLevel: 'DAILY',
    forceLevel: 'DAILY',
    now: Date.UTC(2026, 9, 2, 12, 0, 0),
    deps,
  });
  assert.equal(first.report.council.ok, true);
  assert.equal(first.report.repair.queued, true);
  assert.equal(queued, 1);

  const second = await runMelSelfAuditSupervisor({}, {
    bus,
    stateStore: store,
    maxLevel: 'DAILY',
    forceLevel: 'DAILY',
    now: Date.UTC(2026, 9, 2, 13, 0, 0),
    deps,
  });
  assert.equal(queued, 1);
  assert.equal(second.report.repair, null);
});


test('Council fallback never starts a correction or consumes its repair fingerprint', async () => {
  const store = new MemoryStateStore({
    schema: 'mel.self-audit-supervisor/v1',
    last_runs: { HEARTBEAT: 0, DAILY: 0, WEEKLY: Date.now(), MONTHLY: Date.now() },
    failure_streaks: { 'lora-heartbeat': 1 },
    repair_fingerprints: [],
    last_report: null,
    updated_at: 0,
  });
  const bus = fakeBus();
  const originalExecute = bus.execute;
  bus.execute = (id, input) => id === 'model.council'
    ? Promise.resolve({
        status: 'DEGRADED_SINGLE_MODEL',
        critiques: [{ identity: 'workers-ai::single', provenance: { provider: 'workers-ai', model: 'single' },
          cost: { allowed: true, policy: 'MEL_ZERO_EURO_V1' } }],
        independent_response_count: 1, unique_model_count: 1,
        synthesis: { status: 'COMPLETE', text: 'Not independent.' },
      })
    : originalExecute(id, input);
  let queued = 0;
  const result = await runMelSelfAuditSupervisor({}, {
    bus,
    stateStore: store,
    forceLevel: 'DAILY',
    maxLevel: 'DAILY',
    deps: baseDeps({
      getAutonomyControl: async () => ({ max_autonomy: true, paused: false }),
      runLoraTrainingHeartbeat: async () => ({ ok: false, status: 'HEARTBEAT_ERROR' }),
      enqueueDevelopment: async () => { queued += 1; return { job_id: 'should-not-be-created' }; },
    }),
  });
  assert.equal(result.report.council.ok, false);
  assert.equal(result.report.council.reason, 'MEL_COUNCIL_02_STATUS_NOT_COMPLETE');
  assert.equal(result.report.repair.queued, false);
  assert.equal(result.report.repair.reason, 'COUNCIL_INDEPENDENCE_NOT_PROVEN');
  assert.equal(queued, 0);
  assert.deepEqual(store.state.repair_fingerprints, []);
});

test('a release pause skips Council correction and permits a later retry', async () => {
  const store = new MemoryStateStore({
    schema: 'mel.self-audit-supervisor/v1',
    last_runs: { HEARTBEAT: 0, DAILY: 0, WEEKLY: Date.now(), MONTHLY: Date.now() },
    failure_streaks: { 'lora-heartbeat': 1 },
    repair_fingerprints: [],
    last_report: null,
    updated_at: 0,
  });
  let paused = true;
  let queued = 0;
  const deps = baseDeps({
    getAutonomyControl: async () => ({ max_autonomy: true, paused }),
    runLoraTrainingHeartbeat: async () => ({ ok: false, status: 'HEARTBEAT_ERROR' }),
    enqueueDevelopment: async () => { queued += 1; return { job_id: 'repair-after-pause', status: 'WAITING_TEACHER' }; },
  });
  const first = await runMelSelfAuditSupervisor({}, {
    bus: fakeBus(), stateStore: store, forceLevel: 'DAILY', maxLevel: 'DAILY', deps,
  });
  assert.equal(first.report.council, null);
  assert.equal(first.report.repair.reason, 'AUTONOMY_PAUSED');
  assert.equal(queued, 0);
  assert.deepEqual(store.state.repair_fingerprints, []);

  paused = false;
  const second = await runMelSelfAuditSupervisor({}, {
    bus: fakeBus(), stateStore: store, forceLevel: 'DAILY', maxLevel: 'DAILY', deps,
  });
  assert.equal(second.report.repair.queued, true);
  assert.equal(queued, 1);
  assert.equal(store.state.repair_fingerprints.length, 1);
});

test('a previous runtime stress failure keeps the supervisor degraded until disproven', async () => {
  const store = new MemoryStateStore();
  const result = await runMelSelfAuditSupervisor({}, {
    bus: fakeBus(),
    stateStore: store,
    maxLevel: 'HEARTBEAT',
    forceLevel: 'HEARTBEAT',
    now: Date.UTC(2026, 9, 8, 12, 0, 0),
    deps: baseDeps({
      readLatestStress: async () => ({
        job_id:'cap-stress-broken',
        completed_at:Date.UTC(2026, 9, 8, 11, 0, 0),
        report:{
          capabilities:[{
            id:'broken.cap',
            truth_status:'EXISTANT_MAIS_ECHEC_RUNTIME',
            risk:'LOW',
            tested_now:true,
            execution:{ok:false,code:'BROKEN_RUNTIME',duration_ms:11},
          }],
        },
      }),
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'SELF_AUDIT_DEGRADED');
  assert.equal(result.report.previous_stress.failure_count, 1);
  assert.ok(result.report.unresolved_failure_count >= 1);
});

test('monthly survival audit sets an offline companion proof aside without calling it passed', async () => {
  const store = new MemoryStateStore();
  const result = await runMelSelfAuditSupervisor({}, {
    bus: fakeBus(),
    stateStore: store,
    maxLevel: 'MONTHLY',
    forceLevel: 'MONTHLY',
    now: Date.UTC(2026, 9, 8, 12, 0, 0),
    deps: baseDeps({
      runCompanionSourceControlPrevalidationRuntime: async () => ({ ok:true, skipped:true, reason:'COMPANION_OFFLINE' }),
      runCompanionInfrastructurePrevalidationRuntime: async () => ({ ok:true, skipped:true, reason:'COMPANION_OFFLINE' }),
    }),
  });
  for (const name of ['source-control-alternative-drill', 'infrastructure-alternative-drill']) {
    const task = result.report.tasks[name];
    assert.equal(task.ok, true);
    assert.equal(task.skipped, true);
    assert.equal(task.status, 'COMPANION_PROOF_SET_ASIDE');
    assert.equal(task.proof, 'SET_ASIDE');
    assert.equal(task.passed, false);
    assert.equal(task.required, false);
  }
  const failed = Object.entries(result.report.tasks).filter(([, row]) => row.ok !== true).map(([name]) => name);
  assert.equal(failed.includes('source-control-alternative-drill'), false);
  assert.equal(failed.includes('infrastructure-alternative-drill'), false);
  assert.equal(result.report.policy.companion_required, false);
  assert.equal(result.report.policy.companion_role, 'bonus');
  assert.equal(result.report.policy.companion_proofs_while_absent, 'set_aside');
  assert.equal(result.report.policy.companion_tasks_when_online, 'active');
});

test('monthly drill creates verified backup without destructive restore policy', async () => {
  const store = new MemoryStateStore();
  let backups = 0;
  const result = await runMelSelfAuditSupervisor({}, {
    bus: fakeBus(),
    stateStore: store,
    maxLevel: 'MONTHLY',
    forceLevel: 'MONTHLY',
    now: Date.UTC(2026, 9, 1, 12, 0, 0),
    deps: baseDeps({
      runScheduledSystemBackup: async options => {
        backups += 1;
        assert.equal(options.force, true);
        assert.equal(options.compactPostPersistVerify, true);
        return { ok: true, status: 'CREATED_VERIFIED', id: 'system-monthly' };
      },
    }),
  });
  assert.equal(backups, 1);
  assert.equal(result.report.policy.monthly_non_destructive_survival_drill, true);
  assert.equal(result.report.policy.destructive_production_restore, false);
  const recovery = result.report.tasks['monthly-isolated-recovery-drill'];
  assert.equal(recovery.ok, true);
  assert.equal(recovery.status, 'RECOVERY_DRILL_PASSED');
  assert.ok(result.report.capability_health.total > 0);
});

test('Worker scheduler routes 02:43 daily cron to the self-audit supervisor and keeps hourly heartbeat', () => {
  const source = fs.readFileSync('src/index.js', 'utf8');
  const wrangler = fs.readFileSync('wrangler.jsonc', 'utf8');
  assert.match(wrangler, /"43 2 \* \* \*"/);
  assert.match(source, /dailySelfAuditCron = cron === '43 2 \* \* \*'/);
  assert.match(source, /runSelfAudit\('MONTHLY'\)/);
  assert.match(source, /runSelfAudit\('HEARTBEAT'\)/);
  assert.match(source, /runLoraTrainingHeartbeat/);
});

test('the monthly audit force-reactivates ShardVault and repairs its shards', async () => {
  const fs = await import('node:fs/promises');
  const source = await fs.readFile(new URL('../../src/diagnostics/self-audit-supervisor.js', import.meta.url), 'utf8');
  const monthly = source.slice(source.indexOf("if (due.includes('MONTHLY')) {"));
  assert.match(monthly.slice(0, 900), /monthly-shardvault-reactivation[\s\S]*runShardVaultCycle\)\(env, \{ force: true \}\)/);
  const index = await fs.readFile(new URL('../../src/index.js', import.meta.url), 'utf8');
  assert.match(index, /new Date\(\)\.getUTCDay\(\) === 1 \? runModelTournament\(env\)/);
});

test('weekly MEL-AUDIT-02 actually persists its findings through the supervisor', async () => {
  const { sqliteD1 } = await import('../helpers/sqlite-d1.mjs');
  const db = sqliteD1();
  try {
    const now = Date.UTC(2026, 9, 24, 12, 0, 0);
    const store = new MemoryStateStore();
    const jobs = [
      { id: 'delivered', updated_at: now - 1000, status: 'COMPLETED', requested_by: 'mel-autonomy', optional_context: { roadmap_id: 'MEL-AUDIT-01' } },
      ...Array.from({ length: 4 }, (_, index) => ({ id: 'retry-' + index, updated_at: now - 1000, status: 'FAILED',
        requested_by: 'mel-autonomy', optional_context: { roadmap_id: 'MEL-RETRY' } })),
    ];
    const result = await runMelSelfAuditSupervisor({ DB: db }, {
      bus: fakeBus(), stateStore: store, maxLevel: 'WEEKLY', forceLevel: 'WEEKLY', now,
      repairEnabled: false,
      deps: baseDeps({
        queueErrorRepairs: async () => ({ ok: true, queued: 0 }),
        listDevJobs: async () => jobs,
        probeCodeModels: async () => [],
        readCapabilityUsageEvidence: async () => ({}),
      }),
    });
    assert.equal(result.report.tasks['development-audit'].status, 'DEVELOPMENT_AUDIT_FAILED');
    const saved = await db.prepare('SELECT report_json FROM mel_development_audit_reports').all();
    assert.equal(saved.results.length, 1);
    const weekly = JSON.parse(saved.results[0].report_json);
    assert.equal(weekly.summary.completed, 1);
    assert.equal(weekly.summary.failed, 4);
    const findings = await db.prepare('SELECT code,detail FROM mel_development_audit_findings').all();
    assert.equal(findings.results.filter(row => row.code === 'MISSION_LOOP').length, 1);
    assert.equal((await db.prepare('SELECT COUNT(*) AS c FROM dev_jobs').first().catch(() => ({ c: 0 }))).c, 0);
  } finally { db.close(); }
});

test('audit rows with equal timestamps conservatively retain failure evidence in either order', () => {
  const success = { timestamp: 3000, details_json: JSON.stringify({ capability: 'alpha', status: 'SUCCEEDED', duration_ms: 10 }) };
  const failure = { timestamp: 3000, details_json: JSON.stringify({ capability: 'alpha', status: 'FAILED', duration_ms: 12, error_code: 'TIMEOUT' }) };
  for (const rows of [[success, failure], [failure, success]]) {
    const row = capabilityUsageEvidenceFromAuditRows(rows).alpha;
    assert.equal(row.last_execution_status, 'FAILED');
    assert.equal(row.last_execution_error, 'TIMEOUT');
    assert.equal(row.last_execution_duration_ms, 12);
    assert.equal(row.last_execution_success_at, 3000);
    assert.equal(row.last_execution_failure_at, 3000);
  }
});

test('supervisor preserves newer execution evidence across partial audit windows and recovery', () => {
  const caps = [{ id: 'alpha', health: 'HEALTHY' }];
  const previous = { alpha: {
    last_execution_at: 3000, last_execution_status: 'FAILED',
    last_execution_duration_ms: 12, last_execution_error: 'TIMEOUT',
    last_execution_success_at: 1000, last_execution_failure_at: 3000,
  } };
  const old = { alpha: {
    last_execution_at: 2000, last_execution_status: 'SUCCEEDED',
    last_execution_duration_ms: 10, last_execution_success_at: 2000,
  } };
  const first = buildCapabilityHealthLedger(previous, caps, null, { usageEvidence: old }).alpha;
  assert.equal(first.last_execution_at, 3000);
  assert.equal(first.last_execution_status, 'FAILED');
  assert.equal(first.last_execution_error, 'TIMEOUT');
  assert.equal(first.last_execution_duration_ms, 12);
  assert.equal(first.last_execution_success_at, 2000);
  assert.equal(first.last_execution_failure_at, 3000);
  const tie = buildCapabilityHealthLedger({ alpha: first }, caps, null, { usageEvidence: {
    alpha: { last_execution_at: 3000, last_execution_status: 'SUCCEEDED', last_execution_success_at: 3000 },
  } }).alpha;
  assert.equal(tie.last_execution_status, 'FAILED');
  assert.equal(tie.last_execution_error, 'TIMEOUT');
  const recovered = buildCapabilityHealthLedger({ alpha: tie }, caps, null, { usageEvidence: {
    alpha: { last_execution_at: 4000, last_execution_status: 'SUCCEEDED', last_execution_success_at: 4000, last_execution_duration_ms: 8 },
  } }).alpha;
  assert.equal(recovered.last_execution_status, 'SUCCEEDED');
  assert.equal(recovered.last_execution_error, null);
  assert.equal(recovered.last_execution_failure_at, 3000);
  assert.equal(recovered.last_execution_success_at, 4000);
  const missing = buildCapabilityHealthLedger({ alpha: recovered }, caps, null).alpha;
  assert.equal(missing.last_execution_at, 4000);
  assert.equal(missing.last_execution_failure_at, 3000);
});

test('durable self-audit lease prevents overlapping cron/manual audits without blocking MAX', async () => {
  const { sqliteD1 } = await import('../helpers/sqlite-d1.mjs');
  const { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease, SELF_AUDIT_RUNTIME_LEASE_KEY } =
    await import('../../src/evolution/autonomy-runtime-lease.js');
  const db = sqliteD1();
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS dev_bridge_state (bridge_id TEXT PRIMARY KEY, last_seen INTEGER, status TEXT, metadata_json TEXT)').run();
    const audit = { db, owner: 'held-audit', leaseKey: SELF_AUDIT_RUNTIME_LEASE_KEY };
    assert.equal((await tryAcquireAutonomyRuntimeLease(audit)).acquired, true);
    assert.equal((await tryAcquireAutonomyRuntimeLease({ db, owner: 'max' })).acquired, true);
    const blocked = await runMelSelfAuditSupervisor({ DB: db }, {
      bus: { list() { throw Error('overlapping audit must not start'); }, execute() {} },
    });
    assert.equal(blocked.status, 'SELF_AUDIT_LEASE_BUSY');
    assert.equal(await releaseAutonomyRuntimeLease(audit), true);
    assert.equal(await releaseAutonomyRuntimeLease({ db, owner: 'max' }), true);
  } finally { db.close(); }
});

test('stale self-audit owner cannot overwrite the durable state after takeover', async () => {
  const { sqliteD1 } = await import('../helpers/sqlite-d1.mjs');
  const { tryAcquireAutonomyRuntimeLease, SELF_AUDIT_RUNTIME_LEASE_KEY } =
    await import('../../src/evolution/autonomy-runtime-lease.js');
  const db = sqliteD1();
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS dev_bridge_state (bridge_id TEXT PRIMARY KEY, last_seen INTEGER, status TEXT, metadata_json TEXT)').run();
    const store = new D1SelfAuditStateStore(db);
    const args = { db, leaseKey: SELF_AUDIT_RUNTIME_LEASE_KEY };
    assert.equal((await tryAcquireAutonomyRuntimeLease({ ...args, owner: 'expired', now: 1 })).acquired, true);
    assert.equal((await tryAcquireAutonomyRuntimeLease({ ...args, owner: 'current' })).acquired, true);
    await store.save({ last_report: { proof: 'current' } }, { leaseOwner: 'current' });
    await assert.rejects(store.save({ last_report: { proof: 'stale' } }, { leaseOwner: 'expired' }), /SELF_AUDIT_LEASE_LOST/);
    assert.equal((await store.load()).last_report.proof, 'current');
  } finally { db.close(); }
});

test('owner STOP during Council blocks repair admission and retains the retry fingerprint', async () => {
  const store = new MemoryStateStore({
    last_runs: {}, failure_streaks: { 'lora-heartbeat': 1 }, repair_fingerprints: [],
  });
  let paused = false, queued = 0;
  const bus = fakeBus();
  const execute = bus.execute;
  bus.execute = async (id, input) => {
    const result = await execute(id, input);
    if (id === 'model.council') paused = true;
    return result;
  };
  const result = await runMelSelfAuditSupervisor({}, {
    bus, stateStore: store, forceLevel: 'DAILY', maxLevel: 'DAILY',
    deps: baseDeps({
      getAutonomyControl: async () => ({ max_autonomy: !paused, paused }),
      runLoraTrainingHeartbeat: async () => ({ ok: false, status: 'HEARTBEAT_ERROR' }),
      enqueueDevelopment: async () => { queued++; return { job_id: 'forbidden' }; },
    }),
  });
  assert.equal(result.report.council.ok, true);
  assert.equal(result.report.repair.reason, 'AUTONOMY_PAUSED');
  assert.equal(queued, 0);
  assert.deepEqual(store.state.repair_fingerprints, []);
});

test('release smoke disables error-ledger admission even when MAX is active', async () => {
  const result = await runMelSelfAuditSupervisor({}, {
    bus: fakeBus(), stateStore: new MemoryStateStore(), forceLevel: 'HEARTBEAT',
    maxLevel: 'HEARTBEAT', repairEnabled: false,
    deps: baseDeps({
      getAutonomyControl: async () => ({ max_autonomy: true, paused: false }),
      queueErrorRepairs: async () => { throw Error('forbidden ledger admission'); },
    }),
  });
  assert.equal(result.report.tasks['error-ledger'].status, 'ERROR_REPAIRS_DISABLED');
  assert.equal(result.report.tasks['error-ledger'].skipped, true);
});

test('owner STOP during ledger scan defers repair admission', async () => {
  let paused = false, admissions = 0;
  const result = await runMelSelfAuditSupervisor({}, {
    bus: fakeBus(), stateStore: new MemoryStateStore(), forceLevel: 'HEARTBEAT',
    maxLevel: 'HEARTBEAT',
    deps: baseDeps({
      getAutonomyControl: async () => ({ max_autonomy: !paused, paused }),
      queueErrorRepairs: async (_db, { enqueue }) => {
        paused = true;
        assert.deepEqual(await enqueue({ goal: 'repair' }), { error: 'AUTONOMY_REPAIR_DEFERRED' });
        return { ok: true, status: 'ERROR_REPAIRS_QUEUED', queued: 0 };
      },
      enqueueDevelopment: async () => { admissions++; return { job_id: 'forbidden' }; },
    }),
  });
  assert.equal(admissions, 0);
  assert.equal(result.report.tasks['error-ledger'].ok, true);
});

test('maintenance started during health refresh prevents the next audit task and state commit', async () => {
  const { sqliteD1 } = await import('../helpers/sqlite-d1.mjs');
  const { MAINTENANCE_FENCE_ID } = await import('../../src/maintenance/maintenance-gate.js');
  const db = sqliteD1();
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS dev_bridge_state (bridge_id TEXT PRIMARY KEY, last_seen INTEGER, status TEXT, metadata_json TEXT)').run();
    const store = new D1SelfAuditStateStore(db);
    const bus = fakeBus({
      refreshHealthAll: async () => {
        await db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,'PAUSED','{}')").bind(MAINTENANCE_FENCE_ID, Date.now()).run();
        return [];
      },
    });
    const result = await runMelSelfAuditSupervisor({ DB: db }, {
      bus, stateStore: store, forceLevel: 'DAILY', maxLevel: 'DAILY',
      deps: baseDeps({ readCapabilityUsageEvidence: async () => ({}) }),
    });
    assert.equal(result.status, 'SELF_AUDIT_LEASE_LOST');
    assert.equal(bus.calls.length, 0);
    assert.equal((await store.load()).last_report, null);
  } finally { db.close(); }
});

test('scheduled audit resumes a persisted successful prevalidation after final save interruption', async () => {
  const store = new MemoryStateStore();
  const save = store.save.bind(store);
  let interrupted = true;
  store.save = async value => {
    if (interrupted && value.task_checkpoint === null) throw new Error('INTERRUPTED');
    return save(value);
  };
  let calls = 0;
  const options = {
    bus: fakeBus(), stateStore: store, maxLevel: 'DAILY',
    now: Date.UTC(2026, 9, 1, 12),
    deps: baseDeps({
      runConfiguredAiCandidateValidationRuntime: async () => {
        calls++;
        return { ok: true, status: 'AI_SOVEREIGNTY_NOOP', prevalidated: 1 };
      },
    }),
  };
  const env = { MEL_DEPLOYED_GIT_SHA: 'test-release' };
  await assert.rejects(runMelSelfAuditSupervisor(env, options), /INTERRUPTED/);
  assert.equal(calls, 1);
  assert.equal(store.state.last_runs.DAILY, 0);
  interrupted = false;
  const result = await runMelSelfAuditSupervisor(env, { ...options, now: options.now + 1000 });
  assert.equal(calls, 1);
  assert.equal(result.report.tasks['sovereignty-ai-prevalidation'].prevalidated, 1);
  assert.equal(store.state.task_checkpoint, null);
  await runMelSelfAuditSupervisor(env, { ...options, forceLevel: 'DAILY' });
  assert.equal(calls, 2);
});

test('hourly error repairs respect release smoke and the owner STOP before admission', async () => {
  for (const [repairEnabled, control, expected] of [
    [false, { max_autonomy: true, paused: false }, 'ERROR_REPAIRS_DISABLED'],
    [true, { max_autonomy: true, paused: true }, 'ERROR_REPAIRS_DEFERRED'],
    [true, { max_autonomy: false, paused: false }, 'ERROR_REPAIRS_DEFERRED'],
  ]) {
    let calls = 0;
    const result = await runMelSelfAuditSupervisor({}, {
      bus: fakeBus(), stateStore: new MemoryStateStore(), forceLevel: 'HEARTBEAT',
      maxLevel: 'HEARTBEAT', repairEnabled,
      deps: baseDeps({
        getAutonomyControl: async () => control,
        queueErrorRepairs: async () => { calls++; throw Error('unauthorized ledger admission'); },
      }),
    });
    assert.equal(result.report.tasks['error-ledger'].status, expected);
    assert.equal(result.report.tasks['error-ledger'].skipped, true);
    assert.equal(calls, 0);
  }
});

test('hourly error admission rechecks STOP after reading the ledger and allows later retry', async () => {
  const { sqliteD1 } = await import('../helpers/sqlite-d1.mjs');
  const { queueErrorRepairs, recordError } = await import('../../src/diagnostics/error-ledger.js');
  const db = sqliteD1();
  try {
    await recordError(db, { source: 'MAX', code: 'RETRY', now: 1000 });
    let paused = false, stopDuringLedger = true, admitted = 0;
    const store = new MemoryStateStore();
    const deps = baseDeps({
      getAutonomyControl: async () => ({ max_autonomy: !paused, paused }),
      readCapabilityUsageEvidence: async () => ({}),
      queueErrorRepairs: async (database, options) => queueErrorRepairs(database, {
        ...options,
        enqueue: async request => {
          if (stopDuringLedger) paused = true;
          return options.enqueue(request);
        },
      }),
      enqueueDevelopment: async () => { admitted++; return { job_id: 'repair' }; },
    });
    const options = { bus: fakeBus(), stateStore: store, forceLevel: 'HEARTBEAT', maxLevel: 'HEARTBEAT', deps };
    await runMelSelfAuditSupervisor({ DB: db }, options);
    assert.equal(admitted, 0);
    assert.equal((await db.prepare('SELECT status FROM mel_error_ledger').first()).status, 'OPEN');
    paused = false;
    stopDuringLedger = false;
    await runMelSelfAuditSupervisor({ DB: db }, options);
    assert.equal(admitted, 1);
    assert.equal((await db.prepare('SELECT status FROM mel_error_ledger').first()).status, 'QUEUED');
  } finally { db.close(); }
});

test('scheduled prevalidation survives interruption when weekly tier becomes due', async () => {
  const now = Date.UTC(2026, 9, 1, 12);
  const store = new MemoryStateStore();
  store.state.last_runs.WEEKLY = now - MEL_SELF_AUDIT_CADENCE_MS.WEEKLY + 500;
  store.state.last_runs.MONTHLY = now;
  const save = store.save.bind(store);
  let interrupted = true, calls = 0;
  store.save = async value => {
    if (interrupted && value.task_checkpoint === null) throw Error('INTERRUPTED');
    return save(value);
  };
  const env = { MEL_DEPLOYED_GIT_SHA: 'test-release' };
  const options = { bus: fakeBus(), stateStore: store, now, maxLevel: 'WEEKLY',
    deps: baseDeps({ runConfiguredAiCandidateValidationRuntime: async () => {
      calls++;
      return { ok: true, status: 'AI_SOVEREIGNTY_NOOP', prevalidated: 1 };
    } }) };
  await assert.rejects(runMelSelfAuditSupervisor(env, options), /INTERRUPTED/);
  assert.equal(calls, 1);
  interrupted = false;
  const result = await runMelSelfAuditSupervisor(env, { ...options, now: now + 1000 });
  assert.ok(result.report.levels.includes('WEEKLY'));
  assert.equal(calls, 1);
  assert.equal(result.report.tasks['sovereignty-ai-prevalidation'].prevalidated, 1);
  assert.equal(store.state.task_checkpoint, null);
});

test('monthly backup checkpoint survives a narrower daily pass and candidate limit change', async () => {
  const now = Date.UTC(2026, 9, 1, 12);
  const store = new MemoryStateStore();
  const save = store.save.bind(store);
  let interrupted = true, backups = 0, validations = 0;
  store.save = async value => {
    if (interrupted && value.task_checkpoint === null) throw Error('INTERRUPTED');
    return save(value);
  };
  const env = { MEL_DEPLOYED_GIT_SHA: 'test-release' };
  const options = { bus: fakeBus(), stateStore: store, now,
    deps: baseDeps({
      runConfiguredAiCandidateValidationRuntime: async () => {
        validations++;
        return { ok: true, status: 'AI_SOVEREIGNTY_NOOP' };
      },
      runScheduledSystemBackup: async () => {
        backups++;
        return { ok: true, status: 'CREATED_VERIFIED', id: 'backup-proof' };
      },
    }) };
  await assert.rejects(runMelSelfAuditSupervisor(env, options), /INTERRUPTED/);
  assert.equal(backups, 1);
  assert.equal(validations, 1);
  interrupted = false;
  await runMelSelfAuditSupervisor(env, { ...options, maxLevel: 'DAILY', candidateLimit: 2, now: now + 1000 });
  assert.equal(validations, 2);
  assert.equal(backups, 1);
  assert.ok(store.state.task_checkpoint.tasks['monthly-system-backup-drill']);
  const result = await runMelSelfAuditSupervisor(env, { ...options, candidateLimit: 2, now: now + 2000 });
  assert.equal(backups, 1);
  assert.equal(result.report.tasks['monthly-system-backup-drill'].job_id, 'backup-proof');
  assert.equal(store.state.task_checkpoint, null);
});

test('supervisor persists reconciliation diagnostics without turning missing repair evidence into another repair', async () => {
  const store = new MemoryStateStore();
  const result = await runMelSelfAuditSupervisor({}, {
    bus: fakeBus(), stateStore: store, forceLevel: 'HEARTBEAT', maxLevel: 'HEARTBEAT',
    deps: baseDeps({
      getAutonomyControl: async () => ({ max_autonomy: true, paused: false }),
      queueErrorRepairs: async () => ({
        ok: true, status: 'ERROR_REPAIRS_QUEUED', queued: 0,
        reconciliation: { status: 'RECONCILIATION_REQUIRED', truncated: false,
          missing_jobs: [{ job_id: 'missing-repair', generation: 1, snapshot_present: true }] },
      }),
      enqueueDevelopment: async () => { throw Error('unexpected duplicate repair'); },
    }),
  });
  assert.equal(result.report.tasks['error-ledger'].reconciliation.missing_jobs[0].job_id, 'missing-repair');
  assert.equal(store.state.last_report.tasks['error-ledger'].reconciliation.status, 'RECONCILIATION_REQUIRED');
  assert.equal(store.state.failure_streaks['error-ledger'], 0);
  assert.equal(result.report.repair, null);
});

test('outcome repair retains its job identity and cannot resolve on an incomplete audit', async () => {
  const store = new MemoryStateStore();
  const now = Date.UTC(2026, 9, 1, 12);
  let domainMode = 'finding';
  let job = {id:'repair-job',status:'CLAIMED'};
  const options = {
    bus: fakeBus(), stateStore: store, forceLevel: 'WEEKLY', maxLevel: 'WEEKLY',
    deps: baseDeps({
      getAutonomyControl: async () => ({ max_autonomy: true, paused: false }),
      queueErrorRepairs: async () => ({ ok: true, status: 'ERROR_REPAIRS_QUEUED' }),
      getDevJob: async () => job,
      listDevJobs: async () => [],
      probeCodeModels: async () => [],
      runD1Retention: async () => ({ ok: true }),
      runDomainAudit: async () => {
        if (domainMode === 'unavailable') throw Error('DOMAIN_DB_UNAVAILABLE');
        if (domainMode === 'partial') return { ok: false, status: 'DOMAIN_AUDIT_INCOMPLETE', findings: [], measurement_complete: false, unmeasured_sources: ['watch'] };
        const findings = domainMode === 'finding' ? [{ code: 'TEST_DOMAIN_FINDING', detail: 'test anomaly' }] : [];
        return { ok: !findings.length, status: findings.length ? 'DOMAIN_AUDIT_FAILED' : 'DOMAIN_AUDIT_OK', findings };
      },
    }),
  };
  const first = await runMelSelfAuditSupervisor({}, { ...options, now });
  assert.equal(first.report.repair.job_id, 'repair-job');
  assert.equal(store.state.outcome_repairs.TEST_DOMAIN_FINDING.job_id, 'repair-job');
  domainMode = 'unavailable';
  const second = await runMelSelfAuditSupervisor({}, { ...options, now: now + 1000 });
  assert.equal(store.state.outcome_repairs.TEST_DOMAIN_FINDING.job_id, 'repair-job');
  assert.ok(!second.report.outcome_loop.resolved.some(row => row.code === 'TEST_DOMAIN_FINDING'));
  domainMode = 'partial';
  const partial = await runMelSelfAuditSupervisor({}, { ...options, now: now + 1500 });
  assert.equal(store.state.outcome_repairs.TEST_DOMAIN_FINDING.job_id, 'repair-job');
  assert.equal(partial.report.tasks['domain-audit'].measurement_complete, false);
  assert.deepEqual(partial.report.tasks['domain-audit'].unmeasured_sources, ['watch']);
  domainMode = 'healthy';
  const stillActive = await runMelSelfAuditSupervisor({}, { ...options, now: now + 2000 });
  assert.ok(stillActive.report.outcome_loop.deferred.some(row=>row.code==='TEST_DOMAIN_FINDING'&&row.status==='CLAIMED'));
  assert.equal(store.state.outcome_repairs.TEST_DOMAIN_FINDING.job_id,'repair-job');
  job = {id:'repair-job',status:'COMPLETED',updated_at:now+3000};
  const samePass = await runMelSelfAuditSupervisor({}, { ...options, now: now + 3000 });
  assert.ok(samePass.report.outcome_loop.deferred.some(row=>row.code==='TEST_DOMAIN_FINDING'&&row.status==='REPAIR_POST_COMPLETION_MEASUREMENT_REQUIRED'));
  assert.equal(store.state.outcome_repairs.TEST_DOMAIN_FINDING.job_id,'repair-job');
  const third = await runMelSelfAuditSupervisor({}, { ...options, now: now + 4000 });
  assert.equal(store.state.outcome_repairs.TEST_DOMAIN_FINDING, undefined);
  assert.equal(third.report.outcome_loop.resolved.find(row => row.code === 'TEST_DOMAIN_FINDING').job_id, 'repair-job');
  assert.equal(third.report.outcome_loop.resolved.find(row => row.code === 'TEST_DOMAIN_FINDING').linked_job_status, 'COMPLETED');
});

test('expired outcome grace cannot re-admit an active or missing canonical repair', async () => {
  const store = new MemoryStateStore();
  const now = Date.UTC(2026, 9, 15, 12);
  store.state.outcome_repairs = {
    TEST_DOMAIN_FINDING: { repaired_at: now - 7 * 86400000, attempts: 1, job_id: 'original-job' },
  };
  let status = 'WAITING_DEPENDENCY', admissions = 0;
  const options = {
    bus: fakeBus(), stateStore: store, forceLevel: 'WEEKLY', maxLevel: 'WEEKLY',
    deps: baseDeps({
      getAutonomyControl: async () => ({ max_autonomy: true, paused: false }),
      queueErrorRepairs: async () => ({ ok: true, status: 'ERROR_REPAIRS_QUEUED' }),
      listDevJobs: async () => [],
      probeCodeModels: async () => [],
      runD1Retention: async () => ({ ok: true }),
      runDomainAudit: async () => ({ ok: false, status: 'DOMAIN_AUDIT_FAILED',
        findings: [{ code: 'TEST_DOMAIN_FINDING', detail: 'test anomaly' }] }),
      getDevJob: async id => {
        assert.equal(id, 'original-job');
        if (status === 'UNAVAILABLE') throw Error('DB_UNAVAILABLE');
        return status === 'MISSING' ? null : { id, status };
      },
      enqueueDevelopment: async ({ goal }) => {
        if (goal.includes('TEST_DOMAIN_FINDING')) {
          admissions++;
          return { job_id: 'replacement-job' };
        }
        // Unrelated daily checks can fail in this deliberately DB-free fixture.
        return { job_id: 'unrelated-repair' };
      },
    }),
  };
  for (const [index, pair] of [
    ['WAITING_DEPENDENCY', 'WAITING_DEPENDENCY'],
    ['MISSING', 'REPAIR_JOB_NOT_FOUND'],
    ['UNAVAILABLE', 'REPAIR_LOOKUP_UNAVAILABLE'],
  ].entries()) {
    status = pair[0];
    const result = await runMelSelfAuditSupervisor({}, { ...options, now: now + index * 1000 });
    assert.equal(result.report.outcome_loop.deferred[0].status, pair[1]);
    assert.deepEqual(result.report.outcome_loop.reopened, []);
    assert.equal(store.state.outcome_repairs.TEST_DOMAIN_FINDING.attempts, 1);
    assert.equal(admissions, 0);
  }
  status = 'FAILED';
  const result = await runMelSelfAuditSupervisor({}, { ...options, now: now + 4000 });
  assert.equal(result.report.outcome_loop.reopened[0].code, 'TEST_DOMAIN_FINDING');
  assert.equal(admissions, 1);
  assert.equal(store.state.outcome_repairs.TEST_DOMAIN_FINDING.job_id, 'replacement-job');
  assert.equal(store.state.outcome_repairs.TEST_DOMAIN_FINDING.attempts, 2);
});

test('busy or unreadable repair admission skips Council without consuming the repair fingerprint', async () => {
  const store = new MemoryStateStore({last_runs:{},failure_streaks:{'lora-heartbeat':1},repair_fingerprints:[]});
  const bus = fakeBus();
  let admission = {available:false,reason:'REPAIR_ADMISSION_BUSY'}, queued=0;
  const deps=baseDeps({
    getAutonomyControl:async()=>({max_autonomy:true,paused:false}),
    runLoraTrainingHeartbeat:async()=>({ok:false,status:'HEARTBEAT_ERROR'}),
    readRepairAdmission:async()=>admission,
    enqueueDevelopment:async()=>{queued++;return {job_id:'repair'};},
  });
  const options={bus,stateStore:store,forceLevel:'DAILY',maxLevel:'DAILY',deps};
  for (const reason of ['REPAIR_ADMISSION_BUSY','REPAIR_ADMISSION_UNAVAILABLE']) {
    admission={available:false,reason};
    const result=await runMelSelfAuditSupervisor({},options);
    assert.equal(result.report.council,null);
    assert.equal(result.report.repair.reason,reason);
    assert.equal(queued,0);
    assert.deepEqual(store.state.repair_fingerprints,[]);
  }
  assert.equal(bus.calls.filter(row=>row.id==='model.council').length,0);
  admission={available:true};
  const result=await runMelSelfAuditSupervisor({},options);
  assert.equal(result.report.repair.queued,true);
  assert.equal(queued,1);
  assert.equal(bus.calls.filter(row=>row.id==='model.council').length,1);
});

test('repair admission uses the canonical lane and checks passive duplicate objectives', async () => {
  const {sqliteD1}=await import('../helpers/sqlite-d1.mjs');
  const db=sqliteD1();
  try {
    assert.equal((await readSelfAuditRepairAdmission(db)).available,false);
    await db.prepare('CREATE TABLE dev_jobs(id TEXT PRIMARY KEY,created_at INTEGER,status TEXT,requested_by TEXT,optional_context TEXT,result_json TEXT,candidate_branch TEXT)').run();
    await db.prepare('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,metadata_json TEXT)').run();
    assert.deepEqual(await readSelfAuditRepairAdmission(db),{available:true});
    await db.prepare("INSERT INTO dev_jobs VALUES('other',1,'QUEUED','mel-autonomy',NULL,NULL,NULL)").run();
    assert.deepEqual(await readSelfAuditRepairAdmission(db),{available:true});
    await db.prepare("UPDATE dev_jobs SET status='WAITING_TEACHER'").run();
    assert.equal((await readSelfAuditRepairAdmission(db)).reason,'REPAIR_ADMISSION_BUSY');
    await db.prepare("UPDATE dev_jobs SET status='WAITING_DEPENDENCY',optional_context=?").bind(JSON.stringify({roadmap_id:'MEL-AUDIT-01'})).run();
    assert.equal((await readSelfAuditRepairAdmission(db)).reason,'REPAIR_ADMISSION_BUSY');
    await db.prepare("UPDATE dev_jobs SET status='COMPLETED'").run();
    await db.prepare("INSERT INTO dev_bridge_state VALUES('mel-autonomy-control',?)").bind(JSON.stringify({repair:{job_id:'other'}})).run();
    assert.equal((await readSelfAuditRepairAdmission(db)).reason,'REPAIR_ADMISSION_BUSY');
    await db.prepare("UPDATE dev_bridge_state SET metadata_json='{}'").run();
    assert.deepEqual(await readSelfAuditRepairAdmission(db),{available:true});
  } finally {db.close();}
});

test('unadmitted weekly finding survives an hourly pass and is admitted exactly once', async () => {
  const store=new MemoryStateStore();
  const now=Date.UTC(2026,9,15,12);
  let available=false, admissions=0, measured=0;
  const bus=fakeBus();
  const deps=baseDeps({
    getAutonomyControl:async()=>({max_autonomy:true,paused:false}),
    readRepairAdmission:async()=>available?{available:true}:{available:false,reason:'REPAIR_ADMISSION_BUSY'},
    queueErrorRepairs:async()=>({ok:true,status:'ERROR_REPAIRS_QUEUED'}),
    listDevJobs:async()=>[],probeCodeModels:async()=>[],runD1Retention:async()=>({ok:true}),
    runDomainAudit:async()=>{measured++;return {ok:false,status:'DOMAIN_AUDIT_FAILED',findings:[{code:'PENDING_TEST',detail:'pending anomaly'}]};},
    enqueueDevelopment:async({goal})=>{if(goal.includes('PENDING_TEST'))admissions++;return {job_id:'pending-repair'};},
  });
  const first=await runMelSelfAuditSupervisor({}, {bus,stateStore:store,forceLevel:'WEEKLY',maxLevel:'WEEKLY',now,deps});
  assert.equal(first.report.repair.reason,'REPAIR_ADMISSION_BUSY');
  assert.equal(store.state.pending_outcome_findings['domain-audit'].findings[0].code,'PENDING_TEST');
  available=true;
  const hourly={bus,stateStore:store,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',deps};
  const second=await runMelSelfAuditSupervisor({}, {...hourly,now:now+3600000});
  assert.equal(second.report.repair.queued,true);
  assert.equal(store.state.outcome_repairs.PENDING_TEST.job_id,'pending-repair');
  assert.equal(store.state.pending_outcome_findings['domain-audit'],undefined);
  await runMelSelfAuditSupervisor({}, {...hourly,now:now+7200000});
  assert.equal(admissions,1);
  assert.equal(measured,1);
});

test('expired or failed-refresh pending observation never admits a stale repair', async () => {
  const now=Date.UTC(2026,9,15,12);
  const store=new MemoryStateStore();
  store.state.pending_outcome_findings={'domain-audit':{observed_at:now-8*86400000,findings:[{code:'STALE_TEST',detail:'old anomaly'}],needs_refresh:false}};
  let admitted=0;
  const deps=baseDeps({
    getAutonomyControl:async()=>({max_autonomy:true,paused:false}),
    queueErrorRepairs:async()=>({ok:true,status:'ERROR_REPAIRS_QUEUED'}),
    enqueueDevelopment:async({goal})=>{if(goal.includes('STALE_TEST'))admitted++;return {job_id:'unrelated'};},
    listDevJobs:async()=>[],probeCodeModels:async()=>[],runD1Retention:async()=>({ok:true}),
    runDomainAudit:async()=>({ok:false,findings:[],measurement_complete:false}),
  });
  const options={bus:fakeBus(),stateStore:store,deps};
  await runMelSelfAuditSupervisor({}, {...options,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',now});
  assert.equal(store.state.pending_outcome_findings['domain-audit'].needs_refresh,true);
  store.state.pending_outcome_findings['domain-audit'].observed_at=now;
  store.state.pending_outcome_findings['domain-audit'].needs_refresh=false;
  await runMelSelfAuditSupervisor({}, {...options,forceLevel:'WEEKLY',maxLevel:'WEEKLY',now:now+1000});
  assert.equal(store.state.pending_outcome_findings['domain-audit'].needs_refresh,true);
  await runMelSelfAuditSupervisor({}, {...options,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',now:now+3600000});
  assert.equal(admitted,0);
  deps.runDomainAudit=async()=>({ok:true,findings:[],measurement_complete:true});
  await runMelSelfAuditSupervisor({}, {...options,forceLevel:'WEEKLY',maxLevel:'WEEKLY',now:now+7200000});
  assert.equal(store.state.pending_outcome_findings['domain-audit'],undefined);
});

test('partial refresh preserves omitted pending findings without making them actionable on heartbeat', async () => {
  const now=Date.UTC(2026,9,15,12);
  const store=new MemoryStateStore();
  store.state.pending_outcome_findings={'domain-audit':{
    observed_at:now-3600000,findings:[{code:'OLD_PENDING',detail:'old evidence'}],needs_refresh:false}};
  let available=false, goals=[];
  const deps=baseDeps({
    getAutonomyControl:async()=>({max_autonomy:true,paused:false}),
    readRepairAdmission:async()=>available?{available:true}:{available:false,reason:'REPAIR_ADMISSION_BUSY'},
    queueErrorRepairs:async()=>({ok:true,status:'ERROR_REPAIRS_QUEUED'}),
    listDevJobs:async()=>[],probeCodeModels:async()=>[],runD1Retention:async()=>({ok:true}),
    runDomainAudit:async()=>({ok:false,findings:[{code:'NEW_PENDING',detail:'new positive evidence'}],measurement_complete:false}),
    enqueueDevelopment:async({goal})=>{goals.push(goal);return {job_id:'repair'};},
  });
  const options={bus:fakeBus(),stateStore:store,deps};
  await runMelSelfAuditSupervisor({}, {...options,forceLevel:'WEEKLY',maxLevel:'WEEKLY',now});
  const retained=store.state.pending_outcome_findings['domain-audit'];
  assert.deepEqual(retained.findings.map(f=>f.code),['OLD_PENDING','NEW_PENDING']);
  assert.equal(retained.needs_refresh,true);
  assert.equal(retained.observed_at,now-3600000);
  available=true;
  await runMelSelfAuditSupervisor({}, {...options,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',now:now+3600000});
  assert.ok(goals.every(goal=>!goal.includes('OLD_PENDING')&&!goal.includes('NEW_PENDING')));
  deps.runDomainAudit=async()=>({ok:false,findings:[{code:'OLD_PENDING',detail:'confirmed'}],measurement_complete:true});
  await runMelSelfAuditSupervisor({}, {...options,forceLevel:'WEEKLY',maxLevel:'WEEKLY',now:now+7200000});
  assert.ok(goals.some(goal=>goal.includes('OLD_PENDING')));
  assert.ok(goals.every(goal=>!goal.includes('NEW_PENDING')));
  assert.equal(store.state.pending_outcome_findings['domain-audit'],undefined);
});

for (const verifiedFree of [false,true]) test('large outcome batches respect goal limits and retain unadmitted findings (verified free='+verifiedFree+')', async (t) => {
  // The standalone proof workflow and the full Node fixture suite intentionally
  // use different provider provenance. Exercise both, irrespective of runner.
  const key='MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS';
  const previous=process.env[key];
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  if(verifiedFree)process.env[key]='1';else delete process.env[key];
  const excluded=verifiedFree?0:1;
  const now=Date.UTC(2026,9,15,12);
  const store=new MemoryStateStore();
  const codes=Array.from({length:9},(_,i)=>'LONG_FINDING_'+String(i)+'_'+('a'.repeat(100)));
  const goals=[], keys=[];
  const deps=baseDeps({
    getAutonomyControl:async()=>({max_autonomy:true,paused:false}),
    queueErrorRepairs:async()=>({ok:true,status:'ERROR_REPAIRS_QUEUED'}),
    listDevJobs:async()=>[],probeCodeModels:async()=>[],runD1Retention:async()=>({ok:true}),
    runDomainAudit:async()=>({ok:false,findings:codes.map(code=>({code,detail:'x'.repeat(3000)})),measurement_complete:true}),
    enqueueDevelopment:async({goal,requestKey})=>{
      goals.push(goal);keys.push(requestKey);
      assert.ok(goal.length<=4000);
      return {job_id:'bounded-'+goals.length};
    },
  });
  const options={bus:fakeBus(),stateStore:store,deps};
  const first=await runMelSelfAuditSupervisor({}, {...options,forceLevel:'WEEKLY',maxLevel:'WEEKLY',now});
  assert.equal(first.report.outcome_loop.selected_findings,4);
  assert.equal(first.report.outcome_loop.remaining_eligible_findings,5+excluded);
  assert.equal(Object.keys(store.state.outcome_repairs).length,4);
  assert.equal(store.state.pending_outcome_findings['domain-audit'].findings.length,5+excluded);
  await runMelSelfAuditSupervisor({}, {...options,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',now:now+3600000});
  assert.equal(Object.keys(store.state.outcome_repairs).length,8);
  assert.equal(store.state.pending_outcome_findings['domain-audit'].findings.length,1+excluded);
  await runMelSelfAuditSupervisor({}, {...options,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',now:now+7200000});
  assert.equal(Object.keys(store.state.outcome_repairs).length,9+excluded);
  assert.equal(Object.hasOwn(store.state.outcome_repairs,'CODE_MODEL_EXCLUDED_BY_ZERO_COST_PROOF'),!verifiedFree);
  assert.equal(store.state.pending_outcome_findings['domain-audit'],undefined);
  assert.equal(new Set(keys).size,3);
  assert.ok(keys.every(key=>/^self-audit:outcome-v2:[a-f0-9]{64}$/.test(key)));
  for(const code of codes) assert.equal(goals.filter(goal=>goal.includes(code)).length,1);
});

test('third attempt cannot escalate before canonical termination and post-completion evidence', async () => {
  const now=Date.UTC(2026,9,15,12);
  const store=new MemoryStateStore();
  store.state.outcome_repairs={FINAL_REPAIR:{repaired_at:now-7*86400000,attempts:3,job_id:'final-job'}};
  let job={id:'final-job',status:'CLAIMED'}, reads=0, goals=[];
  const deps=baseDeps({
    getAutonomyControl:async()=>({max_autonomy:true,paused:false}),
    queueErrorRepairs:async()=>({ok:true,status:'ERROR_REPAIRS_QUEUED'}),
    listDevJobs:async()=>[],probeCodeModels:async()=>[],runD1Retention:async()=>({ok:true}),
    runDomainAudit:async()=>({ok:false,findings:[{code:'FINAL_REPAIR',detail:'still present'}],measurement_complete:true}),
    getDevJob:async id=>{assert.equal(id,'final-job');reads++;return job;},
    enqueueDevelopment:async({goal})=>{goals.push(goal);return {job_id:'unrelated-repair'};},
  });
  const options={bus:fakeBus(),stateStore:store,forceLevel:'WEEKLY',maxLevel:'WEEKLY',deps};
  for (const [index,value,reason] of [
    [0,{id:'final-job',status:'CLAIMED'},'CLAIMED'],
    [1,null,'REPAIR_JOB_NOT_FOUND'],
    [2,{id:'final-job',status:'COMPLETED'},'REPAIR_COMPLETION_TIME_UNAVAILABLE'],
    [3,{id:'final-job',status:'COMPLETED',updated_at:now+3000},'REPAIR_POST_COMPLETION_MEASUREMENT_REQUIRED'],
  ]) {
    job=value;
    const result=await runMelSelfAuditSupervisor({}, {...options,now:now+index*1000});
    assert.ok(result.report.outcome_loop.deferred.some(row=>row.code==='FINAL_REPAIR'&&row.status===reason));
    assert.ok(!result.report.outcome_loop.escalated.some(row=>row.code==='FINAL_REPAIR'));
    assert.equal(store.state.outcome_repairs.FINAL_REPAIR.attempts,3);
  }
  const result=await runMelSelfAuditSupervisor({}, {...options,now:now+4000});
  assert.ok(result.report.outcome_loop.escalated.some(row=>row.code==='FINAL_REPAIR'&&row.attempts===3));
  assert.ok(!result.report.outcome_loop.deferred.some(row=>row.code==='FINAL_REPAIR'));
  assert.ok(goals.every(goal=>!goal.includes('FINAL_REPAIR')));
  assert.equal(reads,5);
});

test('hourly supervision persists queue contention without invoking Council or admitting work', async () => {
  const now=Date.UTC(2026,9,15,12);
  const store=new MemoryStateStore();
  const bus=fakeBus();
  let row={observed:true,total:5,terminal:1,dependency:0,deferred:0,passive:2,lane_candidates:2};
  let admissions=0;
  const deps=baseDeps({
    getAutonomyControl:async()=>({max_autonomy:false,paused:true}),
    readMissionQueueHealth:async()=>row,
    enqueueDevelopment:async()=>{admissions++;return {job_id:'forbidden'};},
  });
  const options={bus,stateStore:store,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',deps};
  const first=await runMelSelfAuditSupervisor({}, {...options,now});
  assert.equal(first.report.queue_observation.status,'CONTENTION');
  assert.equal(store.state.queue_observation.contention_streak,1);
  assert.equal(store.state.queue_observation.concurrent_execution_verified,false);
  await runMelSelfAuditSupervisor({}, {...options,now:now+3600000});
  assert.equal(store.state.queue_observation.contention_streak,2);
  row={observed:false,private:'forbidden-data'};
  await runMelSelfAuditSupervisor({}, {...options,now:now+7200000});
  assert.equal(store.state.queue_observation.status,'UNMEASURED');
  assert.equal(store.state.queue_observation.lane_candidates,null);
  assert.equal(store.state.queue_observation.contention_streak,null);
  row={observed:true,total:5,terminal:1,dependency:0,deferred:1,passive:2,lane_candidates:1};
  await runMelSelfAuditSupervisor({}, {...options,now:now+10800000});
  assert.equal(store.state.queue_observation.status,'PROVIDER_DEFERRED');
  assert.equal(store.state.queue_observation.contention_streak,0);
  assert.equal(bus.calls.filter(x=>x.id==='model.council').length,0);
  assert.equal(admissions,0);
  assert.doesNotMatch(JSON.stringify(store.state.queue_observation),/forbidden-data/);
});

test('hourly coordination persists independent observations without authorizing or dispatching work', async () => {
  const now=Date.UTC(2026,9,15,12);
  const hour=3600000;
  const store=new MemoryStateStore();
  const bus=fakeBus();
  const work={observed:true,total:3,running:2,running_with_lease:1,running_without_lease:1,waiting:1,blocked:0,completed:0,unknown_status:0};
  const commands={observed:true,total:2,pending:1,running:1,succeeded:0,failed:0,unknown_status:0,active_without_device:0,active_on_halted_device:1};
  let coordination={work:{...work,private:'forbidden-work'},companion_commands:{...commands,private:'forbidden-command'},via:{observed:true}};
  let admissions=0;
  const deps=baseDeps({
    getAutonomyControl:async()=>({max_autonomy:false,paused:true}),
    readCoordinationHealth:async(_db,options)=>{assert.ok(Number.isSafeInteger(options.now));return coordination;},
    enqueueDevelopment:async()=>{admissions++;return {job_id:'forbidden'};},
  });
  const options={bus,stateStore:store,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',deps};
  const run=async at=>(await runMelSelfAuditSupervisor({}, {...options,now:at})).report.coordination_observation;
  const first=await run(now);
  assert.equal(first.work.attention_streak,1);
  assert.equal(first.companion_commands.attention_streak,1);
  assert.equal(first.via.observed,false);
  assert.equal((await run(now)).work.attention_streak,1);
  const next=await run(now+hour);
  assert.equal(next.work.attention_streak,2);
  assert.equal(next.companion_commands.attention_streak,2);
  coordination={work:{observed:false},companion_commands:commands};
  const partial=await run(now+2*hour);
  assert.equal(partial.work.status,'UNMEASURED');
  assert.equal(partial.work.running_without_lease,null);
  assert.equal(partial.work.attention_streak,null);
  assert.equal(partial.companion_commands.attention_streak,3);
  coordination={work:{...work,running_with_lease:2,running_without_lease:0},companion_commands:{...commands,active_on_halted_device:0}};
  const healthy=await run(now+3*hour);
  assert.equal(healthy.work.attention_streak,0);
  assert.equal(healthy.companion_commands.attention_streak,0);
  assert.equal(healthy.work.execution_authorized,false);
  coordination={work:{...work,running_with_lease:3},companion_commands:commands};
  const invalid=await run(now+4*hour);
  assert.equal(invalid.work.status,'UNMEASURED');
  assert.equal(invalid.companion_commands.attention_streak,1);
  const gap=await run(now+8*hour);
  assert.equal(gap.companion_commands.attention_streak,1);
  assert.deepEqual(store.state.coordination_observation,gap);
  assert.doesNotMatch(JSON.stringify(first),/forbidden-/);
  assert.equal(bus.calls.filter(x=>x.id==='model.council').length,0);
  assert.equal(admissions,0);
});

test('coordination counts distinct causes and does not inflate streaks on manual repeats', async()=>{
  const now=Date.UTC(2026,9,15,12), hour=3600000;
  const store=new MemoryStateStore(), bus=fakeBus();
  const work={observed:true,total:2,running:1,running_with_lease:0,running_without_lease:1,waiting:1,blocked:0,completed:0,unknown_status:0};
  const commands={observed:true,total:1,pending:1,running:0,succeeded:0,failed:0,unknown_status:0,active_without_device:0,active_on_halted_device:1};
  let coordination={work,companion_commands:commands};
  const queue={observed:true,total:2,terminal:0,dependency:0,deferred:0,passive:0,lane_candidates:2};
  let admitted=0;
  const deps=baseDeps({getAutonomyControl:async()=>({max_autonomy:false,paused:true}),
    readCoordinationHealth:async()=>coordination,readMissionQueueHealth:async()=>queue,
    enqueueDevelopment:async()=>{admitted++;return {job_id:'forbidden'};}});
  const options={bus,stateStore:store,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',deps};
  const run=async at=>(await runMelSelfAuditSupervisor({}, {...options,now:at})).report;
  const first=await run(now);
  assert.equal(first.coordination_observation.work.causes.running_without_lease.streak,1);
  assert.equal(first.queue_observation.contention_streak,1);
  const repeat=await run(now+1000);
  assert.equal(repeat.queue_observation.contention_streak,1);
  assert.equal(repeat.coordination_observation.work.causes.running_without_lease.streak,1);
  coordination={work:{...work,running:0,running_without_lease:0,blocked:1},companion_commands:commands};
  const changed=await run(now+hour);
  assert.equal(changed.queue_observation.contention_streak,2);
  assert.equal(changed.coordination_observation.work.causes.running_without_lease.streak,0);
  assert.equal(changed.coordination_observation.work.causes.blocked.streak,1);
  assert.equal(changed.coordination_observation.companion_commands.causes.active_on_halted_device.streak,2);
  const gap=await run(now+5*hour);
  assert.equal(gap.queue_observation.contention_streak,1);
  assert.equal(gap.coordination_observation.work.causes.blocked.streak,1);
  coordination={work:{observed:false},companion_commands:commands};
  const missing=await run(now+6*hour);
  assert.equal(missing.coordination_observation.work.causes.blocked.streak,null);
  assert.equal(missing.coordination_observation.work.causes.blocked.active,null);
  assert.equal(admitted,0);
});

test('overflow markers survive exhausted bounded pending evidence and clear only on complete refresh', async()=>{
  const now=Date.UTC(2026,9,15,12), hour=3600000;
  const store=new MemoryStateStore(), bus=fakeBus();
  const findings=Array.from({length:105},(_,i)=>({code:'OVERFLOW_'+i,detail:'test'}));
  let measurement={ok:false,findings:[...findings,...findings],measurement_complete:true};
  let admitted=0;
  const deps=baseDeps({getAutonomyControl:async()=>({max_autonomy:true,paused:false}),
    readRepairAdmission:async()=>({available:false,reason:'REPAIR_ADMISSION_BUSY'}),
    runDomainAudit:async()=>measurement,listDevJobs:async()=>[],probeCodeModels:async()=>[],
    runD1Retention:async()=>({ok:true}),
    queueErrorRepairs:async()=>({ok:true,status:'ERROR_REPAIRS_QUEUED'}),
    enqueueDevelopment:async()=>{admitted++;return {job_id:'forbidden'};}});
  const options={bus,stateStore:store,deps};
  const run=async(at,level)=>(await runMelSelfAuditSupervisor({}, {...options,now:at,forceLevel:level,maxLevel:level})).report;
  const first=await run(now,'WEEKLY');
  let pending=store.state.pending_outcome_findings['domain-audit'];
  assert.equal(pending.findings.length,100);
  assert.equal(pending.truncated,true);
  assert.equal(first.outcome_loop.pending_initial_findings.find(x=>x.source==='domain-audit').truncated,true);
  // Simulate the canonical register containing each of the retained codes.
  for(const finding of pending.findings) store.state.outcome_repairs[finding.code]={repaired_at:now,attempts:1,job_id:'known-job'};
  await run(now+hour,'HEARTBEAT');
  pending=store.state.pending_outcome_findings['domain-audit'];
  assert.deepEqual(pending.findings,[]);
  assert.equal(pending.truncated,true);
  assert.equal(pending.needs_refresh,true);
  measurement={ok:false,findings:[],measurement_complete:false};
  await run(now+2*hour,'WEEKLY');
  assert.equal(store.state.pending_outcome_findings['domain-audit'].truncated,true);
  measurement={ok:true,findings:[],measurement_complete:true};
  deps.getDevJob=async()=>({status:'COMPLETED',updated_at:now});
  await run(now+3*hour,'WEEKLY');
  assert.equal(store.state.pending_outcome_findings['domain-audit'],undefined);
  assert.equal(admitted,0);
});

test('persistent structural coordination defects enter the existing repair circuit, not owner stops or normal blocks', async()=>{
  const now=Date.UTC(2026,9,15,12), hour=3600000;
  const store=new MemoryStateStore(),bus=fakeBus();
  const work={observed:true,total:2,running:1,running_with_lease:0,running_without_lease:1,waiting:0,blocked:1,completed:0,unknown_status:0};
  const commands={observed:true,total:2,pending:2,running:0,succeeded:0,failed:0,unknown_status:0,active_without_device:1,active_on_halted_device:1};
  let coordination={work,companion_commands:commands},paused=false,busy=false;
  let job={status:'RUNNING'},goals=[],keys=[];
  const deps=baseDeps({getAutonomyControl:async()=>({max_autonomy:true,paused}),
    readCoordinationHealth:async()=>coordination,
    readRepairAdmission:async()=>busy?{available:false,reason:'REPAIR_ADMISSION_BUSY'}:{available:true},
    queueErrorRepairs:async()=>({ok:true,status:'ERROR_REPAIRS_QUEUED'}),
    getDevJob:async()=>job,
    enqueueDevelopment:async({goal,requestKey})=>{goals.push(goal);keys.push(requestKey);return {job_id:goals.length===1?'coordination-repair':'coordination-repair-2'};}});
  const options={bus,stateStore:store,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',deps};
  const run=async at=>(await runMelSelfAuditSupervisor({}, {...options,now:at})).report;
  const code='SUPERVISION_COORD_COMMAND_ORPHAN';
  const first=await run(now);
  assert.deepEqual(first.outcome_loop.coordination_qualified_findings,[]);
  assert.equal(goals.length,0);
  paused=true;
  const second=await run(now+hour);
  assert.deepEqual(second.outcome_loop.coordination_qualified_findings,[code]);
  assert.equal(second.repair.reason,'AUTONOMY_PAUSED');
  assert.equal(goals.length,0);
  paused=false;busy=true;
  const third=await run(now+2*hour);
  assert.equal(third.repair.reason,'REPAIR_ADMISSION_BUSY');
  assert.equal(goals.length,0);
  busy=false;
  await run(now+3*hour);
  assert.equal(goals.length,1);
  assert.ok(goals[0].includes(code));
  assert.ok(!goals[0].includes('active_on_halted_device')&&!goals[0].includes('running_without_lease'));
  assert.ok(goals[0].includes('aucune exécution sur les appareils'));
  assert.equal(store.state.outcome_repairs[code].job_id,'coordination-repair');
  await run(now+4*hour);
  assert.equal(goals.length,1);
  coordination={work,companion_commands:{observed:false}};
  await run(now+5*hour);
  assert.ok(store.state.outcome_repairs[code]);
  coordination={work,companion_commands:{...commands,active_without_device:0}};
  const stillActive=await run(now+6*hour);
  assert.ok(stillActive.outcome_loop.deferred.some(row=>row.code===code&&row.status==='RUNNING'));
  assert.ok(store.state.outcome_repairs[code]);
  job={status:'COMPLETED',updated_at:now+6*hour};
  const resolved=await run(now+7*hour);
  assert.ok(resolved.outcome_loop.resolved.some(row=>row.code===code&&row.linked_job_status==='COMPLETED'));
  assert.equal(store.state.outcome_repairs[code],undefined);
  assert.equal(goals.length,1);
  assert.equal(store.state.coordination_repair_episodes[code],now+7*hour);
  // Even after resolution history rotates away, a new episode gets a new
  // request key, while repeats during the same repair remain deduplicated.
  store.state.resolved_findings=[];
  coordination={work,companion_commands:commands};
  await run(now+8*hour);
  assert.equal(goals.length,1);
  busy=true;
  await run(now+9*hour);
  assert.equal(goals.length,1);
  busy=false;
  await run(now+10*hour);
  assert.equal(goals.length,2);
  assert.notEqual(keys[0],keys[1]);
  assert.equal(store.state.outcome_repairs[code].job_id,'coordination-repair-2');
  await run(now+11*hour);
  assert.equal(goals.length,2);
});

test('delegated work lease observations persist independently without reassigning expired work',async()=>{
  const now=Date.UTC(2026,9,15,12),hour=3600000;
  const store=new MemoryStateStore(),bus=fakeBus();
  const delegated={observed:true,total:4,terminal:1,other_status:0,unleased:1,invalid_lease:0,expired:1,leased:1};
  let coordination={work:{observed:false},companion_commands:{observed:false},delegated_work:{...delegated,private:'forbidden-lease'}};
  let admissions=0;
  const deps=baseDeps({getAutonomyControl:async()=>({max_autonomy:true,paused:false}),
    readCoordinationHealth:async()=>coordination,
    queueErrorRepairs:async()=>({ok:true,status:'ERROR_REPAIRS_QUEUED'}),
    enqueueDevelopment:async()=>{admissions++;return {job_id:'forbidden'};}});
  const options={bus,stateStore:store,forceLevel:'HEARTBEAT',maxLevel:'HEARTBEAT',deps};
  const run=async at=>(await runMelSelfAuditSupervisor({}, {...options,now:at})).report.coordination_observation;
  const first=await run(now);
  assert.equal(first.work.observed,false);
  assert.equal(first.delegated_work.causes.expired.streak,1);
  assert.equal(first.delegated_work.execution_authorized,false);
  assert.doesNotMatch(JSON.stringify(first),/forbidden-lease/);
  const second=await run(now+hour);
  assert.equal(second.delegated_work.causes.expired.streak,2);
  assert.equal(second.delegated_work.causes.invalid_lease.streak,0);
  assert.equal(admissions,0);
  assert.equal(bus.calls.filter(x=>x.id==='model.council').length,0);
  coordination={delegated_work:{...delegated,total:99}};
  const invalid=await run(now+2*hour);
  assert.equal(invalid.delegated_work.status,'UNMEASURED');
  assert.equal(invalid.delegated_work.expired,null);
  assert.equal(invalid.delegated_work.causes.expired.streak,null);
  coordination={delegated_work:{...delegated,expired:0,leased:2}};
  const clear=await run(now+3*hour);
  assert.equal(clear.delegated_work.status,'OBSERVED');
  assert.equal(clear.delegated_work.causes.expired.streak,0);
  assert.deepEqual(store.state.coordination_observation,clear);
  assert.equal(admissions,0);
});

function weeklyRepairFixture(t) {
  const key='MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS', previous=process.env[key];
  process.env[key]='1';
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  const now=Date.UTC(2026,9,15,12);
  const store=new MemoryStateStore();
  const keys=[];
  const anomaly={ok:false,findings:[{code:'CHAT_OFF_TOPIC_ANSWERS',detail:'domain anomaly'}],measurement_complete:true};
  const healthy={ok:true,findings:[],measurement_complete:true};
  const deps=baseDeps({
    getAutonomyControl:async()=>({max_autonomy:true,paused:false}),
    queueErrorRepairs:async()=>({ok:true,status:'ERROR_REPAIRS_QUEUED'}),
    listDevJobs:async()=>[],probeCodeModels:async()=>[],runD1Retention:async()=>({ok:true}),
    getDevJob:async id=>({id,status:'DONE_VERIFIED',updated_at:now+50}),
    enqueueDevelopment:async({requestKey})=>{keys.push(requestKey);return {job_id:'repair-'+keys.length};},
  });
  const run=async (offset,result)=>{
    deps.runDomainAudit=async()=>result;
    return (await runMelSelfAuditSupervisor({}, {bus:fakeBus(),stateStore:store,
      forceLevel:'WEEKLY',maxLevel:'WEEKLY',deps,now:now+offset})).report;
  };
  return {deps,keys,store,now,run,anomaly,healthy};
}

test('recurring weekly defect gets a new identity after resolution, even after history rotation and a restart', async t=>{
  const {keys,store,run,anomaly,healthy}=weeklyRepairFixture(t);
  await run(0,anomaly);
  assert.equal(keys.length,1);
  const resolved=await run(100,healthy);
  assert.equal(resolved.outcome_loop.resolved.find(r=>r.code==='CHAT_OFF_TOPIC_ANSWERS').job_id,'repair-1');
  store.state=JSON.parse(JSON.stringify({...store.state,resolved_findings:[]}));
  await run(200,anomaly);
  assert.equal(keys.length,2);
  assert.notEqual(keys[0],keys[1]);
  await run(300,anomaly);
  assert.equal(keys.length,2);
  assert.equal(store.state.outcome_repairs.CHAT_OFF_TOPIC_ANSWERS.job_id,'repair-2');
});

test('missing, malformed or contradictory measurements do not clear a weekly repair',async t=>{
  const {store,run,anomaly,healthy}=weeklyRepairFixture(t);
  await run(0,anomaly);
  for(const [index,result] of [
    {ok:false,findings:[]}, {...healthy,unmeasured_sources:['chat']}, {...healthy,findings:anomaly.findings},
    {...healthy,findings:[null]}, {...healthy,measurement_complete:'false'}, {findings:[]},
  ].entries()){
    const report=await run(200+index,result);
    assert.deepEqual(report.outcome_loop.resolved,[]);
    assert.equal(store.state.outcome_repairs.CHAT_OFF_TOPIC_ANSWERS.job_id,'repair-1');
  }
  const done=await run(300,healthy);
  assert.equal(done.outcome_loop.resolved[0].job_id,'repair-1');
});

test('a foreign or pre-admission receipt cannot complete a repair or consume a retry',async t=>{
  const {deps,keys,store,now,run,anomaly,healthy}=weeklyRepairFixture(t);
  await run(0,anomaly);
  deps.getDevJob=async()=>({id:'another-job',status:'DONE',updated_at:now+30});
  const foreign=await run(100,healthy);
  assert.deepEqual(foreign.outcome_loop.resolved,[]);
  assert.equal(foreign.outcome_loop.deferred[0].status,'REPAIR_JOB_ID_MISMATCH');
  deps.getDevJob=async id=>({id,status:'DONE',updated_at:now-1});
  const stale=await run(7*86400000,anomaly);
  assert.equal(stale.outcome_loop.deferred[0].status,'REPAIR_COMPLETION_BEFORE_ADMISSION');
  assert.equal(keys.length,1);
  deps.getDevJob=async id=>({id,status:'DONE',updated_at:now+50});
  deps.enqueueDevelopment=async()=>({created:false,job_id:'repair-1'});
  const replay=await run(8*86400000,anomaly);
  assert.equal(replay.repair.queued,false);
  assert.equal(store.state.outcome_repairs.CHAT_OFF_TOPIC_ANSWERS.attempts,1);
  assert.equal(store.state.repair_fingerprints.length,1);
  deps.enqueueDevelopment=async()=>({ok:false,job_id:'not-admitted'});
  assert.equal((await run(9*86400000,anomaly)).repair.queued,false);
  deps.enqueueDevelopment=async()=>({ok:true,job_id:'repair-2'});
  assert.equal((await run(10*86400000,anomaly)).repair.queued,true);
  assert.equal(store.state.outcome_repairs.CHAT_OFF_TOPIC_ANSWERS.attempts,2);
});

test('125 weekly recurrences survive two bounded histories, duplicate observations and serialized restarts',async t=>{
  const {keys,deps,store,now,run,anomaly,healthy}=weeklyRepairFixture(t);
  for (let i=0; i<125; i++) {
    const start=i*7*86400000;
    await run(start,anomaly);
    deps.getDevJob=async id=>({id,status:'DONE_VERIFIED',updated_at:now+start+1});
    await run(start+2,anomaly);
    assert.equal(keys.length,i+1);
    assert.equal(store.state.outcome_repairs.CHAT_OFF_TOPIC_ANSWERS.attempts,1);
    assert.equal((await run(start+3,healthy)).outcome_loop.resolved.length,1);
    store.state=JSON.parse(JSON.stringify(store.state));
  }
  assert.equal(new Set(keys).size,125);
  assert.equal(store.state.repair_fingerprints.length,100);
  assert.equal(store.state.resolved_findings.length,50);
  assert.deepEqual(Object.keys(store.state.weekly_repair_episodes),['CHAT_OFF_TOPIC_ANSWERS']);
  assert.deepEqual(store.state.outcome_repairs,{});
});
