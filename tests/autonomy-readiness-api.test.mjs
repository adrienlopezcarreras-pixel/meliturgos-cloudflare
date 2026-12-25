import test from 'node:test';
import assert from 'node:assert/strict';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { maybeHandleAutonomyApi } from '../src/evolution/autonomy-api.js';

const auth = `Basic ${Buffer.from('test:pw').toString('base64')}`;
const CANDIDATE_HEAD_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CANDIDATE_BRANCH = 'candidate/mel-clean-autonomy';
const TEST_ROADMAP = Object.freeze([
  { id: 'TEST-READY-01', title: 'Synthetic readiness autonomy', status: 'IN_PROGRESS', next: 'test', priority: 'P0' },
]);

function fixture() {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const env = {
    MELITURGOS_USER: 'test',
    MELITURGOS_PASSWORD: 'pw',
    MEL_GITHUB_REPOSITORY: 'owner/repo',
    MEL_GITHUB_BRANCH: CANDIDATE_BRANCH,
    MEL_TEACHER_BRANCH: CANDIDATE_BRANCH,
    MEL_TEACHER_APPROVED_BRANCH: CANDIDATE_BRANCH,
    AI: { async run(model) { return { response: `ack:${model}` }; } },
  };
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('teacher-bridge/replies.jsonl')) return new Response('', { status: 200 });
    if (target.includes('teacher-bridge/completions.jsonl')) return new Response('', { status: 200 });
    if (target.includes('/commits/candidate%2Fmel-clean-autonomy')) return Response.json({ sha: CANDIDATE_HEAD_SHA });
    if (target.startsWith('https://api.github.com/')) return new Response('fixture rate limit', { status: 403 });
    if (target.startsWith('https://raw.githubusercontent.com/')) return new Response('export const fixture = true;\n', { status: 200, headers: { etag: 'fixture' } });
    return new Response('not found', { status: 404 });
  };
  return { repository, env, fetchImpl };
}

test('/api/gen2/autonomy/status is an authenticated alias with evidence-based readiness', async () => {
  const f = fixture();
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/status', { headers: { authorization: auth } }),
    f.env,
    { repository: f.repository, fetchImpl: f.fetchImpl, roadmap: TEST_ROADMAP },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.readiness.self_development_ready, false);
  assert.equal(body.readiness.status, 'BUILDING_AUTONOMY');
  assert.ok(body.readiness.blockers.includes('GENERAL_WORK_DAG_RESUME_NOT_VERIFIED'));
  assert.equal(body.readiness.manifest_01?.ready, false);
  assert.equal(body.readiness.manifest_01?.required_count, 4);
  assert.deepEqual(body.readiness.manifest_01.priorities.map(row => row.priority), [0, 1, 2, 4]);
  assert.equal(body.readiness.manifest_01.priorities.find(row => row.priority === 4).reason, 'PHYSICAL_DEVICE_PROOF_REQUIRED');
  assert.equal(body.readiness.manifest_01.priorities.find(row => row.priority === 4).blocking, false);
  assert.equal(body.readiness.manifest_01.nonblocking_pending.length, 1);
  assert.equal(body.readiness.manifest_01.nonblocking_pending[0].roadmap_id, 'MEL-FOUNDER-06');
  assert.equal(body.readiness.manifest_01.blocking_pending.some(row => row.roadmap_id === 'MEL-FOUNDER-06'), false);
});

test('manual tick remains fail-closed after Council removal', async () => {
  const f = fixture();
  delete f.env.AI;
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/tick', { method: 'POST', headers: { authorization: auth } }),
    f.env,
    { repository: f.repository, fetchImpl: f.fetchImpl, roadmap: TEST_ROADMAP },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.tick.runtime_proof?.status, 'NOT_VERIFIED');
  assert.equal(body.tick.runtime_proof?.code, 'AI_BINDING_MISSING');
  assert.equal(body.state.readiness.gates.runtime_teacher_round_trip, false);
  assert.equal(body.state.readiness.self_development_ready, false);
});
