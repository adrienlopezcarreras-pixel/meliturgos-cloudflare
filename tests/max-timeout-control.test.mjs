import test from 'node:test';
import assert from 'node:assert/strict';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { jobActivityTimestamp, isJobInActivityEpoch } from '../src/evolution/autonomy-job-epoch.js';
import { runAutonomyRuntimeTick, runtimeScopedFetch } from '../src/evolution/autonomy-runtime.js';
import { AutonomySupervisor, selectActionableAutonomyJob } from '../src/evolution/autonomy-supervisor.js';
import { setAutonomyControl } from '../src/evolution/autonomy-control.js';
import { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease } from '../src/evolution/autonomy-runtime-lease.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

process.env.MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS = '1';
const SHA = 'a'.repeat(40);
const BRANCH = 'candidate/mel-clean-autonomy';
const ROADMAP = [{ id: 'TEST-EPOCH-01', title: 'Current activity only', status: 'PLANNED', priority: 'P0' }];

async function fixture({ maxAutonomy = false, roadmap = ROADMAP } = {}) {
  const DB = sqliteD1();
  const repository = new D1DevJobRepository(DB);
  await setAutonomyControl(DB, { paused: false, max_autonomy: maxAutonomy, launch_approved_sha: SHA });
  let epoch = Date.now() - 1000;
  let replies = '';
  let providerCalls = 0;
  let forbiddenSearches = 0;
  const env = {
    DB,
    MEL_DEPLOYED_GIT_SHA: SHA,
    MEL_CANONICAL_CANDIDATE_SHA: SHA,
    MEL_GITHUB_REPOSITORY: 'owner/repo',
    MEL_GITHUB_BRANCH: BRANCH,
    MEL_TEACHER_BRANCH: BRANCH,
    AI: { async run(model) { providerCalls++; return { response: `FICHIERS: src/evolution/autonomy-runtime.js\nCHANGEMENTS: bounded proposal from ${model}\nREUTILISATION: existing scheduler\nTESTS: npm test\nRISQUES: low\nROLLBACK: revert\nCRITERES_DE_FIN: green CI` }; } },
  };
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('teacher-bridge/replies.jsonl')) return new Response(replies);
    if (target.includes('teacher-bridge/completions.jsonl')) return new Response('');
    if (target.includes('/commits/candidate%2Fmel-clean-autonomy')) return Response.json({ sha: SHA });
    if (target.startsWith('https://api.github.com/')) { forbiddenSearches++; return new Response('fixture restricted', { status: 403 }); }
    if (target.startsWith('https://raw.githubusercontent.com/')) return new Response('export const fixture = true;\n// immutable inspected source\n');
    return new Response('not found', { status: 404 });
  };
  async function saveEpoch(value = epoch) {
    epoch = value;
    await DB.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,'RESET','{}')
      ON CONFLICT(bridge_id) DO UPDATE SET last_seen=excluded.last_seen`).bind('activity-list-epoch', epoch).run();
  }
  async function oldJob(id, status = 'QUEUED', extra = {}) {
    // Simulate an immutable legacy D1 row predating today's atomic admission.
    // Inserting two simultaneously active objectives through repository.create()
    // is correctly refused now; tests must not disable the production fence.
    await repository.init();
    await DB.prepare(`INSERT INTO dev_jobs(id,created_at,updated_at,status,requested_by,goal,optional_context,plan_json,files_json,patch_json,tests_json,result_json,candidate_branch,approval_status,error)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, epoch - 2000, epoch - 1000, status, 'mel-autonomy', id,
        JSON.stringify({ roadmap_id: 'OLD-' + id }),
        JSON.stringify(extra.plan_json ?? null), JSON.stringify(extra.files_json ?? []),
        JSON.stringify(extra.patch_json ?? null), JSON.stringify(extra.tests_json ?? []),
        JSON.stringify(extra.result_json ?? null), extra.candidate_branch ?? null,
        extra.approval_status ?? 'PENDING', extra.error ?? null).run();
    return repository.get(id);
  }
  const tick = (options = {}) => runAutonomyRuntimeTick(env, { repository, fetchImpl, roadmap, ...options });
  await saveEpoch();
  return { DB, repository, env, tick, oldJob, saveEpoch, get epoch() { return epoch; }, get providerCalls() { return providerCalls; }, get forbiddenSearches() { return forbiddenSearches; }, setReplies(value) { replies = value; } };
}

test('a timed-out MAX pass reports its actual queued mission instead of a false IDLE watchdog', async () => {
  const f = await fixture({maxAutonomy:true});
  let release;
  const gate = new Promise(resolve=>{release=resolve;});
  const original = f.env.AI.run;
  f.env.AI.run = async (...args)=>{await gate;return original(...args);};
  try {
    const job=await f.repository.create({id:'timeout-current',requested_by:'mel-autonomy',goal:'current objective',optional_context:{roadmap_id:ROADMAP[0].id}});
    const tick=await f.tick({tickBudgetMs:10});
    assert.equal(tick.status,'TICK_TIMEOUT');
    assert.equal(tick.control.max_autonomy,true, 'timeout retains actual MAX control');
    assert.equal(tick.control.paused,false);
    assert.equal(tick.paused,false);
    assert.equal(tick.progress.work_remaining,true);
    assert.equal(tick.progress.active_jobs,1);
    assert.equal(tick.progress.job_id,job.id);
    assert.equal(tick.watchdog.status,'NO_PROGRESS');
    assert.equal(tick.watchdog.counters.blocked_ticks,1);
  } finally {
    release();
    // Allow the uncancelled pre-existing callback to finish before closing D1.
    await new Promise(resolve=>setTimeout(resolve,100));
    f.DB.close();
  }
});

test('MAX raw Teacher transport reads have bounded cancellation signals', async () => {
  const { fetchTeacherReplies } = await import('../src/teachers/github-reply-reconciler.js');
  const { fetchCompletionRecords } = await import('../src/teachers/github-completion-reconciler.js');
  for (const read of [fetchTeacherReplies, fetchCompletionRecords]) {
    let calls=0;
    const records=await read({}, {fetchImpl: async (_url, options) => {
      calls++;
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.signal.aborted,false);
      return new Response('');
    }});
    assert.equal(calls,1);
    assert.deepEqual(records,[]);
  }
});


test('runtime network cancellation rejects a late response and all subsequent requests', async () => {
  const parent = new AbortController();
  const child = new AbortController();
  let resolve;
  const gate = new Promise(r => { resolve = r; });
  let calls = 0;
  let observed;
  const transport = runtimeScopedFetch(async (_url, init) => {
    calls++;
    observed = init.signal;
    return gate;
  }, parent.signal);
  const pending = transport('https://example.invalid/', { signal: child.signal });
  const rejected = assert.rejects(pending, /AUTONOMY_TICK_TIMEOUT/);
  parent.abort(new Error('AUTONOMY_TICK_TIMEOUT'));
  assert.equal(observed.aborted, true);
  assert.equal(child.signal.aborted, false);
  resolve(new Response('late'));
  await rejected;
  await assert.rejects(transport('https://example.invalid/', { method: 'PUT' }), /AUTONOMY_TICK_TIMEOUT/);
  assert.equal(calls, 1);
});

test('scoped transport preserves a narrower child cancellation and isolates sibling ticks', async () => {
  const parent = new AbortController();
  const child = new AbortController();
  const next = new AbortController();
  let calls = 0;
  const transport = runtimeScopedFetch(async () => { calls++; return new Response('ok'); }, parent.signal);
  child.abort(new Error('CHILD_DEADLINE'));
  await assert.rejects(transport('https://example.invalid/', { signal: child.signal }), /CHILD_DEADLINE/);
  assert.equal(calls, 0);
  parent.abort();
  const successor = runtimeScopedFetch(async () => { calls++; return new Response('ok'); }, next.signal);
  assert.equal(await (await successor('https://example.invalid/')).text(), 'ok');
  assert.equal(calls, 1);
});
