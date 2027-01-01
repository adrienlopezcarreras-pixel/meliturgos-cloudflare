export const releaseBranch = 'release/mel-2026-09-10-r3-3';
export const cloudBranches = ['main', releaseBranch];

export function matchesCloudRunner(actor, repository) {
  if (!repository || actor?.repository !== repository ||
      !Number.isSafeInteger(actor.run_id) || actor.run_id <= 0 ||
      !['schedule', 'workflow_dispatch'].includes(actor.event_name)) return false;
  const branch = actor.event_name === 'schedule' ? ['main'] : cloudBranches;
  return branch.some(name => actor.ref === 'refs/heads/' + name &&
    actor.workflow_ref === repository + '/.github/workflows/max3-cloud.yml@' + actor.ref);
}
