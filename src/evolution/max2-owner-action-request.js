const id = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,180}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function createMax2OwnerActionRequest(job, action, now = Date.now()) {
  const j = job?.result_json, dag = j?.work_dag, journal = j?.max2_local_journal;
  const receipt = Array.isArray(journal) ? journal.at(-1) : null;
  const node = Array.isArray(dag?.nodes) ? dag.nodes.find(item => item?.id === receipt?.nodeId) : null;
  const plan = dag?.status === 'RUNNING' && node?.status === 'RUNNING' &&
    [1, 2].includes(journal?.length) && receipt?.nodeId === `max2-plan-${journal.length}`;
  const code = dag?.status === 'COMPLETED' && journal?.length === 3 && receipt?.nodeId === 'max2-implement-1' &&
    j?.max2_implementation_intent?.nodeId === receipt.nodeId;
  if (!['cancel', 'skip'].includes(action) || !Number.isSafeInteger(now) || now <= 0 ||
      job?.requested_by !== 'mel-autonomy' || job.status !== 'TEACHER_APPROVED' || !id(job.id) ||
      dag?.job_id !== job.id || !(plan || code) ||
      receipt.schema !== 'mel.max2.local-receipt/v1' || !id(receipt.commandId) ||
      !id(receipt.deviceId) || !id(receipt.sessionId) || !digest(receipt.planDigest)) return null;
  return { schema: 'mel.max2.owner-action-request/v1', action, jobId: job.id,
    commandId: receipt.commandId, deviceId: receipt.deviceId, sessionId: receipt.sessionId,
    planDigest: receipt.planDigest, requestedAt: now };
}

export function readMax2OwnerActionRequest(job) {
  const saved = job?.result_json?.max2_owner_action_request;
  const expected = createMax2OwnerActionRequest(job, saved?.action, saved?.requestedAt);
  return expected && JSON.stringify(saved) === JSON.stringify(expected) ? saved : null;
}
