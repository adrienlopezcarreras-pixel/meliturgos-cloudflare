import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  findStaleQueuedRuns,
  STALE_QUEUED_RUN_AGE_MS,
} from '../../scripts/github-action-relay-stale-queue.mjs';

const NOW = Date.parse('2026-11-23T19:00:00.000Z');
const MAIN_SHA = 'a'.repeat(40);
const CANDIDATE_SHA = 'b'.repeat(40);
const OLD_SHA = 'c'.repeat(40);
const branchHeads = {
  main: MAIN_SHA,
  'candidate/mel-clean-autonomy': CANDIDATE_SHA,
};
const oldCreatedAt = new Date(NOW - STALE_QUEUED_RUN_AGE_MS - 1000).toISOString();

test('stale-run cleanup selects only old queued allowlisted runs whose canonical branch SHA moved on', () => {
  const rows = [
    { id: 39578105956, name: 'GEN2-42 authenticated runtime tick', status: 'queued', head_branch: 'main', head_sha: OLD_SHA, created_at: oldCreatedAt },
    { id: 34748502831, name: 'full-candidate-ci', status: 'queued', head_branch: 'candidate/mel-clean-autonomy', head_sha: OLD_SHA, created_at: oldCreatedAt },
    { id: 34748422737, name: 'runtime-teacher-smoke', status: 'queued', head_branch: 'candidate/mel-clean-autonomy', head_sha: OLD_SHA, created_at: oldCreatedAt },
    { id: 1, name: 'full-candidate-ci', status: 'queued', head_branch: 'candidate/mel-clean-autonomy', head_sha: CANDIDATE_SHA, created_at: oldCreatedAt },
    { id: 2, name: 'full-candidate-ci', status: 'in_progress', head_branch: 'candidate/mel-clean-autonomy', head_sha: OLD_SHA, created_at: oldCreatedAt },
    { id: 3, name: 'unrelated-workflow', status: 'queued', head_branch: 'main', head_sha: OLD_SHA, created_at: oldCreatedAt },
    { id: 4, name: 'full-candidate-ci', status: 'queued', head_branch: 'feature/other', head_sha: OLD_SHA, created_at: oldCreatedAt },
    { id: 5, name: 'full-candidate-ci', status: 'queued', head_branch: 'main', head_sha: OLD_SHA, created_at: new Date(NOW - STALE_QUEUED_RUN_AGE_MS + 1000).toISOString() },
    { id: 6, name: 'full-candidate-ci', status: 'queued', head_branch: 'main', head_sha: OLD_SHA, created_at: 'invalid-date' },
  ];

  assert.deepEqual(
    findStaleQueuedRuns(rows, branchHeads, NOW).map(run => run.id),
    [39578105956, 34748502831, 34748422737],
  );
});

test('stale-run cleanup fails closed when the current branch SHA is unavailable', () => {
  const row = {
    id: 10, name: 'full-candidate-ci', status: 'queued',
    head_branch: 'candidate/mel-clean-autonomy', head_sha: OLD_SHA, created_at: oldCreatedAt,
  };
  assert.deepEqual(findStaleQueuedRuns([row], { main: MAIN_SHA }, NOW), []);
});

test('the relay rechecks queued state and canonical branch SHA before calling the GitHub cancel endpoint', async () => {
  const runner = await readFile(new URL('../../scripts/github-action-relay-runner.mjs', import.meta.url), 'utf8');
  const workflow = await readFile(new URL('../../.github/workflows/github-action-relay.yml', import.meta.url), 'utf8');
  assert.match(runner, /findStaleQueuedRuns/);
  assert.match(runner, /status=queued&per_page=100&page=/);
  assert.match(runner, /actions\/runs\/\$\{id\}\/cancel/);
  assert.match(runner, /readCurrentBranchHeads\(\)/);
  assert.match(runner, /latestHeads/);
  assert.match(runner, /maxCancellations = 10/);
  assert.match(workflow, /actions:\s*write/);
  assert.match(runner, /response\.status === 202/);
});
