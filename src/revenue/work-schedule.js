import { readMaintenanceFence } from '../maintenance/maintenance-gate.js';
// MEL WORK on its own, end to end: every 6 hours the hourly maintenance cron
// runs one autonomous cycle (bounty offers only, no human step). MEL writes the
// deliverable and hands it in herself through the owner's PC (Companion). A
// deliverable that could not be handed in yet (PC off, daily limit) is retried
// every hour, and every resolved contract MEL lost is turned into a lesson. Nothing here can move funds; rewards land in MEL's wallet.

import { streamDirectWork } from './work-stream.js';
import { queueTaskmarketSubmission, refreshTaskmarketSubmissions } from './taskmarket-autosubmit.js';
import { reviewSubmissionOutcomes } from './work-lessons.js';
import { ensureTaskmarketWalletImport } from './taskmarket-cloud.js';

export const MEL_WORK_SCHEDULE_MINUTE = 29;
export const MEL_WORK_SCHEDULE_HOURS = Object.freeze([0, 6, 12, 18]);
export const MEL_WORK_MAX_DAILY_DRAFTS = 4;
const RETRYABLE = new Set(['COMPANION_OFFLINE', 'DAILY_LIMIT_REACHED', 'QUEUE_FAILED', 'LEGAL_ACCEPTANCE_REQUIRED', 'CLOUD_SUBMIT_FAILED']);

async function draftsLast24h(db, now) {
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS mel_work_artifacts (id TEXT PRIMARY KEY, mission_id TEXT NOT NULL, content TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL)').run();
    const row = await db.prepare('SELECT COUNT(*) AS n FROM mel_work_artifacts WHERE created_at > ?').bind(new Date(now.getTime() - 86_400_000).toISOString()).first();
    return Number.isSafeInteger(row?.n) && row.n >= 0 ? row.n : null;
  } catch { return null; }
}

// Deliverables finished while the PC was off (or over the daily limit) are handed in later.
export async function retryPendingSubmissions(env, { now = Date.now(), queue = queueTaskmarketSubmission } = {}) {
  const db = env?.DB;
  const fence = await readMaintenanceFence(db);
  if (fence.paused) return { retried:0, status:'PAUSED_FOR_MAINTENANCE' };
  let rows = [];
  try {
    rows = (await db.prepare(`SELECT id, result, updated_at FROM mel_work_cycles WHERE state='COMPLETE' AND updated_at > ?
      AND CASE WHEN json_valid(result) THEN json_extract(result,'$.submission') IN (${Array.from(RETRYABLE, () => '?').join(',')})
        AND json_extract(result,'$.artifactId') <> '' ELSE 0 END
      ORDER BY CASE WHEN json_valid(result) THEN COALESCE(json_extract(result,'$.last_retry_at'),updated_at) ELSE updated_at END,
        updated_at, id LIMIT 10`).bind(new Date(now - 3 * 86_400_000).toISOString(), ...RETRYABLE).all())?.results || [];
  } catch { return { retried: 0 }; }
  let retried = 0;
  for (const row of rows) {
    let result = null;
    try { result = JSON.parse(row.result || '{}'); } catch { continue; }
    if (!RETRYABLE.has(result?.submission) || !result.artifactId) continue;
    const queued = await queue(env, { artifactId: result.artifactId, taskId: result.missionId, mode: result.mode, status: result.status, now }).catch(e => ({ status: 'QUEUE_FAILED', code: String(e?.message || '') }));
    const previous = result.submission;
    result.submission = queued?.status || 'QUEUE_FAILED';
    result.last_retry_at = new Date(now).toISOString();
    // Rotate attempts even on a repeated refusal without extending the 72h window.
    // A concurrent receipt takes precedence over this worker's stale copy.
    const updated = RETRYABLE.has(result.submission) ? row.updated_at : result.last_retry_at;
    const write = await db.prepare("UPDATE mel_work_cycles SET result=?, updated_at=? WHERE id=? AND state='COMPLETE' AND result=? AND updated_at=?")
      .bind(JSON.stringify(result), updated, row.id, row.result, row.updated_at).run();
    if (write?.success === false) throw new Error('WORK_RETRY_WRITE_FAILED');
    if (write?.meta?.changes === 1 && previous !== result.submission) retried += 1;
    if (['COMPANION_OFFLINE', 'DAILY_LIMIT_REACHED', 'LEGAL_ACCEPTANCE_REQUIRED'].includes(result.submission)) break;
  }
  return { retried };
}

export async function runScheduledMelWork(env, { now = new Date(), run = streamDirectWork, startCycle = true } = {}) {
  const fence = await readMaintenanceFence(env?.DB);
  if (fence.paused) return { status:'PAUSED_FOR_MAINTENANCE' };
  if (String(env?.MEL_WORK_AUTONOMOUS || 'on').toLowerCase() === 'off') return { status: 'DISABLED' };
  if (!env?.DB?.prepare || typeof env?.AI?.run !== 'function') return { status: 'RUNTIME_UNAVAILABLE' };
  // Once: copy the PC Taskmarket keystore to the vault so hand-ins work PC off.
  await ensureTaskmarketWalletImport(env, { now: now.getTime() }).catch(() => null);
  await refreshTaskmarketSubmissions(env, { now: now.getTime() }).catch(() => null);
  await retryPendingSubmissions(env, { now: now.getTime() }).catch(() => null);
  // A cycle still RUNNING after 30 min was cut (deploy, limit): say so.
  await env.DB.prepare("UPDATE mel_work_cycles SET state='INTERRUPTED', result=?, updated_at=? WHERE state='RUNNING' AND updated_at < ?")
    .bind(JSON.stringify({ status: 'INTERRUPTED' }), now.toISOString(), new Date(now.getTime() - 30 * 60_000).toISOString()).run().catch(() => null);
  // Won or lost? Each lost contract becomes a lesson for the next cycles.
  await reviewSubmissionOutcomes(env, { now: now.getTime() }).catch(() => null);
  // The hourly batch only does housekeeping: a cycle started there shared the
  // invocation with ~15 tasks and was cut (14 INTERRUPTED for 5 COMPLETE).
  if (!startCycle) return { status: 'HOUSEKEEPING_ONLY' };
  if (!MEL_WORK_SCHEDULE_HOURS.includes(now.getUTCHours())) return { status: 'NOT_SCHEDULED_HOUR' };
  const drafts = await draftsLast24h(env.DB, now);
  if (drafts === null) return { status: 'DAILY_DRAFT_COUNT_UNAVAILABLE' };
  if (drafts >= MEL_WORK_MAX_DAILY_DRAFTS) return { status: 'DAILY_DRAFT_LIMIT', drafts };
  const text = await (await run({ env, autonomous: true })).text();
  const events = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const done = events.find(e => e.type === 'done');
  const error = events.find(e => e.type === 'error');
  if (!done) return { status: 'FAILED', code: error?.code || 'NO_RESULT' };
  const r = done.result || {};
  return { status: r.status || 'DONE', artifactId: r.artifactId || null, missionId: r.missionId || null, submission: r.submission || null };
}

/** A WORK cycle gets its own per-minute invocation, at minute 29 of each scheduled hour. */
export function isDedicatedWorkMinute(date) {
  return date.getUTCMinutes() === MEL_WORK_SCHEDULE_MINUTE && MEL_WORK_SCHEDULE_HOURS.includes(date.getUTCHours());
}
