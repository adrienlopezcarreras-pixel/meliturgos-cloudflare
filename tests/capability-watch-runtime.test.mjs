import test from 'node:test';
import assert from 'node:assert/strict';
import * as watch from '../src/evaluation/capability-watch-runtime.js';

// Regression seed for MEL-MANIFEST-07: the contract's code must be loaded by
// its own test; MAX extends this file with the behavior it delivers.
test('capability watch runtime exposes its runtime entry points', () => {
  for (const name of ['runEcosystemCapabilityWatch', 'getEcosystemCapabilityWatchStatus', 'reconcileDiscoveryJobs', 'applyEcosystemProposalDecision'])
    assert.equal(typeof watch[name], 'function', name);
});
test('two concurrent admissions of the same discovery create one job and the watch stays passive while a roadmap mission is available', async () => {
  const { admitDiscoveryCandidate, discoveryHandoffAllowed } = watch;
  let enqueued = 0;
  const queue = async (_env, candidate) => {
    enqueued += 1;
    await new Promise(resolve => setTimeout(resolve, 10));
    return { fingerprint: candidate.fingerprint, job_id: 'job-' + enqueued, created: true };
  };
  const candidate = { fingerprint: 'fp-1', action: 'NEW' };
  const [a, b] = await Promise.all([
    admitDiscoveryCandidate({}, candidate, {}, queue),
    admitDiscoveryCandidate({}, candidate, {}, queue),
  ]);
  assert.equal(enqueued, 1);
  assert.equal(a.job_id, b.job_id);
  assert.equal([a,b].filter(row=>row.created).length,1,'one creator receipt per admission');
  await admitDiscoveryCandidate({}, { fingerprint: 'fp-2' }, {}, queue);
  assert.equal(enqueued, 2, 'another discovery is admitted normally');
  assert.equal(discoveryHandoffAllowed({ roadmapMissionAvailable: true }), false);
  assert.equal(discoveryHandoffAllowed({ roadmapMissionAvailable: false }), true);
  assert.equal(discoveryHandoffAllowed({ allowHandoff: false }), false);
});

import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { migrate } from '../src/persistence/migrations.js';
import { setAutonomyControl } from '../src/evolution/autonomy-control.js';
import { capabilityWatchWindow, normalizeCapabilityWatchState } from '../src/evaluation/capability-watch.js';
import { ECOSYSTEM_WATCH_INTERVAL_MS } from '../src/evaluation/ecosystem-watch-catalog.js';

const NOW = Date.parse('2026-10-18T09:17:00Z');
const discovery = { fingerprint: 'capability:watch-demo', action: 'REUSE_EXISTING', evidence_status: 'SOURCED_OBSERVATION',
  best_match: { id: 'web.research' }, capability_hint: 'web.research', observed_on: ['doc'],
  citations_count: 1, sources: [{ title: 'Docs', url: 'https://example.org/docs' }] };
const identity = 'ecosystem-discoveries-canonical';

async function fixture(t, item = discovery) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  await migrate(DB);
  const window = capabilityWatchWindow({ now: NOW, intervalMs: ECOSYSTEM_WATCH_INTERVAL_MS });
  const state = normalizeCapabilityWatchState({ interval_ms: window.interval_ms, last_window_id: window.window_id, last_run_at: NOW, run_count: 1 });
  for (const [id, value] of [['ecosystem-canonical', state], [identity, { items: [item] }]]) {
    await DB.prepare('INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)').bind(id, JSON.stringify(value), NOW).run();
  }
  return { DB, MELITURGOS_USER: 'demo' };
}

test('discovery replay recovers after a rejection and does not share requests between databases or owners', async () => {
  const owner = { DB: {}, MELITURGOS_USER: 'scope-a' };
  const proposal = { fingerprint: 'retry-demo' };
  const attempts = [];
  const submit = async env => {
    attempts.push(env.MELITURGOS_USER);
    if (attempts.length === 1) throw Error('temporary');
    return { job_id: String(attempts.length) };
  };
  await assert.rejects(watch.admitDiscoveryCandidate(owner, proposal, {}, submit), /temporary/);
  const results = await Promise.all([owner, { ...owner }, { ...owner, DB: {} }, { ...owner, MELITURGOS_USER: 'scope-b' }]
    .map(env => watch.admitDiscoveryCandidate(env, proposal, {}, submit)));
  assert.equal(attempts.length, 4);
  assert.equal(new Set(results.map(r => r.job_id)).size, 3);
  assert.equal(results[0].job_id, results[1].job_id);
});

test('owner intent is saved on a paused DB without starting development, then replayed once when eligible', async t => {
  const env = await fixture(t);
  let count = 0;
  const options = { fingerprint: discovery.fingerprint, action: 'APPROVE', now: NOW, roadmap: [],
    developmentEnqueue: async () => {
      count++;
      await new Promise(resolve => setTimeout(resolve, 25));
      return { created: true, job_id: 'only-job', status: 'QUEUED' };
    } };
  const paused = await watch.applyEcosystemProposalDecision(env, options);
  assert.equal(count, 0);
  assert.equal(paused.owner_decision.status, 'APPROVED');
  assert.equal(paused.handoff, null);
  assert.equal(paused.handoff_deferred, 'AUTONOMY_PAUSED');
  await setAutonomyControl(env.DB, { paused: false, max_autonomy: true, source: 'owner-ui', reason: 'owner-max-autonomy' });
  const blocked = await watch.applyEcosystemProposalDecision(env, { ...options, roadmap: [{ id: 'MEL-TEST', status: 'IN_PROGRESS', priority: 'P0' }] });
  assert.equal(count, 0);
  assert.equal(blocked.handoff_deferred, 'ROADMAP_MISSION_AVAILABLE');
  const results = await Promise.all(Array.from({ length: 10 }, () => watch.applyEcosystemProposalDecision(env, options)));
  assert.equal(count, 1);
  assert.ok(results.every(row => row.handoff?.job_id === 'only-job' && row.production_activation_allowed === false));
  assert.equal(results.filter(row=>row.handoff.created).length,1);
  const saved = await env.DB.prepare('SELECT state_json FROM capability_watch_state WHERE id=?').bind(identity).first();
  assert.equal(JSON.parse(saved.state_json).items[0].handoff.job_id, 'only-job');
});

test('a status GET reconciles its view without persisting observations or starting a Teacher handoff', async t => {
  const item = { ...discovery, handoff: { job_id: 'stale', status: 'WAITING_TEACHER', created: true, updated_at: 1 } };
  const env = await fixture(t, item);
  const before = await env.DB.prepare('SELECT state_json,updated_at FROM capability_watch_state WHERE id=?').bind(identity).first();
  const status = await watch.getEcosystemCapabilityWatchStatus(env);
  assert.equal(status.ok, true);
  assert.deepEqual(await env.DB.prepare('SELECT state_json,updated_at FROM capability_watch_state WHERE id=?').bind(identity).first(), before);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n, 0);
});

test('a late handoff cannot overwrite a more recent owner deferral', async t => {
  const env = await fixture(t);
  await setAutonomyControl(env.DB, { paused: false, max_autonomy: true, reason: 'owner-max-autonomy' });
  let release, entered;
  const started = new Promise(r => { entered = r; });
  const slow = watch.applyEcosystemProposalDecision(env, {
    fingerprint: discovery.fingerprint, action: 'TEST', now: NOW, roadmap: [],
    developmentEnqueue: () => { entered(); return new Promise(r => { release = r; }); },
  });
  await started;
  await watch.applyEcosystemProposalDecision(env, { fingerprint: discovery.fingerprint, action: 'DEFER', now: NOW + 1 });
  release({ job_id: 'started-before-deferral', created: true, status: 'QUEUED' });
  await assert.rejects(slow, { code: 'DISCOVERY_LEDGER_CHANGED', status: 409 });
  const state = await watch.getEcosystemCapabilityWatchStatus(env);
  assert.equal(state.discoveries.items[0].owner_decision.status, 'DEFERRED');
});

test('missing job receipt remains a failure and an unreadable discovery ledger is never reset', async t => {
  const env = await fixture(t);
  await setAutonomyControl(env.DB, { paused: false, max_autonomy: true, reason: 'owner-max-autonomy' });
  const invalid = await watch.applyEcosystemProposalDecision(env, {
    fingerprint: discovery.fingerprint, action: 'TEST', now: NOW, roadmap: [], developmentEnqueue: async () => ({}),
  });
  assert.equal(invalid.handoff.code, 'DISCOVERY_ADMISSION_UNCONFIRMED');
  assert.equal(invalid.handoff.status, 'FAILED');
  await env.DB.prepare('UPDATE capability_watch_state SET state_json=? WHERE id=?').bind('{malformed', identity).run();
  await assert.rejects(watch.getEcosystemCapabilityWatchStatus(env), /DISCOVERY_LEDGER_INVALID/);
  const stored = await env.DB.prepare('SELECT state_json FROM capability_watch_state WHERE id=?').bind(identity).first();
  assert.equal(stored.state_json, '{malformed');
});
