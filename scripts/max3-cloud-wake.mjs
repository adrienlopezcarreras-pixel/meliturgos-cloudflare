import { releaseBranch } from '../src/max3/cloud-runner.js';
// Fallback for sparse schedules. Only max3-cloud.yml can claim work via OIDC.
export async function wakeMax3(env, read, dispatch, now = Date.now()) {
  const repo = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
  const sha = env.GITHUB_SHA;
  if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== 'refs/heads/main' ||
      !['workflow_dispatch', 'schedule'].includes(env.GITHUB_EVENT_NAME) ||
      !/^[a-f0-9]{40}$/.test(sha)) return 'excluded';
  const root = '/repos/' + repo;
  const workflow = 'max3-cloud.yml';
  const [main, release] = await Promise.all(['main', releaseBranch]
    .map(branch => read(root + '/git/ref/heads/' + branch)));
  if (main?.object?.sha !== sha || !/^[a-f0-9]{40}$/.test(release?.object?.sha || '')) return 'unaligned';
  // A new main revision has no authority over the deployed revision.
  // The Worker checks deployed SHA, owner approval and STOP on every RPC.
  const ref = release.object.sha === sha ? 'main' : releaseBranch;
  const target = release.object.sha;
  for (const event of ref === 'main' ? ['schedule', 'workflow_dispatch'] : ['workflow_dispatch']) {
    const data = await read(root + '/actions/workflows/' + workflow +
      '/runs?branch=' + encodeURIComponent(ref) + '&event=' + event + '&per_page=10');
    if (!Array.isArray(data?.workflow_runs)) return 'unknown';
    for (const run of data.workflow_runs) {
      if (run.status === 'completed' && run.head_sha && run.head_sha !== target) continue;
      const time = Date.parse(run.created_at);
      if (run.status !== 'completed' || !Number.isFinite(time) ||
          now - time < 30 * 60_000) return 'active-or-recent';
    }
  }
  if (ref === releaseBranch) {
    const current = await read(root + '/git/ref/heads/' + ref);
    if (current?.object?.sha !== target) return 'unaligned';
  }
  await dispatch({ workflow, ref, inputs: {} });
  return ref === 'main' ? 'requested' : 'requested-release';
}

// Recheck during long relay watches. A lost dispatch response must never
// cause a second attempt by this watcher, even if GitHub lists no run yet.
export function createWakePoll(env, read, dispatch, clock = Date.now) {
  let due = 0;
  return async function poll() {
    const now = clock();
    if (now < due) return;
    due = Infinity;
    let sent = false;
    try {
      const status = await wakeMax3(env, read, async job => {
        sent = true;
        await dispatch(job);
        due = clock() + 30 * 60_000;
      }, now);
      if (!sent && status !== 'excluded') due = clock() + 5 * 60_000;
      return status;
    } catch {
      if (!sent) due = clock() + 5 * 60_000;
      return sent ? 'dispatch-unconfirmed' : 'read-unavailable';
    }
  };
}
