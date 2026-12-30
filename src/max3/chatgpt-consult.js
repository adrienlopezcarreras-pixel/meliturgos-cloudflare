// Canonical MEL CORE queue (#4402); no direct model call or alternate provider.
// The adapter is scoped to one admitted mission and never grants execution.
const REQUEST = 'chatgpt.consult.request';
const GET = 'chatgpt.consult.get';
const ESTABLISHED = new Set(['PENDING', 'ANSWERED', 'EXPIRED']);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const validId = id => typeof id === 'string' && /^gptc_[a-f0-9]{24}$/.test(id);

export function createMax3ChatGPTConsult({ missionId, owner, loadBus, checkAuthority }) {
  if (typeof missionId !== 'string' || !missionId || typeof owner !== 'string' || !owner ||
      typeof loadBus !== 'function' || typeof checkAuthority !== 'function')
    fail('MAX3_CHATGPT_CONFIGURATION_INVALID');
  let bus;
  return async ({ id, key, poll = false, question, context = '' }) => {
    // Bind both the queue key and conversation namespace to the attempt, not
    // the owner chat. Never truncate identities: that would introduce collisions.
    const prefix = missionId + ':';
    if (typeof key !== 'string' || !key.startsWith(prefix) ||
        !/^[1-9][0-9]{0,8}$/.test(key.slice(prefix.length)) || key.length + 5 > 200)
      fail('MAX3_CHATGPT_KEY_INVALID');
    const correlation = 'max3:' + key;
    if (poll ? !validId(id) : (id != null || typeof question !== 'string' || !question.trim() ||
        question.length > 8000 || typeof context !== 'string' || context.length > 6000))
      fail('MAX3_CHATGPT_REQUEST_INVALID');
    if (await checkAuthority() !== true) fail('MAX3_CHATGPT_AUTHORITY_REVOKED');
    bus ??= await loadBus();
    if (!bus || typeof bus.execute !== 'function' || typeof bus.list !== 'function' ||
        ![REQUEST, GET].every(capability => bus.list().some(row => row.id === capability &&
          row.enabled === true && row.health === 'HEALTHY')))
      fail('MAX3_CHATGPT_TRANSPORT_UNAVAILABLE');
    // Loading the canonical bus can take time; recheck the owner/device fence.
    if (await checkAuthority() !== true) fail('MAX3_CHATGPT_AUTHORITY_REVOKED');
    const row = await bus.execute(poll ? GET : REQUEST, poll ? { id } : {
      question, context, conversation_id: correlation, request_key: correlation,
    }, { owner, requestId: correlation });
    // A real queue operation may already have completed while STOP changed.
    // Do not accept its receipt or advice after revocation; the orchestrator
    // retains its durable correlation key and never blindly resubmits.
    if (await checkAuthority() !== true) fail('MAX3_CHATGPT_AUTHORITY_REVOKED');
    if (!row || !validId(row.id) || (poll && row.id !== id) ||
        row.conversation_id !== correlation || row.answer_is_advisory !== true ||
        !ESTABLISHED.has(row.status) ||
        (row.status === 'ANSWERED' ? (row.provenance !== 'chatgpt-companion' ||
          typeof row.answer !== 'string' || !row.answer.trim() || row.answer.length > 12000) :
          (row.answer != null || row.provenance != null)))
      fail('MAX3_CHATGPT_RECEIPT_MISMATCH');
    // Expose only the receipt and bounded advisory text to the orchestrator.
    return { id: row.id, status: row.status,
      ...(row.status === 'ANSWERED' ? { answer: row.answer.slice(0, 1500) } : {}) };
  };
}
