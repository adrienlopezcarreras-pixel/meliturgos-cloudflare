import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import {
  readPersistentCapabilityStress,
  startPersistentCapabilityStress,
  resumeActivePersistentCapabilityStress,
  D1CapabilityStressStore,
} from '../../src/diagnostics/persistent-capability-stress.js';
import { validateStart, validateTerminal, validateProgressTransition, summarizeStressCoverage } from '../../scripts/persistent-capability-stress-live-proof.mjs';

function echoRecord() {
  return {
    id: 'echo',
    name: 'Diagnostic echo',
    category: 'diagnostic',
    provider: 'core',
    risk: 'LOW',
    enabled: true,
    health: 'HEALTHY',
  };
}

test('simultaneous owner/cron requests create one durable stress job, not two', async () => {
  const db = sqliteD1();
  try {
    const a = new D1CapabilityStressStore(db);
    const b = new D1CapabilityStressStore(db);
    const creations = await Promise.all([
      a.createIfNoActive({ total: 168 }),
      b.createIfNoActive({ total: 168 }),
    ]);
    assert.equal(creations.filter(x => x.created).length, 1);
    assert.equal(creations[0].job.job_id, creations[1].job.job_id);
    assert.equal(creations[0].job.progress.total, 168);
    const row = await db.prepare('SELECT COUNT(*) AS count FROM capability_stress_runs').first();
    assert.equal(Number(row.count), 1);
  } finally { db.close(); }
});

test('concurrent explicit launchers reuse a running stress and never duplicate it', async () => {
  const db = sqliteD1();
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const backgrounds = [];
  try {
    const bus = {
      list: () => [echoRecord()],
      contract: () => ({ valid: true }),
      execute: async () => { await gate; return { ok: true }; },
    };
    const context = { owner:'test', waitUntil(promise) { backgrounds.push(promise); } };
    const [first, second] = await Promise.all([
      startPersistentCapabilityStress({ bus, db, context }),
      startPersistentCapabilityStress({ bus, db, context }),
    ]);
    assert.equal(first.job_id, second.job_id);
    assert.equal([first, second].filter(x => x.reused === false).length, 1);
    const row = await db.prepare('SELECT COUNT(*) AS count FROM capability_stress_runs').first();
    assert.equal(Number(row.count), 1);
  } finally {
    finish();
    await Promise.allSettled(backgrounds);
    db.close();
  }
});

test('persistent capability stress stores one job and retries a safe runtime failure once', async () => {
  const db = sqliteD1();
  try {
    let executions = 0;
    const bus = {
      list: () => [echoRecord()],
      contract: () => ({ valid: true }),
      execute: async () => {
        executions += 1;
        if (executions === 1) throw Object.assign(new Error('TRANSIENT_ECHO_FAILURE'), { code: 'TRANSIENT_ECHO_FAILURE' });
        return { value: 'ok' };
      },
    };

    const queued = await startPersistentCapabilityStress({
      bus,
      db,
      context: { owner: 'test', permissions: [] },
    });

    assert.equal(queued.status, 'QUEUED');
    assert.match(queued.job_id, /^cap-stress-/);
    assert.equal(queued.progress.pass, 2);
    assert.equal(queued.progress.done, 0);
    assert.equal(executions, 1, 'first invocation performs only the first pass');

    const completed = await startPersistentCapabilityStress({
      bus,
      db,
      context: { owner: 'test', permissions: [] },
    });

    assert.equal(completed.status, 'COMPLETE');
    assert.equal(completed.job_id, queued.job_id);
    assert.equal(completed.progress.pass, 2);
    assert.equal(completed.progress.done, 1);
    assert.equal(executions, 2, 'second invocation performs the bounded retry');

    const persisted = await readPersistentCapabilityStress({ db, jobId: completed.job_id });
    assert.equal(persisted.status, 'COMPLETE');
    assert.equal(persisted.report.job_id, completed.job_id);
    assert.equal(persisted.report.capabilities[0].id, 'echo');
    assert.equal(persisted.report.capabilities[0].truth_status, 'EXISTANT_ET_TESTE');
    assert.equal(persisted.report.capabilities[0].retry_attempted, true);
  } finally {
    db.close();
  }
});

test('persistent capability stress can continue through waitUntil and expose live progress by job_id', async () => {
  const db = sqliteD1();
  try {
    let background = null;
    let executions = 0;
    const bus = {
      list: () => [echoRecord()],
      contract: () => ({ valid: true }),
      execute: async () => {
        executions += 1;
        return { value: 'ok' };
      },
    };

    const launched = await startPersistentCapabilityStress({
      bus,
      db,
      context: {
        owner: 'test',
        permissions: [],
        waitUntil(promise) { background = promise; },
      },
    });

    assert.equal(launched.status, 'RUNNING');
    assert.match(launched.job_id, /^cap-stress-/);
    assert.ok(background instanceof Promise);

    await background;
    const completed = await readPersistentCapabilityStress({ db, jobId: launched.job_id });
    assert.equal(completed.status, 'COMPLETE');
    assert.equal(completed.progress.done, 1);
    assert.equal(completed.progress.total, 1);
    assert.equal(executions, 1);
  } finally {
    db.close();
  }
});


test('generic capability route forwards Worker waitUntil and release smoke exposes only stress start/status', async () => {
  const router = await readFile(new URL('../../src/router.js', import.meta.url), 'utf8');
  assert.match(router, /"capability\.audit"/);
  assert.match(router, /"capability\.audit\.status"/);
  assert.match(router, /waitUntil:\s*typeof ctx\?\.waitUntil === "function"/);
  assert.match(router, /handleConversationApi\(request, env, url, ctx\)/);
  assert.match(router, /capabilityContext\(env, request, ctx\)/);
});


test('persistent stress live-proof validators accept a durable terminal report and reject mismatched jobs', () => {
  const started = validateStart({
    ok: true,
    capability: 'capability.audit',
    result: { persistent: true, job_id: 'cap-stress-proof', status: 'RUNNING' },
  });
  assert.equal(started.job_id, 'cap-stress-proof');

  const completed = {
    ok: true,
    capability: 'capability.audit.status',
    result: {
      persistent: true,
      job_id: 'cap-stress-proof',
      status: 'COMPLETE',
      progress: { done: 3, total: 3 },
      report: { persistent: true, job_id: 'cap-stress-proof' },
      summary: { remaining_runtime_failures: [] },
    },
  };
  const terminal = validateTerminal(completed, 'cap-stress-proof');
  assert.equal(terminal.status, 'COMPLETE');
  assert.throws(
    () => validateTerminal({ ...completed, result: {
      ...completed.result, status: 'COMPLETE_WITH_FAILURES',
      summary: { remaining_runtime_failures: ['system.integrity'] },
    } }, 'cap-stress-proof'),
    /CAPABILITY_STRESS_RUNTIME_FAILURES:system.integrity/,
    'a complete but failed audit must fail its GitHub production proof',
  );

  assert.throws(() => validateTerminal({
    ok: true,
    capability: 'capability.audit.status',
    result: {
      persistent: true,
      job_id: 'cap-stress-other',
      status: 'COMPLETE',
      progress: { done: 1, total: 1 },
      report: { persistent: true, job_id: 'cap-stress-other' },
    },
  }, 'cap-stress-proof'), /CAPABILITY_STRESS_JOB_MISMATCH/);
});


test('persistent capability stress excludes capability.audit only from its own recursive execution set', async () => {
  const source = await readFile(new URL('../../src/diagnostics/persistent-capability-stress.js', import.meta.url), 'utf8');
  assert.match(source, /delete persistentStressSamples\['capability\.audit'\]/);
  const { SAFE_SAMPLES } = await import('../../src/diagnostics/capability-truth-audit.js');
  assert.equal(Object.hasOwn(SAFE_SAMPLES, 'capability.audit'), true);
});


test('persistent stress advances in durable chunks instead of restarting from zero', async () => {
  const db = sqliteD1();
  try {
    const records = Array.from({ length: 25 }, (_, index) => ({
      id: 'chunk-' + index,
      name: 'Chunk ' + index,
      category: 'test',
      provider: 'core',
      risk: 'LOW',
      enabled: true,
      health: 'HEALTHY',
    }));
    const bus = {
      list: () => records,
      contract: () => ({ valid: true }),
      execute: async () => ({ ok: true }),
    };

    let background = null;
    const context = {
      owner: 'test',
      permissions: [],
      waitUntil(promise) { background = promise; },
    };

    const first = await startPersistentCapabilityStress({ bus, db, context });
    assert.equal(first.status, 'RUNNING');
    await background;

    let persisted = await readPersistentCapabilityStress({ db, jobId: first.job_id });
    assert.equal(persisted.status, 'QUEUED');
    assert.equal(persisted.progress.done, 6);
    assert.equal(persisted.progress.total, 25);
    assert.equal(persisted.report.capabilities.length, 6);

    for (const expectedDone of [12, 18, 24]) {
      const resumed = await startPersistentCapabilityStress({ bus, db, context });
      assert.equal(resumed.resumed, true);
      await background;
      persisted = await readPersistentCapabilityStress({ db, jobId: first.job_id });
      assert.equal(persisted.status, 'QUEUED');
      assert.equal(persisted.progress.done, expectedDone);
      assert.equal(persisted.report.capabilities.length, expectedDone);
    }

    const final = await startPersistentCapabilityStress({ bus, db, context });
    assert.equal(final.resumed, true);
    await background;

    persisted = await readPersistentCapabilityStress({ db, jobId: first.job_id });
    assert.equal(persisted.status, 'COMPLETE');
    assert.equal(persisted.progress.done, 25);
    assert.equal(persisted.progress.total, 25);
    assert.equal(persisted.report.capabilities.length, 25);
    assert.deepEqual(
      persisted.report.capabilities.map(row => row.id),
      records.map(row => row.id),
    );
  } finally {
    db.close();
  }
});

test('durable snapshot keeps identity and order stable when the runtime registry is reordered', async () => {
  const db = sqliteD1();
  try {
    const original = Array.from({ length: 13 }, (_, i) => ({
      ...echoRecord(), id: 'stable-' + i, name: 'Stable ' + i,
    }));
    let visible = original;
    const bus = {
      list: () => visible,
      contract: () => ({ valid: true }),
      execute: async () => ({ value: 'ok' }),
    };
    const first = await startPersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(first.progress.done, 6);
    assert.equal(first.progress.total, 13);
    assert.deepEqual(first.summary.registry_ids, original.map(row => row.id));

    // Another Worker deployment may insert new tools at the beginning.
    visible = [{ ...echoRecord(), id: 'new-d1-tool' }, ...original.slice().reverse()];
    const second = await resumeActivePersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(second.progress.done, 12);
    assert.equal(second.progress.total, 13);
    assert.deepEqual(second.summary.registry_ids, original.map(row => row.id));

    const third = await resumeActivePersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(third.status, 'COMPLETE');
    assert.equal(third.progress.done, 13);
    assert.deepEqual(third.report.capabilities.map(row => row.id), original.map(row => row.id));
    assert.equal(third.report.capabilities.some(row => row.id === 'new-d1-tool'), false);
  } finally { db.close(); }
});

test('old D1 checkpoint without snapshot resumes from persisted identities, not shifted numeric indices', async () => {
  const db = sqliteD1();
  try {
    const records = Array.from({ length: 8 }, (_, i) => ({
      ...echoRecord(), id: 'legacy-ordered-' + i, name: 'Legacy ' + i,
    }));
    const store = new D1CapabilityStressStore(db);
    const old = await store.create({ total: 8 });
    const completedPrefix = records.slice(0, 3).map(row => ({
      id: row.id, truth_status: 'EXISTANT_NON_TESTE', contract_valid: true,
    }));
    // Historic jobs kept report rows and cursor, but had no registry_ids.
    await store.update(old.job_id, {
      status: 'QUEUED',
      progress: { done: 3, total: 8, pass: 1 },
      summary: { phase: 'QUEUED', next_index: 3 },
      report: { total: 8, capabilities: completedPrefix, partial: true },
    });
    const live = [{ ...echoRecord(), id: 'd1-new' }, ...records.slice().reverse()];
    const bus = {
      list: () => live,
      contract: () => ({ valid: true }),
      execute: async () => ({ value: 'ok' }),
    };
    const result = await resumeActivePersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(result.job_id, old.job_id);
    assert.equal(result.status, 'COMPLETE');
    assert.equal(result.progress.done, 9);
    assert.deepEqual(result.report.capabilities.map(row => row.id), [
      ...records.slice(0, 3).map(row => row.id),
      'd1-new',
      ...records.slice(3).reverse().map(row => row.id),
    ]);
  } finally { db.close(); }
});

test('audit refuses to skip an unprocessed capability removed between releases', async () => {
  const db = sqliteD1();
  try {
    const records = Array.from({ length: 9 }, (_, i) => ({
      ...echoRecord(), id: 'removed-' + i, name: 'Capability ' + i,
    }));
    let visible = records;
    const bus = {
      list: () => visible,
      contract: () => ({ valid: true }),
      execute: async () => ({ value: 'ok' }),
    };
    const first = await startPersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(first.progress.done, 6);
    visible = records.filter(row => row.id !== 'removed-7');
    const failed = await resumeActivePersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(failed.status, 'FAILED');
    assert.equal(failed.error, 'CAPABILITY_STRESS_REGISTRY_CHANGED');
    assert.equal(failed.progress.done, 6);
    assert.equal(failed.report.capabilities.length, 6);
  } finally { db.close(); }
});

test('legacy non-zero cursor without a partial report restarts safely from zero', async () => {
  const db = sqliteD1();
  try {
    const records = Array.from({ length: 13 }, (_, index) => ({
      id: 'legacy-' + index,
      name: 'Legacy ' + index,
      category: 'test',
      provider: 'core',
      risk: 'LOW',
      enabled: true,
      health: 'HEALTHY',
    }));
    const bus = {
      list: () => records,
      contract: () => ({ valid: true }),
      execute: async () => ({ ok: true }),
    };

    const storeModule = await import('../../src/diagnostics/persistent-capability-stress.js');
    const store = new storeModule.D1CapabilityStressStore(db);
    const job = await store.create({ total: records.length });
    await store.update(job.job_id, {
      status: 'QUEUED',
      progress: { done: 7, total: records.length, pass: 1, current_capability: null },
      report: null,
      summary: { phase: 'QUEUED' },
    });

    const resumed = await startPersistentCapabilityStress({
      bus,
      db,
      context: { owner: 'test', permissions: [] },
    });
    assert.equal(resumed.resumed, true);

    const persisted = await readPersistentCapabilityStress({ db, jobId: job.job_id });
    assert.equal(persisted.status, 'QUEUED');
    assert.equal(persisted.progress.done, 6);
    assert.equal(persisted.report.capabilities.length, 6);
    assert.equal(persisted.report.capabilities[0].id, 'legacy-0');
  } finally {
    db.close();
  }
});


test('live-proof progress diagnostics use the actual status row and drive resume calls', async () => {
  const source = await readFile(new URL('../../scripts/persistent-capability-stress-live-proof.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /row\?\.progress/);
  assert.match(source, /r\?\.progress\?\.current_capability/);
  assert.match(source, /stress-resume\.json/);
  assert.match(source, /attempt <= 240/);
});


test('persistent stress stale lease exceeds the bounded per-row execution envelope', async () => {
  const source = await readFile(new URL('../../src/diagnostics/persistent-capability-stress.js', import.meta.url), 'utf8');
  assert.match(source, /const STALE_RUN_MS = 45000;/);
  assert.doesNotMatch(source, /const STALE_RUN_MS = 15000;/);
});


test('retry pass may reset its own cursor while same-pass progress remains monotonic', () => {
  assert.deepEqual(
    validateProgressTransition({ pass:1, done:162 }, { pass:2, done:0 }),
    { pass:2, done:0 },
  );
  assert.deepEqual(
    validateProgressTransition({ pass:2, done:0 }, { pass:2, done:3 }),
    { pass:2, done:3 },
  );
  assert.throws(
    () => validateProgressTransition({ pass:2, done:3 }, { pass:2, done:2 }),
    /CAPABILITY_STRESS_PROGRESS_REGRESSED/,
  );
  assert.throws(
    () => validateProgressTransition({ pass:2, done:3 }, { pass:1, done:168 }),
    /CAPABILITY_STRESS_PASS_REGRESSED/,
  );
});

test('production stress gives every retry a bounded long read-only window and persists between individual attempts', async () => {
  const source = await readFile(new URL('../../src/diagnostics/persistent-capability-stress.js', import.meta.url), 'utf8');
  const retry = source.slice(source.indexOf('async function executeRetryPass('), source.indexOf('async function executePersistentStress('));
  const first = source.slice(source.indexOf('async function executePersistentStress('), source.indexOf('export async function startPersistentCapabilityStress('));
  assert.match(first, /executionTimeoutMs: 4_000/);
  assert.match(retry, /executionTimeoutMs: 18_000/);
  assert.match(retry, /maxRecords: 1/);
  assert.match(retry, /await store\.update\(id, \{/);
  assert.match(source, /const STALE_RUN_MS = 45000;/);
});

test('persistent proof accepts intentionally blocked capabilities but never accepts fake green runtime results', () => {
  const completed = {
    ok: true, capability: 'capability.audit.status',
    result: {
      persistent: true, job_id: 'blocked-but-safe', status: 'COMPLETE',
      progress: { done: 2, total: 2 },
      report: { persistent: true, job_id: 'blocked-but-safe' },
      summary: { blocked_count: 1, remaining_runtime_failures: [] },
    },
  };
  assert.equal(validateTerminal(completed, 'blocked-but-safe').status, 'COMPLETE');
  assert.throws(() => validateTerminal({
    ...completed, result: {
      ...completed.result,
      status: 'COMPLETE_WITH_FAILURES',
      summary: { blocked_count: 1, remaining_runtime_failures: ['self.state'] },
    },
  }, 'blocked-but-safe'), /CAPABILITY_STRESS_RUNTIME_FAILURES:self.state/);
});

test('exact production stress coverage distinguishes 165 inspected contracts from 40 executed capabilities', () => {
  const report = {
    progress: { done: 165, total: 165 },
    report: {
      counts: { EXISTANT_ET_TESTE: 40, PARTIEL: 30, EXISTANT_NON_TESTE: 94, BLOCKED_EXTERNAL: 1 },
      contracts: { inspected: 165, valid: 165, invalid: 0 },
    },
    summary: { blocked_count: 125, remaining_runtime_failures: [] },
  };
  const coverage = summarizeStressCoverage(report);
  assert.equal(coverage.contract_validation_complete, true);
  assert.equal(coverage.runtime_validation_complete, false);
  assert.equal(coverage.runtime_tested, 40);
  assert.equal(coverage.runtime_unverified, 125);
  assert.equal(coverage.runtime_coverage_percent, 24.24);
  assert.equal(coverage.evidence_scope, 'PARTIAL_SAFE_RUNTIME_EXECUTION');
  assert.throws(() => summarizeStressCoverage({
    ...report, report: {...report.report, counts: {...report.report.counts, EXISTANT_NON_TESTE: 93}},
  }), /CAPABILITY_COVERAGE_COUNTS_INCONSISTENT/);
  assert.throws(() => summarizeStressCoverage({
    ...report, report: {...report.report, contracts: { inspected: 165, valid: 164, invalid: 1 }},
  }), /CAPABILITY_COVERAGE_CONTRACTS_NOT_ALL_VALID/);
});

test('coverage marks full runtime execution only when every capability was genuinely tested', () => {
  const full = summarizeStressCoverage({
    progress: { total: 2 },
    report: { counts: { EXISTANT_ET_TESTE: 2 }, contracts: { inspected: 2, valid: 2, invalid: 0 } },
  });
  assert.equal(full.runtime_validation_complete, true);
  assert.equal(full.runtime_unverified, 0);
  assert.equal(full.runtime_coverage_percent, 100);
  assert.equal(full.evidence_scope, 'ALL_RUNTIME_SAMPLES_EXECUTED');
  assert.throws(() => summarizeStressCoverage({
    progress: { total: 2 },
    report: { counts: { EXISTANT_ET_TESTE: 1, PARTIEL: -1, EXISTANT_NON_TESTE: 2 },
      contracts: { inspected: 2, valid: 2, invalid: 0 } },
  }), /CAPABILITY_COVERAGE_COUNTS_INVALID/);
});

// Coverage aggregation is domain-only; individual capability IDs stay out of proof summaries.
test('persistent runtime coverage explains unverified rows using sanitized aggregate blocker codes', () => {
  const coverage = summarizeStressCoverage({
    progress: { total: 4 },
    report: {
      counts: { EXISTANT_ET_TESTE: 1, EXISTANT_NON_TESTE: 2, PARTIEL: 1 },
      contracts: { inspected: 4, valid: 4, invalid: 0 },
      capabilities: [
        { id: 'safe.tested', truth_status: 'EXISTANT_ET_TESTE', auto_execution_blocked: null },
        { id: 'risk.private', truth_status: 'EXISTANT_NON_TESTE', auto_execution_blocked: 'RISK_NOT_LOW' },
        { id: 'cloudflare.secret', truth_status: 'EXISTANT_NON_TESTE', auto_execution_blocked: 'UNKNOWN_OR_EXTERNAL_COST' },
        { id: 'bad.user.text', truth_status: 'PARTIEL', auto_execution_blocked: 'SAMPLE_PREPARATION_FAILED:SECRET_VALUE_NEVER_EXPOSE' },
      ],
    },
  });
  assert.equal(coverage.runtime_tested, 1);
  assert.equal(coverage.runtime_unverified, 3);
  assert.equal(coverage.reason_breakdown_available, true);
  assert.deepEqual(coverage.runtime_unverified_reasons, {
    RISK_NOT_LOW: 1,
    SAMPLE_PREPARATION_FAILED: 1,
    UNKNOWN_OR_EXTERNAL_COST: 1,
  });
  assert.deepEqual(coverage.runtime_tested_by_domain, { other: 1 });
  assert.deepEqual(coverage.runtime_unverified_by_domain, { connectors_storage: 1, other: 2 });
  assert.doesNotMatch(JSON.stringify(coverage), /safe\.tested|risk\.private|cloudflare\.secret|bad\.user\.text|SECRET_VALUE_NEVER_EXPOSE/i);
});

test('runtime blocker breakdown remains absent when persistent row data are unavailable', () => {
  const coverage = summarizeStressCoverage({
    progress: { total: 2 },
    report: { counts: { EXISTANT_ET_TESTE: 1, PARTIEL: 1 },
      contracts: { inspected: 2, valid: 2, invalid: 0 } },
  });
  assert.equal(coverage.reason_breakdown_available, false);
  assert.equal(coverage.runtime_unverified_reasons, null);
  assert.equal(coverage.runtime_tested_by_domain, null);
  assert.equal(coverage.runtime_unverified_by_domain, null);
});

test('runtime blocker breakdown rejects stale or contradictory row evidence', () => {
  const base = {
    progress: { total: 2 },
    report: { counts: { EXISTANT_ET_TESTE: 1, PARTIEL: 1 },
      contracts: { inspected: 2, valid: 2, invalid: 0 },
      capabilities: [
        { truth_status: 'EXISTANT_NON_TESTE', auto_execution_blocked: 'NO_BOUNDED_SAMPLE' },
        { truth_status: 'PARTIEL', auto_execution_blocked: 'RISK_NOT_LOW' },
      ] },
  };
  assert.throws(() => summarizeStressCoverage(base), /CAPABILITY_COVERAGE_EXECUTION_COUNT_MISMATCH/);
});


test('stale Worker cannot overwrite another Worker after D1 lease is reclaimed', async () => {
  const db = sqliteD1();
  try {
    const first = new D1CapabilityStressStore(db);
    const second = new D1CapabilityStressStore(db);
    const job = await first.create({ total: 168 });
    const claimedFirst = await first.claimRunnable(job.job_id);
    assert.equal(claimedFirst.status, 'RUNNING');

    const firstProgress = await first.update(job.job_id, {
      status: 'RUNNING',
      progress: { done: 36, total: 168, current_capability: 'chunk-36' },
    });
    assert.equal(firstProgress.progress.done, 36);

    // Simulate expiration without sleeping or weakening the production TTL.
    // The second claimant atomically supersedes the first lease generation.
    const reclaimed = await second.claimRunnable(job.job_id, {
      staleBefore: Date.now() + 60_000,
    });
    assert.ok(reclaimed);
    assert.ok(reclaimed.updated_at > firstProgress.updated_at);
    await second.update(job.job_id, {
      status: 'QUEUED',
      progress: { done: 42, total: 168, current_capability: null },
      summary: { phase:'QUEUED', next_index:42 },
    });
    await assert.rejects(first.update(job.job_id, {
      status: 'FAILED',
      progress: { done: 36, total: 168 },
      summary: { phase:'FAILED', next_index:36 },
      error: 'STALE_WORKER_ATTEMPTED_OVERWRITE',
    }), /CAPABILITY_STRESS_LEASE_LOST/);

    const persisted = await second.get(job.job_id);
    assert.equal(persisted.status, 'QUEUED');
    assert.equal(persisted.progress.done, 42);
    assert.equal(persisted.summary.next_index, 42);
    assert.equal(persisted.error, null);
  } finally {
    db.close();
  }
});

test('scheduled continuation does not create any audit when D1 has no active job', async () => {
  const db = sqliteD1();
  try {
    const bus = {
      list: () => [echoRecord()],
      contract: () => ({ valid: true }),
      execute: async () => { throw new Error('MUST_NOT_EXECUTE'); },
    };
    const result = await resumeActivePersistentCapabilityStress({ bus, db });
    assert.deepEqual(result, { ok: true, skipped: true, reason: 'NO_ACTIVE_CAPABILITY_STRESS' });
    await assert.rejects(
      () => readPersistentCapabilityStress({ db }),
      /CAPABILITY_STRESS_JOB_NOT_FOUND/,
    );
  } finally {
    db.close();
  }
});

test('scheduled continuation completes the existing job across bounded chunks without launching a second job', async () => {
  const db = sqliteD1();
  try {
    const records = Array.from({ length: 13 }, (_, i) => ({
      id: 'scheduled-' + i,
      name: 'Scheduled capability ' + i,
      category: 'test',
      provider: 'core',
      risk: 'LOW',
      enabled: true,
      health: 'HEALTHY',
    }));
    const bus = {
      list: () => records,
      contract: () => ({ valid: true }),
      execute: async () => ({ ok: true }),
    };
    const first = await startPersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(first.status, 'QUEUED');
    assert.equal(first.progress.done, 6);

    const second = await resumeActivePersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(second.job_id, first.job_id);
    assert.equal(second.status, 'QUEUED');
    assert.equal(second.progress.done, 12);

    const third = await resumeActivePersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(third.job_id, first.job_id);
    assert.equal(third.status, 'COMPLETE');
    assert.equal(third.progress.done, 13);
    assert.equal(third.report.capabilities.length, 13);

    const idle = await resumeActivePersistentCapabilityStress({ bus, db, context: { owner: 'test' } });
    assert.equal(idle.skipped, true);
    const rows = await db.prepare('SELECT COUNT(*) AS count FROM capability_stress_runs').first();
    assert.equal(Number(rows.count), 1, 'cron must not start a new stress job after completion');
  } finally {
    db.close();
  }
});

test('removing a completed record never shifts the next six targets after restart', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  const original = Array.from({ length:14 }, (_,i) => ({ ...echoRecord(), id:'finished-' + i }));
  let current = original;
  const bus = { list:() => current, contract:() => ({ valid:true }) };
  const first = await startPersistentCapabilityStress({ bus, db });
  assert.equal(first.progress.done, 6);
  current = original.slice(2).reverse();
  const next = await resumeActivePersistentCapabilityStress({ bus, db });
  assert.deepEqual(next.report.capabilities.map(row => row.id), original.slice(0,12).map(row => row.id));
  const result = await resumeActivePersistentCapabilityStress({ bus, db });
  assert.equal(result.status, 'COMPLETE');
  assert.equal(result.progress.total, 14);
  assert.equal(result.report.contracts.inspected, 14);
  assert.deepEqual(result.report.capabilities.map(row => row.id), original.map(row => row.id));
});

test('retrying a transient failure recalculates the strict verdict', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  let n = 0;
  const bus = { list:() => [echoRecord()], contract:() => ({ valid:true }), execute:async () => ({ ok:++n > 1 }) };
  const first = await startPersistentCapabilityStress({ bus, db, strict:true });
  assert.equal(first.progress.pass, 2);
  assert.equal(first.report.ok, false);
  const retry = await resumeActivePersistentCapabilityStress({ bus, db });
  assert.equal(n, 2);
  assert.equal(retry.status, 'COMPLETE');
  assert.equal(retry.summary.strict_passed, true);
  assert.equal(retry.report.ok, true);
  assert.equal(retry.report.capabilities[0].retry_attempted, true);
  assert.equal(retry.report.counts.EXISTANT_ET_TESTE, 1);
});

test('retry cannot certify a missing identity and keeps the failed first-pass receipt', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  let visible = [echoRecord()];
  const bus = { list:() => visible, contract:() => ({ valid:true }), execute:async () => ({ ok:false }) };
  const start = await startPersistentCapabilityStress({ bus, db });
  assert.equal(start.progress.pass, 2);
  visible = [];
  const result = await resumeActivePersistentCapabilityStress({ bus, db });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error, 'CAPABILITY_STRESS_REGISTRY_CHANGED');
  assert.equal(result.report.capabilities[0].execution.ok, false);
  assert.equal(result.progress.done, 0);
});

test('failure of a second target stays visible after one successful strict retry and a restart', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  let records = [echoRecord(), { ...echoRecord(), id:'system.bindings' }];
  const calls = [];
  const bus = {
    list: () => records, contract: () => ({ valid:true }),
    execute: async id => { calls.push(id); return { ok:id === 'echo' && calls.length > 2 }; },
  };
  const start = await startPersistentCapabilityStress({ bus, db, strict:true });
  assert.equal(start.progress.total, 2);
  const retry = await resumeActivePersistentCapabilityStress({ bus, db });
  assert.equal(retry.progress.done, 1);
  records = records.slice(1);
  const result = await resumeActivePersistentCapabilityStress({ bus, db });
  assert.deepEqual(calls, ['echo', 'system.bindings', 'echo', 'system.bindings']);
  assert.equal(result.status, 'COMPLETE_WITH_FAILURES');
  assert.equal(result.summary.strict_passed, false);
  assert.deepEqual(result.report.strict_verdict.failed, ['system.bindings']);
});

test('retry rejects altered identities, incomplete receipts and invalid cursors before execution', async t => {
  for (const change of [
    job => { job.summary.retry_ids = ['system.bindings']; },
    job => { job.summary.retry_ids = []; },
    job => { job.report.capabilities = []; },
    job => { job.report.strict = false; },
    job => { job.progress.done = job.progress.total; },
    job => { job.progress.total++; },
  ]) {
    const db = sqliteD1();
    t.after(() => db.close());
    let calls = 0;
    const bus = { list:() => [echoRecord(),{...echoRecord(),id:'system.bindings'}],
      contract:() => ({valid:true}), execute:async id => { calls++; return {ok:id !== 'echo'}; } };
    const job = await startPersistentCapabilityStress({ bus, db, strict:true });
    assert.equal(job.progress.pass, 2);
    change(job);
    await new D1CapabilityStressStore(db).update(job.id, job);
    const result = await resumeActivePersistentCapabilityStress({ bus, db });
    assert.equal(result.status, 'FAILED');
    assert.equal(result.error, 'CAPABILITY_STRESS_CHECKPOINT_IDENTITY_MISMATCH');
    assert.equal(calls, 2);
  }
});
