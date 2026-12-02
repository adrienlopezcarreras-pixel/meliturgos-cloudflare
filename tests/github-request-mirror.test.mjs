import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRuntimeTeacherMirror, mirrorRuntimeTeacherRequestToGitHub } from '../src/teachers/github-request-mirror.js';

function fixture() {
  const job = {
    id: 'mel-autonomy-mel-work-01-1',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] PRIVATE_JOB_GOAL_SENTINEL',
    optional_context: { roadmap_id: 'MEL-WORK-01', priority: 'P0' },
  };
  const state = {
    queued_at: '2026-09-10T06:00:00.000Z',
    request: {
      type: 'MEL_TEACHER_REVIEW_REQUEST',
      request_id: 'req-runtime-123',
      created_at: '2026-09-10T06:00:00.000Z',
      stage: 'TEACHER_REVIEW_REQUIRED',
      objective: 'PRIVATE_OBJECTIVE_SENTINEL',
      candidate: {
        repository: 'owner/repo',
        branch: 'candidate/mel-clean-autonomy',
        commit_sha: '0123456789abcdef0123456789abcdef01234567',
        private_note: 'PRIVATE_CANDIDATE_SENTINEL',
      },
      patch_summary: 'PRIVATE_PATCH_SENTINEL',
      tests: [{
        name: 'full-candidate-ci',
        status: 'completed',
        passed: true,
        run_id: 123,
        head_sha: '0123456789abcdef0123456789abcdef01234567',
        logs: 'PRIVATE_TEST_LOG_SENTINEL',
      }],
      unknowns: ['PRIVATE_UNKNOWN_SENTINEL'],
      requested_review: ['PRIVATE_REVIEW_SENTINEL'],
      provenance: {
        roadmap_id: 'MEL-WORK-01',
        source: 'MEL_RUNTIME_CRON',
        generated_by: 'autonomy-runtime',
        private_context: 'PRIVATE_PROVENANCE_SENTINEL',
      },
      future_unreviewed_field: 'PRIVATE_FUTURE_FIELD_SENTINEL',
    },
  };
  return { job, state };
}

test('buildRuntimeTeacherMirror exposes only allowlisted technical discovery metadata', () => {
  const { job, state } = fixture();
  const mirror = buildRuntimeTeacherMirror(job, state);
  assert.equal(mirror.kind, 'MEL_RUNTIME_REQUEST');
  assert.equal(mirror.schema_version, 2);
  assert.equal(mirror.request_id, 'req-runtime-123');
  assert.equal(mirror.roadmap_id, 'MEL-WORK-01');
  assert.equal(mirror.constraints.production_deploy_allowed, false);
  assert.deepEqual(mirror.candidate, {
    repository: 'owner/repo',
    branch: 'candidate/mel-clean-autonomy',
    sha: '0123456789abcdef0123456789abcdef01234567',
  });
  assert.deepEqual(mirror.tests, [{
    name: 'full-candidate-ci',
    status: 'completed',
    passed: true,
    ci_run_id: 123,
    head_sha: '0123456789abcdef0123456789abcdef01234567',
  }]);
  assert.deepEqual(mirror.provenance, {
    roadmap_id: 'MEL-WORK-01',
    source: 'MEL_RUNTIME_CRON',
    generated_by: 'autonomy-runtime',
  });

  const serialized = JSON.stringify(mirror);
  for (const forbidden of [
    'PRIVATE_JOB_GOAL_SENTINEL',
    'PRIVATE_OBJECTIVE_SENTINEL',
    'PRIVATE_CANDIDATE_SENTINEL',
    'PRIVATE_PATCH_SENTINEL',
    'PRIVATE_TEST_LOG_SENTINEL',
    'PRIVATE_UNKNOWN_SENTINEL',
    'PRIVATE_REVIEW_SENTINEL',
    'PRIVATE_PROVENANCE_SENTINEL',
    'PRIVATE_FUTURE_FIELD_SENTINEL',
  ]) {
    assert.doesNotMatch(serialized, new RegExp(forbidden));
  }
  assert.equal(Object.hasOwn(mirror, 'objective'), false);
  assert.equal(Object.hasOwn(mirror, 'patch_summary'), false);
  assert.equal(Object.hasOwn(mirror, 'unknowns'), false);
  assert.equal(Object.hasOwn(mirror, 'requested_review'), false);

  const ownerJob = { ...job, requested_by: 'owner-chat', goal: 'private owner goal' };
  assert.equal(buildRuntimeTeacherMirror(ownerJob, state), null);
});

test('mirror skips safely when no GitHub token is configured', async () => {
  const { job, state } = fixture();
  let calls = 0;
  const result = await mirrorRuntimeTeacherRequestToGitHub({
    env: { MEL_GITHUB_REPOSITORY: 'owner/repo', MEL_TEACHER_TRANSPORT_BRANCH: 'teacher-bridge/runtime' },
    job,
    state,
    fetchImpl: async () => { calls += 1; return new Response('', { status: 500 }); },
  });
  assert.equal(result.status, 'SKIPPED_NO_GITHUB_TOKEN');
  assert.equal(calls, 0);
});

test('mirror writes technical request metadata to transport branch without mutating candidate', async () => {
  const { job, state } = fixture();
  const calls = [];
  const token = 'github-token-fixture-value';
  const result = await mirrorRuntimeTeacherRequestToGitHub({
    env: {
      MEL_GITHUB_REPOSITORY: 'owner/repo',
      MEL_GITHUB_BRANCH: 'candidate/mel-clean-autonomy',
      MEL_TEACHER_BRANCH: 'candidate/mel-clean-autonomy',
      MEL_TEACHER_TRANSPORT_BRANCH: 'teacher-bridge/runtime',
      MEL_GITHUB_TOKEN: token,
      MELITURGOS_PASSWORD: 'must-never-leak',
    },
    job,
    state,
    fetchImpl: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if ((init.method || 'GET') === 'GET') return new Response('', { status: 404 });
      return Response.json({ content: { sha: 'abc' } }, { status: 201 });
    },
  });

  assert.equal(result.status, 'MIRRORED');
  assert.equal(result.branch, 'teacher-bridge/runtime');
  assert.equal(result.path, 'teacher-bridge/runtime-requests/req-runtime-123.json');
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /ref=teacher-bridge%2Fruntime/);
  assert.match(calls[1].url, /runtime-requests\/req-runtime-123\.json$/);
  const body = JSON.parse(calls[1].init.body);
  const decoded = Buffer.from(body.content, 'base64').toString('utf8');
  assert.match(decoded, /MEL_RUNTIME_REQUEST/);
  assert.match(decoded, /MEL-WORK-01/);
  assert.match(decoded, /full-candidate-ci/);
  assert.doesNotMatch(decoded, new RegExp(token));
  assert.doesNotMatch(decoded, /must-never-leak/);
  assert.doesNotMatch(decoded, /PRIVATE_/);
  assert.equal(body.branch, 'teacher-bridge/runtime');
  assert.notEqual(body.branch, 'candidate/mel-clean-autonomy');
});

test('mirror is idempotent when the request file already exists on transport branch', async () => {
  const { job, state } = fixture();
  let calls = 0;
  const result = await mirrorRuntimeTeacherRequestToGitHub({
    env: {
      MEL_GITHUB_REPOSITORY: 'owner/repo',
      MEL_TEACHER_TRANSPORT_BRANCH: 'teacher-bridge/runtime',
      MEL_GITHUB_TOKEN: 'fixture-token',
    },
    job,
    state,
    fetchImpl: async () => { calls += 1; return Response.json({ name: 'existing' }, { status: 200 }); },
  });
  assert.equal(result.status, 'ALREADY_PRESENT');
  assert.equal(result.branch, 'teacher-bridge/runtime');
  assert.equal(calls, 1);
});

test('mirror fails closed if transport is configured to use a candidate branch', async () => {
  const { job, state } = fixture();
  await assert.rejects(
    () => mirrorRuntimeTeacherRequestToGitHub({
      env: {
        MEL_GITHUB_REPOSITORY: 'owner/repo',
        MEL_TEACHER_TRANSPORT_BRANCH: 'candidate/mel-clean-autonomy',
        MEL_GITHUB_TOKEN: 'fixture-token',
      },
      job,
      state,
      fetchImpl: async () => new Response('', { status: 500 }),
    }),
    (error) => error?.code === 'TEACHER_MIRROR_TRANSPORT_BRANCH_INVALID',
  );
});


const boundedMirrorEnv = {
  MEL_GITHUB_REPOSITORY: 'owner/repo',
  MEL_TEACHER_TRANSPORT_BRANCH: 'teacher-bridge/runtime',
  MEL_GITHUB_TOKEN: 'fixture-token',
};

test('mirror shares one cancellation deadline across read, write and collision recovery', async () => {
  const calls = [];
  const statuses = [404, 422, 200];
  const result = await mirrorRuntimeTeacherRequestToGitHub({
    ...fixture(), env: boundedMirrorEnv,
    fetchImpl: async (url, init) => {
      calls.push({ method: init.method || 'GET', signal: init.signal });
      return new Response('', { status: statuses.shift() });
    },
  });
  assert.equal(result.status, 'ALREADY_PRESENT');
  assert.deepEqual(calls.map(c => c.method), ['GET', 'PUT', 'GET']);
  assert.ok(calls[0].signal instanceof AbortSignal);
  assert.ok(calls.every(c => c.signal === calls[0].signal && !c.signal.aborted));
});

test('mirror refuses a write after cancellation even if the lookup resolves late', async () => {
  const abort = new AbortController();
  const calls = [];
  await assert.rejects(() => mirrorRuntimeTeacherRequestToGitHub({
    ...fixture(), env: boundedMirrorEnv, signal: abort.signal,
    fetchImpl: async (_url, init) => {
      calls.push(init.method || 'GET');
      abort.abort();
      return new Response('', { status: 404 });
    },
  }), error => error.name === 'AbortError');
  assert.deepEqual(calls, ['GET']);
});

test('ambiguous mirror write is not retried; next invocation reconciles by reading first', async () => {
  const abort = new AbortController();
  const calls = [];
  let committed = false;
  const fetchImpl = async (_url, init) => {
    calls.push(init.method || 'GET');
    if (init.method === 'PUT') {
      committed = true;
      abort.abort();
      return new Response('', { status: 201 });
    }
    return new Response('', { status: committed ? 200 : 404 });
  };
  await assert.rejects(() => mirrorRuntimeTeacherRequestToGitHub({
    ...fixture(), env: boundedMirrorEnv, signal: abort.signal, fetchImpl,
  }), error => error.name === 'AbortError');
  assert.deepEqual(calls, ['GET', 'PUT']);
  const result = await mirrorRuntimeTeacherRequestToGitHub({
    ...fixture(), env: boundedMirrorEnv, fetchImpl,
  });
  assert.equal(result.status, 'ALREADY_PRESENT');
  assert.deepEqual(calls, ['GET', 'PUT', 'GET']);
});
