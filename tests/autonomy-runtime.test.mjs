import test from 'node:test';
import assert from 'node:assert/strict';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { runAutonomyRuntimeTick as runAutonomyRuntimeTickRaw, prepareAutonomyTeacherRequest } from '../src/evolution/autonomy-runtime.js';
import { isMax2LocalMission } from '../src/evolution/max2-local-only-policy.js';
import { selectNextAutonomyItem } from '../src/evolution/autonomy-supervisor.js';
import { completeTeacherCouncil } from './helpers/teacher-review-fixtures.mjs';

process.env.MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS = '1';

const CANDIDATE_HEAD_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NEW_CANDIDATE_HEAD_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const THIRD_CANDIDATE_HEAD_SHA = 'cccccccccccccccccccccccccccccccccccccccc';
const TEST_ROADMAP = Object.freeze([
  { id: 'TEST-AUTONOMY-01', title: 'Synthetic autonomy item 1', status: 'IN_PROGRESS', next: 'test', priority: 'P0' },
  { id: 'TEST-AUTONOMY-02', title: 'Synthetic autonomy item 2', status: 'PARTIAL', next: 'test', priority: 'P0' },
  { id: 'TEST-AUTONOMY-03', title: 'Synthetic autonomy item 3', status: 'PLANNED', next: 'test', priority: 'P0' },
]);
const FIRST_AUTONOMY_ID = selectNextAutonomyItem({ roadmap: TEST_ROADMAP })?.id;
const SECOND_AUTONOMY_ID = selectNextAutonomyItem({ roadmap: TEST_ROADMAP, completedIds: [FIRST_AUTONOMY_ID] })?.id;
const THIRD_AUTONOMY_ID = selectNextAutonomyItem({ roadmap: TEST_ROADMAP, completedIds: [FIRST_AUTONOMY_ID, SECOND_AUTONOMY_ID] })?.id;

async function runAutonomyRuntimeTick(env, options = {}) {
  return runAutonomyRuntimeTickRaw(env, { ...options, roadmap: TEST_ROADMAP });
}

function runtimeFixture() {
  let replies = '';
  let completions = '';
  let candidateHead = CANDIDATE_HEAD_SHA;
  const ciHeads = new Map([[4242, CANDIDATE_HEAD_SHA]]);
  const aiCalls = [];
  const fetchCalls = [];
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const fetchImpl = async (url) => {
    const target = String(url);
    fetchCalls.push(target);
    if (target.includes('teacher-bridge/replies.jsonl')) return new Response(replies, { status: 200 });
    if (target.includes('teacher-bridge/completions.jsonl')) return new Response(completions, { status: 200 });
    if (target.includes('/commits/candidate%2Fmel-clean-autonomy')) return Response.json({ sha: candidateHead });
    const exactCommitMatch = target.match(/\/commits\/([0-9a-f]{40})$/i);
    if (exactCommitMatch) return Response.json({ sha: exactCommitMatch[1].toLowerCase() });
    const ciRunMatch = target.match(/\/actions\/runs\/(\d+)/);
    if (ciRunMatch && ciHeads.has(Number(ciRunMatch[1]))) {
      return Response.json({
        name: 'full-candidate-ci',
        head_sha: ciHeads.get(Number(ciRunMatch[1])),
        head_branch: 'candidate/mel-clean-autonomy',
        status: 'completed',
        conclusion: 'success',
      });
    }
    if (target.startsWith('https://api.github.com/')) return new Response('rate-limited fixture', { status: 403 });
    if (target.startsWith('https://raw.githubusercontent.com/')) return new Response('export const fixture = true;\n// candidate technical source\n', { status: 200, headers: { etag: 'fixture-etag' } });
    return new Response('not found', { status: 404 });
  };
  const env = {
    MELITURGOS_USER: 'test',
    MEL_GITHUB_REPOSITORY: 'owner/repo',
    MEL_GITHUB_BRANCH: 'candidate/mel-clean-autonomy',
    MEL_TEACHER_BRANCH: 'candidate/mel-clean-autonomy',
    AI: {
      async run(model) {
        aiCalls.push(model);
        return { response: `FICHIERS: src/evolution/autonomy-runtime.js\nCHANGEMENTS: proposition bornée de ${model}\nREUTILISATION: étendre les composants existants; aucun second orchestrateur\nTESTS: npm test\nRISQUES: faibles\nROLLBACK: revert candidate\nCRITERES_DE_FIN: CI complète verte` };
      },
    },
  };
  return {
    env,
    repository,
    aiCalls,
    fetchCalls,
    fetchImpl,
    setReplies(value) { replies = value; },
    setCompletions(value) { completions = value; },
    setCandidateHead(value) { candidateHead = value; },
    setCiHead(runId, value) { ciHeads.set(Number(runId), value); },
    getCandidateHead() { return candidateHead; },
  };
}

test('cloud autonomy heartbeat creates P0 work, runs live Council, inspects candidate code, emits Teacher requests, and keeps a single mission pending Teacher', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(first.ok, true);
  assert.equal(first.ensured.created, true);
  assert.equal(first.job.roadmap_id, FIRST_AUTONOMY_ID);
  assert.equal(first.job.status, 'WAITING_TEACHER');
  assert.equal(first.teacher.status, 'WAITING_TEACHER');
  assert.ok(first.teacher.request_id);
  assert.ok(fixture.aiCalls.length >= 2, 'live Council must call at least two configured zero-cost models');
  assert.ok(fixture.fetchCalls.some((url) => url.includes('raw.githubusercontent.com')), 'candidate code must be inspected');
  const stored = await fixture.repository.get(first.job.id);
  assert.equal(stored.result_json.teacher_bridge.request.candidate.sha, CANDIDATE_HEAD_SHA, 'Teacher request must be bound to the exact inspected candidate HEAD');
  assert.equal(stored.result_json.teacher_bridge.request.provenance.candidate_sha, CANDIDATE_HEAD_SHA);

  const aiCallCount = fixture.aiCalls.length;
  const second = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(second.ensured.created, false, 'both modes must retain the current mission while Teacher is pending');
  assert.equal((await fixture.repository.list()).filter(job => job.requested_by === 'mel-autonomy').length, 1);
  const stillWaiting = await fixture.repository.get(first.job.id);
  assert.equal(stillWaiting.status, 'WAITING_TEACHER', 'the original Teacher request must remain tracked');
  assert.equal(fixture.aiCalls.length, aiCallCount, 'pending Teacher must not launch another Council for a second mission');
});

test('Teacher inspection stays bound to captured candidate snapshot when branch moves concurrently', async () => {
  const fixture = runtimeFixture();
  let headReads = 0;
  const movingFetch = async (url, options) => {
    const target = String(url);
    if (target.includes('/git/ref/heads/candidate/mel-clean-autonomy')) {
      headReads += 1;
      return Response.json({ object: { sha: headReads === 1 ? CANDIDATE_HEAD_SHA : NEW_CANDIDATE_HEAD_SHA } });
    }
    return fixture.fetchImpl(url, options);
  };

  const result = await runAutonomyRuntimeTick(fixture.env, {
    fetchImpl: movingFetch,
    repository: fixture.repository,
  });

  assert.equal(result.ok, true);
  assert.equal(result.job.status, 'WAITING_TEACHER');
  const stored = await fixture.repository.get(result.job.id);
  assert.equal(stored.result_json.teacher_bridge.request.candidate.sha, CANDIDATE_HEAD_SHA);
  assert.equal(stored.result_json.teacher_bridge.request.provenance.candidate_sha, CANDIDATE_HEAD_SHA);
  assert.ok(
    fixture.fetchCalls.some((url) => url.includes('?ref=' + CANDIDATE_HEAD_SHA)),
    'inspection reads must use the immutable captured candidate SHA',
  );
});

test('production Teacher inspection follows candidate HEAD when deployed main SHA differs', async () => {
  const fixture = runtimeFixture();
  const deployedMainSha = 'dddddddddddddddddddddddddddddddddddddddd';
  fixture.env.MEL_RUNTIME_ENV = 'production';
  fixture.env.MEL_DEPLOYED_GIT_BRANCH = 'release/main-dddddddd';
  fixture.env.MEL_DEPLOYED_GIT_SHA = deployedMainSha;

  const result = await runAutonomyRuntimeTick(fixture.env, {
    fetchImpl: fixture.fetchImpl,
    repository: fixture.repository,
  });

  assert.equal(result.ok, true);
  assert.equal(result.job.status, 'WAITING_TEACHER');
  assert.equal(result.teacher.status, 'WAITING_TEACHER');
  const stored = await fixture.repository.get(result.job.id);
  assert.equal(stored.result_json.teacher_bridge.request.candidate.sha, CANDIDATE_HEAD_SHA);
  assert.equal(stored.result_json.teacher_bridge.request.provenance.candidate_sha, CANDIDATE_HEAD_SHA);
  assert.equal(
    fixture.fetchCalls.some((url) => url.includes('/commits/' + deployedMainSha)),
    false,
    'production candidate inspection must not pin candidate reads to the deployed main SHA',
  );
});

test('manual main preview without MAX2 engine blocks the scheduler before Teacher or inference', async () => {
  const fixture = runtimeFixture();
  fixture.env.MEL_PREVIEW_ISOLATED = 'true';
  fixture.env.MEL_RUNTIME_ENV = 'preview';
  fixture.env.MEL_DEPLOYED_GIT_BRANCH = 'main';
  fixture.env.MEL_DEPLOYED_GIT_SHA = CANDIDATE_HEAD_SHA;

  const result = await runAutonomyRuntimeTick(fixture.env, {
    fetchImpl: fixture.fetchImpl,
    repository: fixture.repository,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'MAX1_RETIRED_MAX2_CONFIGURATION_REQUIRED');
  assert.equal(result.advanced, false);
  assert.equal(result.max2.cloudFallbackAllowed, false);
  assert.equal(result.max2.releaseAuthorized, false);
  assert.equal(fixture.fetchCalls.length, 0);
  assert.equal(fixture.aiCalls.length, 0);
  assert.equal((await fixture.repository.list()).length, 0);
});

test('manual main preview inspection pins the deployed SHA while preserving canonical candidate governance', async () => {
  const fixture = runtimeFixture();
  Object.assign(fixture.env, {
    MEL_PREVIEW_ISOLATED: 'true',
    MEL_RUNTIME_ENV: 'preview',
    MEL_DEPLOYED_GIT_BRANCH: 'main',
    MEL_DEPLOYED_GIT_SHA: CANDIDATE_HEAD_SHA,
    MEL_AUTONOMY_ENGINE: 'MAX2_ONLY',
    MEL_MAX2_RUNTIME_ENABLED: 'true',
    MEL_MAX2_LOCAL_RUNTIME_ENABLED: 'true',
    MEL_INFERENCE: 'local-pc',
  });
  // An isolated, synthetic owner-chat inspection tests the shared inspection
  // helper, not the canonical scheduler or its separate local admission fence.
  const job = await fixture.repository.create({
    id: 'preview-inspection-fixture',
    requested_by: 'owner-chat',
    goal: 'Inspect the deployed preview revision',
  });
  const teacher = await prepareAutonomyTeacherRequest({
    env: fixture.env,
    repository: fixture.repository,
    job,
    fetchImpl: fixture.fetchImpl,
    minimalInspection: true,
  });
  assert.equal(teacher.status, 'WAITING_TEACHER');
  const stored = await fixture.repository.get(job.id);
  assert.equal(stored.result_json.teacher_bridge.request.candidate.branch, 'candidate/mel-clean-autonomy');
  assert.equal(stored.result_json.teacher_bridge.request.candidate.sha, CANDIDATE_HEAD_SHA);
  assert.ok(fixture.fetchCalls.some(url => url.includes(`/commits/${CANDIDATE_HEAD_SHA}`)),
    'manual main preview must verify the immutable deployed SHA');
  assert.equal(fixture.aiCalls.length, 0);
});

test('cloud autonomy heartbeat consumes the matching canonical GitHub Teacher reply and resumes the same job', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.ok(first.teacher?.request_id);
  fixture.setReplies(JSON.stringify({
    kind: 'TEACHER_REPLY',
    request_id: first.teacher.request_id,
    target_sha: CANDIDATE_HEAD_SHA,
    verdict: 'APPROVE_PLAN',
    feedback: 'Proceed with the smallest candidate-only implementation and tests.',
  }));
  const resumed = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(resumed.reconciliation.applied.length, 1);
  assert.equal(resumed.reconciliation.applied[0].request_id, first.teacher.request_id);
  assert.equal(resumed.job.id, first.job.id);
  assert.equal(resumed.job.status, 'TEACHER_APPROVED');
});

test('[Codex] actual runtime keeps an existing Gmail objective waiting when exact full CI is absent, without Mentor code generation', async () => {
  const fixture = runtimeFixture();
  const roadmap = [{ id: 'MEL-FOUNDER-01', title: 'Prouver une lecture Gmail', status: 'IN_PROGRESS', next: 'lecture Gmail en production', priority: 'P0' }];
  const fetchImpl=async (url, init)=>String(url).includes('/actions/workflows/full-candidate-ci.yml/runs')
    ? Response.json({workflow_runs:[]}) : fixture.fetchImpl(url,init);
  const options = { roadmap, repository: fixture.repository, fetchImpl };
  const first = await runAutonomyRuntimeTickRaw(fixture.env, options);
  assert.ok(first.teacher?.request_id);
  fixture.setReplies(JSON.stringify({ kind: 'TEACHER_REPLY', request_id: first.teacher.request_id,
    target_sha: CANDIDATE_HEAD_SHA, verdict: 'APPROVE_PLAN', feedback: 'Vérifier l’existant sans nouveau code.' }));
  fixture.env.AI.run = async () => ({ response: [
    'DECISION: VERIFY_EXISTING', 'LIVE_CHECKS: gmail.messages.search',
    'FICHIERS: src/capabilities/google-workspace-capabilities.js', 'CHANGEMENTS: aucun, capacité existante',
    'REUTILISATION: CapabilityBus canonique', 'TESTS: lecture Gmail réelle et CI exacte',
    'RISQUES: preuve absente', 'ROLLBACK: aucun changement', 'CRITERES_DE_FIN: preuve réelle puis Council',
  ].join('\n') });
  const result = await runAutonomyRuntimeTickRaw(fixture.env, options);
  assert.equal(result.implementation.status, 'VERIFY_EXISTING');
  assert.equal(result.bridge_preparation.status, 'AWAITING_LIVE_EVIDENCE');
  const stored = await fixture.repository.get(first.job.id);
  assert.equal(stored.result_json.implementation_proposal.objective_assessment, 'ALREADY_IMPLEMENTED_UNVERIFIED');
  assert.equal(stored.status, 'TEACHER_APPROVED');
  assert.equal(stored.result_json.verify_existing.code, 'FULL_CANDIDATE_CI_REQUIRED');
  assert.equal(stored.result_json.bridge_preparation, undefined);
  assert.equal(stored.result_json.autonomy_completion, undefined);
  assert.equal(stored.files_json.length, 0);
  assert.equal(result.progress.waiting_external, true);
});

test('stale Teacher approval is archived and requeued for a fresh Council and exact-SHA review', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  const firstRequestId = first.teacher.request_id;
  assert.ok(firstRequestId);

  fixture.setReplies(JSON.stringify({
    kind: 'TEACHER_REPLY',
    request_id: firstRequestId,
    target_sha: CANDIDATE_HEAD_SHA,
    verdict: 'APPROVE_PLAN',
    feedback: 'Proceed only on the reviewed candidate SHA.',
  }));
  fixture.setCandidateHead(NEW_CANDIDATE_HEAD_SHA);
  const oldJob = await fixture.repository.get(first.job.id);
  await fixture.repository.update(first.job.id, { result_json: { ...oldJob.result_json,
    bridge_preparation: { status: 'READY', candidate_sha: CANDIDATE_HEAD_SHA },
    bridge_preparation_diagnostic: { status: 'READY', observed_at: '2026-01-01T00:00:00Z' },
  } });

  const stale = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(stale.reconciliation.applied.length, 1);
  assert.equal(stale.implementation.status, 'NOT_READY');
  assert.equal(stale.implementation.code, 'TEACHER_APPROVAL_CANDIDATE_SHA_STALE');
  assert.equal(stale.job.id, first.job.id);
  assert.equal(stale.job.status, 'QUEUED');

  const requeued = await fixture.repository.get(first.job.id);
  assert.equal(requeued.status, 'QUEUED');
  assert.equal(requeued.result_json.teacher_bridge, null);
  assert.equal(requeued.result_json.bridge_preparation.status, 'NOT_READY');
  assert.equal(requeued.result_json.bridge_preparation_diagnostic, undefined);
  assert.equal(requeued.result_json.bridge_preparation_diagnostic_history.at(-1).status, 'READY');
  assert.equal(requeued.result_json.implementation_proposal, undefined);
  assert.equal(requeued.result_json.implementation_planning_diagnostic.code, 'TEACHER_APPROVAL_CANDIDATE_SHA_STALE');
  assert.equal(requeued.result_json.teacher_bridge_history.length, 1);
  assert.equal(requeued.result_json.teacher_bridge_history[0].review.request_id, firstRequestId);
  assert.equal(requeued.result_json.last_teacher_review.request_id, firstRequestId);
  assert.equal(requeued.plan_json.preflight, null);
  assert.equal(requeued.plan_json.revision.reason, 'TEACHER_APPROVAL_CANDIDATE_SHA_STALE');

  assert.equal(requeued.result_json.autonomy_queue_pass.passive, true);
  assert.equal(requeued.result_json.autonomy_queue_pass.round, 2);
  fixture.setReplies('');
  // Fresh roadmap missions are selected before this stale revision's second turn.
  const second = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(second.job.roadmap_id, SECOND_AUTONOMY_ID);
  assert.equal((await fixture.repository.get(first.job.id)).status, 'QUEUED');
  await fixture.repository.update(second.job.id, { status: 'COMPLETED' });
  const third = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(third.job.roadmap_id, THIRD_AUTONOMY_ID);
  await fixture.repository.update(third.job.id, { status: 'COMPLETED' });
  const refreshed = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(refreshed.job.id, first.job.id);
  assert.equal(refreshed.job.status, 'WAITING_TEACHER');
  assert.ok(refreshed.teacher?.request_id);
  assert.notEqual(refreshed.teacher.request_id, firstRequestId);
  const freshStored = await fixture.repository.get(first.job.id);
  assert.equal(freshStored.result_json.teacher_bridge.request.candidate.sha, NEW_CANDIDATE_HEAD_SHA);
  assert.equal(freshStored.result_json.teacher_bridge.request.provenance.revision_of, firstRequestId);
});

test('planner failure persists only a sanitized diagnostic code for later runtime inspection', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  fixture.setReplies(JSON.stringify({
    kind: 'TEACHER_REPLY',
    request_id: first.teacher.request_id,
    target_sha: CANDIDATE_HEAD_SHA,
    verdict: 'APPROVE_PLAN',
    feedback: 'Proceed on candidate only.',
  }));
  fixture.env.AI.run = async () => {
    const error = new Error('Bearer private-token-must-never-be-persisted');
    error.code = 'ALL_PROVIDERS_FAILED';
    throw error;
  };

  const resumed = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(resumed.job.status, 'TEACHER_APPROVED');
  assert.equal(resumed.implementation.status, 'NOT_READY');
  assert.equal(resumed.implementation.code, 'ALL_PROVIDERS_FAILED');
  const stored = await fixture.repository.get(first.job.id);
  assert.equal(stored.result_json.implementation_planning_diagnostic.status, 'NOT_READY');
  assert.equal(stored.result_json.implementation_planning_diagnostic.code, 'ALL_PROVIDERS_FAILED');
  assert.equal(resumed.progress.waiting_external, true, 'persisted provider failure must not hot-chain');
  assert.equal(resumed.progress.block_reason, 'ALL_PROVIDERS_FAILED');
  assert.equal(resumed.progress.provider_wait_phase, 'implementation');
  assert.equal(resumed.progress.provider_wait_reason, 'ALL_PROVIDERS_FAILED');
  assert.equal(resumed.progress.provider_retry_after, stored.result_json.autonomy_deferral.retry_after);
  assert.equal(resumed.progress.provider_wait_attempts, 1);
  assert.equal(JSON.stringify(stored.result_json).includes('private-token-must-never-be-persisted'), false);
});

test('NEEDS_CHANGES queues the revision passively and renews Council only on second tour', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  const firstRequestId = first.teacher.request_id;
  fixture.setReplies(JSON.stringify({
    kind: 'TEACHER_REPLY', request_id: firstRequestId,
    target_sha: CANDIDATE_HEAD_SHA, verdict: 'NEEDS_CHANGES',
    feedback: 'Inspect the completion reconciler and revise the plan.',
  }));
  const revised = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(revised.reconciliation.applied.length, 1);
  const stored = await fixture.repository.get(first.job.id);
  assert.equal(stored.status, 'QUEUED');
  assert.equal(stored.result_json.autonomy_queue_pass.passive, true);
  assert.equal(stored.result_json.teacher_bridge_history.length, 1);
  assert.equal(stored.result_json.last_teacher_review.request_id, firstRequestId);
  assert.equal(revised.job.roadmap_id, SECOND_AUTONOMY_ID, 'the fresh second item outranks the requeued revision');
  fixture.setReplies('');
  await fixture.repository.update(revised.job.id, { status: 'COMPLETED' });
  const third = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(third.job.roadmap_id, THIRD_AUTONOMY_ID);
  await fixture.repository.update(third.job.id, { status: 'COMPLETED' });
  const secondPass = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(secondPass.job.id, first.job.id);
  assert.equal(secondPass.job.status, 'WAITING_TEACHER');
  assert.notEqual(secondPass.teacher.request_id, firstRequestId);
  assert.equal((await fixture.repository.get(first.job.id)).result_json.teacher_bridge.request.provenance.revision_of, firstRequestId);
});

test('Teacher REJECT terminates only the rejected item and immediately moves autonomy to the next safe roadmap item', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  fixture.setReplies(JSON.stringify({
    kind: 'TEACHER_REPLY',
    request_id: first.teacher.request_id,
    target_sha: CANDIDATE_HEAD_SHA,
    verdict: 'REJECT',
    feedback: 'This plan must not be implemented.',
  }));

  const advanced = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  const rejected = await fixture.repository.get(first.job.id);
  assert.equal(rejected.status, 'FAILED');
  assert.equal(rejected.result_json.autonomy_blocked, true);
  assert.notEqual(advanced.job.id, first.job.id);
  assert.equal(advanced.job.roadmap_id, SECOND_AUTONOMY_ID);
  assert.equal(advanced.job.status, 'WAITING_TEACHER');
});

test('verified completion closes the approved job and releases the next roadmap job in the same heartbeat', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  const requestId = first.teacher.request_id;

  fixture.setReplies(JSON.stringify({
    kind: 'TEACHER_REPLY',
    request_id: requestId,
    target_sha: CANDIDATE_HEAD_SHA,
    verdict: 'APPROVE_PLAN',
    feedback: 'Proceed on candidate only.',
  }));
  const approved = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(approved.job.id, first.job.id);
  assert.equal(approved.job.status, 'TEACHER_APPROVED');

  fixture.setCompletions(JSON.stringify({
    kind: 'MEL_WORK_COMPLETION',
    status: 'COMPLETED',
    job_id: first.job.id,
    request_id: requestId,
    candidate_sha: CANDIDATE_HEAD_SHA,
    candidate_branch: 'candidate/mel-clean-autonomy',
    ci_run_id: 4242,
    tests: [
      { name: 'targeted', passed: true },
      { name: 'full-candidate-ci', passed: true },
    ],
    summary: 'Candidate work completed and CI verified.',
    created_at: new Date().toISOString(),
  }));

  const advanced = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  assert.equal(advanced.completions.completed.length, 1);
  assert.equal(advanced.completions.completed[0].job_id, first.job.id);
  assert.notEqual(advanced.job.id, first.job.id, 'the supervisor must not idle on the completed job');
  assert.equal(advanced.job.roadmap_id, SECOND_AUTONOMY_ID);
  assert.equal(advanced.job.status, 'WAITING_TEACHER');
  assert.ok(advanced.teacher?.request_id, 'the next job should reach Teacher review in the same heartbeat');

  const finished = await fixture.repository.get(first.job.id);
  assert.equal(finished.status, 'COMPLETED');
  assert.equal(finished.result_json.autonomy_completion.status, 'VERIFIED');
});

test('GEN2-17 completes three supervised cycles: stale SHA revision returns only after first tour', async () => {
  const fixture = runtimeFixture();
  const completed = [];
  const tick = () => runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  const approve = async (work, sha) => {
    const requestId=work.teacher?.request_id;
    assert.ok(requestId);
    fixture.setReplies(JSON.stringify({kind:'TEACHER_REPLY',request_id:requestId,
      target_sha:sha,verdict:'APPROVE_PLAN',feedback:'Exact SHA only.'}));
    const approved=await tick();
    assert.equal(approved.job.id,work.job.id);
    assert.equal(approved.job.status,'TEACHER_APPROVED');
    return requestId;
  };
  const complete = async (work, requestId, sha, runId) => {
    fixture.setCompletions(JSON.stringify({kind:'MEL_WORK_COMPLETION',status:'COMPLETED',
      job_id:work.job.id,request_id:requestId,candidate_sha:sha,
      candidate_branch:'candidate/mel-clean-autonomy',ci_run_id:runId,
      tests:[{name:'targeted',passed:true},{name:'full-candidate-ci',passed:true}],
      summary:'CI verified.',created_at:new Date().toISOString()}));
    const result=await tick();
    assert.equal(result.completions.completed.length,1);
    const persisted=await fixture.repository.get(work.job.id);
    assert.equal(persisted.status,'COMPLETED');
    assert.equal(persisted.result_json.autonomy_completion.candidate_sha,sha);
    completed.push({id:work.job.roadmap_id,sha,runId});
    fixture.setCompletions('');
    return result;
  };
  const first=await tick();
  assert.equal(first.job.roadmap_id,FIRST_AUTONOMY_ID);
  const firstReq=await approve(first,CANDIDATE_HEAD_SHA);
  const secondInitial=await complete(first,firstReq,CANDIDATE_HEAD_SHA,4242);
  assert.equal(secondInitial.job.roadmap_id,SECOND_AUTONOMY_ID);
  const staleReq=secondInitial.teacher.request_id;
  fixture.setCandidateHead(NEW_CANDIDATE_HEAD_SHA);
  fixture.setReplies(JSON.stringify({kind:'TEACHER_REPLY',request_id:staleReq,
    target_sha:CANDIDATE_HEAD_SHA,verdict:'APPROVE_PLAN',feedback:'Old SHA.'}));
  const stale=await tick();
  assert.equal(stale.job.id,secondInitial.job.id);
  assert.equal(stale.job.status,'QUEUED');
  assert.equal(stale.implementation.code,'TEACHER_APPROVAL_CANDIDATE_SHA_STALE');
  assert.equal((await fixture.repository.get(stale.job.id)).result_json.autonomy_queue_pass.passive,true);

  fixture.setReplies('');
  fixture.setCandidateHead(THIRD_CANDIDATE_HEAD_SHA);
  const third=await tick();
  assert.equal(third.job.roadmap_id,THIRD_AUTONOMY_ID,'untouched third item has first-turn priority');
  fixture.setCiHead(4244,THIRD_CANDIDATE_HEAD_SHA);
  const thirdReq=await approve(third,THIRD_CANDIDATE_HEAD_SHA);
  const secondPass=await complete(third,thirdReq,THIRD_CANDIDATE_HEAD_SHA,4244);
  assert.equal(secondPass.job.id,secondInitial.job.id);
  assert.equal(secondPass.job.status,'WAITING_TEACHER');
  assert.notEqual(secondPass.teacher.request_id,staleReq);
  assert.equal((await fixture.repository.get(secondPass.job.id)).result_json.autonomy_queue_pass.passive,false);
  fixture.setCiHead(4243,THIRD_CANDIDATE_HEAD_SHA);
  const secondReq=await approve(secondPass,THIRD_CANDIDATE_HEAD_SHA);
  await complete(secondPass,secondReq,THIRD_CANDIDATE_HEAD_SHA,4243);
  assert.deepEqual(completed.map(x=>x.id),[FIRST_AUTONOMY_ID,THIRD_AUTONOMY_ID,SECOND_AUTONOMY_ID]);
  assert.deepEqual(completed.map(x=>x.sha),[CANDIDATE_HEAD_SHA,THIRD_CANDIDATE_HEAD_SHA,THIRD_CANDIDATE_HEAD_SHA]);
  assert.equal(new Set(completed.map(x=>x.id)).size,3);
  assert.ok(fixture.aiCalls.length>=6,'each completed cycle requires independently invoked Council models');
});

test('cloud autonomy heartbeat rejects a non-candidate Teacher branch fail-closed', async () => {
  const fixture = runtimeFixture();
  fixture.env.MEL_TEACHER_BRANCH = 'main';
  await assert.rejects(
    () => runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository }),
    (error) => error?.code === 'AUTONOMY_BRANCH_NOT_CANDIDATE' || error?.code === 'TEACHER_BRANCH_NOT_CANDIDATE',
  );
});

test('cloud autonomy heartbeat rejects divergent canonical and Teacher candidate branches fail-closed', async () => {
  const fixture = runtimeFixture();
  fixture.env.MEL_GITHUB_BRANCH = 'candidate/mel-clean-autonomy';
  fixture.env.MEL_TEACHER_BRANCH = 'candidate/divergent-teacher-test';
  await assert.rejects(
    () => runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository }),
    (error) => error?.code === 'AUTONOMY_CANDIDATE_BRANCH_DIVERGENCE',
  );
});

test('GEN2-42 minimal inspection skips code search and caps file reads before Teacher handoff', async () => {
  const candidateSha = 'c'.repeat(40);
  const repo = new D1DevJobRepository(null, { memoryStore: new Map() });
  const created = await repo.create({
    id: `minimal-inspection-${crypto.randomUUID()}`,
    requested_by: 'mel-autonomy',
    goal: 'Bound GEN2-42 Teacher inspection',
    optional_context: {
      roadmap_id: 'GEN2-42',
      source: 'ecosystem-watch',
      inspection_paths: [
        'src/evaluation/capability-watch-runtime.js',
        'src/evolution/autonomy-runtime-core.js',
        'src/roadmap/master-roadmap.js',
        'src/index.js',
      ],
    },
  });
  const job = await repo.update(created.id, {
    status: 'COUNCIL_COMPLETE',
    plan_json: {
      preflight: {
        stage: 'AI_STATE_OF_PLAY_COMPLETE',
        council: completeTeacherCouncil({ targetSha: candidateSha }),
      },
    },
  });

  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/git/ref/heads/')) return Response.json({ object: { sha: candidateSha } });
    if (target.includes('/branches/')) return Response.json({ commit: { sha: candidateSha } });
    if (target.includes('/contents/')) {
      return Response.json({
        path: decodeURIComponent(target.split('/contents/')[1].split('?')[0]),
        sha: 'd'.repeat(40),
        content: Buffer.from('export const ok = true;').toString('base64'),
        encoding: 'base64',
      });
    }
    if (target.includes('/search/code')) throw new Error('minimal inspection must not search code');
    return new Response('not found', { status: 404 });
  };

  const state = await prepareAutonomyTeacherRequest({
    env: {
      MEL_GITHUB_REPOSITORY: 'owner/repo',
      MEL_GITHUB_BRANCH: 'candidate/mel-clean-autonomy',
      MEL_TEACHER_BRANCH: 'candidate/mel-clean-autonomy',
    },
    repository: repo,
    job,
    fetchImpl,
    minimalInspection: true,
  });

  assert.equal(state.status, 'WAITING_TEACHER');
  assert.match(state.request.request_id, /.+/);
  assert.equal(calls.some(url => url.includes('/search/code')), false);
  assert.ok(calls.filter(url => url.includes('/contents/')).length <= 3);
});

test('[Codex] runtime reports an unavailable CI lookup instead of inventing a missing green run', async () => {
  const fixture = runtimeFixture();
  const roadmap = [{ id: 'MEL-FOUNDER-01', title: 'Prouver une lecture Gmail', status: 'IN_PROGRESS', next: 'lecture Gmail en production', priority: 'P0' }];
  const fetchImpl=async (url, init)=>String(url).includes('/actions/workflows/full-candidate-ci.yml/runs')
    ? Response.json({message:'rate limited'},{status:403}) : fixture.fetchImpl(url,init);
  const options = { roadmap, repository: fixture.repository, fetchImpl };
  const first = await runAutonomyRuntimeTickRaw(fixture.env, options);
  assert.ok(first.teacher?.request_id);
  fixture.setReplies(JSON.stringify({ kind: 'TEACHER_REPLY', request_id: first.teacher.request_id,
    target_sha: CANDIDATE_HEAD_SHA, verdict: 'APPROVE_PLAN', feedback: 'Vérifier l’existant sans nouveau code.' }));
  fixture.env.AI.run = async () => ({ response: [
    'DECISION: VERIFY_EXISTING', 'LIVE_CHECKS: gmail.messages.search',
    'FICHIERS: src/capabilities/google-workspace-capabilities.js', 'CHANGEMENTS: aucun, capacité existante',
    'REUTILISATION: CapabilityBus canonique', 'TESTS: lecture Gmail réelle et CI exacte',
    'RISQUES: preuve absente', 'ROLLBACK: aucun changement', 'CRITERES_DE_FIN: preuve réelle puis Council',
  ].join('\n') });
  const result = await runAutonomyRuntimeTickRaw(fixture.env, options);
  assert.equal(result.implementation.status, 'VERIFY_EXISTING');
  assert.equal(result.bridge_preparation.status, 'AWAITING_LIVE_EVIDENCE');
  const stored = await fixture.repository.get(first.job.id);
  assert.equal(stored.result_json.implementation_proposal.objective_assessment, 'ALREADY_IMPLEMENTED_UNVERIFIED');
  assert.equal(stored.status, 'TEACHER_APPROVED');
  assert.equal(stored.result_json.verify_existing.code, 'FULL_CANDIDATE_CI_LOOKUP_FAILED_HTTP_403');
  assert.equal(stored.result_json.bridge_preparation, undefined);
  assert.equal(stored.result_json.autonomy_completion, undefined);
  assert.equal(stored.files_json.length, 0);
  assert.equal(result.progress.waiting_external, true);
});


test('focused runtime returns progress after Teacher preparation without a missing candidate CI array', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  const { runAutonomyRuntimeTick: runFocused } = await import('../src/evolution/autonomy-runtime-core.js');
  const focused = await runFocused(fixture.env, {
    fetchImpl: fixture.fetchImpl, repository: fixture.repository, roadmap: TEST_ROADMAP, onlyJobId: first.job.id,
  });
  assert.equal(focused.candidate_ci.skipped, 'FOCUSED_JOB');
  assert.deepEqual(focused.candidate_ci.repaired, []);
  assert.equal(focused.job.id, first.job.id);
  assert.equal(focused.job.status, 'WAITING_TEACHER');
  assert.ok(Array.isArray(focused.progress.events));
});


test('retired Council is not invoked and missing runtime continuity proof waits without consuming failure retries', async () => {
  const fixture = runtimeFixture();
  const providerCalls=[];
  fixture.env.AI.run = async (_model,input) => { providerCalls.push(JSON.stringify(input)); throw new Error('provider offline fixture'); };
  const { runAutonomyRuntimeTick: runCore } = await import('../src/evolution/autonomy-runtime-core.js');
  const options={ fetchImpl: fixture.fetchImpl, repository: fixture.repository, roadmap: TEST_ROADMAP };
  const tick = await runCore(fixture.env, options);
  assert.equal(tick.progress.block_reason,'RUNTIME_WORK_DAG_PROOF_NOT_COMPLETED');
  assert.equal(tick.progress.waiting_external,true);
  assert.equal(tick.progress.completed_roadmap_items,0);
  assert.ok(providerCalls.length>0,'the retained continuity proof is attempted');
  assert.ok(providerCalls.every(call=>call.includes('Runtime continuity proof')&&!/council/i.test(call)),'only the retained proof, never Council, invokes a provider');
  const jobs=await fixture.repository.list();
  assert.equal(jobs.length,1);
  const pending=jobs[0];
  assert.equal(pending.status,'WAITING_TEACHER');
  assert.equal(pending.result_json.runtime_retry,undefined);
  assert.equal(pending.result_json.autonomy_deferral,undefined);
  const teacher=pending.result_json.teacher_bridge;
  assert.equal(teacher.status,'WAITING_TEACHER');
  assert.equal(teacher.request.target_sha,CANDIDATE_HEAD_SHA);
  assert.equal(teacher.request.council.development_allowed,false);
  assert.equal(teacher.request.council.code,'COUNCIL_REMOVED');
  assert.equal(teacher.review,null);
  assert.equal(pending.result_json.implementation_proposal,undefined);
  assert.equal(pending.result_json.autonomy_completion,undefined);
  const resumed=await runCore(fixture.env,options);
  assert.equal(resumed.job.id,pending.id);
  const after=await fixture.repository.get(pending.id);
  assert.equal(after.result_json.teacher_bridge.request.request_id,teacher.request.request_id);
  assert.equal(after.result_json.runtime_retry,undefined);
  assert.ok(providerCalls.every(call=>call.includes('Runtime continuity proof')&&!/council/i.test(call)));
});


test('a stalled GitHub inspection is aborted and cannot enqueue a late Teacher request',async()=>{
  const fixture=runtimeFixture();
  const first=await runAutonomyRuntimeTick(fixture.env,{fetchImpl:fixture.fetchImpl,repository:fixture.repository});
  const previous=await fixture.repository.get(first.job.id);
  const job=await fixture.repository.create({id:'inspection-timeout',requested_by:'owner-chat',goal:'inspect existing code'});
  await fixture.repository.update(job.id,{plan_json:{preflight:previous.plan_json.preflight}});
  fixture.env.MEL_AUTONOMY_INSPECTION_BUDGET_MS=20;
  let calls=0,signal;
  await assert.rejects(prepareAutonomyTeacherRequest({env:fixture.env,repository:fixture.repository,job,fetchImpl:async(_url,options)=>{calls++;signal=options.signal;return new Promise(()=>{});}}),{code:'CODE_INSPECTION_TIMEOUT'});
  assert.equal(calls,1);assert.equal(signal.aborted,true);
  assert.equal((await fixture.repository.get(job.id)).result_json?.teacher_bridge,undefined);
});


test('real Workers AI model identifiers survive independent runtime continuity proof without new Council history',async()=>{
  const fixture=runtimeFixture();
  const {runAutonomyRuntimeTick:runCore}=await import('../src/evolution/autonomy-runtime-core.js');
  const tick=await runCore(fixture.env,{fetchImpl:fixture.fetchImpl,repository:fixture.repository,roadmap:TEST_ROADMAP});
  const [job]=await fixture.repository.list();
  assert.equal(tick.runtime_proof.status,'VERIFIED');
  const proof=job.result_json.autonomy_proofs.work_dag_resume;
  assert.equal(proof.target_job_id,job.id);
  assert.ok(proof.provider_model_identities.length>=2);
  assert.ok(proof.provider_model_identities.some(row=>row.model==='@cf/openai/gpt-oss-120b'));
  assert.ok(proof.provider_model_identities.every(row=>fixture.aiCalls.includes(row.model)));
  assert.equal(job.result_json.council_model_attempts,undefined);
  assert.equal(job.result_json.council_model_exclusions,undefined);
  assert.equal(job.result_json.autonomy_completion,undefined);
});

test('first mission keeps the independent proof reservation during provider cooldown, then resumes on expiry', async () => {
  const fixture=runtimeFixture();
  let providerCalls=0;
  fixture.env.AI.run=async()=>{providerCalls++;throw new Error('fixture outage')};
  const {runAutonomyRuntimeTick:runCore}=await import('../src/evolution/autonomy-runtime-core.js');
  const options={fetchImpl:fixture.fetchImpl,repository:fixture.repository,roadmap:TEST_ROADMAP};
  const first=await runCore(fixture.env,options);
  assert.equal(first.progress.block_reason,'RUNTIME_WORK_DAG_PROOF_NOT_COMPLETED');
  const [persisted]=await fixture.repository.list();
  const reservation=persisted.result_json.runtime_work_proof_attempt;
  const calls=providerCalls;
  assert.ok(calls>0);
  assert.ok(reservation.retry_after>Date.now());
  assert.equal(persisted.result_json.autonomy_proofs,undefined);
  const cooldown=await runCore(fixture.env,options);
  assert.equal(cooldown.runtime_proof.code,'RUNTIME_WORK_DAG_PROOF_COOLDOWN');
  assert.equal(cooldown.runtime_proof.retry_after,reservation.retry_after);
  assert.equal(providerCalls,calls,'do not invoke any proof provider again during cooldown');
  const waiting=await fixture.repository.get(persisted.id);
  assert.deepEqual(waiting.result_json.runtime_work_proof_attempt,reservation);
  assert.equal(waiting.status,'WAITING_TEACHER');
  assert.equal(waiting.result_json.council_model_attempts,undefined);
  fixture.env.AI.run=async()=>({response:'Runtime recovery fixture verified'});
  const realNow=Date.now;
  try{
    Date.now=()=>reservation.retry_after+1;
    const recovered=await runCore(fixture.env,options);
    assert.equal(recovered.job.id,persisted.id);
    assert.equal(recovered.job.status,'WAITING_TEACHER');
    assert.equal(recovered.runtime_proof.status,'VERIFIED');
    const final=await fixture.repository.get(persisted.id);
    assert.equal(final.result_json.autonomy_proofs.work_dag_resume.target_job_id,persisted.id);
    assert.equal(final.result_json.autonomy_completion,undefined);
    assert.equal(final.result_json.teacher_bridge.request.request_id,waiting.result_json.teacher_bridge.request.request_id);
    assert.equal((await fixture.repository.list()).length,1);
  }finally{Date.now=realNow;}
});

test('MEL-MANIFEST-01 enters independent Teacher review without a second job or false completion', async () => {
  const fixture = runtimeFixture();
  const manifesto = [{
    id: 'MEL-MANIFEST-01',
    title: 'Tenir le compte des cinq priorités du manifeste',
    status: 'PLANNED',
    next: 'Associer les priorités 0 à 4 à leurs preuves d’exécution réelles.',
    priority: 'P1',
  }];
  const first = await runAutonomyRuntimeTickRaw(fixture.env, {
    fetchImpl: fixture.fetchImpl, repository: fixture.repository, roadmap: manifesto,
  });
  assert.equal(first.ok, true);
  assert.equal(first.ensured.created, true);
  assert.equal(first.job?.roadmap_id, 'MEL-MANIFEST-01');
  assert.equal(first.job?.status, 'WAITING_TEACHER');
  const original = await fixture.repository.get(first.job.id);
  assert.equal(original.plan_json.preflight.stage,'INDEPENDENT_AUTHORIZATION_REQUIRED');
  assert.equal(original.plan_json.preflight.development_allowed,false);
  assert.equal(original.plan_json.preflight.provider_invocation_attempted,false);
  assert.equal(original.result_json.teacher_bridge.request.council.code,'COUNCIL_REMOVED');
  assert.equal(original.result_json.teacher_bridge.status, 'WAITING_TEACHER');
  assert.equal(original.result_json.autonomy_completion, undefined,
    'independent review request never claims actual manifesto acceptance');
  const second = await runAutonomyRuntimeTickRaw(fixture.env, {
    fetchImpl: fixture.fetchImpl, repository: fixture.repository, roadmap: manifesto,
  });
  assert.equal(second.ensured.created, false);
  assert.equal((await fixture.repository.list()).length, 1,
    'the same Manifest mission remains pending external Teacher review');
});

// MEL-FOUNDER-02: three ticks resume the same identifier and persisted step,
// release the lease each time, and tell a no-progress tick from a success.
test('three ticks resume the same job and step, release the lease and distinguish no progress from success', async () => {
  const { autonomyTickOutcome } = await import('../src/evolution/autonomy-runtime-core.js');
  const { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease } = await import('../src/evolution/autonomy-runtime-lease.js');
  const fixture = runtimeFixture();
  const runtimeLeaseStore = new Map();
  const ticks = [];
  for (let i = 0; i < 3; i += 1) {
    ticks.push(await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository, runtimeLeaseStore }));
    const probe = await tryAcquireAutonomyRuntimeLease({ owner: 'probe-' + i, memoryStore: runtimeLeaseStore });
    assert.equal(probe.acquired, true, `tick ${i + 1} released the lease`);
    assert.equal(await releaseAutonomyRuntimeLease({ owner: 'probe-' + i, memoryStore: runtimeLeaseStore }), true);
  }
  const ids = ticks.map(tick => tick.progress.job_id);
  assert.ok(ids[0]);
  assert.deepEqual(ids, [ids[0], ids[0], ids[0]], 'the same identifier is resumed');
  assert.deepEqual(ticks.map(tick => tick.progress.job_status), ['WAITING_TEACHER', 'WAITING_TEACHER', 'WAITING_TEACHER']);
  assert.equal((await fixture.repository.list()).length, 1, 'no duplicate job');
  assert.equal(ticks[0].progress.outcome, 'ADVANCED');
  assert.deepEqual(ticks.slice(1).map(tick => [tick.progress.advanced, tick.progress.outcome]), [[false, 'WAITING_EXTERNAL'], [false, 'WAITING_EXTERNAL']]);
  assert.equal(autonomyTickOutcome({ advanced: false, waitingExternal: false }), 'NO_PROGRESS');
  assert.equal(autonomyTickOutcome({ advanced: false, workRemaining: false }), 'IDLE_COMPLETE');
});

test('READY_FOR_REVIEW with accepted Bridge receipt waits for exact-SHA CI and Council instead of spinning MAX', async () => {
  const fixture = runtimeFixture();
  const job = await fixture.repository.create({
    id: 'mel-autonomy-mel-audit-04-reviewed',
    requested_by: 'mel-autonomy',
    goal: '[TEST-AUTONOMY-01] Candidate implementation pending Council',
    optional_context: { roadmap_id: FIRST_AUTONOMY_ID, priority: 'P0', source: 'autonomy-supervisor' },
  });
  await fixture.repository.update(job.id, {
    status: 'READY_FOR_REVIEW',
    candidate_branch: 'candidate/mel-clean-autonomy',
    result_json: {
      teacher_bridge: { status: 'ANSWERED', request: { request_id: 'reviewed-1' }, review: { verdict: 'APPROVE_PLAN', development_allowed: true } },
      dev_bridge: { status: 'READY_FOR_REVIEW', needs_repair: false, candidate_sha: CANDIDATE_HEAD_SHA },
    },
  });
  const tick = await runAutonomyRuntimeTick(fixture.env, { repository: fixture.repository, fetchImpl: fixture.fetchImpl });
  assert.equal(tick.ok, true);
  assert.equal(tick.progress.job_id, job.id);
  assert.equal(tick.progress.job_status, 'READY_FOR_REVIEW');
  assert.equal(tick.progress.advanced, false);
  assert.equal(tick.progress.work_remaining, true);
  assert.equal(tick.progress.waiting_external, true);
  assert.equal(tick.progress.block_reason, 'CANDIDATE_CI_COUNCIL_REVIEW_PENDING');
  assert.equal((await fixture.repository.list()).length, 1, 'pending review cannot admit a different mission');
  assert.equal((await fixture.repository.get(job.id)).status, 'READY_FOR_REVIEW', 'waiting cannot fabricate completion');
});

test('a verification veto repairs the same goal with a fresh code proposal, never an executor replay of rejected evidence', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env, { fetchImpl: fixture.fetchImpl, repository: fixture.repository });
  const before = await fixture.repository.get(first.job.id);
  await fixture.repository.update(before.id, { status:'REPAIR_REQUIRED', result_json:{...before.result_json,
    teacher_bridge:{...before.result_json.teacher_bridge,status:'ANSWERED',review:{request_id:first.teacher.request_id,
      target_sha:CANDIDATE_HEAD_SHA,verdict:'APPROVE_PLAN',development_allowed:true}},
    implementation_proposal:{status:'VERIFY_EXISTING',teacher_request_id:first.teacher.request_id,candidate_sha:CANDIDATE_HEAD_SHA},
    dev_bridge:null, council_review:{decision:'REJECTED',mode:'VERIFY_EXISTING',head:CANDIDATE_HEAD_SHA,
      repair_required:false,verification_repair_required:true,objections:['Add the missing acceptance regression']},
  } });
  const { runAutonomyRuntimeTick: coreTick } = await import('../src/evolution/autonomy-runtime-core.js');
  await coreTick(fixture.env, { fetchImpl:fixture.fetchImpl,repository:fixture.repository,roadmap:TEST_ROADMAP,maxAutonomy:true,onlyJobId:before.id,repairOnly:true });
  const after=await fixture.repository.get(before.id);
  assert.equal(after.goal,before.goal);
  assert.equal(after.result_json.verify_existing_rejection.repair_required,true);
  assert.equal(after.result_json.repair_cycle.source,'COUNCIL_VERIFICATION_REJECTED');
  assert.notEqual(after.result_json.implementation_proposal?.status,'VERIFY_EXISTING');
  assert.equal((after.result_json.council_rejected_packages || []).length,0,'a rejected evidence packet must not poison existing code fingerprints');
  assert.equal((await fixture.repository.list()).length,1);
});


test('local Teacher preparation never uses legacy Council and retains prior cloud evidence', async () => {
  const fixture = runtimeFixture();
  const created = await fixture.repository.create({
    id: 'strict-local-preteacher-'+crypto.randomUUID(), requested_by:'mel-autonomy',
    goal:'Inspect an exact candidate without cloud inference', optional_context:{roadmap_id:'TEST-AUTONOMY-01'},
  });
  const historical = {stage:'AI_STATE_OF_PLAY_COMPLETE',council:completeTeacherCouncil({targetSha:CANDIDATE_HEAD_SHA})};
  const job = await fixture.repository.update(created.id,{status:'COUNCIL_COMPLETE',plan_json:{preflight:historical}});
  fixture.env.MEL_INFERENCE = 'local-pc';
  let cloudAccess = 0;
  Object.defineProperty(fixture.env,'MEL_CLOUD_AI',{get(){cloudAccess++;throw new Error('REMOTE_COUNCIL_FORBIDDEN');}});
  const state = await prepareAutonomyTeacherRequest({env:fixture.env,repository:fixture.repository,job,fetchImpl:fixture.fetchImpl,minimalInspection:true});
  assert.equal(state.status,'WAITING_TEACHER');
  assert.equal(state.request.candidate.sha,CANDIDATE_HEAD_SHA);
  assert.equal(cloudAccess,0);
  assert.equal(fixture.aiCalls.length,0);
  const stored = await fixture.repository.get(job.id);
  assert.equal(stored.plan_json.max2_execution_policy,'LOCAL_ONLY');
  const {isRetiredLocalReviewPreflight}=await import('../src/evolution/development-preflight.js');
  assert.equal(isRetiredLocalReviewPreflight(stored.plan_json.preflight),true);
  assert.deepEqual(stored.plan_json.preflight_local_transition_history,[historical]);
  assert.equal(isMax2LocalMission({},stored),true);
  assert.equal(isMax2LocalMission({},{...stored,plan_json:{...stored.plan_json,preflight:null}}),true);
  assert.equal(stored.status,'WAITING_TEACHER');
});

test('FOUNDER-02 a stale planning result cannot discard a Bridge claim taken during inspection', async () => {
  const fixture = runtimeFixture();
  const { repository, env, fetchImpl } = fixture;
  const first = await runAutonomyRuntimeTick(env, { repository, fetchImpl });
  fixture.setReplies(JSON.stringify({
    kind: 'TEACHER_REPLY', request_id: first.teacher.request_id, target_sha: CANDIDATE_HEAD_SHA,
    verdict: 'APPROVE_PLAN', feedback: 'Exact reviewed snapshot only.',
  }));
  fixture.setCandidateHead(NEW_CANDIDATE_HEAD_SHA);
  let interrupted = false;
  const attempt = { attempt_id: 'successor', started_at: Date.now(), killed: 0 };
  const stale = await runAutonomyRuntimeTick(env, { repository, fetchImpl: async url => {
    if (!interrupted && String(url).includes('/commits/candidate%2Fmel-clean-autonomy')) {
      const row = await repository.get(first.job.id);
      if (row.status === 'TEACHER_APPROVED') {
        await repository.update(row.id, { result_json: { ...row.result_json, bridge_preparation_attempt: attempt } }, { expected: row });
        interrupted = true;
      }
    }
    return fetchImpl(url);
  } });
  assert.equal(interrupted, true);
  assert.equal(stale.implementation.code, 'TEACHER_APPROVAL_CANDIDATE_SHA_STALE');
  const current = await repository.get(first.job.id);
  assert.equal(current.status, 'TEACHER_APPROVED');
  assert.deepEqual(current.result_json.bridge_preparation_attempt, attempt);
  // A fresh inspection may invalidate that exact snapshot, preserving the job.
  const next = await runAutonomyRuntimeTick(env, { repository, fetchImpl });
  assert.equal(next.job.id, first.job.id);
  assert.equal(next.job.status, 'QUEUED');
  assert.equal((await repository.get(first.job.id)).result_json.bridge_preparation_attempt, undefined);
  assert.equal((await repository.list()).length, 1);
});


test('Teacher recovers a large immutable source only after complete bounded coverage', async () => {
  for (const mode of ['complete', 'drift', 'oversized', 'too-many-lines']) {
    const drift = mode === 'drift';
    const oversized = mode === 'oversized';
    const tooManyLines = mode === 'too-many-lines';
    const fixture = runtimeFixture();
    const path = 'AUTONOMY_STATE.json';
    const source = Array.from({length: tooManyLines ? 4001 : oversized ? 2001 : 401}, () => 'x'.repeat(tooManyLines ? 50 : 500)).join('\n');
    let reads = 0;
    const fetchImpl = async (url, options) => {
      const target = String(url);
      if (target.includes('/contents/' + path + '?ref=' + CANDIDATE_HEAD_SHA)) {
        reads++;
        return Response.json({type:'file',path,size:Buffer.byteLength(source),
          sha:(drift && reads >= 3 ? 'e' : 'd').repeat(40),
          encoding:'base64',content:Buffer.from(source).toString('base64')});
      }
      return fixture.fetchImpl(url, options);
    };
    const result = await runAutonomyRuntimeTick(fixture.env, {fetchImpl,repository:fixture.repository});
    assert.equal(result.job.status, 'WAITING_TEACHER');
    const stored = await fixture.repository.get(result.job.id);
    const evidence = stored.result_json.teacher_bridge.request.inspection.evidence;
    const entry = evidence.find(item => item.path === path && item.kind.startsWith('CODE_READ'));
    assert.ok(entry);
    assert.equal(entry.kind, drift || oversized || tooManyLines ? 'CODE_READ_FAILED' : 'CODE_READ');
    if (drift || oversized || tooManyLines) assert.equal(entry.code, 'CODE_FILE_TOO_LARGE');
    else {
      assert.equal(entry.bytes, Buffer.byteLength(source));
      assert.equal(entry.branch, CANDIDATE_HEAD_SHA);
      assert.equal(entry.read_mode, 'segmented');
      assert.equal(entry.start_line, 1);
      assert.equal(entry.end_line, 401);
      assert.equal(entry.total_lines, 401);
    }
    assert.equal(reads, tooManyLines ? 21 : oversized ? 2 : drift ? 3 : 4);
  }
});


test('segmented Teacher inspection timeout cannot persist a late request', async () => {
  const fixture = runtimeFixture();
  const first = await runAutonomyRuntimeTick(fixture.env,{fetchImpl:fixture.fetchImpl,repository:fixture.repository});
  const previous = await fixture.repository.get(first.job.id);
  const job = await fixture.repository.create({id:'segmented-inspection-timeout',requested_by:'owner-chat',goal:'inspect existing code'});
  await fixture.repository.update(job.id,{plan_json:{preflight:previous.plan_json.preflight}});
  fixture.env.MEL_AUTONOMY_INSPECTION_BUDGET_MS=500;
  const path='AUTONOMY_STATE.json';
  const source=Array.from({length:401},()=> 'x'.repeat(500)).join('\n');
  let reads=0, signal, resume;
  const response=()=>Response.json({type:'file',path,size:Buffer.byteLength(source),
    sha:'d'.repeat(40),encoding:'base64',content:Buffer.from(source).toString('base64')});
  await assert.rejects(prepareAutonomyTeacherRequest({env:fixture.env,repository:fixture.repository,job,
    fetchImpl:async(url,options)=>{
      if(String(url).includes('/contents/'+path+'?ref='+CANDIDATE_HEAD_SHA)){
        reads++;
        if(reads===2){
          signal=options.signal;
          return new Promise(resolve=>{resume=()=>resolve(response());});
        }
        return response();
      }
      return fixture.fetchImpl(url,options);
    }}),{code:'CODE_INSPECTION_TIMEOUT'});
  assert.equal(reads,2);
  assert.equal(signal.aborted,true);
  resume();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,2);
  assert.equal((await fixture.repository.get(job.id)).result_json?.teacher_bridge,undefined);
});
