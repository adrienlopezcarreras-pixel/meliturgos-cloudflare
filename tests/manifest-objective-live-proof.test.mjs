import test from 'node:test';
import assert from 'node:assert/strict';
import { manifest01FoundationPrerequisites } from '../src/roadmap/manifest-01-acceptance.js';
import { validManifestReport, requiredLiveChecks, hasObjectiveBoundVerificationChecks, runLiveChecks, liveProofGate } from '../src/evolution/verify-existing-live-checks.js';

function readiness() {
  return { schema: 'mel.autonomy-readiness', version: 3,
    manifest_01: manifest01FoundationPrerequisites() };
}
const goal = '[MEL-MANIFEST-01] Tenir le compte des priorités actives';

test('manifest verification proves an honest pending report without certifying its priorities', async () => {
  const value = readiness();
  value.control = { private: 'PRIVATE_CONTROL' };
  value.manifest_01.business_indicators = [{ id: 'PRIVATE_INDICATOR', value: 'PRIVATE_VALUE', kind: 'REPORT_DATA' }];
  assert.equal(value.manifest_01.all_verified, false);
  assert.equal(validManifestReport(value), true);
  assert.equal(validManifestReport({ ...value, version: 4 }), true);
  assert.equal(validManifestReport({ ...value, version: 5 }), false);
  const calls = [];
  const results = await runLiveChecks({ MEL_DEPLOYED_GIT_SHA: 'a'.repeat(40) }, requiredLiveChecks(goal, ''), {
    createRuntime: async () => ({ bus: { execute: async (id, input) => {
      calls.push({ id, input });
      return value;
    } } }),
  });
  assert.deepEqual(calls, [{ id: 'autonomy.status', input: {} }]);
  assert.equal(liveProofGate(['autonomy.status'], results, { goal }).ok, true);
  assert.equal(results[0].functional_evidence.priorities.length, 4);
  assert.equal(JSON.stringify(results).includes('PRIVATE_'), false);
  assert.equal(JSON.stringify(results).includes('control'), false);
});

test('manifest recipe is bound to its exact objective rather than appended roadmap mentions', () => {
  assert.deepEqual(requiredLiveChecks(goal + ' Gmail Agenda Drive report data', ''), ['autonomy.status']);
  assert.equal(hasObjectiveBoundVerificationChecks(goal, 'LIVE_CHECKS: autonomy.status'), true);
  assert.equal(hasObjectiveBoundVerificationChecks(goal, 'LIVE_CHECKS: gmail.messages.search'), false);
  assert.equal(hasObjectiveBoundVerificationChecks('[MEL-FOUNDER-02] runtime | MEL-MANIFEST-01', 'LIVE_CHECKS: autonomy.status'), false);
  assert.equal(hasObjectiveBoundVerificationChecks('[MEL-FOUNDER-02] persistance puis Gmail', 'LIVE_CHECKS: gmail.messages.search'), false, 'generic read cannot replace an objective recipe');
});

test('manifest rejects absent, inconsistent and falsely verified physical reports', () => {
  assert.equal(validManifestReport({}), false);
  for (const mutate of [
    r => { r.verified_count = 5; },
    r => { r.priorities.splice(3,0,{priority:3,roadmap_id:'MEL-FOUNDER-04',verified:true,blocking:true}); },
    r => { r.pending = []; },
    r => { r.priorities.find(row => row.priority === 4).verified = true; },
    r => { r.priorities[1].roadmap_id = 'MEL-FOUNDER-01'; },
    r => { r.ready = !r.ready; },
    r => { r.business_indicators = [{ kind: 'PRIORITY' }]; },
  ]) {
    const value = readiness(); mutate(value.manifest_01);
    assert.equal(validManifestReport(value), false);
  }
});

test('failed live accounting cannot pass with successful CI or arbitrary output', async () => {
  const results = await runLiveChecks({}, ['autonomy.status'], {
    createRuntime: async () => ({ bus: { execute: async () => ({ ok: true, ci: 'green' }) } }),
  });
  assert.equal(liveProofGate(['autonomy.status'], results, { goal }).ok, false);
});

test('real readiness report consumes accepted software receipts rather than stale declared progress', async () => {
  const { D1DevJobRepository } = await import('../src/dev/d1-dev-job-repository.js');
  const { getAutonomyReadiness } = await import('../src/evolution/autonomy-readiness.js');
  const { createRoadmapCodeAcceptance } = await import('../src/roadmap/roadmap-code-acceptance.js');
  const { ROADMAP_CODE_CONTRACTS, roadmapContractRevision } = await import('../src/roadmap/roadmap-code-contracts.js');
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const id = 'MEL-FOUNDER-02', contract = ROADMAP_CODE_CONTRACTS[id], sha = 'b'.repeat(40);
  const branch = 'candidate/mel-clean-autonomy';
  let job = await repository.create({ id: 'founder-proof', requested_by: 'mel-autonomy', goal: '[MEL-FOUNDER-02]',
    optional_context: { roadmap_id: id, roadmap_contract_revision: roadmapContractRevision(id) } });
  job = await repository.update(job.id, { files_json: [...contract.code_paths, ...contract.test_paths].map(path => ({ path, content: 'fixture only' })) });
  const ci = { verified: true, workflow: 'full-candidate-ci', conclusion: 'success', head_sha: sha, head_branch: branch, run_id: 123 };
  const completion = { status: 'VERIFIED', candidate_sha: sha, candidate_branch: branch, ci_run_id: 123, ci,
    mel_implementation: { verified: true, providers_attempted: 2 } };
  const acceptance = createRoadmapCodeAcceptance(job, completion, ci);
  await repository.update(job.id, { status: 'COMPLETED', result_json: { autonomy_completion: completion, roadmap_code_acceptance: acceptance } });
  let report = (await getAutonomyReadiness({ repository })).manifest_01;
  assert.equal(report.priorities.find(row => row.roadmap_id === id).verified, true);
  assert.equal(report.priorities.find(row => row.priority === 4).verified, false, 'software delivery never certifies physical acceptance');
  assert.equal(validManifestReport({ schema: 'mel.autonomy-readiness', version: 3, manifest_01: report }), true);
  await repository.update(job.id, { result_json: { autonomy_completion: { ...completion, ci: { ...ci, verified: false } }, roadmap_code_acceptance: acceptance } });
  report = (await getAutonomyReadiness({ repository })).manifest_01;
  assert.equal(report.priorities.find(row => row.roadmap_id === id).verified, false, 'invalid CI cannot become report evidence');
});


test('live proof shares a deadline, preserves earlier reads and rejects late evidence', async () => {
  const calls = [];
  let release;
  let observed;
  const gate = new Promise(resolve => { release = resolve; });
  const ids = ['gmail.messages.search', 'calendar.events.read', 'drive.files.list'];
  try {
    const results = await runLiveChecks({}, ids, {
      budgetMs: 30,
      createRuntime: async () => ({ bus: { execute: async (id, _input, context) => {
        calls.push(id);
        observed = context.signal;
        if (id === ids[0]) return { messages: [] };
        await gate;
        return { events: [] };
      } } }),
    });
    assert.deepEqual(calls, ids.slice(0, 2));
    assert.equal(observed.aborted, true);
    assert.equal(results[0].ok, true);
    assert.deepEqual(results.slice(1).map(row => [row.ok, row.outcome, row.code]),
      [[false, 'FAILED', 'LIVE_PROOF_TIMEOUT'], [false, 'FAILED', 'LIVE_PROOF_TIMEOUT']]);
    assert.equal(liveProofGate(ids, results, { goal: "[MEL-FOUNDER-01] erreur d'authentification exacte" }).ok, false);
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ids.slice(0, 2));
    assert.equal(results[1].ok, false);
  } finally { release(); }
});

test('expired runtime construction cannot start a live proof read later', async () => {
  let release;
  let calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    const result = await runLiveChecks({}, ['drive.files.list'], {
      budgetMs: 10,
      createRuntime: async () => {
        await gate;
        return { bus: { execute: async () => { calls++; return { files: [] }; } } };
      },
    });
    assert.equal(result[0].code, 'LIVE_PROOF_TIMEOUT');
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 0);
  } finally { release(); }
});


test('parent tick cancellation immediately aborts live checks and refuses subsequent reads', { timeout: 1000 }, async () => {
  const parent = new AbortController();
  const ids = ['gmail.messages.search', 'drive.files.list'];
  const calls = [];
  let entered, release, observed;
  const started = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const running = runLiveChecks({}, ids, {
    signal: parent.signal,
    createRuntime: async () => ({ bus: { execute: async (id, _input, context) => {
      calls.push(id);
      observed = context.signal;
      entered();
      await gate;
      return { messages: [] };
    } } }),
  });
  const rejected = assert.rejects(running, /PARENT_TICK_EXPIRED/);
  try {
    await started;
    parent.abort(new Error('PARENT_TICK_EXPIRED'));
    await rejected;
    assert.equal(observed.aborted, true);
    assert.equal(observed.reason, parent.signal.reason);
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ids.slice(0, 1));
  } finally { release(); }
});

test('already cancelled parent prevents even runtime construction', async () => {
  const parent = new AbortController();
  parent.abort(new Error('ALREADY_EXPIRED'));
  let calls = 0;
  await assert.rejects(() => runLiveChecks({}, ['drive.files.list'], {
    signal: parent.signal,
    createRuntime: async () => { calls++; },
  }), /ALREADY_EXPIRED/);
  assert.equal(calls, 0);
});

test('local live proof timeout leaves its owning cycle active', async () => {
  const parent = new AbortController();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    const results = await runLiveChecks({}, ['drive.files.list'], {
      signal: parent.signal, budgetMs: 10,
      createRuntime: async () => ({ bus: { execute: async () => { await gate; return { files: [] }; } } }),
    });
    assert.equal(results[0].code, 'LIVE_PROOF_TIMEOUT');
    assert.equal(parent.signal.aborted, false);
  } finally { release(); }
});
