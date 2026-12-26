import { flattenRoadmap, isClosedRoadmapStatus } from '../roadmap/master-roadmap.js';
import { roadmapCodeMissionGoal } from '../evolution/roadmap-code-missions.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const sameList = (left, right) => Array.isArray(left) && Array.isArray(right)
  && left.length === right.length && left.every((value, index) => value === right[index]);

// Preparation is read-only. A task is not permission to execute it.
export async function prepareRoadmapTask(repository, jobId) {
  if (!repository || typeof repository.get !== 'function' ||
      typeof jobId !== 'string' || !jobId.trim()) fail('MAX3_JOB_REFERENCE_REQUIRED');
  const job = await repository.get(jobId);
  if (!job) fail('MAX3_JOB_NOT_FOUND');
  const context = job.optional_context;
  if (job.requested_by !== 'mel-autonomy' ||
      !['QUEUED', 'PLANNING', 'MAX3_ASSIGNED'].includes(job.status) ||
      !context || typeof context !== 'object' ||
      typeof context.roadmap_id !== 'string') fail('MAX3_ROADMAP_JOB_REQUIRED');

  const item = flattenRoadmap().find(row => row.id === context.roadmap_id);
  if (!item || isClosedRoadmapStatus(item.status) ||
      ['BLOCKED_HUMAN', 'BLOCKED_EXTERNAL'].includes(item.status) ||
      item.mode !== 'IMPLEMENT' || item.proof_recipe_only ||
      !item.contract_revision || !Array.isArray(item.code_paths) || !item.code_paths.length ||
      !Array.isArray(item.test_paths) || !item.test_paths.length ||
      !Array.isArray(item.acceptance) || !item.acceptance.length)
    fail('MAX3_ROADMAP_TASK_UNAVAILABLE');
  if (job.goal !== roadmapCodeMissionGoal(item) ||
      context.roadmap_contract_revision !== item.contract_revision ||
      context.work_mode !== item.mode || context.required_proof !== item.required_proof ||
      !sameList(context.code_paths, item.code_paths) ||
      !sameList(context.test_paths, item.test_paths) ||
      !sameList(context.acceptance, item.acceptance))
    fail('MAX3_ROADMAP_CONTRACT_STALE');

  return {
    jobId: job.id,
    roadmapId: item.id,
    contractRevision: item.contract_revision,
    goal: job.goal,
    files: [...new Set([...item.code_paths, ...item.test_paths])],
    tests: [...item.test_paths],
    acceptance: [...item.acceptance],
    requiredProof: item.required_proof,
  };
}
