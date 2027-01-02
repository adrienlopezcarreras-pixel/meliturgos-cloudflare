import { pathToFileURL } from 'node:url';
import { appendFileSync, existsSync } from 'node:fs';

import {policyContext, promotionReady, reconcileWake} from './max3-release-policy.mjs';

export const RELEASE_BRANCH = 'release/mel-hardware-v0.1.0';
export const REPO = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const SHA40 = /^[0-9a-f]{40}$/i;

export function assertNoActiveDeploy(runs) {
  // The API endpoint is scoped to deploy-cloudflare-release.yml; do not trust mutable display names.
  if (!Array.isArray(runs)) throw new Error('RELEASE_RUN_LIST_MISSING');
  if (runs.some(row => String(row?.status || '').toLowerCase() !== 'completed')) {
    throw new Error('PRODUCTION_DEPLOY_ALREADY_ACTIVE');
  }
}

// A completed OAuth-only workflow shares the production lane, but has not
// attempted to deploy MEL. Exclude it only with positive job-level proof;
// unknown, incomplete or cancelled history retains the existing dedup fence.
export async function isAuthOnlyCompletedReleaseRun(row, api) {
  if (row?.event !== 'workflow_dispatch' || row.status !== 'completed' ||
      !Number.isSafeInteger(row.id) || row.id <= 0 ||
      !['success','failure'].includes(row.conclusion)) return false;
  const body = await api('/actions/runs/' + row.id + '/jobs?per_page=100');
  if (!Array.isArray(body?.jobs) || body.total_count !== body.jobs.length) return false;
  const deploy = body.jobs.filter(job => job.name === 'deploy');
  const auth = body.jobs.filter(job => job.name === 'Prepare or publish owner-approved OAuth Worker refresh');
  return deploy.length === 1 && auth.length === 1 &&
    deploy[0].status === 'completed' && deploy[0].conclusion === 'skipped' &&
    auth[0].status === 'completed' && ['success','failure'].includes(auth[0].conclusion);
}

// Use the same positive job-level classification for exact-SHA dedup and
// the MEL deployment rate window. Keep all active/unknown runs in the lane.
export async function readAuthOnlyReleaseIds(rows, api, {mainSha, now, window=0}) {
  const ids = new Set();
  for (const row of rows) {
    if (row?.status !== 'completed') continue;
    if (row.head_sha !== mainSha && !(window > 0 && now - Date.parse(row.created_at) < window)) continue;
    if (await isAuthOnlyCompletedReleaseRun(row, api)) ids.add(String(row.id));
  }
  return ids;
}

export async function requestAutonomousRelease({ token, max3Policy = false, fetchImpl = fetch, repo = REPO, requireProtectedRefs = false, completedReleaseSha = '', completedReleaseRunId = '', skipPreviouslyCompletedSha = false, batchWindowMs = 0, fullR2Backup = false, expectedMainSha = process.env.MEL_EXPECTED_MAIN_SHA || '', now = Date.now(), sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (repo !== REPO) throw new Error('UNEXPECTED_RELEASE_REPOSITORY');
  if (typeof token !== 'string' || !token) throw new Error('GH_TOKEN_REQUIRED');
  if (typeof expectedMainSha !== 'string' || (expectedMainSha !== '' && !SHA40.test(expectedMainSha))) throw new Error('EXPECTED_MAIN_SHA_INVALID');
  const base = 'https://api.github.com/repos/' + repo;
  const headers = {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
  async function api(route, { method = 'GET', payload } = {}) {
    const response = await fetchImpl(base + route, {
      method, headers, redirect:'error', ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    if (!response.ok) throw new Error('GITHUB_API_' + method + '_FAILED_' + response.status + ':' + route.split('?')[0]);
    return response.status === 204 || response.status === 202 ? null : await response.json();
  }
  if (max3Policy) {
    requireProtectedRefs = true;
    skipPreviouslyCompletedSha = true;
    batchWindowMs = Math.max(Number(batchWindowMs) || 0,3600000);
    await reconcileWake(api,token,fetchImpl);
  }
  const main = await api('/branches/main');
  const mainSha = String(main?.commit?.sha || '');
  if (!SHA40.test(mainSha)) throw new Error('CANONICAL_MAIN_SHA_INVALID');
  if (expectedMainSha && mainSha.toLowerCase() !== expectedMainSha.toLowerCase()) {
    throw new Error('EXPECTED_MAIN_SHA_MISMATCH');
  }
  // workflow_run events arrive after the release has finished. Only catch up
  // when main advanced during that release. A failing unchanged release must
  // never trigger an infinite chain of identical deployments.
  const completedSha = String(completedReleaseSha || '').trim();
  if (completedSha && !SHA40.test(completedSha)) throw new Error('COMPLETED_RELEASE_SHA_INVALID');
  if (completedSha && completedSha === mainSha && !completedReleaseRunId) {
    return { accepted:false, reason:'NO_NEW_MAIN_SINCE_COMPLETED_RELEASE', main_sha:mainSha, release_branch:RELEASE_BRANCH };
  }
  const release = await api('/branches/' + RELEASE_BRANCH);
  const releaseSha = String(release?.commit?.sha || '');
  if (!SHA40.test(releaseSha)) throw new Error('RELEASE_SHA_INVALID');
  // Push-initiated unattended production promotions need real GitHub branch
  // safeguards, not just a green commit or a repository-variable toggle.
  if (requireProtectedRefs && (main?.protected !== true || release?.protected !== true)) {
    throw new Error('PROTECTED_MAIN_AND_RELEASE_BRANCHES_REQUIRED');
  }

  // Workflow_dispatch runs use head_branch=main, while push runs use the
  // release branch. Scan recent runs across both events, not only release pushes.
  const activeRunsRoute = '/actions/workflows/deploy-cloudflare-release.yml/runs?per_page=100';
  // The shared production lane already owns ordering (queue:max). A newer
  // canonical commit must not cancel pending releases: doing so destroys the
  // FIFO guarantee and can erase an exact-SHA proof before it runs.
  // Leave older work to the existing release SHA gates; defer promotion until
  // there are no unfinished deploy workflows.
  async function readActiveReleaseRuns() {
    const rows = (await api(activeRunsRoute))?.workflow_runs;
    if (!Array.isArray(rows)) throw new Error('RELEASE_RUN_LIST_MISSING');
    return rows;
  }
  const releaseRuns = await readActiveReleaseRuns();

  try {
    assertNoActiveDeploy(releaseRuns);
  } catch (error) {
    if (error?.message !== 'PRODUCTION_DEPLOY_ALREADY_ACTIVE') throw error;
    const active = releaseRuns.find(row => String(row?.status || '').toLowerCase() !== 'completed');
    return { accepted: false, reason: 'PRODUCTION_DEPLOY_ALREADY_ACTIVE', main_sha: mainSha, release_branch: RELEASE_BRANCH,
      blocking_run_id: Number.isSafeInteger(active?.id) ? active.id : null,
      blocking_run_sha: SHA40.test(String(active?.head_sha || '')) ? active.head_sha : null,
      blocking_run_status: ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(String(active?.status || '').toLowerCase()) ? String(active.status).toLowerCase() : 'unknown',
    };
  }
  // Only the exact triggering OAuth-only run can waive the same-SHA catch-up
  // shortcut. A missing or ambiguous receipt remains a completed attempt.
  const window = Number(batchWindowMs) || 0;
  if (window > 0 && releaseRuns.some(row => !Number.isFinite(Date.parse(row?.created_at || '')))) {
    throw new Error('RELEASE_HISTORY_TIMESTAMP_INVALID');
  }
  const currentRuns = releaseRuns.filter(row => row?.head_sha === mainSha && row.status === 'completed');
  const authOnlyIds = await readAuthOnlyReleaseIds(releaseRuns, api, {mainSha,now,window});
  if (completedSha === mainSha && !authOnlyIds.has(String(completedReleaseRunId))) {
    return { accepted:false, reason:'NO_NEW_MAIN_SINCE_COMPLETED_RELEASE', main_sha:mainSha, release_branch:RELEASE_BRANCH };
  }
  const mainAttempts = currentRuns.filter(row => !authOnlyIds.has(String(row.id)));

  // At most one actual MEL attempt per window. OAuth maintenance shares
  // active serialization but does not refresh the MEL production proof.
  if (window > 0 && releaseRuns.some(row =>
    !authOnlyIds.has(String(row.id)) && now - Date.parse(row?.created_at || '') < window
  )) {
    return { accepted: false, reason: 'RELEASE_BATCH_WINDOW', main_sha: mainSha, release_branch: RELEASE_BRANCH };
  }
  // A previous completed attempt for the latest SHA means a catch-up event
  // must not schedule a duplicate after that SHA failed. A manual dispatch
  // remains possible for an intentional, supervised retry.
  if ((completedSha || skipPreviouslyCompletedSha) && mainAttempts.length > 0) {
    return { accepted:false, reason:'LATEST_MAIN_ALREADY_ATTEMPTED', main_sha:mainSha, release_branch:RELEASE_BRANCH };
  }
  // The release ref alone is not proof of a completed production deployment.
  // A prior pointer update can succeed while the subsequent confirmation or
  // workflow dispatch fails. Only a successful exact-SHA release is current.
  const alreadyReleased = mainAttempts.some(row => row.conclusion === 'success');
  if (releaseSha === mainSha && alreadyReleased) {
    return { accepted: false, reason: 'ALREADY_CURRENT', main_sha: mainSha, release_branch: RELEASE_BRANCH };
  }
  if (max3Policy && !await promotionReady(api,mainSha,fetchImpl))
    return {accepted:false,reason:'MAX3_CONTROL_OR_CANDIDATE_PENDING',main_sha:mainSha,release_branch:RELEASE_BRANCH};
  if (releaseSha !== mainSha) {
    // Never force-push a release pointer or dispatch an unverified SHA.
    await api('/git/refs/heads/' + RELEASE_BRANCH, {
      method: 'PATCH', payload: { sha: mainSha, force: false },
    });
    let confirmed = false;
    for (let attempt = 0; attempt < 6; attempt++) {
      const updated = await api('/branches/' + RELEASE_BRANCH);
      if (updated?.commit?.sha === mainSha) { confirmed = true; break; }
      if (attempt < 5) await sleepImpl(750 * (attempt + 1));
    }
    if (!confirmed) throw new Error('RELEASE_POINTER_NOT_VERIFIED');
  }
  // GITHUB_TOKEN pushes do not start downstream workflows. An explicit
  // workflow_dispatch is necessary for autonomous releases from MEL Actions.
  assertNoActiveDeploy(await readActiveReleaseRuns());
  // Main may advance while the release pointer is being verified. Do not
  // dispatch a stale SHA; the next reconciliation will promote newer main.
  const latestMainSha = String((await api('/branches/main'))?.commit?.sha || '');
  if (!SHA40.test(latestMainSha) || latestMainSha !== mainSha) {
    throw new Error('CANONICAL_MAIN_CHANGED_BEFORE_DISPATCH');
  }
  // A concurrent promotion can move the release pointer after its earlier
  // verification. Dispatch only when the pointer still names the exact main SHA.
  const latestReleaseSha = String((await api('/branches/' + RELEASE_BRANCH))?.commit?.sha || '');
  if (latestReleaseSha !== mainSha) {
    throw new Error('RELEASE_POINTER_CHANGED_BEFORE_DISPATCH');
  }
  await api('/actions/workflows/deploy-cloudflare-release.yml/dispatches', {
    method: 'POST',
    payload: {
      ref: 'main',
      inputs: {
        release_branch: RELEASE_BRANCH,
        expected_sha: mainSha,
        approval: 'AUTONOMOUS_POLICY',
        autonomous_release: 'true',
        owner_max_autorelease: 'false',
        ...(fullR2Backup === true ? { full_r2_backup: 'true' } : {}),
      },
    },
  });
  return { accepted: true, main_sha: mainSha, release_branch: RELEASE_BRANCH };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const retirementPolicy = existsSync(new URL('../src/evolution/max2-retirement.js', import.meta.url));
  const max3Policy = retirementPolicy && policyContext(process.env);
  const decision = retirementPolicy && !max3Policy
    ? Promise.resolve({ accepted: false, reason: 'OWNER_DEPLOY_APPROVAL_REQUIRED' })
    : requestAutonomousRelease({
      max3Policy,
      token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN,
      requireProtectedRefs: process.env.MEL_REQUIRE_PROTECTED_REFS === 'true',
      completedReleaseSha: process.env.MEL_CATCHUP_COMPLETED_SHA || '',
      completedReleaseRunId: process.env.MEL_CATCHUP_COMPLETED_RUN_ID || '',
      skipPreviouslyCompletedSha: process.env.MEL_SKIP_ALREADY_ATTEMPTED_SHA === 'true',
      batchWindowMs: Number(process.env.MEL_RELEASE_BATCH_WINDOW_MS || 0),
      fullR2Backup: process.env.MEL_FULL_R2_BACKUP === 'true',
    });
  decision
    .then(result => {
      console.log(JSON.stringify(result));
      const outcome = result.accepted ? 'DISPATCHED' : 'DEFERRED';
      console.log('::notice title=MEL production release decision::' + outcome + ': ' + String(result.reason || 'ACCEPTED'));
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
        '## MEL release decision\n\n- Outcome: **' + outcome + '**\n- Reason: ' + String(result.reason || 'ACCEPTED') + '\n- SHA: ' + String(result.main_sha || '') + '\n\nWorkflow success is not production deployment proof.\n');
    })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
