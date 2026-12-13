import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { REPO, RELEASE_BRANCH, readAuthOnlyReleaseIds } from './mel-autonomous-release-dispatch.mjs';

const HOUR = 3600000;
const SHA40 = /^[0-9a-f]{40}$/i;

// Read-only preflight. The existing serialized release workflow rechecks all
// authoritative gates before any release-pointer mutation or deployment.
export async function reconcileDueRelease({ proof, token, fetchImpl = fetch, now = Date.now() } = {}) {
  const skip = reason => ({ requested: false, reason });
  if (proof?.ok !== true || proof.max_autonomy !== true || proof.paused !== false) return skip('OWNER_MAX_NOT_ACTIVE');
  if (typeof token !== 'string' || !token) throw new Error('RECONCILE_TOKEN_REQUIRED');
  const headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' };
  const api = async (path, body) => {
    const response = await fetchImpl('https://api.github.com/repos/' + REPO + path,
      { headers, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Error('RECONCILE_GITHUB_HTTP_' + response.status);
    if (body) {
      if (response.status !== 204) throw new Error('RECONCILE_DISPATCH_UNACKNOWLEDGED');
      return null;
    }
    return response.json();
  };
  const main = await api('/branches/main');
  const release = await api('/branches/' + RELEASE_BRANCH);
  const sha = main?.commit?.sha;
  if (!SHA40.test(sha || '') || !SHA40.test(release?.commit?.sha || '')) throw new Error('RECONCILE_REF_INVALID');
  if (main.protected !== true || release.protected !== true) return skip('PROTECTED_REFS_REQUIRED');
  const runs = (await api('/actions/workflows/deploy-cloudflare-release.yml/runs?per_page=100'))?.workflow_runs;
  if (!Array.isArray(runs) || runs.some(row => !Number.isFinite(Date.parse(row?.created_at)))) throw new Error('RECONCILE_RELEASE_HISTORY_INVALID');
  if (runs.some(row => row?.status !== 'completed')) return skip('PRODUCTION_DEPLOY_ALREADY_ACTIVE');
  const authOnlyIds = await readAuthOnlyReleaseIds(runs, api, {mainSha:sha,now,window:HOUR});
  const mainAttempts = runs.filter(row => !authOnlyIds.has(String(row.id)));
  if (mainAttempts.some(row => row?.head_sha === sha && row.status === 'completed')) return skip('LATEST_MAIN_ALREADY_ATTEMPTED');
  if (mainAttempts.some(row => now - Date.parse(row.created_at) < HOUR)) return skip('RELEASE_BATCH_WINDOW');
  const promotions = (await api('/actions/workflows/mel-autonomous-production-release.yml/runs?per_page=100'))?.workflow_runs;
  if (!Array.isArray(promotions)) throw new Error('RECONCILE_PROMOTION_HISTORY_INVALID');
  if (promotions.some(row => row?.status !== 'completed')) return skip('RELEASE_PROMOTION_ALREADY_ACTIVE');
  await api('/actions/workflows/mel-autonomous-production-release.yml/dispatches',
    { ref: 'main', inputs: { reconcile_only: 'true' } });
  return { requested: true, reason: 'RECONCILIATION_REQUESTED', main_sha: sha };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The sanitized artifact collapses absent or malformed paused values to false.
  // Use the authenticated raw response here so explicit owner state is required.
  reconcileDueRelease({ proof: JSON.parse(readFileSync('tick-response.raw.json','utf8')), token: process.env.GH_TOKEN })
    .then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
