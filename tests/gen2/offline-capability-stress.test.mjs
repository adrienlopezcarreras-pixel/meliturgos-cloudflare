import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { migrate } from '../../src/persistence/migrations.js';
import { prepareGen2 } from '../../src/persistence/gen2-schema.js';
import { createGen2Runtime } from '../../src/core/orchestrator/gen2-runtime.js';
import { computeRoadmapTruth } from '../../src/roadmap/roadmap-truth.js';
import { flattenRoadmap } from '../../src/roadmap/master-roadmap.js';
import { summarizeStressCoverage } from '../../scripts/persistent-capability-stress-live-proof.mjs';
import {
  startPersistentCapabilityStress, resumeActivePersistentCapabilityStress,
} from '../../src/diagnostics/persistent-capability-stress.js';

async function offlineStress(t, revision) {
  const db = sqliteD1({ maintenanceFence:true });
  t.after(() => db.close());
  await migrate(db);
  await prepareGen2(db);
  await db.prepare('INSERT INTO memories (created_at, content) VALUES (?,?)')
    .bind(Date.now(), 'MELITURGOS private offline sentinel').run();
  const outgoing = t.mock.method(globalThis, 'fetch', async () => { throw new Error('OFFLINE_NO_NETWORK'); });
  const env = {
    DB:db, MELITURGOS_USER:'isolated-owner', MEL_INFERENCE:'LOCAL_ONLY',
    MEL_GITHUB_FETCH:outgoing, READ_ONLY:true, MEL_DEPLOYED_GIT_SHA:revision,
  };
  const context = { owner:env.MELITURGOS_USER, permissions:[] };
  const { bus } = createGen2Runtime({ env });
  const list = bus.list.bind(bus);
  // Device integrations have separate acceptance suites. Keep this real bus
  // offline and isolate the MEL registry from drivers or browser automation.
  const scope = list().filter(row => !/companion|autor[eé]lance|via[.-]lite|auto.relaunch/i.test(row.id));
  const ids = scope.map(row => row.id);
  t.mock.method(bus, 'list', () => scope);
  let job = await startPersistentCapabilityStress({ bus, db, context, strict:true });
  assert.equal(job.status, 'QUEUED');
  let steps = 1;
  while (job.status === 'QUEUED' && steps < ids.length) {
    // Rebuild the runtime as a fresh Worker would, in a different registry order.
    const next = createGen2Runtime({ env }).bus;
    const available = next.list().filter(row => ids.includes(row.id)).reverse();
    t.mock.method(next, 'list', () => available);
    job = await resumeActivePersistentCapabilityStress({ bus:next, db, context });
    steps++;
  }
  assert.equal(outgoing.mock.callCount(), 0);
  const item = flattenRoadmap().find(row => row.id === 'MEL-EVOL-03');
  const truth = await computeRoadmapTruth(db, [{ items:[item] }], { deployedSha:revision });
  // An isolated success still lacks the MAX2 job receipt. A failed
  // verification must remain visible as a broken capability.
  assert.equal(truth.items[item.id].truth, revision ? 'UNPROVEN' : 'BROKEN');
  return { job, ids, steps };
}

test('strict offline MEL stress resumes the real registry with migrated memory and zero outbound attempts', async t => {
  // Synthetic Worker identity scoped to this temporary SQLite database.
  const { job, ids, steps } = await offlineStress(t, 'a'.repeat(40));
  assert.equal(job.status, 'COMPLETE', JSON.stringify(job.summary.remaining_runtime_failures || job.error));
  assert.equal(job.summary.strict_passed, true);
  assert.deepEqual(job.report.capabilities.map(row => row.id), ids);
  assert.equal(job.report.contracts.valid, ids.length);
  const coverage = summarizeStressCoverage({ report:job.report, progress:{ total:ids.length } });
  assert.equal(coverage.in_memory_contract_checks_passed, 27);
  for (const id of ['models.council-contract.verify', 'council.teacher-escalation.verify']) {
    assert.equal(ids.includes(id), false, id);
  }
  assert.equal(job.report.capabilities.find(row => row.id === 'teacher.escalation.verify')?.execution?.ok, true);
  for (const id of ['memory.retrieve','memory.consolidate','work.open','system.bindings']) {
    assert.equal(job.report.capabilities.find(row => row.id === id)?.execution?.ok, true, id);
  }
  assert.ok(job.summary.blocked_count > 0);
  assert.ok(job.report.capabilities.filter(row => row.auto_execution_blocked).every(row => !row.tested_now));
  assert.doesNotMatch(JSON.stringify(job), /private offline sentinel/);
  t.diagnostic(JSON.stringify({ steps, total:ids.length, counts:job.report.counts }));
});

test('a database without a deployment identity cannot certify the evolution loop, even after retry', async t => {
  const { job } = await offlineStress(t, '');
  assert.equal(job.status, 'COMPLETE_WITH_FAILURES');
  assert.equal(job.summary.strict_passed, false);
  assert.deepEqual(job.summary.remaining_runtime_failures, ['evolution.proof-loop.verify']);
  const row = job.report.capabilities.find(r => r.id === 'evolution.proof-loop.verify');
  assert.equal(row.execution?.code, 'EVOLUTION_PROOF_DEPLOYMENT_REQUIRED');
  assert.equal(row.truth_status, 'EXISTANT_MAIS_ECHEC_RUNTIME');
});
