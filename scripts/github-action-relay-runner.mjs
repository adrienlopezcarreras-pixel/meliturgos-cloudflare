import { createWakePoll } from './max3-cloud-wake.mjs';
import { reconcileRelayClaims } from './github-action-relay-reconciliation.mjs';
import { findStaleQueuedRuns } from './github-action-relay-stale-queue.mjs';

const BASE_URL = String(process.env.MEL_RELAY_BASE_URL || 'https://meliturgos.adrien-lopezcarreras.workers.dev').replace(/\/$/, '');
let OIDC_TOKEN = String(process.env.MEL_GITHUB_OIDC_TOKEN || '');
let OIDC_AT = Date.now();
// GitHub's schedule fires only a few times a day on this repository, so a run
// keeps watching the queue (free on a public repository) and then hands over
// to the next run: MEL's queued workflows (cloud bridge…) start within ~20 s.
const WATCH_SECONDS = Math.max(0, Math.min(3300, Number(process.env.MEL_RELAY_WATCH_SECONDS || 0)));
const POLL_MS = 20_000;
const GH_TOKEN = String(process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '');
const REPOSITORY = String(process.env.GITHUB_REPOSITORY || '');
const RUN_ID = Number(process.env.GITHUB_RUN_ID || 0);

function assert(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}

async function githubJson(path) {
  const response = await fetch('https://api.github.com' + path, {
    headers: {
      authorization: `Bearer ${GH_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'meliturgos-github-action-relay',
    },
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok) {
    throw Object.assign(new Error('GITHUB_RELAY_READ_FAILED'), {
      code: 'GITHUB_RELAY_READ_FAILED',
      status: response.status,
    });
  }
  return data;
}

async function readCurrentBranchHeads() {
  const [main, candidate] = await Promise.all([
    githubJson(`/repos/${REPOSITORY}/git/ref/heads/main`),
    githubJson(`/repos/${REPOSITORY}/git/ref/heads/candidate/mel-clean-autonomy`),
  ]);
  return {
    main: String(main?.object?.sha || '').toLowerCase(),
    'candidate/mel-clean-autonomy': String(candidate?.object?.sha || '').toLowerCase(),
  };
}

async function listQueuedRuns() {
  const rows = [];
  // Ten pages bound the cleanup even if the repository queue is unusually large.
  for (let page = 1; page <= 10; page += 1) {
    const data = await githubJson(`/repos/${REPOSITORY}/actions/runs?status=queued&per_page=100&page=${page}`);
    const current = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
    rows.push(...current);
    if (current.length < 100) break;
  }
  return rows;
}

async function cancelStaleQueuedRuns() {
  const [runs, branchHeads] = await Promise.all([listQueuedRuns(), readCurrentBranchHeads()]);
  const stale = findStaleQueuedRuns(runs, branchHeads);
  const maxCancellations = 10;
  let cancelled = 0;
  let skipped = 0;

  for (const candidate of stale.slice(0, maxCancellations)) {
    const id = Number(candidate.id);
    // Re-read both the run and its branch immediately before cancellation.
    // If the run started or the branch advanced to its SHA, leave it alone.
    const [latest, latestHeads] = await Promise.all([
      githubJson(`/repos/${REPOSITORY}/actions/runs/${id}`),
      readCurrentBranchHeads(),
    ]);
    if (findStaleQueuedRuns([latest], latestHeads).length !== 1) {
      skipped += 1;
      console.log(`STALE_GITHUB_RUN_CANCEL_SKIPPED id=${id} reason=state_or_head_changed`);
      continue;
    }

    const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/actions/runs/${id}/cancel`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${GH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'meliturgos-github-action-relay',
      },
      signal: AbortSignal.timeout(60_000),
    });

    if (response.status === 202) {
      cancelled += 1;
      console.log(`STALE_GITHUB_RUN_CANCELLED id=${id} workflow=${candidate.name} branch=${candidate.head_branch} sha=${candidate.head_sha}`);
    } else if (response.status === 409 || response.status === 422) {
      skipped += 1;
      console.log(`STALE_GITHUB_RUN_CANCEL_SKIPPED id=${id} http=${response.status}`);
    } else {
      const detail = (await response.text()).slice(0, 240);
      throw Object.assign(new Error('GITHUB_STALE_RUN_CANCEL_FAILED'), {
        code: 'GITHUB_STALE_RUN_CANCEL_FAILED',
        status: response.status,
        detail,
      });
    }
  }

  console.log(JSON.stringify({
    stale_queue_cleanup: true,
    candidates: stale.length,
    cancelled,
    skipped,
    max_cancellations: maxCancellations,
  }));
}

async function readSnapshot() {
  const repo = await githubJson(`/repos/${REPOSITORY}`);
  const runs = await githubJson(`/repos/${REPOSITORY}/actions/runs?per_page=50`);
  return {
    repository_metadata: {
      id: Number(repo?.id || 0),
      name: String(repo?.name || ''),
      full_name: String(repo?.full_name || REPOSITORY),
      private: Boolean(repo?.private),
      archived: Boolean(repo?.archived),
      disabled: Boolean(repo?.disabled),
      visibility: String(repo?.visibility || ''),
      default_branch: String(repo?.default_branch || ''),
      pushed_at: String(repo?.pushed_at || ''),
      updated_at: String(repo?.updated_at || ''),
    },
    actions_runs: (Array.isArray(runs?.workflow_runs) ? runs.workflow_runs : []).slice(0, 50).map(row => ({
      id: Number(row?.id || 0),
      name: String(row?.name || ''),
      event: String(row?.event || ''),
      status: String(row?.status || ''),
      conclusion: String(row?.conclusion || ''),
      head_branch: String(row?.head_branch || ''),
      head_sha: String(row?.head_sha || ''),
      run_number: Number(row?.run_number || 0),
      created_at: String(row?.created_at || ''),
      updated_at: String(row?.updated_at || ''),
      html_url: String(row?.html_url || ''),
    })),
    snapshot_at: new Date().toISOString(),
  };
}

async function freshOidc() {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const bearer = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !bearer || Date.now() - OIDC_AT < 4 * 60_000) return OIDC_TOKEN;
  const response = await fetch(url + '&audience=meliturgos-worker', { headers: { authorization: 'bearer ' + bearer }, signal: AbortSignal.timeout(20_000) });
  const data = await response.json().catch(() => ({}));
  if (response.ok && typeof data?.value === 'string' && data.value.split('.').length === 3) { OIDC_TOKEN = data.value; OIDC_AT = Date.now(); }
  return OIDC_TOKEN;
}

async function worker(path, body = {}) {
  await freshOidc();
  const response = await fetch(BASE_URL + path, {
    method: 'POST',
    headers: {
      'x-mel-github-oidc': OIDC_TOKEN,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok || data?.ok === false) {
    throw Object.assign(new Error(data?.code || 'GITHUB_RELAY_WORKER_REQUEST_FAILED'), {
      code: data?.code || 'GITHUB_RELAY_WORKER_REQUEST_FAILED',
      status: response.status,
    });
  }
  return data;
}

async function dispatch(job) {
  const response = await fetch(
    `https://api.github.com/repos/${REPOSITORY}/actions/workflows/${encodeURIComponent(job.workflow)}/dispatches`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${GH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
        'user-agent': 'meliturgos-github-action-relay',
      },
      body: JSON.stringify({ ref: job.ref, inputs: job.inputs || {} }),
      signal: AbortSignal.timeout(60_000),
    },
  );
  if (response.status !== 204) {
    throw Object.assign(new Error('GITHUB_RELAY_DISPATCH_FAILED'), {
      code: 'GITHUB_RELAY_DISPATCH_FAILED',
      status: response.status,
      retryAfter: response.headers.get('retry-after'),
    });
  }
  return {
    accepted: true,
    http_status: 204,
    repository: REPOSITORY,
    workflow: job.workflow,
    ref: job.ref,
    dispatched_at: new Date().toISOString(),
    relay_run_id: RUN_ID || null,
    transport: 'github-actions-oidc-worker',
  };
}

async function recoverPreviousReceipts() {
  // Preview and production share the GitHub workflow but not the D1 queue.
  // Recovery is production-only until preview provenance is separately bound.
  if (WATCH_SECONDS === 0 || BASE_URL !== 'https://meliturgos.adrien-lopezcarreras.workers.dev') return;
  const response = await worker('/api/internal/github-action-relay/reconciliation-candidates', {limit: 5});
  if (!Array.isArray(response?.candidates) || !response.candidates.length) return;
  const runs = await githubJson(`/repos/${REPOSITORY}/actions/workflows/github-action-relay.yml/runs?branch=main&status=completed&per_page=20`);
  const summary = await reconcileRelayClaims({
    candidates: response.candidates, runs: runs.workflow_runs, repository: REPOSITORY,
    currentRunId: RUN_ID, workerOrigin: BASE_URL, token: GH_TOKEN,
    readJobs: async runId => (await githubJson(`/repos/${REPOSITORY}/actions/runs/${runId}/jobs?per_page=100`)).jobs,
    writeReceipt: body => worker('/api/internal/github-action-relay/result', body),
  });
  console.log(JSON.stringify({relay_reconciliation:true,...summary}));
}

async function main() {
  assert(OIDC_TOKEN.split('.').length === 3, 'GITHUB_ACTIONS_OIDC_TOKEN_REQUIRED');
  assert(GH_TOKEN.length >= 20, 'GITHUB_ACTION_TOKEN_REQUIRED');
  assert(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(REPOSITORY), 'GITHUB_RELAY_REPOSITORY_INVALID');

  let snapshot = { repository_metadata:null, actions_runs:[], snapshot_at:new Date().toISOString() };
  try {
    snapshot = await readSnapshot();
  } catch (error) {
    console.error(`GitHub relay read snapshot degraded: ${String(error?.code || error?.message || error)}`);
  }

  await worker('/api/internal/github-action-relay/heartbeat', {
    run_id: RUN_ID,
    repository: REPOSITORY,
    ...snapshot,
  });

  // Clean only old queued runs on the two canonical branches. Errors fail
  // closed for cleanup but never prevent normal relay dispatch.
  try {
    await cancelStaleQueuedRuns();
  } catch (error) {
    console.error(`GitHub stale queue cleanup degraded: ${String(error?.code || error?.message || error)}`);
  }

  let processed = 0;
  let dispatched = 0;
  let failed = 0;
  const drain = async () => {
    for (let index = 0; index < 5; index += 1) {
      const claim = await worker('/api/internal/github-action-relay/claim');
      const job = claim?.job || null;
      if (!job) break;
      processed += 1;
      let acceptedReceipt = null;
      try {
        const result = await dispatch(job);
        acceptedReceipt = result;
        // GitHub retains runner logs independently of the D1 result write.
        // Emit only bounded correlation metadata, never inputs or credentials.
        console.log('GITHUB_RELAY_ACCEPTANCE_EVIDENCE ' + JSON.stringify({
          job_id: job.id, repository: result.repository, workflow: result.workflow, worker_origin: BASE_URL,
          ref: result.ref, relay_run_id: result.relay_run_id,
          dispatched_at: result.dispatched_at, http_status: result.http_status,
        }));
        await worker('/api/internal/github-action-relay/result', {
          job_id: job.id,
          status: 'DISPATCHED',
          result,
        });
        dispatched += 1;
        console.log(`GitHub relay dispatched ${job.id} -> ${job.workflow}@${job.ref}`);
      } catch (error) {
        if (acceptedReceipt) {
          // GitHub accepted the dispatch; never turn a lost receipt into a failed dispatch.
          // Re-submit only the same receipt, not the external operation.
          try {
            await worker('/api/internal/github-action-relay/result', {
              job_id: job.id, status: 'DISPATCHED', result: acceptedReceipt,
            });
            dispatched += 1;
            console.log(`GitHub relay recovered receipt ${job.id}`);
          } catch {
            failed += 1;
            console.error(`GitHub relay receipt unresolved ${job.id}`);
          }
          continue;
        }
        failed += 1;
        // Only explicit rejection statuses establish that no dispatch was accepted.
        // Leave ambiguous outcomes CLAIMED for durable investigation, not FAILED.
        const rejected = error?.code === 'GITHUB_RELAY_DISPATCH_FAILED' &&
          [400, 401, 403, 404, 422, 429].includes(error?.status);
        if (!rejected) {
          console.error(`GitHub relay dispatch outcome unresolved ${job.id}`);
          continue;
        }
        await worker('/api/internal/github-action-relay/result', {
          job_id: job.id,
          status: 'FAILED',
          error: String(error?.code || error?.message || 'GITHUB_RELAY_DISPATCH_FAILED').slice(0, 180),
          result: {
            http_status: Number(error?.status || 0) || null,
            repository: REPOSITORY,
            workflow: job.workflow,
            ref: job.ref,
            relay_run_id: RUN_ID || null,
          },
        }).catch(() => {});
        console.error(`GitHub relay failed ${job.id}: ${String(error?.code || error?.message || error)}`);
      }
    }
  };
  await drain();
  const pollWake = createWakePoll(process.env, githubJson, dispatch);
  const checkWake = async () => {
    if (WATCH_SECONDS <= 0 || BASE_URL !== 'https://meliturgos.adrien-lopezcarreras.workers.dev') return;
    const wake = await pollWake();
    if (wake) console.log('MAX3 wake:', wake);
  };
  await checkWake();
  // Drain ordinary work first; a failed recovery must not stop the watcher.
  const until = Date.now() + WATCH_SECONDS * 1000;
  try {
    await recoverPreviousReceipts();
  } catch (error) {
    // Report bounded, non-secret diagnostics instead of an indistinguishable failure.
    const rawCode = String(error?.code || '');
    const code = /^[A-Z][A-Z0-9_]{0,79}$/.test(rawCode) ? rawCode : 'GITHUB_RELAY_RECONCILIATION_UNEXPECTED';
    const status = Number(error?.status);
    console.error('GitHub relay reconciliation degraded ' + JSON.stringify({
      code, http_status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    }));
  }
  let lastBeat = Date.now();
  while (WATCH_SECONDS > 0 && Date.now() + POLL_MS < until) {
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
    try {
      if (Date.now() - lastBeat > 5 * 60_000) {
        await worker('/api/internal/github-action-relay/heartbeat', { run_id: RUN_ID, repository: REPOSITORY, snapshot_at: new Date().toISOString() });
        lastBeat = Date.now();
      }
      await drain();
    } catch (error) {
      console.error(`GitHub relay watch degraded: ${String(error?.code || error?.message || error)}`);
    }
    // Leave room for the four bounded GitHub reads and one dispatch.
    if (until - Date.now() > 5 * 60_000 + POLL_MS) await checkWake();
  }
  if (WATCH_SECONDS > 0) {
    // Hand over to the next watcher (workflow_dispatch from GITHUB_TOKEN is allowed).
    const handover = async () => {
      try {
        return await dispatch({ workflow: 'github-action-relay.yml', ref: 'main', inputs: { target: 'production' } });
      } catch (error) {
        // Retry only an explicit rate-limit rejection with a short, valid delay.
        // Never repeat a timeout or 5xx: the dispatch may already have been accepted.
        const delay = error?.retryAfter;
        if (error?.status !== 429 || typeof delay !== 'string' || !/^\d{1,2}$/.test(delay) || Number(delay) > 30) throw error;
        await new Promise(resolve => setTimeout(resolve, Number(delay) * 1000));
        return dispatch({ workflow: 'github-action-relay.yml', ref: 'main', inputs: { target: 'production' } });
      }
    };
    await handover()
      .then(() => console.log('GitHub relay handed over to the next watcher'))
      .catch(error => {
        console.error(`GitHub relay handover failed: ${String(error?.code || error?.message || error)}`);
        throw error;
      });
  }

  console.log(JSON.stringify({ ok: failed === 0, processed, dispatched, failed, relay_run_id: RUN_ID || null }));
  if (failed > 0) process.exit(2);
}

main().catch(error => {
  console.error(JSON.stringify({
    code: String(error?.code || error?.message || error),
    status: Number(error?.status || 0) || null,
  }));
  process.exit(1);
});
