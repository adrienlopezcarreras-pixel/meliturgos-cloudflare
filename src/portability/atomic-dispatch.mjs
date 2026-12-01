// Candidate integration helper for MEL periodic receipts (internal only).
// Call only after existing permission/admission checks and durable reservation.
// A D1 batch is required; a sequence of independent runs is not equivalent.
const NOW_SQL = "(CAST(strftime('%s','now') AS INTEGER)*1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const validId = v => typeof v === 'string' && v.length > 0 && v.length <= 200 && v.trim() === v;
const slots = Object.freeze({
  'companion-source-control-prevalidation:remote-receipt': 'mel.source-control.remote-receipt/v1',
  'companion-infrastructure-prevalidation:remote-receipt': 'mel.infrastructure.remote-receipt/v1',
  'companion-ai-prevalidation:remote-receipt': 'mel.ai.remote-receipt/v1',
});
function reservation(slot, raw) {
  const state = JSON.parse(raw);
  const r = state?.receipt;
  if (!Object.hasOwn(slots, slot) || state?.schema !== slots[slot] ||
      state.status !== 'PREPARED' || state.dispatch_phase !== 'RESERVED' ||
      !validId(r?.command_id) || !validId(r?.device_id) ||
      typeof r?.action !== 'string' || !Number.isSafeInteger(r.prepared_at) ||
      r.prepared_at <= 0 || !Number.isSafeInteger(r.deadline_at) ||
      r.deadline_at <= r.prepared_at) throw new Error('MEL_ATOMIC_RESERVATION_INVALID');
  return state;
}
// Hash the exact UTF-8 bytes persisted in computer_commands, not a reserialized plan.
export async function planSha256(planJson) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(planJson));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
const changed = result => result?.success !== false && result?.meta?.changes === 1;

// The queue insertion and RESERVED -> DISPATCHING transition are one batch.
// No raw plan or payload is stored in the receipt. No second submission on an
// uncertain response. The caller must reconcile the original command identity.
export async function dispatchReservedCommand(db, { slot, raw, sessionId, planJson }) {
  if (typeof db?.batch !== 'function') throw new Error('MEL_ATOMIC_BATCH_REQUIRED');
  const state = reservation(slot, raw), r = state.receipt;
  const plan = JSON.parse(planJson);
  if (!validId(sessionId) || plan?.schema !== 'mel.sovereignty.local-command/v1' ||
      plan.internal_executor !== true || plan.owner_authorized !== true ||
      !Array.isArray(plan.steps) || plan.steps.length !== 1 || plan.steps[0]?.action !== r.action)
    throw new Error('MEL_ATOMIC_PLAN_MISMATCH');
  // Fresh, server-owned attempt identity makes the transitioned snapshot
  // unique to this invocation. Do not rely on connection-local changes()
  // being preserved across D1 statements.
  const attemptId = crypto.randomUUID();
  const next = JSON.stringify({ ...state, dispatch_phase: 'DISPATCHING', dispatch_attempt_id: attemptId,
    session_id: sessionId, plan_sha256: await planSha256(planJson) });
  const advance = db.prepare(`UPDATE mel_sovereignty_runtime_state SET state_json=?,updated_at=${NOW_SQL}
    WHERE id=? AND state_json=? AND ${NOW_SQL} < ?
      AND NOT EXISTS (SELECT 1 FROM computer_commands WHERE id=?)`)
    .bind(next,slot,raw,r.deadline_at,r.command_id);
  const insert = db.prepare(`INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at)
    SELECT ?,?,?,?,'PENDING',? WHERE EXISTS (
      SELECT 1 FROM mel_sovereignty_runtime_state WHERE id=? AND state_json=?
    ) AND ${NOW_SQL} < ?`)
    .bind(r.command_id,r.device_id,sessionId,planJson,r.prepared_at,slot,next,r.deadline_at);
  // If either conditional statement refuses its write, exact snapshot
  // verification fails inside the transaction and rolls both writes back.
  const invariant = db.prepare(`SELECT CASE WHEN EXISTS (
      SELECT 1 FROM mel_sovereignty_runtime_state WHERE id=? AND state_json=?
    ) AND EXISTS (
      SELECT 1 FROM computer_commands WHERE id=? AND device_id=? AND session_id=? AND plan_json=? AND created_at=? AND status='PENDING'
    ) THEN 1 ELSE json('MEL_ATOMIC_DISPATCH_INVARIANT_FAILED') END AS verified`)
    .bind(slot,next,r.command_id,r.device_id,sessionId,planJson,r.prepared_at);
  try {
    const result = await db.batch([advance, insert, invariant]);
    return { confirmed: Array.isArray(result) && result.length === 3 && changed(result[0]) && changed(result[1]) && result[2]?.success === true,
      command_id:r.command_id, device_id:r.device_id, replay_safe:false };
  } catch {
    return { confirmed:false, command_id:r.command_id, device_id:r.device_id, replay_safe:false };
  }
}

// Only a genuinely absent command and the identical expired reservation can
// settle as NOT_SUBMITTED. An ID on another device also prevents release.
// Old DISPATCHING receipts must never be treated as undispatched here.
export async function settleExpiredReservation(db, { slot, raw }) {
  const state = reservation(slot, raw), r = state.receipt;
  const next = JSON.stringify({ ...state, status:'SETTLED',
    diagnosis:{command_id:r.command_id,device_id:r.device_id,status:'NOT_SUBMITTED',
      outcome:'NOT_SUBMITTED',reason:'EXPIRED_RESERVATION_NOT_DISPATCHED',replay_safe:false},
    settled_at:Date.now() });
  const result = await db.prepare(`UPDATE mel_sovereignty_runtime_state SET state_json=?,updated_at=${NOW_SQL}
    WHERE id=? AND state_json=? AND ${NOW_SQL} >= ?
      AND NOT EXISTS (SELECT 1 FROM computer_commands WHERE id=?)`)
    .bind(next,slot,raw,r.deadline_at,r.command_id).run();
  return changed(result);
}
