import {readerPaths,readerEvidence} from './core-reader-incidents.js';
import { deriveDevelopmentJobId } from '../evolution/development-request-identity.js';

// Owner golden rule (26/10): every error, wherever it happens in MEL, becomes a
// MAX task that fixes it, permanently. Server errors are recorded here once per
// fingerprint (route + code); the hourly self-audit hands each new or returning
// one to MAX through the supervised development queue (Council, then mentor).
// A fingerprint seen again after its repair had a day reopens it.

const DAY_MS = 86_400_000;
// Error repairs are admitted one at a time; the ledger retains every other
// fingerprint durably as OPEN until a later supervised admission pass.
export const MAX_REPAIRS_PER_RUN = 1;
const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const schemaReady = new WeakMap();
function ensureSchema(db) {
  if (!schemaReady.has(db)) {
    schemaReady.set(db, db.prepare(`CREATE TABLE IF NOT EXISTS mel_error_ledger (
      fingerprint TEXT PRIMARY KEY, source TEXT NOT NULL, code TEXT NOT NULL, detail TEXT,
      count INTEGER NOT NULL DEFAULT 0, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN', job_id TEXT, queued_at INTEGER, repairs INTEGER NOT NULL DEFAULT 0)`).run()
      .catch(error => { schemaReady.delete(db); throw error; }));
  }
  return schemaReady.get(db);
}

export function errorFingerprint(source, code) {
  // Ids and numbers inside a route are not part of the error's identity.
  return clean(source, 160).replace(/\/[0-9a-f-]{8,}|\/\d+/gi, '/:id') + '|' + clean(code, 120);
}

// covered: the error already has its own repair path (self-audit streak →
// Council → MAX); the ledger keeps it visible without a second task.
export async function recordError(db, { source, code, detail = '', now = Date.now(), covered = false, episodeSince } = {}) {
  if (!db?.prepare || !source || !code) return null;
  await ensureSchema(db);
  const fingerprint = errorFingerprint(source, code);
  // Two observers can see the same wait before either writes its watchdog.
  // Count one occurrence per episode even across concurrent D1 writers.
  const since = source === 'max2/local' && Number.isSafeInteger(episodeSince)
    && episodeSince > 0 && episodeSince <= now ? episodeSince : null;
  await db.prepare(`INSERT INTO mel_error_ledger (fingerprint, source, code, detail, count, first_seen, last_seen, status)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(fingerprint) DO UPDATE SET count = count + 1,
      first_seen = MIN(first_seen, excluded.first_seen),
      detail = CASE WHEN excluded.last_seen > last_seen THEN excluded.detail ELSE detail END,
      last_seen = MAX(last_seen, excluded.last_seen)
    WHERE ? IS NULL OR last_seen < ?`)
    .bind(fingerprint, clean(source, 160), clean(code, 120), clean(detail, 300), now, now, covered ? 'COVERED' : 'OPEN', since, since).run();
  return fingerprint;
}

// The observer batches these writes BEFORE its cursor CAS. D1 serializes
// the transaction. A failed transaction or a competing observer consumes
// neither a second occurrence nor an audit position without its incident.
export async function prepareIncidentWrite(db,{code,count,detail,at,key,previous}){
  if(!Number.isSafeInteger(count)||count<1||count>256||!/^TOOL_[A-Z_]+_FAILED$/.test(code))
    throw Error('INVALID_CORE_INCIDENT');
  await ensureSchema(db);
  return db.prepare(`INSERT INTO mel_error_ledger (fingerprint,source,code,detail,count,first_seen,last_seen,status)
    SELECT ?,'core/tool',?,?,?,?,?,'OPEN'
    WHERE COALESCE((SELECT last_seen FROM dev_bridge_state WHERE bridge_id=?),-1)=?
    ON CONFLICT(fingerprint) DO UPDATE SET count=count+excluded.count,
      detail=excluded.detail,last_seen=MAX(last_seen,excluded.last_seen)`)
    .bind(errorFingerprint('core/tool',code),code,clean(detail,300),count,at,at,key,previous);
}

/** Reads the error code of a failed JSON response without consuming it. */
export async function errorCodeOf(response) {
  try {
    const body = await response.clone().json();
    return clean(body?.code || body?.error, 120) || 'HTTP_' + response.status;
  } catch { return 'HTTP_' + response.status; }
}

// The queue derives its durable job ID from both requestKey and goal. Freeze
// the complete request before admission so changing occurrence counters cannot
// generate another job after an interrupted acknowledgement. One snapshot per
// fingerprint; subsequent repair generations atomically replace older ones.
async function ensureRepairSnapshots(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS mel_error_repair_snapshot (
    fingerprint TEXT PRIMARY KEY, generation INTEGER NOT NULL,
    request_json TEXT NOT NULL)`).run();
}

async function repairSnapshot(db, row, options) {
  const generation = Number(row.repairs) + 1;
  await db.prepare(`INSERT INTO mel_error_repair_snapshot(fingerprint,generation,request_json)
    SELECT ?,?,? WHERE EXISTS (
      SELECT 1 FROM mel_error_ledger WHERE fingerprint=? AND status='OPEN' AND repairs=?
    )
    ON CONFLICT(fingerprint) DO UPDATE SET generation=excluded.generation,request_json=excluded.request_json
    WHERE mel_error_repair_snapshot.generation < excluded.generation`)
    .bind(row.fingerprint, generation, JSON.stringify(options), row.fingerprint, Number(row.repairs)).run();
  const saved = await db.prepare(`SELECT s.request_json FROM mel_error_repair_snapshot s
    JOIN mel_error_ledger e ON e.fingerprint=s.fingerprint
    WHERE s.fingerprint=? AND s.generation=? AND e.status='OPEN' AND e.repairs=?`)
    .bind(row.fingerprint, generation, Number(row.repairs)).first();
  return saved ? JSON.parse(saved.request_json) : null;
}

// Repair only the ledger pointer, never create or execute a missing job.
// The frozen request and an existing exact canonical job are both required.
async function reconcileMissingRepairLinks(db, now) {
  // A bounded pass must not repeatedly examine the same unrepairable prefix.
  // Persist one cursor, not one row per failed candidate. Wrap at the end.
  await db.prepare(`CREATE TABLE IF NOT EXISTS mel_error_reconciliation_cursor (
    id INTEGER PRIMARY KEY CHECK(id=1), fingerprint TEXT NOT NULL)`).run();
  const cursor = await db.prepare('SELECT fingerprint FROM mel_error_reconciliation_cursor WHERE id=1').first();
  const after = cursor?.fingerprint || '';
  const candidates = (await db.prepare(`SELECT e.fingerprint,e.job_id,e.repairs,s.request_json
    FROM mel_error_ledger e JOIN mel_error_repair_snapshot s
      ON s.fingerprint=e.fingerprint AND s.generation=e.repairs
    WHERE e.status='QUEUED' AND e.queued_at <= ? AND e.fingerprint > ?
      AND NOT EXISTS (SELECT 1 FROM dev_jobs j WHERE j.id=e.job_id)
    ORDER BY e.fingerprint ASC LIMIT 20`).bind(now - DAY_MS, after).all())?.results || [];
  for (const row of candidates) {
    let request;
    try { request = JSON.parse(row.request_json); } catch { continue; }
    if (request?.source !== 'error-ledger' || request.requestedBy !== 'mel-autonomy'
      || request.requestKey !== 'error-ledger:' + row.fingerprint + ':' + Number(row.repairs)
      || typeof request.goal !== 'string' || !request.goal.trim() || request.goal.length > 4000) continue;
    const id = await deriveDevelopmentJobId(request);
    if (id === row.job_id) continue;
    // Avoid loading historical patches, Teacher transcripts or full proof payloads.
    const job = await db.prepare('SELECT id,goal,requested_by,optional_context FROM dev_jobs WHERE id=?').bind(id).first();
    if (!job || job.requested_by !== 'mel-autonomy' || job.goal !== request.goal.trim()) continue;
    let context;
    try { context = typeof job.optional_context === 'string' ? JSON.parse(job.optional_context) : job.optional_context; } catch { continue; }
    const requestKey = request.requestKey.trim().replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, 200);
    if (context?.source !== 'error-ledger' || context?.request_key !== requestKey) continue;
    await db.prepare(`UPDATE mel_error_ledger SET job_id=?
      WHERE fingerprint=? AND status='QUEUED' AND repairs=? AND job_id IS ?
        AND NOT EXISTS (SELECT 1 FROM dev_jobs WHERE id=mel_error_ledger.job_id)
        AND EXISTS (SELECT 1 FROM mel_error_repair_snapshot s
          WHERE s.fingerprint=mel_error_ledger.fingerprint AND s.generation=mel_error_ledger.repairs AND s.request_json=?)
        AND EXISTS (SELECT 1 FROM dev_jobs WHERE id=? AND goal=? AND requested_by=? AND optional_context=?)`)
      .bind(id,row.fingerprint,Number(row.repairs),row.job_id,row.request_json,id,job.goal,job.requested_by,job.optional_context).run();
  }
  // Update only after the page was processed. If execution stops, replaying
  // the same page is harmless because each pointer update is conditional.
  const next = candidates.length === 20 ? candidates[candidates.length - 1].fingerprint : '';
  if (next === after) return;
  await db.prepare(`INSERT INTO mel_error_reconciliation_cursor(id,fingerprint) VALUES(1,?)
    ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint`).bind(next).run();
}

/** Hourly: hand new errors, and errors back after a repair, to MAX. */
export async function queueErrorRepairs(db, { enqueue, now = Date.now(), limit = MAX_REPAIRS_PER_RUN, coreOnly = false } = {}) {
  if (!db?.prepare) return { ok: true, status: 'SKIPPED_NO_DB', queued: 0 };
  await ensureSchema(db);
  await ensureRepairSnapshots(db);
  // A long-running or dependency-blocked repair is still the same repair.
  // Never start another generation until the canonical job is terminal.
  // Missing jobs are not proof of completion; keep the ledger visible.
  // For a successful repair, observations made while it was running are not
  // evidence that the fix failed. Require an observation after its last update.
  // The exact rejected repair stays bound to its generation. Recurrence
  // cannot replace the snapshot or silently resubmit a refused request.
  // Other failed/cancelled jobs retain the existing retry policy.
  const table = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='dev_jobs'").first();
  if (table) {
    await reconcileMissingRepairLinks(db, now);
    await db.prepare(`UPDATE mel_error_ledger SET status = 'OPEN'
      WHERE status = 'QUEUED' AND last_seen > queued_at + ?
      AND EXISTS (SELECT 1 FROM dev_jobs j WHERE j.id=mel_error_ledger.job_id
        AND ((j.status IN ('CANCELLED','FAILED') AND NOT (j.status='FAILED' AND COALESCE(j.error,'')='TEACHER_REJECT'))
          OR (j.status IN ('COMPLETED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED')
            AND j.updated_at > 0 AND mel_error_ledger.last_seen > j.updated_at)))`).bind(DAY_MS).run();
  }
  // A caller cannot expand automatic repair admission beyond one item per pass.
  // This is not an execution lock: the supervised D1 single-flight fence remains authoritative.
  const admissionLimit = Math.min(MAX_REPAIRS_PER_RUN, Math.max(0, Number(limit) || 0));
  const selection = coreOnly
    ? "SELECT * FROM mel_error_ledger WHERE status = 'OPEN' AND (source='max2/local' OR (source='core/chat' AND code='CHAT_FAILED') OR source='core/tool' OR source LIKE 'scheduled %') ORDER BY (source='max2/local') DESC,count DESC,last_seen DESC LIMIT ?"
    : "SELECT * FROM mel_error_ledger WHERE status = 'OPEN' ORDER BY count DESC, last_seen DESC LIMIT ?";
  const rows = admissionLimit ? (await db.prepare(selection).bind(admissionLimit).all())?.results || [] : [];
  const queued = [];
  for (const row of rows) {
    const previousJob = typeof row.job_id === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(row.job_id) ? row.job_id : '';
    const again = Number(row.repairs) > 0
      ? ` Déjà réparée ${row.repairs} fois sans effet : la correction précédente n’a pas suffi. Changer de méthode pour la génération ${Number(row.repairs) + 1}${previousJob ? ` (ne pas rejouer ${previousJob})` : ''}.`
      : '';
    const request = await repairSnapshot(db, row, {
      goal: `Corriger l’erreur ${row.code} sur ${row.source} (${row.count} occurrence(s), dernière : ${new Date(Number(row.last_seen)).toISOString()}). Détail : ${row.detail || '—'}.${again} Trouver la cause, corriger, ajouter un test qui reproduit l’erreur, prouver qu’elle ne revient pas.`,
      requestKey: 'error-ledger:' + row.fingerprint + ':' + (Number(row.repairs) + 1),
      requestedBy: 'mel-autonomy',
      source: 'error-ledger',
      priority: 'P0',
      // Pin the first inspection to the affected code and its regression,
      // never a path or a command derived from an exception's text.
      ...(row.source==='core/tool'?{inspectionPaths:readerPaths(row.code)??(
        ['TOOL_WORK_OPEN_FAILED','TOOL_WORK_LIST_FAILED'].includes(row.code)?[
        'src/capabilities/work-introspection-capabilities.js','src/work/d1-work-dag-store.js','tests/work-introspection-capabilities.test.mjs',
      ]:row.code.startsWith('TOOL_WORK_')?[
        'src/capabilities/work-capabilities.js','src/work/d1-work-dag-store.js','tests/core-supervision.test.mjs',
      ]:[
        'src/core/orchestrator/gen2-runtime.js','src/capabilities/default-bus.js','tests/core-supervision.test.mjs',
      ])}:row.source==='core/chat'&&row.code==='CHAT_FAILED'?{inspectionPaths:[
        'src/api/native-chat.js','src/api/native-chat-context.js','src/api/chat-stream.js','tests/core-supervision.test.mjs',
      ]}:row.source==='max2/local'&&/^(?:MAX2_PLANNING_QUALITY_NOT_PROVEN|MAX2_INCIDENT_PLAN_(?:FORMAT|FORMAT_AND_EMPTY|PATH|CONTEXT|CONTENT|DECISION|TEMPLATE|DECISION_AND_TEMPLATE|EMPTY|LENGTH|LENGTH_AND_EMPTY))$/.test(row.code)?{inspectionPaths:[
        'src/evolution/max2-local-plan-json.js','src/evolution/autonomy-implementation-planner.js','tests/autonomy-implementation-planner.test.mjs',
      ]}:row.source==='max2/local'&&['MAX2_PROOF_TEMPLATE_COPIED','MAX2_PROOF_EDITS_INVALID','MAX2_PROOF_SCOPE_INVALID'].includes(row.code)?{inspectionPaths:[
        'src/learning/max2-proof-edits.js','src/learning/mentor-engine.js','tests/max2-registered-proof.test.mjs',
      ]}:row.source==='max2/local'&&row.code==='MAX2_CONTENTION_RETRY_EXHAUSTED'?{inspectionPaths:[
        'src/portability/periodic-companion-receipt-store.js','src/evolution/max2-local-step.js','tests/gen2/periodic-atomic-dispatch-d1.test.mjs',
      ]}:row.source==='max2/local'&&row.code==='MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED'?{inspectionPaths:[
        'src/evolution/max2-plan-command-history.js','src/evolution/max2-local-teacher-review.js','tests/gen2/max2-local-teacher-review.test.mjs',
      ]}:row.source==='max2/local'&&row.code==='MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE'?{inspectionPaths:[
        'src/evolution/max2-local-plan-json.js','src/evolution/max2-local-teacher-review.js','tests/gen2/max2-local-teacher-review.test.mjs',
      ]}:row.source==='max2/local'&&row.code==='MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED'?{inspectionPaths:[
        'src/evolution/max2-local-teacher-review.js','src/evolution/max2-preteacher-admission.js','tests/gen2/max2-local-teacher-review.test.mjs',
      ]}:row.source==='max2/local' ? {inspectionPaths:[
        'src/evolution/max2-local-step.js','src/evolution/max2-local-plan-json.js','tests/gen2/max2-local-step.test.mjs',
      ]} : row.source.startsWith('scheduled ') ? {inspectionPaths:[
        'src/index.js','src/diagnostics/core-supervision.js','tests/core-supervision.test.mjs',
      ]} : {}),
      evidence: { fingerprint: row.fingerprint, count: row.count, first_seen: row.first_seen, last_seen: row.last_seen,
        ...(row.source==='core/tool'?readerEvidence(row.code):{}) },
    });
    if (!request) continue;
    const result = await enqueue(request).catch(error => ({ error: clean(error?.code || error?.message, 120) }));
    // Never mark an error queued unless the supervised queue confirms a durable job.
    // A failed or capacity-rejected enqueue must leave the fingerprint OPEN for retry.
    if (result?.error || !result?.job_id) continue;
    // A replay or a stale caller must never increment the generation twice.
    const committed = await db.prepare("UPDATE mel_error_ledger SET status = 'QUEUED', job_id = ?, queued_at = ?, repairs = repairs + 1 WHERE fingerprint = ? AND status = 'OPEN' AND repairs = ?")
      .bind(result.job_id, now, row.fingerprint, Number(row.repairs)).run();
    if (Number(committed?.meta?.changes ?? committed?.changes ?? 0) === 1) {
      queued.push({ fingerprint: row.fingerprint, job_id: result.job_id });
    }
  }
  // Diagnose missing canonical jobs without replaying unknown side effects.
  // Keep the sample bounded and never include the stored request payload.
  const reconciliationTable = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='dev_jobs'").first();
  const missing = (await db.prepare(`SELECT e.job_id,e.repairs,
      CASE WHEN s.generation=e.repairs THEN 1 ELSE 0 END AS snapshot_present
    FROM mel_error_ledger e LEFT JOIN mel_error_repair_snapshot s ON s.fingerprint=e.fingerprint
    WHERE e.status='QUEUED' AND e.queued_at <= ?
    ${reconciliationTable ? 'AND NOT EXISTS (SELECT 1 FROM dev_jobs j WHERE j.id=e.job_id)' : ''}
    ORDER BY e.queued_at ASC,e.fingerprint ASC LIMIT 21`).bind(now - DAY_MS).all())?.results || [];
  const reconciliation = {
    status: missing.length ? 'RECONCILIATION_REQUIRED' : 'NO_MISSING_REPAIRS',
    truncated: missing.length > 20,
    missing_jobs: missing.slice(0,20).map(row => ({
      job_id: row.job_id || null,
      generation: Number(row.repairs),
      snapshot_present: Number(row.snapshot_present) === 1,
    })),
  };
  return { ok: true, status: 'ERROR_REPAIRS_QUEUED', queued: queued.length, repairs: queued, reconciliation };
}
