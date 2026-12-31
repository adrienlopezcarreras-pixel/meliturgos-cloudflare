// Fallback for sparse schedules. Only max3-cloud.yml can claim work via OIDC.
export async function wakeMax3(env, read, dispatch, now = Date.now()) {
  const repo = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
  const sha = env.GITHUB_SHA;
  if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== 'refs/heads/main' ||
      !['workflow_dispatch', 'schedule'].includes(env.GITHUB_EVENT_NAME) ||
      !/^[a-f0-9]{40}$/.test(sha)) return 'excluded';
  const root = '/repos/' + repo;
  const workflow = 'max3-cloud.yml';
  const [main, release] = await Promise.all(['main', 'release/mel-2026-09-10-r3-3']
    .map(branch => read(root + '/git/ref/heads/' + branch)));
  if (main?.object?.sha !== sha || release?.object?.sha !== sha) return 'unaligned';
  for (const event of ['schedule', 'workflow_dispatch']) {
    const data = await read(root + '/actions/workflows/' + workflow +
      '/runs?branch=main&event=' + event + '&per_page=10');
    if (!Array.isArray(data?.workflow_runs)) return 'unknown';
    for (const run of data.workflow_runs) {
      const time = Date.parse(run.created_at);
      if (run.status !== 'completed' || !Number.isFinite(time) ||
          now - time < 30 * 60_000) return 'active-or-recent';
    }
  }
  await dispatch({ workflow, ref: 'main', inputs: {} });
  return 'requested';
}
