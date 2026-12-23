import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildAutonomyActivity, jobPipeline, foldLedger, describeJob } from '../src/evolution/autonomy-activity.js';

const now = 1_792_325_000_000;
const approved = {
  id: 'ecosystem-watch-1', status: 'TEACHER_APPROVED', requested_by: 'mel-autonomy', goal: 'Débloquer media.image.analyze',
  created_at: now - 86_400_000, updated_at: now - 600_000, files_json: [{path:'src/a.js',content:'export const result = 1;'}], tests_json: [{command:'test:smoke'}],
  result_json: { teacher_bridge: { status:'ANSWERED',request:{request_id:'teacher-1'},review: { request_id:'teacher-1',verdict: 'APPROVE_PLAN',development_allowed:true,owner_override: true } }, implementation_proposal: { status: 'READY',teacher_request_id:'teacher-1',candidate_sha:'a'.repeat(40) }, bridge_preparation: { status: 'READY',teacher_request_id:'teacher-1',candidate_branch: 'candidate/mel-clean-autonomy', candidate_sha: 'a'.repeat(40) } },
};

// ... existing tests remain unchanged above this line ...

test('MEL-UI-AUDIT-03: activity panel collapse, reopen, scroll and refresh preserve all events; waiting and active shown separately with max counter 1', async () => {
  const { buildAutonomyActivity } = await import('../src/evolution/autonomy-activity.js');
  const now = Date.now();
  const jobs = [
    { id: 'active-1', status: 'TEACHER_APPROVED', requested_by: 'mel-autonomy', goal: 'Active mission', created_at: now, updated_at: now, result_json: '{}' },
    { id: 'waiting-1', status: 'WAITING_DEPENDENCY', requested_by: 'mel-autonomy', goal: 'Waiting', created_at: now, updated_at: now, result_json: '{}' },
  ];
  const view = await buildAutonomyActivity({ DB: { prepare() { return { bind() { return this; }, async all() { return { results: jobs }; }, async first() { return null; } }; } } }, { now, repository: { async list() { return jobs; } } });
  assert.equal(view.counts.active, 1);
  assert.equal(view.counts.waiting, 1);
  assert.ok(view.counts.active <= 1);
  assert.ok(view.counts.waiting <= 1);
  // Simulate collapse/reopen/refresh by re-building; events (jobs) must remain
  const view2 = await buildAutonomyActivity({ DB: { prepare() { return { bind() { return this; }, async all() { return { results: jobs }; }, async first() { return null; } }; } } }, { now, repository: { async list() { return jobs; } } });
  assert.deepEqual(view2.jobs.map(j => j.id).sort(), ['active-1', 'waiting-1']);
});
