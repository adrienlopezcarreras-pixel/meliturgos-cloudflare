export const STALE_QUEUED_RUN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const ALLOWED_WORKFLOWS = new Set([
  'full-candidate-ci',
  'runtime-teacher-smoke',
  'GEN2-42 authenticated runtime tick',
]);
const ALLOWED_BRANCHES = new Set([
  'main',
  'candidate/mel-clean-autonomy',
]);

/**
 * Select only obsolete queued runs from narrowly scoped workflows.
 * A run is stale only when it is at least seven days old and its exact SHA
 * is no longer the current HEAD of its protected working branch.
 */
export function findStaleQueuedRuns(runs, branchHeads, now = Date.now()) {
  if (!Array.isArray(runs) || !branchHeads || typeof branchHeads !== 'object') return [];

  return runs.filter(run => {
    const id = Number(run?.id || 0);
    const workflow = String(run?.name || '');
    const status = String(run?.status || '').toLowerCase();
    const branch = String(run?.head_branch || '');
    const sha = String(run?.head_sha || '').toLowerCase();
    const currentHead = String(branchHeads[branch] || '').toLowerCase();
    const createdAt = Date.parse(String(run?.created_at || ''));

    if (!Number.isSafeInteger(id) || id <= 0) return false;
    if (status !== 'queued') return false;
    if (!ALLOWED_WORKFLOWS.has(workflow) || !ALLOWED_BRANCHES.has(branch)) return false;
    if (!/^[a-f0-9]{40}$/.test(sha) || !/^[a-f0-9]{40}$/.test(currentHead)) return false;
    if (sha === currentHead) return false;
    if (!Number.isFinite(createdAt) || createdAt > now) return false;
    if (now - createdAt < STALE_QUEUED_RUN_AGE_MS) return false;
    return true;
  }).sort((left, right) => Date.parse(left.created_at) - Date.parse(right.created_at));
}
