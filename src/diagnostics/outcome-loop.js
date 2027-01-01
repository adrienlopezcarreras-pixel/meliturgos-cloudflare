// MEL-AUDIT-07: before/after measure of outcome-audit repairs. A finding a
// repair mission targeted must be gone from a later audit; if it is still
// there after the repair had a week, the mission is reopened with the proof
// of failure. After MAX_ATTEMPTS ineffective repairs the finding is escalated
// instead of looping forever.

const DAY_MS = 86_400_000;
export const REPAIR_GRACE_MS = 6 * DAY_MS;
export const MAX_ATTEMPTS = 3;
const MAX_RESOLVED = 50;

const validTime = at => Number.isSafeInteger(at) && at > 0;
const validEntry = entry => validTime(entry?.repaired_at) && Number.isSafeInteger(entry.attempts) && entry.attempts > 0;
export const validOutcomeFinding = row => typeof row?.code === 'string' && row.code.trim().length > 0 && row.code.trim() === row.code
  && !Object.hasOwn(Object.prototype, row.code);

// Positive evidence can survive a partial audit. An absence is meaningful
// only when the producer also reports a consistent, complete measurement.
export function completeOutcomeAudit(value) {
  return Array.isArray(value?.findings) && value.findings.every(validOutcomeFinding)
    && value.ok === (value.findings.length === 0)
    && (value.measurement_complete === undefined || value.measurement_complete === true)
    && (value.unmeasured_sources === undefined ||
      (Array.isArray(value.unmeasured_sources) && value.unmeasured_sources.length === 0));
}

// Preserve the identity of a new episode beyond the shorter display history.
// The weekly contract emits a finite set of codes. Bound legacy/imported state
// to the same number of findings that recent repair fingerprints can contain.
export function weeklyRepairEpisodes(saved, history, coordinationCodes, now, limit) {
  const latest = new Map();
  function observe(code, at) {
    if (!validOutcomeFinding({code}) || coordinationCodes.has(code) || !validTime(at) || at > now) return;
    latest.set(code, Math.max(at, latest.get(code) || 0));
  }
  for (const [code, at] of Object.entries(saved || {})) observe(code, at);
  for (const row of history) observe(row?.code, row?.resolved_at);
  return Object.fromEntries([...latest].sort((a,b) => b[1] - a[1]).slice(0, limit));
}

/**
 * @param ledger    { [code]: { repaired_at, attempts } } from the last run
 * @param findings  current outcome-audit findings ({ code, detail })
 * @param measured  true when the outcome audits actually ran this pass
 */
export function measureOutcomeRepairs(ledger = {}, findings = [], { measured = false, now = Date.now() } = {}) {
  const rows = Array.isArray(findings) ? findings : [];
  const complete = measured === true && rows === findings && rows.every(validOutcomeFinding);
  const present = new Set(rows.filter(validOutcomeFinding).map(row => row.code));
  const next = {};
  const resolved = [];
  const persisting = [];
  const escalated = [];
  for (const [code, entry] of Object.entries(ledger || {})) {
    if (!validTime(now) || !validEntry(entry) || now <= entry.repaired_at) {
      next[code] = entry;
      continue;
    }
    if (complete && !present.has(code)) {
      resolved.push({ code, attempts: entry.attempts, repaired_at: entry.repaired_at, resolved_at: now, job_id: entry.job_id || null });
      continue;
    }
    next[code] = entry;
    if (!present.has(code) || now - Number(entry.repaired_at || 0) < REPAIR_GRACE_MS) continue;
    if (Number(entry.attempts || 0) >= MAX_ATTEMPTS) escalated.push({ code, attempts: entry.attempts });
    else persisting.push({ code, attempts: entry.attempts });
  }
  return { ledger: next, resolved, persisting, escalated };
}

/** Findings sent to the repair mission, with the proof of a failed earlier repair. */
export function findingsForRepair(findings = [], { ledger = {}, persisting = [], escalated = [] } = {}) {
  const failedBefore = new Map(persisting.map(row => [row.code, row.attempts]));
  const blocked = new Set(escalated.map(row => row.code)); findings = Array.isArray(findings) ? findings.filter(validOutcomeFinding) : [];
  return findings
    // A changed group fingerprint must not bypass an individual finding's grace period.
    .filter(row => !blocked.has(row.code) && (!Object.hasOwn(ledger, row.code) || failedBefore.has(row.code)))
    .map(row => (failedBefore.has(row.code)
      ? { ...row, reopened: true, detail: `${row.detail} — toujours présent après ${failedBefore.get(row.code)} réparation(s) : la correction précédente n’a pas suffi` }
      : row));
}

/**
 * Records the codes a queued repair mission targets. MEL-AUDIT-07: each
 * finding is linked to exactly one repair job; inside its grace week the same
 * finding stays on that job instead of opening another.
 */
export function recordRepairs(ledger = {}, findings = [], { now = Date.now(), jobId = null } = {}) {
  const next = { ...ledger };
  if (!validTime(now)) return next;
  for (const row of findings) {
    if (!validOutcomeFinding(row)) continue;
    const code = row.code;
    const previous = next[code];
    // Only a new attempt counts: a finding still inside its grace week keeps its date.
    if (Object.hasOwn(next, code) && (!validEntry(previous) || previous.attempts >= MAX_ATTEMPTS
      || now - previous.repaired_at < REPAIR_GRACE_MS
      || (previous.job_id && (!jobId || previous.job_id === String(jobId))))) continue;
    next[code] = { repaired_at: now, attempts: Number(previous?.attempts || 0) + 1, ...(jobId ? { job_id: String(jobId) } : {}) };
  }
  return next;
}

export function appendResolved(history = [], resolved = []) {
  return [...(Array.isArray(history) ? history : []), ...resolved].slice(-MAX_RESOLVED);
}

/** The single repair job a finding is linked to, or null. */
export function repairJobFor(ledger = {}, code = '') {
  return ledger?.[String(code)]?.job_id || null;
}
