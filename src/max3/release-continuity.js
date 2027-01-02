import { cloudEnabled, cloudReady } from './cloud.js';
import { REPAIR_RELEASE_GATES } from '../evolution/verified-repair-release.js';
import { readRepairGitHubJson } from '../evolution/repair-github-json.js';

const repo = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const valid = n => Number.isSafeInteger(n) && n > 0;

// The build, not the incoming runner, identifies the release and the owner's
// generation before the swap. A subsequent STOP changes that generation.
export function canContinue(env, c, version) {
  return cloudEnabled(env) && valid(version) && c?.owner_control_version === version &&
    c.paused === true && c.max_autonomy === false && c.max_remembered === true &&
    c.status === 'PAUSED' && c.source === 'release-launch-bootstrap' &&
    c.reason === 'NEW_RELEASE_AWAITING_OWNER_LAUNCH' && valid(c.updated_at) && c.updated_at > version &&
    !c.owner_stopped && !c.repair && !c.repair_invalid && !c.max2_cutover &&
    !c.max2_continuity && !c.max2_one_click_intent && !c.max2_release_reauthorization_required;
}

export async function releaseHealthy({runId, sha, token, fetchImpl, pausedAt, checkPause=true}) {
  if (!valid(runId) || (checkPause && !valid(pausedAt)) || !/^[a-f0-9]{40}$/.test(sha)) return false;
  const path = 'actions/runs/' + runId;
  const opts = {token, fetchImpl};
  const {data:run} = await readRepairGitHubJson(path, opts);
  if (run?.id !== runId || run.repository?.full_name !== repo || run.head_repository?.full_name !== repo ||
      run.head_sha !== sha || run.path !== '.github/workflows/deploy-cloudflare-release.yml' ||
      run.event !== 'workflow_dispatch' || run.head_branch !== 'main' ||
      run.status !== 'completed' || run.conclusion !== 'success' || !valid(run.run_attempt)) return false;
  const {data:page} = await readRepairGitHubJson(path + '/attempts/' + run.run_attempt + '/jobs?per_page=100', opts);
  const jobs = page?.jobs;
  if (!Array.isArray(jobs) || page.total_count !== jobs.length ||
      jobs.some(job => job?.status !== 'completed' || !['success','skipped'].includes(job.conclusion))) return false;
  return REPAIR_RELEASE_GATES.every(name => {
    const matches = jobs.filter(j => j.name === name);
    if (matches.length !== 1) return false;
    const job = matches[0];
    if (name === 'full-autonomy-certification' && job.conclusion === 'skipped') return true;
    return job.conclusion === 'success' && (name !== 'deploy' || !checkPause ||
      (Date.parse(job.started_at) <= pausedAt && pausedAt < Date.parse(job.completed_at) + 1000));
  });
}

// Never run a mission here. The normal atomic claim checks the resulting
// control and maintenance fence again. A transient failure retries on wake.
export async function continueAfterRelease({env, control, sha, runId, version, token, fetchImpl,
  readFence, readiness, save, read}) {
  const wait = reason => ({reason});
  if (!canContinue(env, control, version)) return wait('CONTROL_NOT_READY');
  if (!await releaseHealthy({runId, sha, token, fetchImpl, pausedAt:control.updated_at}))
    return wait('RELEASE_HEALTH_PENDING');
  if ((await readFence(env.DB)).paused !== false) return wait('MAINTENANCE');
  const proof = await readiness(env);
  if (proof?.ok !== true || proof.launch_ready !== true || proof.candidate_sha !== sha ||
      !/^[a-f0-9]{64}$/.test(proof.gate_digest || '')) return wait('RELEASE_READINESS_PENDING');
  if ((await readFence(env.DB)).paused !== false) return wait('MAINTENANCE');
  try {
    await save(env.DB, {paused:false, max_autonomy:true, source:'verified-release-restore',
      reason:'owner-max-autonomy', expected_updated_at:control.updated_at,
      launch_approved_sha:sha, launch_approved_at:proof.evaluated_at || new Date().toISOString(),
      launch_gate_digest:proof.gate_digest});
  } catch (error) {
    if (error?.code !== 'AUTONOMY_CONTROL_CHANGED') throw error;
    return wait('CONTROL_CHANGED');
  }
  const current = await read(env.DB);
  return current.owner_control_version === version && cloudReady(env, current, sha)
    ? {control:current} : wait('CONTROL_CHANGED');
}
