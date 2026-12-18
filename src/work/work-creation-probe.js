// Only the internal lookup before an atomic insert expects an empty row.
// Public work.status and all reads following creation stay strict.
const creationProbe = Symbol('work.creationProbe');

function matchesGoal(saved, target) {
  return saved?.id === target.id && saved.job_id === target.job_id &&
    saved.conversation_id === target.conversation_id && saved.goal === target.goal;
}

export function checkCreationProbe(context, id, dag) {
  const probe = context?.[creationProbe];
  if (probe?.missing.id !== id) return null;
  if (dag === null) return probe.missing;
  if (probe.expected && !matchesGoal(dag, probe.expected)) {
    throw Object.assign(new Error('WORK_DAG_GOAL_MISMATCH'), {code:'WORK_DAG_GOAL_MISMATCH'});
  }
  return null;
}

export async function readWorkBeforeCreate(bus, id, context, expected = null) {
  const missing = Object.freeze({id, found:false, code:'WORK_DAG_NOT_FOUND'});
  let result;
  try {
    result = await bus.execute('work.status', {id}, {...context, [creationProbe]:{missing, expected}});
  } catch (error) {
    // Older adapters report an explicit miss by exception.
    if ((error?.code ?? error?.message) === 'WORK_DAG_NOT_FOUND') return null;
    throw error;
  }
  if (result === missing) return null;
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      typeof result.status !== 'string' || !result.status || result.found === false ||
      (result.id !== undefined && result.id !== id)) {
    throw Object.assign(new Error('WORK_DAG_STATUS_INVALID'), {code:'WORK_DAG_STATUS_INVALID'});
  }
  return result;
}

// Reuse only the same deterministic chat job after a competing insert.
// The public work.create operation still rejects a duplicate id.
const chatInsert = Symbol('work.chatInsert');

export async function createChatWorkOnce(bus, input, context) {
  const reused = Object.freeze({id:input.id, created:false, code:'WORK_DAG_ALREADY_EXISTS'});
  const output = await bus.execute('work.create', input, {...context, [chatInsert]:reused});
  return output !== reused;
}

export async function verifiedCompetingInsert(context, store, dag) {
  const marker = context?.[chatInsert];
  if (!marker || marker.id !== dag.id || dag.job_id !== dag.id) return null;
  const saved = await store.load();
  if (!matchesGoal(saved, dag)) {
    throw Object.assign(new Error('WORK_DAG_CREATE_UNVERIFIED'), {code:'WORK_DAG_CREATE_UNVERIFIED'});
  }
  return marker;
}
