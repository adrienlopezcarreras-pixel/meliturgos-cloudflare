import { WORK_DAG_STATUS, WORK_NODE_STATUS, unconfirmedWorkCheckpoint, validateWorkDag } from './work-dag.js';

const TERMINAL_NODE_STATUSES = new Set([
  WORK_NODE_STATUS.COMPLETED,
  WORK_NODE_STATUS.FAILED,
  WORK_NODE_STATUS.BLOCKED,
]);

export function summarizeWorkDag(dag) {
  validateWorkDag(dag);

  const counts = Object.fromEntries(Object.values(WORK_NODE_STATUS).map((status) => [status, 0]));
  for (const node of dag.nodes) {
    if (Object.hasOwn(counts, node.status)) counts[node.status] += 1;
  }

  const conflict = unconfirmedWorkCheckpoint(dag);
  const blockCode = conflict ? 'WORK_CHECKPOINT_RESULT_UNCONFIRMED' : dag.nodes.find(node =>
    [WORK_NODE_STATUS.BLOCKED, WORK_NODE_STATUS.FAILED].includes(node.status) &&
    ['WORK_EXECUTION_UNCONFIRMED', 'WORK_EXECUTOR_FAILED'].includes(node.error))?.error;
  const completed = !conflict && dag.status === WORK_DAG_STATUS.COMPLETED &&
    dag.nodes.every((node) => node.status === WORK_NODE_STATUS.COMPLETED);
  const blocked = conflict || dag.status === WORK_DAG_STATUS.BLOCKED ||
    dag.nodes.some((node) => [WORK_NODE_STATUS.FAILED, WORK_NODE_STATUS.BLOCKED].includes(node.status));
  const waitingTeacherNodeIds = dag.nodes
    .filter((node) => node.status === WORK_NODE_STATUS.WAITING_TEACHER)
    .map((node) => node.id);
  const runnableNodeIds = blocked ? [] : dag.nodes
    .filter((node) => node.status === WORK_NODE_STATUS.PENDING)
    .filter((node) => (node.depends_on || []).every((dep) =>
      dag.nodes.find((candidate) => candidate.id === dep)?.status === WORK_NODE_STATUS.COMPLETED))
    .map((node) => node.id);

  return {
    id: dag.id,
    job_id: dag.job_id,
    candidate_branch: dag.candidate_branch || null,
    candidate_sha: dag.candidate_sha || null,
    status: conflict ? WORK_DAG_STATUS.BLOCKED : dag.status,
    ...(blockCode ? {block_code:blockCode} : {}),
    completed,
    blocked,
    terminal: completed || blocked || dag.nodes.every((node) => TERMINAL_NODE_STATUSES.has(node.status)),
    node_counts: counts,
    runnable_node_ids: runnableNodeIds,
    waiting_teacher_node_ids: waitingTeacherNodeIds,
    updated_at: dag.updated_at || null,
  };
}

export function isWorkDagComplete(dag) {
  return summarizeWorkDag(dag).completed;
}
