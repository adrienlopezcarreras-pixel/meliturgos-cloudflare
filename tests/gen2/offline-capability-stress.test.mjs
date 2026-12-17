import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { migrate } from '../../src/persistence/migrations.js';
import { prepareGen2 } from '../../src/persistence/gen2-schema.js';
import { createGen2Runtime } from '../../src/core/orchestrator/gen2-runtime.js';
import {
  startPersistentCapabilityStress, resumeActivePersistentCapabilityStress,
} from '../../src/diagnostics/persistent-capability-stress.js';

test('strict offline MEL stress resumes the real registry with migrated memory and zero outbound attempts', async t => {
  const db = sqliteD1({ maintenanceFence:true });
  t.after(() => db.close());
  await migrate(db);
  await prepareGen2(db);
  await db.prepare('INSERT INTO memories (created_at, content) VALUES (?,?)')
    .bind(Date.now(), 'MELITURGOS private offline sentinel').run();
  const outgoing = t.mock.method(globalThis, 'fetch', async () => { throw new Error('OFFLINE_NO_NETWORK'); });
  const env = {
    DB:db, MELITURGOS_USER:'isolated-owner', MEL_INFERENCE:'LOCAL_ONLY',
    MEL_GITHUB_FETCH:outgoing, READ_ONLY:true,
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
  assert.equal(job.status, 'COMPLETE', JSON.stringify(job.summary.remaining_runtime_failures || job.error));
  assert.equal(job.summary.strict_passed, true);
  assert.deepEqual(job.report.capabilities.map(row => row.id), ids);
  assert.equal(job.report.contracts.valid, ids.length);
  for (const id of ['memory.retrieve','memory.consolidate','work.open','system.bindings']) {
    assert.equal(job.report.capabilities.find(row => row.id === id)?.execution?.ok, true, id);
  }
  assert.ok(job.summary.blocked_count > 0);
  assert.ok(job.report.capabilities.filter(row => row.auto_execution_blocked).every(row => !row.tested_now));
  assert.doesNotMatch(JSON.stringify(job), /private offline sentinel/);
  t.diagnostic(JSON.stringify({ steps, total:ids.length, counts:job.report.counts }));
});
