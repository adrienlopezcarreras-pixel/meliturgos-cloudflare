import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../../src/dev/d1-dev-job-repository.js';
import { flattenRoadmap } from '../../src/roadmap/master-roadmap.js';
import { roadmapCodeMissionContext, roadmapCodeMissionGoal } from '../../src/evolution/roadmap-code-missions.js';
import { prepareRoadmapTask } from '../../src/max3/roadmap-task.js';

async function fixture(fn) {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const item = flattenRoadmap().find(row => row.id === 'MEL-LIFE-01');
    const context = {
      roadmap_id: item.id, ...roadmapCodeMissionContext(item),
      work_mode: item.mode, required_proof: item.required_proof
    };
    const job = await repository.create({
      id: 'max3-real-contract', requested_by: 'mel-autonomy',
      goal: roadmapCodeMissionGoal(item), optional_context: context
    });
    await fn({ repository, item, context, job });
  } finally { db.close(); }
}

test('prepares files from a persisted MEL job and real roadmap contract', () => fixture(async ({ repository, item, job }) => {
  const task = await prepareRoadmapTask(repository, job.id);
  assert.equal(task.roadmapId, item.id);
  assert.equal(task.goal, job.goal);
  assert.deepEqual(task.files, [...item.code_paths, ...item.test_paths]);
  assert.deepEqual(task.tests, item.test_paths);
  assert.deepEqual(task.acceptance, item.acceptance);
  assert.equal((await repository.get(job.id)).status, 'QUEUED');
}));

test('rejects a stale or altered assigned contract rather than widening its scope', () => fixture(async ({ repository, job, context }) => {
  await repository.update(job.id, { optional_context: { ...context, code_paths: ['src/other.js'] } });
  await assert.rejects(prepareRoadmapTask(repository, job.id), { code: 'MAX3_ROADMAP_CONTRACT_STALE' });
}));

test('rejects an altered mission goal even when the roadmap scope is unchanged', () => fixture(async ({ repository, job }) => {
  await repository.update(job.id, { goal: 'Unrelated development request' });
  await assert.rejects(prepareRoadmapTask(repository, job.id), { code: 'MAX3_ROADMAP_CONTRACT_STALE' });
}));

test('does not prepare an unrelated, closed, missing or non-roadmap job', () => fixture(async ({ repository, job }) => {
  await assert.rejects(prepareRoadmapTask(repository, 'missing'), { code: 'MAX3_JOB_NOT_FOUND' });
  await repository.update(job.id, { status: 'CANCELLED' });
  await assert.rejects(prepareRoadmapTask(repository, job.id), { code: 'MAX3_ROADMAP_JOB_REQUIRED' });
  const unrelated = await repository.create({ id: 'other', requested_by: 'professor', goal: 'not a roadmap mission' });
  await assert.rejects(prepareRoadmapTask(repository, unrelated.id), { code: 'MAX3_ROADMAP_JOB_REQUIRED' });
}));
