import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../../src/dev/d1-dev-job-repository.js';
import { driveMax3Mission } from '../../src/max3/mission-driver.js';

const task = { roadmapId: 'MEL-X', goal: 'Corriger le filtre', acceptance: ['tests verts'], files: ['src/a.js'] };
const FILE = [{ path: 'src/a.js', content: 'const a = 1;\n' }];

async function fixture(fn) {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    await repository.init();
    await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
      VALUES('mel-autonomy-control',1,'MAX_AUTONOMY',?)`)
      .bind(JSON.stringify({ max_autonomy: true, paused: false, owner_control_version: 1 })).run();
    const job = await repository.create({ id: 'drv-1', requested_by: 'mel-autonomy', goal: 'g', optional_context: {} });
    await db.prepare("UPDATE dev_jobs SET status='MAX3_ASSIGNED',result_json=? WHERE id='drv-1'")
      .bind(JSON.stringify({ max3_assignment: { device_id: 'pc-1' } })).run();
    await fn({ db, env: { DB: db }, job });
  } finally { db.close(); }
}

const state = async db => JSON.parse((await db.prepare("SELECT result_json FROM dev_jobs WHERE id='drv-1'").first()).result_json);

// Fake Companion/Qwen: results are keyed on the receipt stored in D1 like the real adapters.
function executors(script) {
  const calls = { coder: 0, git: 0, prompts: [] };
  const runCoder = async (env, job, t, { promptOverride }) => {
    calls.coder += 1; calls.prompts.push(promptOverride);
    const step = script.coder.shift();
    if (step.status !== 'MAX3_CODER_ANSWERED') return step;
    await env.DB.prepare(`UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder',json(?),'$.max3_coder_result',json(?)) WHERE id=?`)
      .bind(JSON.stringify({ command_id: `c${calls.coder}` }), JSON.stringify({ proposal: { path: 'src/a.js' } }), job.id).run();
    return step;
  };
  const runGit = async (env, job) => {
    calls.git += 1;
    const step = script.git.shift();
    if (step.status === 'MAX3_GIT_COMMITTED')
      await env.DB.prepare(`UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_git',json(?)) WHERE id=?`)
        .bind(JSON.stringify({ command_id: `g${calls.git}` }), job.id).run();
    return step;
  };
  return { calls, runCoder, runGit };
}
const common = ex => ({ workerSha: 'a'.repeat(40), readFile: async () => FILE, runCoder: ex.runCoder, runGit: ex.runGit });

test('the driver stops on a pending Companion step, resumes the same attempt and never double-dispatches', () => fixture(async ({ db, env, job }) => {
  const ex = executors({ coder: [{ status: 'MAX3_CODER_QUEUED' }, { status: 'MAX3_CODER_ANSWERED', response: 'const a = 2;' }],
    git: [{ status: 'MAX3_GIT_COMMITTED', commit_sha: 'b'.repeat(40), path: 'src/a.js', result_ref: 'refs/max3/x' }] });
  const first = await driveMax3Mission(env, job, task, common(ex));
  assert.equal(first.status, 'MAX3_WAITING');
  assert.equal(first.waiting_on, 'MAX3_CODER_QUEUED');
  assert.equal((await state(db)).max3_checkpoint.attempts.length, 1);
  const second = await driveMax3Mission(env, job, task, common(ex));
  assert.equal(second.status, 'MAX3_GIT_COMMITTED');
  const saved = await state(db);
  assert.equal(saved.max3_checkpoint.attempts.length, 1, 'the interrupted attempt was resumed, not duplicated');
  assert.equal(ex.calls.git, 1);
  assert.equal(saved.max3_mission_report.outcome, 'COMMITTED');
  assert.equal(saved.max3_mission_report.done, false);
  assert.equal(saved.max3_mission_report.model, 'mimo-v2.6:9b-q4_K_M');
  assert.match(ex.calls.prompts[0], /FICHIER src\/a\.js/);
}));

test('a failed Companion test run is archived, the next attempt carries the error and then commits', () => fixture(async ({ db, env, job }) => {
  const ex = executors({ coder: [{ status: 'MAX3_CODER_ANSWERED', response: 'bad' }, { status: 'MAX3_CODER_ANSWERED', response: 'good' }],
    git: [{ status: 'MAX3_GIT_FAILED', code: 'AssertionError: expected 2' },
      { status: 'MAX3_GIT_COMMITTED', commit_sha: 'c'.repeat(40), path: 'src/a.js', result_ref: 'refs/max3/y' }] });
  const result = await driveMax3Mission(env, job, task, common(ex));
  assert.equal(result.status, 'MAX3_GIT_COMMITTED');
  const saved = await state(db);
  assert.equal(saved.max3_attempt_archive.length, 1);
  assert.equal(saved.max3_checkpoint.attempts[0].result, 'FAILED');
  assert.equal(saved.max3_checkpoint.attempts[0].failure_kind, 'ASSERTION');
  assert.match(ex.calls.prompts[1], /ERREURS À CORRIGER/);
  assert.equal(saved.max3_mission_report.attempts.length, 2);
}));

test('an unverified Companion result blocks instead of retrying, and the owner stop prevents any dispatch', () => fixture(async ({ db, env, job }) => {
  const blocked = executors({ coder: [{ status: 'MAX3_CODER_RESULT_UNVERIFIED' }], git: [] });
  const result = await driveMax3Mission(env, job, task, common(blocked));
  assert.equal(result.status, 'MAX3_BLOCKED');
  assert.equal(blocked.calls.git, 0);
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({ max_autonomy: true, paused: false, owner_stopped: true, owner_control_version: 1 })).run();
  const stopped = executors({ coder: [], git: [] });
  const after = await driveMax3Mission(env, await db.prepare("SELECT * FROM dev_jobs WHERE id='drv-1'").first(), task, common(stopped));
  assert.equal(after.status, 'MAX3_STOPPED');
  assert.equal(stopped.calls.coder, 0);
}));
