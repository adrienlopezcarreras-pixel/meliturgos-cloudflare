import test from 'node:test';
import assert from 'node:assert/strict';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { AutonomySupervisor, selectNextAutonomyItem, isSupervisedAutonomyJob } from '../src/evolution/autonomy-supervisor.js';

function isolatedRepo() {
  return new D1DevJobRepository(null, { memoryStore: new Map() });
}

const roadmap = [
  { id: 'MEL-WORK-01', title: 'Work Engine', status: 'PARTIAL', priority: 'P0', next: 'wire real jobs', phase_id: 'P07', phase: 'Work' },
  { id: 'GEN2-17', title: 'Dev Agent', status: 'PLANNED', priority: 'P0', next: 'controlled self-development', phase_id: 'P06', phase: 'Evolution' },
];

test('autonomy selector prioritizes the unfinished Work engine before lower-value roadmap items', () => {
  const next = selectNextAutonomyItem({
    roadmap: [
      { id: 'MEL-UI-X', title: 'UI polish', status: 'IN_PROGRESS', priority: 'P0' },
      { id: 'GEN2-17', title: 'Dev Agent', status: 'PLANNED', priority: 'P0' },
      { id: 'MEL-WORK-01', title: 'Work Engine', status: 'PARTIAL', priority: 'P0' },
    ],
  });
  assert.equal(next.id, 'MEL-WORK-01');
});

test('runtime recertification stays first unless a preview teacher rebase skips it', () => {
  const roadmap = [
    { id: 'MEL-WORK-01', title: 'Work Engine', status: 'PARTIAL', priority: 'P0', mode: 'IMPLEMENT' },
    { id: 'MEL-CHAT-04', title: 'Chat proof', status: 'RECERTIFICATION_REQUIRED', priority: 'P0', mode: 'VERIFY_RUNTIME' },
  ];
  assert.equal(selectNextAutonomyItem({ roadmap }).id, 'MEL-CHAT-04');
  assert.equal(selectNextAutonomyItem({ roadmap, skipRuntimeRecertification: true }).id, 'MEL-WORK-01');
});

test('autonomy supervisor creates one persistent deterministic job and does not duplicate it while active', async () => {
  const repo = isolatedRepo();
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const first = await supervisor.ensureNextJob();
  assert.equal(first.created, true);
  assert.equal(first.job.id, 'mel-autonomy-mel-work-01-1');
  assert.equal(first.job.requested_by, 'mel-autonomy');
  assert.equal(first.job.optional_context.roadmap_id, 'MEL-WORK-01');
  assert.equal(first.job.optional_context.attempt, 1);

  const second = await supervisor.ensureNextJob();
  assert.equal(second.created, false);
  assert.equal(second.job.id, first.job.id);
  assert.equal((await repo.list()).length, 1);
});

test('explicit owner-chat work is preserved behind the absolute roadmap priority', async () => {
  const repo = isolatedRepo();
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const background = await supervisor.ensureNextJob();
  assert.equal(background.job.requested_by, 'mel-autonomy');

  const owner = await repo.create({
    id: 'owner-chat-priority',
    requested_by: 'owner-chat',
    goal: 'Développe une compétence calendrier',
    optional_context: { source: 'owner-chat', priority: 'P0' },
  });
  assert.equal(isSupervisedAutonomyJob(owner), true);

  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, background.job.id);
  assert.equal(selected.job.requested_by, 'mel-autonomy');
});

test('a queued owner request does not prevent a ready roadmap prerequisite from starting', async () => {
  const repo = isolatedRepo();
  await repo.create({
    id: 'owner-only',
    requested_by: 'owner-chat',
    goal: 'Ajouter un module demandé par le propriétaire',
    optional_context: { source: 'owner-chat', priority: 'P0' },
  });
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, true);
  assert.equal(selected.job.optional_context.roadmap_id, 'MEL-WORK-01');
  assert.equal((await repo.list()).filter((job) => job.requested_by === 'mel-autonomy').length, 1);
});

test('a passive owner WAITING_TEACHER job does not starve an actionable approved internal roadmap job', async () => {
  const repo = isolatedRepo();
  const owner = await repo.create({
    id: 'owner-waiting-teacher',
    requested_by: 'owner-chat',
    goal: 'owner request waiting for external Teacher',
    optional_context: { source: 'owner-chat', priority: 'P0' },
  });
  await repo.update(owner.id, { status: 'WAITING_TEACHER' });

  const internal = await repo.create({
    id: 'mel-autonomy-gen2-17-1',
    requested_by: 'mel-autonomy',
    goal: '[GEN2-17] Dev Agent',
    optional_context: { roadmap_id: 'GEN2-17', source: 'autonomy-supervisor', priority: 'P0' },
  });
  await repo.update(internal.id, { status: 'TEACHER_APPROVED' });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, internal.id);
  assert.equal(selected.job.status, 'TEACHER_APPROVED');

  const untouchedOwner = await repo.get(owner.id);
  assert.equal(untouchedOwner.status, 'WAITING_TEACHER');
});

test('a passive owner READY_FOR_REVIEW awaiting completion does not starve an approved internal roadmap job', async () => {
  const repo = isolatedRepo();
  const owner = await repo.create({
    id: 'owner-awaiting-completion',
    requested_by: 'owner-chat',
    goal: 'owner candidate waiting for external completion evidence',
    optional_context: { source: 'owner-chat', priority: 'P0' },
  });
  await repo.update(owner.id, {
    status: 'READY_FOR_REVIEW',
    result_json: { dev_bridge: { needs_repair: false, status: 'READY_FOR_REVIEW' } },
  });

  const internal = await repo.create({
    id: 'mel-autonomy-gen2-17-1',
    requested_by: 'mel-autonomy',
    goal: '[GEN2-17] Dev Agent',
    optional_context: { roadmap_id: 'GEN2-17', source: 'autonomy-supervisor', priority: 'P0' },
  });
  await repo.update(internal.id, { status: 'TEACHER_APPROVED' });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, internal.id);
  assert.equal((await repo.get(owner.id)).status, 'READY_FOR_REVIEW');
});

test('an owner repair remains preserved while roadmap work owns the execution lane', async () => {
  const repo = isolatedRepo();
  const internal = await repo.create({
    id: 'mel-autonomy-gen2-17-1',
    requested_by: 'mel-autonomy',
    goal: '[GEN2-17] Dev Agent',
    optional_context: { roadmap_id: 'GEN2-17', source: 'autonomy-supervisor', priority: 'P0' },
  });
  await repo.update(internal.id, { status: 'TEACHER_APPROVED' });

  const owner = await repo.create({
    id: 'owner-needs-repair',
    requested_by: 'owner-chat',
    goal: 'owner candidate with failed local tests',
    optional_context: { source: 'owner-chat', priority: 'P0' },
  });
  await repo.update(owner.id, {
    status: 'READY_FOR_REVIEW',
    result_json: { dev_bridge: { needs_repair: true, status: 'READY_FOR_REVIEW' } },
  });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, internal.id);
});

test('an internal READY_FOR_REVIEW awaiting completion remains the roadmap gate', async () => {
  const repo = isolatedRepo();
  const internal = await repo.create({
    id: 'mel-autonomy-mel-work-01-1',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] Work Engine',
    optional_context: { roadmap_id: 'MEL-WORK-01', source: 'autonomy-supervisor', priority: 'P0' },
  });
  await repo.update(internal.id, {
    status: 'READY_FOR_REVIEW',
    result_json: { dev_bridge: { needs_repair: false, status: 'READY_FOR_REVIEW' } },
  });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, internal.id);
  assert.equal((await repo.list()).filter((job) => job.requested_by === 'mel-autonomy').length, 1);
});

test('a passive owner WAITING_TEACHER job does not block creation of the next internal roadmap job', async () => {
  const repo = isolatedRepo();
  const owner = await repo.create({
    id: 'owner-waiting-teacher',
    requested_by: 'owner-chat',
    goal: 'owner request waiting for external Teacher',
    optional_context: { source: 'owner-chat', priority: 'P0' },
  });
  await repo.update(owner.id, { status: 'WAITING_TEACHER' });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const created = await supervisor.ensureNextJob();
  assert.equal(created.created, true);
  assert.equal(created.job.id, 'mel-autonomy-mel-work-01-1');
  assert.equal(created.job.requested_by, 'mel-autonomy');
  assert.equal((await repo.get(owner.id)).status, 'WAITING_TEACHER');
});

test('an internal WAITING_TEACHER roadmap job remains the gate and prevents parallel roadmap creation', async () => {
  const repo = isolatedRepo();
  const internal = await repo.create({
    id: 'mel-autonomy-mel-work-01-1',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] Work Engine',
    optional_context: { roadmap_id: 'MEL-WORK-01', source: 'autonomy-supervisor', priority: 'P0' },
  });
  await repo.update(internal.id, { status: 'WAITING_TEACHER' });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, internal.id);
  assert.equal((await repo.list()).filter((job) => job.requested_by === 'mel-autonomy').length, 1);
});

test('passive owner review remains untouched across two consecutive autonomous roadmap transitions', async () => {
  const repo = isolatedRepo();
  const owner = await repo.create({
    id: 'owner-review-latency',
    requested_by: 'owner-chat',
    goal: 'owner request still awaiting Teacher',
    optional_context: { source: 'owner-chat', priority: 'P0' },
  });
  await repo.update(owner.id, { status: 'WAITING_TEACHER' });

  const extendedRoadmap = [
    ...roadmap,
    { id: 'MEL-EVOL-01', title: 'Gap detector', status: 'PARTIAL', priority: 'P0', next: 'wire safely', phase_id: 'P06', phase: 'Evolution' },
  ];
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap: extendedRoadmap });

  const first = await supervisor.ensureNextJob();
  assert.equal(first.job.optional_context.roadmap_id, 'MEL-WORK-01');
  await repo.update(first.job.id, { status: 'COMPLETED' });

  const second = await supervisor.ensureNextJob();
  assert.equal(second.job.optional_context.roadmap_id, 'GEN2-17');
  await repo.update(second.job.id, { status: 'COMPLETED' });

  const third = await supervisor.ensureNextJob();
  assert.equal(third.job.optional_context.roadmap_id, 'MEL-EVOL-01');
  assert.equal((await repo.get(owner.id)).status, 'WAITING_TEACHER');
});

test('an actionable roadmap job outranks an unrelated owner queue entry', async () => {
  const repo = isolatedRepo();
  const internal = await repo.create({
    id: 'mel-autonomy-gen2-17-1',
    requested_by: 'mel-autonomy',
    goal: '[GEN2-17] Dev Agent',
    optional_context: { roadmap_id: 'GEN2-17', source: 'autonomy-supervisor', priority: 'P0' },
  });
  await repo.update(internal.id, { status: 'TEACHER_APPROVED' });

  const owner = await repo.create({
    id: 'owner-actionable',
    requested_by: 'owner-chat',
    goal: 'owner approved work',
    optional_context: { source: 'owner-chat', priority: 'P0' },
  });
  await repo.update(owner.id, { status: 'TEACHER_APPROVED' });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, internal.id);
  assert.equal(selected.job.requested_by, 'mel-autonomy');
});

test('owner priority is preserved when every active job is passively waiting for Teacher', async () => {
  const repo = isolatedRepo();
  const internal = await repo.create({
    id: 'mel-autonomy-gen2-17-1',
    requested_by: 'mel-autonomy',
    goal: '[GEN2-17] Dev Agent',
    optional_context: { roadmap_id: 'GEN2-17', source: 'autonomy-supervisor', priority: 'P0' },
  });
  await repo.update(internal.id, { status: 'WAITING_TEACHER' });

  const owner = await repo.create({
    id: 'owner-waiting-too',
    requested_by: 'owner-chat',
    goal: 'owner waiting work',
    optional_context: { source: 'owner-chat', priority: 'P0' },
  });
  await repo.update(owner.id, { status: 'WAITING_TEACHER' });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, internal.id);
});

test('two simultaneous autonomy supervisors converge on the same deterministic job', async () => {
  const repo = isolatedRepo();
  const a = new AutonomySupervisor({ repository: repo, roadmap });
  const b = new AutonomySupervisor({ repository: repo, roadmap });
  const [left, right] = await Promise.all([a.ensureNextJob(), b.ensureNextJob()]);
  assert.equal(left.job.id, 'mel-autonomy-mel-work-01-1');
  assert.equal(right.job.id, left.job.id);
  assert.deepEqual([left.created, right.created].sort(), [false, true]);
  const jobs = (await repo.list()).filter((job) => job.requested_by === 'mel-autonomy');
  assert.equal(jobs.length, 1);
});

test('autonomy supervisor advances to the next roadmap item after a completed autonomous job', async () => {
  const repo = isolatedRepo();
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const first = await supervisor.ensureNextJob();
  await repo.update(first.job.id, { status: 'COMPLETED' });

  const second = await supervisor.ensureNextJob();
  assert.equal(second.created, true);
  assert.equal(second.job.optional_context.roadmap_id, 'GEN2-17');
  assert.equal(second.job.id, 'mel-autonomy-gen2-17-1');
  assert.notEqual(second.job.id, first.job.id);
});

test('a retryable failed roadmap item receives the next deterministic attempt id', async () => {
  const repo = isolatedRepo();
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap: [roadmap[0]] });
  const first = await supervisor.ensureNextJob();
  await repo.update(first.job.id, { status: 'FAILED', error: 'TRANSIENT_TEST_FAILURE' });

  const retry = await supervisor.ensureNextJob();
  assert.equal(retry.created, true);
  assert.equal(retry.job.optional_context.roadmap_id, 'MEL-WORK-01');
  assert.equal(retry.job.optional_context.attempt, 2);
  assert.equal(retry.job.id, 'mel-autonomy-mel-work-01-2');
});

test('an explicitly autonomy-blocked failure is skipped and the supervisor advances safely', async () => {
  const repo = isolatedRepo();
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const first = await supervisor.ensureNextJob();
  await repo.update(first.job.id, {
    status: 'FAILED',
    result_json: { autonomy_blocked: true, autonomy_block_reason: 'TEACHER_REJECT' },
  });

  const next = await supervisor.ensureNextJob();
  assert.equal(next.job.optional_context.roadmap_id, 'GEN2-17');
  assert.equal(next.job.id, 'mel-autonomy-gen2-17-1');
});

test('manual unsupervised completion cannot forge roadmap completion or consume an attempt', async () => {
  const repo = isolatedRepo();
  const manual = await repo.create({
    id: 'manual-professor-job',
    requested_by: 'professor-manual',
    goal: 'manual experiment',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  await repo.update(manual.id, { status: 'COMPLETED' });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const state = await supervisor.state();
  assert.deepEqual(state.completedIds, []);
  assert.equal(state.supervisedJobs.length, 0);

  const created = await supervisor.ensureNextJob();
  assert.equal(created.job.id, 'mel-autonomy-mel-work-01-1');
  assert.equal(created.job.optional_context.attempt, 1);
});

test('manual unsupervised active roadmap job cannot block the real autonomy queue', async () => {
  const repo = isolatedRepo();
  await repo.create({
    id: 'manual-active',
    requested_by: 'professor-manual',
    goal: 'manual work engine experiment',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });

  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const state = await supervisor.state();
  assert.deepEqual(state.activeIds, []);
  const created = await supervisor.ensureNextJob();
  assert.equal(created.created, true);
  assert.equal(created.job.id, 'mel-autonomy-mel-work-01-1');
});

test('autonomy supervisor skips roadmap items blocked by a real human dependency', () => {
  const next = selectNextAutonomyItem({
    roadmap: [
      { id: 'MEL-WORK-01', title: 'Blocked Work', status: 'BLOCKED_HUMAN', priority: 'P0' },
      { id: 'GEN2-17', title: 'Dev Agent', status: 'PLANNED', priority: 'P0' },
    ],
  });
  assert.equal(next.id, 'GEN2-17');
});


test('one hundred failures still allow a new roadmap attempt without declaring success', async () => {
  const repo = isolatedRepo();
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap: [roadmap[0]] });
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const created = await supervisor.ensureNextJob();
    assert.equal(created.job.optional_context.roadmap_id, 'MEL-WORK-01');
    assert.equal(created.job.optional_context.attempt, attempt);
    await repo.update(created.job.id, { status: 'FAILED', error: 'TRANSIENT_FAILURE' });
  }
  const state = await supervisor.state();
  assert.equal(state.retryExhaustedIds.includes('MEL-WORK-01'), false);
  assert.equal(state.failedAttemptsByRoadmap['MEL-WORK-01'], 100);
  const next = await supervisor.ensureNextJob();
  assert.equal(next.job.optional_context.attempt, 101);
  await repo.update(next.job.id, { status:'FAILED', error:'TRANSIENT_FAILURE' });
  assert.equal((await supervisor.state()).retryExhaustedIds.includes('MEL-WORK-01'), true);
  assert.equal((await supervisor.ensureNextJob()).complete, false);
});

test('a failed objective yields to other eligible missions and later retries', async () => {
  const repo = isolatedRepo();
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const first = await supervisor.ensureNextJob();
  assert.equal(first.job.optional_context.roadmap_id, 'MEL-WORK-01');
  await repo.update(first.job.id, { status: 'FAILED', error: 'TRANSIENT_FAILURE' });
  const second = await supervisor.ensureNextJob();
  assert.equal(second.job.optional_context.roadmap_id, 'GEN2-17');
  await repo.update(second.job.id, { status: 'FAILED', error: 'TRANSIENT_FAILURE' });
  const retry = await supervisor.ensureNextJob();
  assert.equal(retry.job.optional_context.roadmap_id, 'MEL-WORK-01');
  assert.equal(retry.job.optional_context.attempt, 2);
  assert.equal((await repo.get(first.job.id)).status, 'FAILED');
});

test('repeated failed objectives alternate for one hundred attempts', async () => {
  const repo = isolatedRepo();
  const supervisor = new AutonomySupervisor({repository:repo,roadmap});
  const ids = new Set();
  for (let attempt=0;attempt<100;attempt++) {
    const result = await supervisor.ensureNextJob();
    assert.equal(result.job.optional_context.roadmap_id,roadmap[attempt%2].id);
    assert.equal(result.job.optional_context.attempt,Math.floor(attempt/2)+1);
    assert.equal(ids.has(result.job.id),false);
    ids.add(result.job.id);
    await repo.update(result.job.id,{status:'FAILED',error:'TRANSIENT_FAILURE'});
  }
  const next=await supervisor.ensureNextJob();
  assert.equal(next.job.optional_context.roadmap_id,roadmap[0].id);
  assert.equal(next.job.optional_context.attempt,51);
  assert.notEqual(next.complete,true);
});

test('D1 preserves failure rotation when older attempts leave the recent activity window', async t => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const db = sqliteD1();
  t.after(() => db.close());
  const repo = new D1DevJobRepository(db);
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const first = await supervisor.ensureNextJob();
  await repo.update(first.job.id, { status: 'FAILED', error: 'TRANSIENT_FAILURE' });
  const list = repo.list.bind(repo);
  repo.list = async options => (await list(options)).filter(row => row.id !== first.job.id);
  const state = await supervisor.state();
  assert.equal(state.failedAttemptsByRoadmap['MEL-WORK-01'], 1);
  assert.equal(state.next.id, 'GEN2-17');
});

test('D1 retains one hundred failures and permits the next distinct attempt after restart', async t => {
  const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
  const db=sqliteD1();
  t.after(()=>db.close());
  const repo=new D1DevJobRepository(db);
  const supervisor=new AutonomySupervisor({repository:repo,roadmap:[roadmap[0]]});
  for(let n=1;n<=100;n++){
    const {job}=await supervisor.ensureNextJob();
    assert.equal(job.optional_context.attempt,n);
    await repo.update(job.id,{status:'FAILED',error:'TRANSIENT_FAILURE'});
  }
  const restarted=new AutonomySupervisor({repository:new D1DevJobRepository(db),roadmap:[roadmap[0]]});
  const {job}=await restarted.ensureNextJob();
  assert.equal(job.optional_context.attempt,101);
  assert.equal(await repo.countAutonomyObjectiveAttempts('MEL-WORK-01'),101);
});


test('MAX never reprioritizes accepted DONE_VERIFIED roadmap work or its stale queued job', async () => {
  const repo = isolatedRepo();
  await repo.create({ id: 'already-accepted', requested_by: 'mel-autonomy', goal: 'old work', optional_context: { roadmap_id: 'MEL-WORK-01' } });
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap: [
    { id: 'MEL-WORK-01', title: 'Accepted', status: 'DONE_VERIFIED', priority: 'P0' },
    { id: 'GEN2-17', title: 'Next task', status: 'PLANNED', priority: 'P1' },
  ] });
  const state = await supervisor.state();
  assert.equal(state.next?.id, 'GEN2-17');
  assert.equal(state.active.some(job => job.id === 'already-accepted'), false);
  const result = await supervisor.ensureNextJob();
  assert.equal(result.next?.id, 'GEN2-17');
  assert.notEqual(result.job?.id, 'already-accepted');
});

test('MAX recognizes accepted, verified and DONE_VERIFIED states regardless of case', () => {
  assert.equal(selectNextAutonomyItem({ roadmap: [
    { id: 'MEL-WORK-01', status: 'done_verified' },
    { id: 'GEN2-17', status: 'accepted' },
    { id: 'MEL-FOUNDER-01', status: 'verified' },
  ] }), null);
});

for (const status of ['DONE_VERIFIED', 'verified', ' accepted ']) {
  for (const jobStatus of ['QUEUED', 'CLAIMED', 'TEACHER_APPROVED']) {
    test(`closed ${status} excludes ${jobStatus} durably without rewriting history`, async () => {
      const repository = isolatedRepo();
      const job = await repository.create({ id: 'stale-closed', requested_by: 'mel-autonomy', goal: 'Historical objective', optional_context: { roadmap_id: 'CLOSED-ITEM' } });
      await repository.update(job.id, { status: jobStatus });
      const before = structuredClone(await repository.get(job.id));
      const supervisor = new AutonomySupervisor({ repository, roadmap: [
        { id: 'CLOSED-ITEM', status, priority: 'P0' }, { id: 'NEXT-ITEM', status: 'PLANNED', priority: 'P1' },
      ] });
      const first = await supervisor.ensureNextJob();
      const second = await supervisor.ensureNextJob();
      if (jobStatus === 'CLAIMED') {
        // Unknown Bridge ownership cannot be overwritten by roadmap closure.
        // Admission stays locked pending explicit reconciliation.
        assert.equal(first.created, false);
        assert.equal(first.job, null);
        assert.equal(first.external_progress?.status, 'ACTIVE_OBJECTIVE_REQUIRES_RECONCILIATION');
        assert.equal(second.created, false);
        assert.deepEqual(await repository.get(job.id), before);
        assert.equal((await repository.list()).length, 1);
      } else {
        assert.equal(first.job.optional_context.roadmap_id, 'NEXT-ITEM');
        assert.equal(second.job.id, first.job.id);
        const historical = await repository.get(job.id);
        assert.equal(historical.status, 'DONE_VERIFIED');
        assert.equal(historical.result_json.roadmap_reconciliation.previous_status, before.status);
        assert.equal((await repository.list()).length, 2);
      }
    });
  }
}

test('durable accepted job defeats contradictory stale active job even before roadmap refresh', async () => {
  const repository = isolatedRepo();
  // Recreate a pre-existing contradictory D1 snapshot without creating two
  // simultaneous active jobs through today's atomic admission fence.
  const accepted = await repository.create({ id: 'accepted', requested_by: 'mel-autonomy', goal: 'Accepted objective', optional_context: { roadmap_id: 'CLOSED-ITEM' } });
  await repository.update(accepted.id, { status: 'ACCEPTED' });
  const stale = await repository.create({ id: 'stale', requested_by: 'mel-autonomy', goal: 'Legacy claimed objective', optional_context: { roadmap_id: 'CLOSED-ITEM' } });
  await repository.update(stale.id, { status: 'CLAIMED' });
  const supervisor = new AutonomySupervisor({ repository, roadmap: [{ id: 'CLOSED-ITEM', status: 'PLANNED' }] });
  assert.deepEqual((await supervisor.state()).active, []);
  assert.equal((await supervisor.ensureNextJob()).created, false);
});

test('explicit REGRESSED state permits a new attempt after historical completion', async () => {
  const repository = isolatedRepo();
  await repository.create({ id: 'old-completed', requested_by: 'mel-autonomy', goal: 'Old objective', optional_context: { roadmap_id: 'REOPENED' } });
  await repository.update('old-completed', { status: 'COMPLETED' });
  const supervisor = new AutonomySupervisor({ repository, roadmap: [{ id: 'REOPENED', status: 'REGRESSED', title: 'Explicit regression', priority: 'P0' }] });
  const result = await supervisor.ensureNextJob();
  assert.equal(result.created, true);
  assert.notEqual(result.job.id, 'old-completed');
  assert.equal((await repository.get('old-completed')).status, 'COMPLETED');
});


test('MAX single-flight retains a healthy WAITING_TEACHER mission instead of materializing another roadmap job', async () => {
  const repo = isolatedRepo();
  const first = await repo.create({
    id: 'mel-autonomy-mel-work-01-1',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] Work Engine',
    optional_context: { roadmap_id: 'MEL-WORK-01', source: 'autonomy-supervisor' },
  });
  await repo.update(first.id, {
    status: 'WAITING_TEACHER',
    result_json: { teacher_bridge: { status: 'WAITING_TEACHER' } },
  });
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap, singleFlight: true });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, first.id);
  assert.equal((await repo.list()).length, 1);
});

test('normal mode also retains the current roadmap mission while Teacher progresses externally', async () => {
  const repo = isolatedRepo();
  const first = await repo.create({
    id: 'mel-autonomy-mel-work-01-1',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] Work Engine',
    optional_context: { roadmap_id: 'MEL-WORK-01', source: 'autonomy-supervisor' },
  });
  await repo.update(first.id, {
    status: 'WAITING_TEACHER',
    result_json: { teacher_bridge: { status: 'WAITING_TEACHER' } },
  });
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, first.id);
  assert.equal((await repo.list()).length, 1);
});


test('single-flight does not re-enter an externally owned prepared Bridge job', async () => {
  const repo = isolatedRepo();
  const job = await repo.create({
    id: 'mel-autonomy-mel-work-01-1',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] Work Engine',
    optional_context: { roadmap_id: 'MEL-WORK-01', source: 'autonomy-supervisor' },
  });
  await repo.update(job.id, {
    status: 'CLAIMED',
    plan_json: { steps: ['Implement the feature'] },
    patch_json: { files: [] },
    tests_json: { passed: true },
  });
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const selected = await supervisor.ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal((await repo.list()).length, 1);
  assert.ok(selected.job === null || selected.job.id === job.id);
});


test('single-flight keeps oldest internal objective when a newer one is actionable', async () => {
  const repo = isolatedRepo();
  const older = await repo.create({
    id: 'mel-autonomy-mel-work-01-1',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] Work Engine',
    optional_context: { roadmap_id: 'MEL-WORK-01', source: 'autonomy-supervisor' },
  });
  await repo.update(older.id, {
    status: 'WAITING_TEACHER',
    result_json: { teacher_bridge: { status: 'WAITING_TEACHER' } },
  });
  // Simulate legacy double-admission already persisted before the atomic fence.
  const newer = { ...older,
    id: 'mel-autonomy-gen2-17-1',
    job_id: 'mel-autonomy-gen2-17-1',
    goal: '[GEN2-17] Dev Agent',
    status: 'TEACHER_APPROVED',
    created_at: Number(older.created_at) + 1000,
    updated_at: Number(older.updated_at) + 1000,
    optional_context: { roadmap_id: 'GEN2-17', source: 'autonomy-supervisor' },
  };
  repo.memory.set(newer.id, newer);
  const selected = await new AutonomySupervisor({ repository: repo, roadmap }).ensureNextJob();
  assert.equal(selected.created, false);
  assert.equal(selected.job.id, older.id);
  assert.equal((await repo.list()).length, 2, 'existing jobs must not be deleted');
});


test('repository queues multiple autonomous objectives but atomically admits only one executor', async () => {
  const repo = isolatedRepo();
  const results = await Promise.all([
    repo.createIfAbsent({ id: 'mel-autonomy-work-race', requested_by: 'mel-autonomy', goal: 'Work', optional_context: { roadmap_id: 'MEL-WORK-01' } }),
    repo.createIfAbsent({ id: 'mel-autonomy-gen-race', requested_by: 'mel-autonomy', goal: 'Evolution', optional_context: { roadmap_id: 'GEN2-17' } }),
  ]);
  assert.equal(results.filter(row => row.created).length, 2);
  assert.notEqual(results[0].job.id, results[1].job.id);
  assert.equal((await repo.list()).length, 2);
  const claims = await Promise.all(results.map(row => repo.claimQueuedAutonomy(row.job.id)));
  assert.equal(claims.filter(Boolean).length, 1, 'only one atomic PLANNING claim may win');
});


test('verified roadmap closure reconciles stale approved legacy job before next admission', async () => {
  const repo = isolatedRepo();
  const stale = await repo.create({
    id: 'mel-autonomy-mel-work-01-legacy',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] legacy objective',
    optional_context: { roadmap_id: 'MEL-WORK-01', source: 'autonomy-supervisor' },
  });
  await repo.update(stale.id, { status: 'TEACHER_APPROVED' });
  const closedRoadmap = roadmap.map(item => item.id === 'MEL-WORK-01' ? { ...item, status: 'DONE_VERIFIED' } : item);
  const result = await new AutonomySupervisor({ repository: repo, roadmap: closedRoadmap }).ensureNextJob();
  assert.equal(result.created, true, 'verified legacy job should release the atomic admission fence');
  assert.equal(result.job.optional_context.roadmap_id, 'GEN2-17');
  const historical = await repo.get(stale.id);
  assert.equal(historical.status, 'DONE_VERIFIED');
  assert.equal(historical.result_json.roadmap_reconciliation.previous_status, 'TEACHER_APPROVED');
});


test('verified roadmap reconciliation preserves a live Teacher marker on a nonwaiting job', async () => {
  const repo = isolatedRepo();
  const job = await repo.create({
    id: 'mel-autonomy-work-live-teacher',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] live Teacher',
    optional_context: { roadmap_id: 'MEL-WORK-01', source: 'autonomy-supervisor' },
  });
  await repo.update(job.id, {
    status: 'TEACHER_APPROVED',
    result_json: { teacher_bridge: { status: 'WAITING_TEACHER' } },
  });
  const verified = { id: 'MEL-WORK-01', status: 'DONE_VERIFIED' };
  const unchanged = await repo.reconcileVerifiedAutonomyJob(job.id, verified);
  assert.equal(unchanged.status, 'TEACHER_APPROVED');
  assert.equal((await repo.get(job.id)).result_json.teacher_bridge.status, 'WAITING_TEACHER');
});

test('verified roadmap reconciliation refuses unverified or mismatched objectives', async () => {
  const repo = isolatedRepo();
  const job = await repo.create({
    id: 'mel-autonomy-work-unverified',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] pending',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  await assert.rejects(() => repo.reconcileVerifiedAutonomyJob(job.id, { id: 'MEL-WORK-01', status: 'PARTIAL' }), { code: 'ROADMAP_VERIFICATION_REQUIRED' });
  await assert.rejects(() => repo.reconcileVerifiedAutonomyJob(job.id, { id: 'GEN2-17', status: 'DONE_VERIFIED' }), { code: 'AUTONOMY_OBJECTIVE_MISMATCH' });
  assert.equal((await repo.get(job.id)).status, 'QUEUED');
});


test('verified roadmap reconciliation never closes repair-required work', async () => {
  const repo = isolatedRepo();
  const job = await repo.create({
    id: 'mel-autonomy-work-repair',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] repair required',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  await repo.update(job.id, {
    status: 'REPAIR_REQUIRED',
    result_json: { dev_bridge: { needs_repair: true } },
  });
  const result = await repo.reconcileVerifiedAutonomyJob(job.id, { id: 'MEL-WORK-01', status: 'DONE_VERIFIED' });
  assert.equal(result.status, 'REPAIR_REQUIRED');
  assert.equal((await repo.get(job.id)).result_json.dev_bridge.needs_repair, true);
});


test('administratively closed roadmap state never reconciles an active D1 job', async () => {
  const repo = isolatedRepo();
  const job = await repo.create({
    id: 'mel-autonomy-work-closed-only',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] administrative closure only',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  const closedRoadmap = roadmap.map(item => item.id === 'MEL-WORK-01' ? { ...item, status: 'DONE' } : item);
  await new AutonomySupervisor({ repository: repo, roadmap: closedRoadmap }).ensureNextJob();
  assert.equal((await repo.get(job.id)).status, 'QUEUED');
});


test('verified roadmap cannot auto-close a council-complete job pending delivery evidence', async () => {
  const repo = isolatedRepo();
  const job = await repo.create({
    id: 'mel-autonomy-work-council',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] council complete',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  await repo.update(job.id, { status: 'COUNCIL_COMPLETE' });
  const result = await repo.reconcileVerifiedAutonomyJob(job.id, { id: 'MEL-WORK-01', status: 'DONE_VERIFIED' });
  assert.equal(result.status, 'COUNCIL_COMPLETE');
  assert.equal((await repo.get(job.id)).status, 'COUNCIL_COMPLETE');
});


test('verified roadmap reconciliation preserves a prepared candidate branch', async () => {
  const repo = isolatedRepo();
  const job = await repo.create({
    id: 'mel-autonomy-work-candidate',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] candidate awaiting delivery',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  await repo.update(job.id, {
    status: 'TEACHER_APPROVED',
    candidate_branch: 'candidate/mel-work-01',
  });
  const result = await repo.reconcileVerifiedAutonomyJob(job.id, { id: 'MEL-WORK-01', status: 'DONE_VERIFIED' });
  assert.equal(result.status, 'TEACHER_APPROVED');
  assert.equal((await repo.get(job.id)).candidate_branch, 'candidate/mel-work-01');
});


test('single-flight finds an active D1 objective older than the 100-row UI window', async () => {
  const repo = isolatedRepo();
  const old = await repo.create({
    id: 'mel-autonomy-work-old-active',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] old in-progress work',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  await repo.update(old.id, { status: 'TEACHER_APPROVED' });
  for (let i = 0; i < 105; i += 1) {
    await repo.create({ id: 'unrelated-' + i, requested_by: 'professor', goal: 'Other work' });
  }
  const list = repo.list.bind(repo);
  repo.list = async () => (await list()).slice(-100);
  const result = await new AutonomySupervisor({ repository: repo, roadmap }).ensureNextJob();
  assert.equal(result.created, false);
  assert.equal(result.job?.id, old.id);
  assert.equal((await repo.listActiveAutonomyJobs()).some(job => job.id === old.id), true);
});

test('a verified old D1 job is reconciled even when absent from the UI window', async () => {
  const repo = isolatedRepo();
  const old = await repo.create({
    id: 'mel-autonomy-work-old-verified',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] stale old queue entry',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  for (let i = 0; i < 105; i += 1) {
    await repo.create({ id: 'history-' + i, requested_by: 'professor', goal: 'Historical job' });
  }
  const list = repo.list.bind(repo);
  repo.list = async () => (await list()).slice(-100);
  const verifiedRoadmap = roadmap.map(item =>
    item.id === 'MEL-WORK-01' ? { ...item, status: 'DONE_VERIFIED' } : item);
  const result = await new AutonomySupervisor({ repository: repo, roadmap: verifiedRoadmap }).ensureNextJob();
  assert.equal((await repo.get(old.id)).status, 'DONE_VERIFIED');
  assert.equal(result.created, true);
  assert.equal(result.job.optional_context.roadmap_id, 'GEN2-17');
});


test('the next attempt ID cannot reuse a terminal job hidden by the 100-row D1 window', async () => {
  const repo = isolatedRepo();
  const previous = await repo.create({
    id: 'mel-autonomy-mel-work-01-1',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] old attempt',
    optional_context: { roadmap_id: 'MEL-WORK-01', attempt: 1 },
  });
  await repo.update(previous.id, { status: 'CANCELLED' });
  for (let i = 0; i < 105; i += 1) {
    await repo.create({ id: 'unrelated-attempt-' + i, requested_by: 'professor', goal: 'Other work' });
  }
  const fullList = repo.list.bind(repo);
  repo.list = async () => (await fullList()).slice(-100);
  const result = await new AutonomySupervisor({ repository: repo, roadmap }).ensureNextJob();
  assert.equal(result.created, true);
  assert.equal(result.job.id, 'mel-autonomy-mel-work-01-2');
  assert.equal(result.job.optional_context.attempt, 2);
  assert.equal((await repo.get(previous.id)).status, 'CANCELLED');
  assert.equal(await repo.countAutonomyObjectiveAttempts('MEL-WORK-01'), 2);
});


test('D1 admission fence never hands an old verified-but-active candidate to the next mission runtime', async () => {
  const repo = isolatedRepo();
  const old = await repo.create({
    id: 'mel-autonomy-mel-work-01-legacy-candidate',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] awaiting candidate delivery',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  await repo.update(old.id, { status: 'TEACHER_APPROVED', candidate_branch: 'candidate/work-still-open' });
  const verifiedRoadmap = roadmap.map(item =>
    item.id === 'MEL-WORK-01' ? { ...item, status: 'DONE_VERIFIED' } : item);
  const result = await new AutonomySupervisor({ repository: repo, roadmap: verifiedRoadmap }).ensureNextJob();
  assert.equal(result.created, false);
  assert.equal(result.job, null, 'runtime must never advance a different mission');
  assert.equal(result.next?.id, 'GEN2-17');
  assert.equal(result.external_progress?.job_id, old.id);
  assert.equal(result.external_progress?.status, 'ACTIVE_OBJECTIVE_REQUIRES_RECONCILIATION');
  assert.equal((await repo.get(old.id)).status, 'TEACHER_APPROVED');
  assert.equal((await repo.list()).length, 1);
});


test('COMMITTED work keeps the atomic mission fence until verified delivery', async () => {
  const repo = isolatedRepo();
  const job = await repo.create({
    id: 'mel-autonomy-mel-work-01-committed',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] candidate committed without live delivery',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  await repo.update(job.id, { status: 'COMMITTED', result_json: { commit: 'candidate-sha' } });
  const supervisor = new AutonomySupervisor({ repository: repo, roadmap });
  const state = await supervisor.state();
  assert.equal(state.completedIds.includes('MEL-WORK-01'), false);
  assert.equal(state.active.some(row => row.id === job.id), true);
  const result = await supervisor.ensureNextJob();
  assert.equal(result.created, false);
  assert.equal(result.job, null);
  assert.equal(result.external_progress?.status, 'DELIVERY_VERIFICATION_PENDING');
  assert.equal((await repo.list()).length, 1);
  assert.equal((await repo.get(job.id)).status, 'COMMITTED');
});


test('failed autonomy attempts remain quarantined beyond the last 100 UI rows', async () => {
  const repository = isolatedRepo();
  for (let attempt = 1; attempt <= 101; attempt += 1) {
    const job = await repository.create({
      id: 'old-failed-attempt-' + attempt,
      requested_by: 'mel-autonomy',
      goal: '[MEL-WORK-01] failed implementation',
      optional_context: { roadmap_id: 'MEL-WORK-01' },
    });
    await repository.update(job.id, { status: 'FAILED', error: 'REAL_ATTEMPT_FAILED' });
  }
  for (let i = 0; i < 105; i += 1) {
    await repository.create({ id: 'history-failure-' + i, requested_by: 'professor', goal: 'Unrelated history' });
  }
  const fullList = repository.list.bind(repository);
  repository.list = async () => (await fullList()).slice(-100);
  const supervisor = new AutonomySupervisor({ repository, roadmap });
  const state = await supervisor.state();
  assert.equal(state.failedAttemptsByRoadmap['MEL-WORK-01'], 101);
  assert.equal(state.retryExhaustedIds.includes('MEL-WORK-01'), true);
  const next = await supervisor.ensureNextJob();
  assert.equal(next.job?.optional_context?.roadmap_id, 'GEN2-17');
});

test('indexed prerequisite checks preserve legacy decisions including duplicate, external and missing parents', async () => {
  const { createSoftwarePrerequisiteChecker, unmetSoftwarePrerequisites } = await import('../src/evolution/own-roadmap-advance.js');
  const rows = [
    {id:'CLOSED',status:'DONE_VERIFIED'}, {id:'EXTERNAL',status:'BLOCKED_HUMAN'},
    {id:'EXTERNAL',status:'PLANNED'}, {id:'REVIEW',status:'REGRESSED'},
    {id:'OTHER',external_acceptance:{status:'BLOCKED_EXTERNAL'}},
    {id:'DUP',status:'DONE'}, {id:'DUP',status:'PLANNED'},
  ];
  const deps = ['CLOSED','EXTERNAL','REVIEW','OTHER','DUP','MISSING'];
  const check = createSoftwarePrerequisiteChecker(rows,['REVIEW']);
  assert.deepEqual(check({depends_on:deps}),['EXTERNAL','MISSING']);
  assert.deepEqual(check({}),[]);
  for(let n=0;n<64;n++) {
    const item={depends_on:deps.filter((_,i)=>n&(1<<i))};
    const expected=item.depends_on.filter(id=>!['CLOSED','REVIEW','OTHER','DUP'].includes(id));
    assert.deepEqual(check(item),expected);
    assert.deepEqual(unmetSoftwarePrerequisites(item,rows,['REVIEW']),expected);
  }
  rows[2]={id:'EXTERNAL',status:'BLOCKED_EXTERNAL'};
  assert.deepEqual(createSoftwarePrerequisiteChecker(rows,['REVIEW'])({depends_on:deps}),['MISSING']);
});

test('MAX selection builds one dependency index per roadmap snapshot, not one per open objective', () => {
  let reads=0;
  const many=Array.from({length:400},(_,i)=>({id:'SCALE-'+i,
    get status(){reads++;return i===0?'DONE_VERIFIED':'PLANNED';},
    priority:'P1',depends_on:i===0?[]:['SCALE-0']}));
  const next=selectNextAutonomyItem({roadmap:many,activeIds:many.slice(2).map(x=>x.id)});
  assert.equal(next.id,'SCALE-1');
  // Count reads, not wall-clock milliseconds: deterministic under CI load.
  assert.ok(reads<4000, 'roadmap is scanned a bounded number of times: '+reads);
});

test('MAX admission guards index one fresh snapshot even with many legacy active rows', async () => {
  let reads = 0;
  const many = Array.from({length:400}, (_,i) => ({
    id:'GUARD-'+i, title:'Guard '+i, priority:'P1',
    get status(){ reads++; return i===0 ? 'DONE_VERIFIED' : 'PLANNED'; },
    depends_on:i===0 ? [] : ['GUARD-0'],
  }));
  const active = many.slice(1,201).map((item,i)=>({
    id:'legacy-'+i, requested_by:'mel-autonomy', status:'QUEUED',
    created_at:i+1, optional_context:{roadmap_id:item.id}, result_json:{},
  }));
  // Model an existing legacy snapshot, not an exemption from D1 admission.
  const repository = {list:async()=>[],create:async()=>{throw Error('must not create');}};
  const supervisor = new AutonomySupervisor({repository,roadmap:many});
  supervisor.state = async()=>({
    active, next:null, verifiedDependencyIds:['GUARD-0'], completedIds:[],
  });
  const result = await supervisor.ensureNextJob();
  assert.equal(result.created,false);
  assert.equal(result.job.id,'legacy-0');
  assert.ok(reads<5000,'guard status reads: '+reads);
});
