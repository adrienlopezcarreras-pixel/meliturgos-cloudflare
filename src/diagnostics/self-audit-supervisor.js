import { runSurvivalMode } from '../legacy/survival-mode.js';
import { setOwnerMaxAutonomy, readAutonomyControl } from '../evolution/autonomy-control.js';
import { max2OnlyRuntime } from '../evolution/max2-runtime-handoff.js';
import { applyEcosystemProposalDecision, getEcosystemCapabilityWatchStatus } from '../evaluation/capability-watch-runtime.js';
import { installAllRevenueSources } from '../revenue/revenue-watch.js';
import { queueErrorRepairs, recordError } from './error-ledger.js';
import { raiseOwnerRequestsForFailedJobs } from '../evolution/owner-requests.js';
import { runD1Retention } from '../maintenance/d1-retention.js';
import { runShardVaultCycle } from '../continuity/shardvault-runtime.js';
import { runLoraTrainingHeartbeat } from '../learning/lora-training-heartbeat.js';
import { runEcosystemCapabilityWatch } from '../evaluation/capability-watch-runtime.js';
import { runDependencyLongevityWatchRuntime } from '../evaluation/dependency-longevity-watch-runtime.js';
import { runSovereigntyReplacementWatchRuntime } from '../evaluation/sovereignty-watch-runtime.js';
import { runConfiguredAiCandidateValidationRuntime } from '../portability/configured-ai-candidate-validation-runtime.js';
import { runCompanionSourceControlPrevalidationRuntime } from '../portability/companion-source-control-prevalidation-runtime.js';
import { setAsideCompanionProof } from '../evolution/companion-proof-policy.js';
import { runCompanionInfrastructurePrevalidationRuntime } from '../portability/companion-infrastructure-prevalidation-runtime.js';
import { D1AlternativeRegistryStore } from '../portability/d1-alternative-registry-store.js';
import { liveTechnicalSovereigntyReport } from '../portability/technical-sovereignty-live.js';
import { runScheduledSystemBackup } from '../backup/system-backup-runtime.js';
import { readPersistentCapabilityStress } from './persistent-capability-stress.js';
import { getAutonomyControl } from '../evolution/autonomy-control.js';
import { auditDevelopment, probeCodeModels, persistWeeklyDevelopmentAudit } from './development-audit.js';
import { runDomainAudit } from './domain-audit.js';
import {
  appendResolved, completeOutcomeAudit, findingsForRepair, measureOutcomeRepairs,
  recordRepairs, validOutcomeFinding, weeklyRepairEpisodes,
} from './outcome-loop.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { enqueueSupervisedDevelopmentRequest } from '../evolution/owner-development-queue.js';
import { evaluateCouncilReleaseProof } from '../models/model-council-evidence.js';
import { SELF_AUDIT_RUNTIME_LEASE_KEY, tryAcquireAutonomyRuntimeLease, renewAutonomyRuntimeLease, releaseAutonomyRuntimeLease, keepAutonomyRuntimeLeaseAlive } from '../evolution/autonomy-runtime-lease.js';
import { MAINTENANCE_FENCE_ID } from '../maintenance/maintenance-gate.js';
import { SINGLE_FLIGHT_AUTONOMY_JOB_SQL } from '../evolution/provider-exhaustion-rotation.js';
import { readMissionQueueHealth, readCoordinationHealth } from './health-dashboard.js';

export const MEL_SELF_AUDIT_STATE_ID = 'mel-self-audit-supervisor';
export const MEL_SELF_AUDIT_LEVELS = Object.freeze(['HEARTBEAT','DAILY','WEEKLY','MONTHLY']);
export const MEL_SELF_AUDIT_CADENCE_MS = Object.freeze({
  HEARTBEAT: 60 * 60 * 1000,
  // The DAILY tier (capability refresh, integrity, watches, AI prevalidation)
  // now runs weekly: development is mostly done and each pass spends Workers AI.
  DAILY: 7 * 24 * 60 * 60 * 1000,
  WEEKLY: 7 * 24 * 60 * 60 * 1000,
  MONTHLY: 30 * 24 * 60 * 60 * 1000,
});

const LEVEL_RANK = new Map(MEL_SELF_AUDIT_LEVELS.map((level, index) => [level, index]));
const MAX_FAILURE_STREAK = 100;
const MAX_REPAIR_HISTORY = 100;
const MAX_FINDINGS_PER_REPAIR = 4;

function clean(value, max = 240) {
  return String(value ?? '').trim().slice(0, max);
}

function safeError(error) {
  return clean(error?.code || error?.message || error || 'SELF_AUDIT_FAILED', 180);
}

function nonNegativeNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function resolvedCadence(env = {}) {
  const hour = 60 * 60 * 1000;
  const bounded = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  return Object.freeze({
    HEARTBEAT: bounded(env?.MEL_SELF_AUDIT_HEARTBEAT_MS, MEL_SELF_AUDIT_CADENCE_MS.HEARTBEAT, 15 * 60 * 1000, 6 * hour),
    DAILY: bounded(env?.MEL_SELF_AUDIT_DAILY_MS, MEL_SELF_AUDIT_CADENCE_MS.DAILY, 6 * hour, 14 * 24 * hour),
    WEEKLY: bounded(env?.MEL_SELF_AUDIT_WEEKLY_MS, MEL_SELF_AUDIT_CADENCE_MS.WEEKLY, 3 * 24 * hour, 14 * 24 * hour),
    MONTHLY: bounded(env?.MEL_SELF_AUDIT_MONTHLY_MS, MEL_SELF_AUDIT_CADENCE_MS.MONTHLY, 14 * 24 * hour, 60 * 24 * hour),
  });
}

function nowMs(value = Date.now()) {
  const n = value instanceof Date ? value.getTime() : Number(value);
  return Number.isFinite(n) ? n : Date.now();
}

function iso(value) {
  return new Date(nowMs(value)).toISOString();
}

function defaultState() {
  return {
    schema: 'mel.self-audit-supervisor/v1',
    last_runs: Object.fromEntries(MEL_SELF_AUDIT_LEVELS.map(level => [level, 0])),
    failure_streaks: {},
    repair_fingerprints: [],
    capability_ledger: {},
    survival_ledger: {},
    last_report: null,
    updated_at: 0,
  };
}

export class D1SelfAuditStateStore {
  constructor(db) {
    if (!db?.prepare) throw Object.assign(new Error('SELF_AUDIT_DB_REQUIRED'), { code: 'SELF_AUDIT_DB_REQUIRED' });
    this.db = db;
    this.readyPromise = null;
  }

  async ready() {
    if (!this.readyPromise) {
      this.readyPromise = this.db.prepare(`CREATE TABLE IF NOT EXISTS mel_self_audit_state (
        id TEXT PRIMARY KEY,
        state_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`).run();
    }
    await this.readyPromise;
    return this;
  }

  async load() {
    await this.ready();
    const row = await this.db.prepare('SELECT state_json,updated_at FROM mel_self_audit_state WHERE id=?')
      .bind(MEL_SELF_AUDIT_STATE_ID).first();
    if (!row?.state_json) return defaultState();
    try {
      const parsed = JSON.parse(row.state_json);
      return {
        ...defaultState(),
        ...parsed,
        last_runs: { ...defaultState().last_runs, ...(parsed?.last_runs || {}) },
        failure_streaks: parsed?.failure_streaks && typeof parsed.failure_streaks === 'object'
          ? parsed.failure_streaks
          : {},
        repair_fingerprints: Array.isArray(parsed?.repair_fingerprints)
          ? parsed.repair_fingerprints.slice(-MAX_REPAIR_HISTORY)
          : [],
        capability_ledger: parsed?.capability_ledger && typeof parsed.capability_ledger === 'object'
          ? parsed.capability_ledger
          : {},
        survival_ledger: parsed?.survival_ledger && typeof parsed.survival_ledger === 'object'
          ? parsed.survival_ledger
          : {},
        updated_at: Number(row.updated_at || parsed?.updated_at || 0),
      };
    } catch {
      return defaultState();
    }
  }

  async save(state, { leaseOwner = null } = {}) {
    await this.ready();
    const updatedAt = Date.now();
    const value = {
      ...defaultState(),
      ...(state || {}),
      updated_at: updatedAt,
      repair_fingerprints: Array.isArray(state?.repair_fingerprints)
        ? state.repair_fingerprints.slice(-MAX_REPAIR_HISTORY)
        : [],
    };
    const values = [MEL_SELF_AUDIT_STATE_ID, JSON.stringify(value), updatedAt];
    if (leaseOwner) {
      // Persist only while this invocation still owns the live lease.
      const result = await this.db.prepare(`INSERT INTO mel_self_audit_state(id,state_json,updated_at)
        SELECT ?,?,? WHERE EXISTS (
          SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen>?
        ) AND NOT EXISTS (
          SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='PAUSED'
        )
        ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at`)
        .bind(...values, SELF_AUDIT_RUNTIME_LEASE_KEY, 'LEASED:' + leaseOwner, updatedAt, MAINTENANCE_FENCE_ID).run();
      if (Number(result?.meta?.changes ?? result?.changes ?? 0) !== 1) {
        throw Object.assign(new Error('SELF_AUDIT_LEASE_LOST'), { code: 'SELF_AUDIT_LEASE_LOST' });
      }
    } else {
      await this.db.prepare(`INSERT INTO mel_self_audit_state(id,state_json,updated_at)
        VALUES(?,?,?)
        ON CONFLICT(id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at`)
        .bind(...values).run();
    }
    return value;
  }
}

function normalizedLevel(value, fallback = 'MONTHLY') {
  const level = clean(value, 32).toUpperCase();
  return LEVEL_RANK.has(level) ? level : fallback;
}

export function dueSelfAuditLevels(state = {}, now = Date.now(), {
  maxLevel = 'MONTHLY',
  forceLevel = null,
  cadence = MEL_SELF_AUDIT_CADENCE_MS,
} = {}) {
  const ceiling = LEVEL_RANK.get(normalizedLevel(maxLevel)) ?? LEVEL_RANK.get('MONTHLY');
  const forced = forceLevel ? normalizedLevel(forceLevel, null) : null;
  const current = nowMs(now);
  return MEL_SELF_AUDIT_LEVELS.filter(level => {
    if ((LEVEL_RANK.get(level) ?? 99) > ceiling) return false;
    if (forced) return (LEVEL_RANK.get(level) ?? 99) <= (LEVEL_RANK.get(forced) ?? -1);
    const last = Number(state?.last_runs?.[level] || 0);
    const interval = Math.max(60_000, Number(cadence?.[level] || MEL_SELF_AUDIT_CADENCE_MS[level]));
    return last <= 0 || current - last >= interval;
  });
}

export function persistentStressFailures(job) {
  const rows = Array.isArray(job?.report?.capabilities) ? job.report.capabilities : [];
  return rows
    .filter(row => row?.truth_status === 'EXISTANT_MAIS_ECHEC_RUNTIME')
    .map(row => ({
      id: clean(row?.id, 160),
      code: clean(row?.execution?.code || 'CAPABILITY_RUNTIME_FAILED', 180),
      risk: clean(row?.risk, 40) || null,
    }))
    .filter(row => row.id)
    .slice(0, 40);
}

export function capabilityUsageEvidenceFromAuditRows(rows = []) {
  const evidence = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    let details = row?.details_json;
    if (typeof details === 'string') {
      try { details = JSON.parse(details); } catch { details = null; }
    }
    if (!details || typeof details !== 'object') continue;
    const id = clean(details.capability, 160);
    const status = clean(details.status, 40).toUpperCase();
    const at = Number(row?.timestamp || row?.created_at || 0);
    if (!id || !['SUCCEEDED','FAILED'].includes(status) || !Number.isFinite(at) || at <= 0) continue;
    const current = evidence[id] || {
      last_execution_at: 0,
      last_execution_status: null,
      last_execution_duration_ms: null,
      last_execution_success_at: 0,
      last_execution_failure_at: 0,
      last_execution_error: null,
    };
    const duration = Number(details.duration_ms);
    // At millisecond precision a success and failure can share a timestamp.
    // Prefer the failure conservatively, independently of SQL row order.
    if (at > Number(current.last_execution_at || 0)
      || (at === Number(current.last_execution_at || 0) && status === 'FAILED' && current.last_execution_status !== 'FAILED')) {
      current.last_execution_at = at;
      current.last_execution_status = status;
      current.last_execution_duration_ms = Number.isFinite(duration) && duration >= 0 ? duration : null;
      current.last_execution_error = status === 'FAILED'
        ? (clean(details.error_code || '', 180) || 'CAPABILITY_FAILED')
        : null;
    }
    if (status === 'SUCCEEDED' && at > Number(current.last_execution_success_at || 0)) {
      current.last_execution_success_at = at;
    }
    if (status === 'FAILED' && at > Number(current.last_execution_failure_at || 0)) {
      current.last_execution_failure_at = at;
    }
    evidence[id] = current;
  }
  return evidence;
}

async function readCapabilityUsageEvidence(env, { limit = 3000 } = {}) {
  if (!env?.DB?.prepare) return {};
  try {
    const rows = await env.DB.prepare(`SELECT timestamp,created_at,details_json
      FROM audit_logs
      WHERE action='capability_bus'
      ORDER BY timestamp DESC
      LIMIT ?`).bind(Math.max(100, Math.min(10000, Number(limit) || 3000))).all();
    return capabilityUsageEvidenceFromAuditRows(rows?.results || []);
  } catch {
    return {};
  }
}

function stressEvidenceAt(job) {
  const value = Number(job?.completed_at || job?.report?.completed_at || job?.updated_at || 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function buildCapabilityHealthLedger(previous = {}, capabilities = [], stressJob = null, {
  now = Date.now(),
  heartbeatMs = MEL_SELF_AUDIT_CADENCE_MS.HEARTBEAT,
  weeklyMs = MEL_SELF_AUDIT_CADENCE_MS.WEEKLY,
  usageEvidence = {},
} = {}) {
  const current = nowMs(now);
  const stressAt = stressEvidenceAt(stressJob);
  const stressJobId = clean(stressJob?.job_id || stressJob?.id || '', 200) || null;
  const stressRows = new Map(
    (Array.isArray(stressJob?.report?.capabilities) ? stressJob.report.capabilities : [])
      .map(row => [clean(row?.id, 160), row])
      .filter(([id]) => Boolean(id)),
  );
  const next = {};

  for (const capability of Array.isArray(capabilities) ? capabilities : []) {
    const id = clean(capability?.id, 160);
    if (!id) continue;
    const prior = previous?.[id] && typeof previous[id] === 'object' ? previous[id] : {};
    const evidence = stressRows.get(id) || null;
    const tested = evidence?.tested_now === true && Boolean(evidence?.execution) && stressAt > 0;
    const executionOk = tested ? evidence.execution?.ok === true : null;
    const lastTestedAt = tested ? stressAt : Number(prior.last_tested_at || 0);
    const lastSuccessAt = tested && executionOk === true ? stressAt : Number(prior.last_test_success_at || 0);
    const lastFailureAt = tested && executionOk === false ? stressAt : Number(prior.last_test_failure_at || 0);
    const measuredLatency = tested ? nonNegativeNumberOrNull(evidence?.execution?.duration_ms) : null;
    const latency = measuredLatency ?? nonNegativeNumberOrNull(prior.latency_ms);
    const lastError = tested && executionOk === false
      ? clean(evidence?.execution?.code || 'CAPABILITY_RUNTIME_FAILED', 180)
      : tested && executionOk === true
        ? null
        : (clean(prior.last_error || '', 180) || null);
    const usage = usageEvidence?.[id] && typeof usageEvidence[id] === 'object'
      ? usageEvidence[id]
      : {};
    // The audit query is bounded and may return an older partial window.
    // Merge monotonic evidence rather than replacing the persisted history.
    const usageAt = Number(usage.last_execution_at || 0);
    const priorAt = Number(prior.last_execution_at || 0);
    const hasUsage = usageAt > 0 && (usageAt > priorAt
      || (usageAt === priorAt && (usage.last_execution_status === 'FAILED' || prior.last_execution_status !== 'FAILED')));

    next[id] = {
      id,
      name: clean(capability?.name, 240) || null,
      category: clean(capability?.category, 120) || null,
      provider: clean(capability?.provider, 160) || null,
      risk: clean(capability?.risk, 40) || null,
      enabled: capability?.enabled !== false,
      health: clean(capability?.health || 'UNKNOWN', 80).toUpperCase(),
      health_detail: clean(capability?.health_detail || '', 240) || null,
      last_checked_at: current,
      next_check_at: current + Math.max(60_000, Number(heartbeatMs) || MEL_SELF_AUDIT_CADENCE_MS.HEARTBEAT),
      last_tested_at: lastTestedAt || null,
      last_test_success_at: lastSuccessAt || null,
      last_test_failure_at: lastFailureAt || null,
      last_error: lastError,
      latency_ms: latency,
      truth_status: clean(evidence?.truth_status || prior.truth_status || '', 100) || null,
      contract_valid: evidence?.contract_valid === true
        ? true
        : evidence?.contract_valid === false
          ? false
          : (prior.contract_valid ?? null),
      auto_execution_blocked: evidence
        ? (clean(evidence?.auto_execution_blocked || '', 180) || null)
        : (clean(prior.auto_execution_blocked || '', 180) || null),
      stress_job_id: tested ? stressJobId : (prior.stress_job_id || null),
      last_execution_at: Number((hasUsage ? usage.last_execution_at : prior.last_execution_at) || 0) || null,
      last_execution_status: clean(hasUsage ? usage.last_execution_status : prior.last_execution_status, 40) || null,
      last_execution_duration_ms: hasUsage
        ? nonNegativeNumberOrNull(usage.last_execution_duration_ms)
        : nonNegativeNumberOrNull(prior.last_execution_duration_ms),
      last_execution_success_at: Math.max(Number(usage.last_execution_success_at || 0), Number(prior.last_execution_success_at || 0)) || null,
      last_execution_failure_at: Math.max(Number(usage.last_execution_failure_at || 0), Number(prior.last_execution_failure_at || 0)) || null,
      last_execution_error: clean(hasUsage ? usage.last_execution_error : prior.last_execution_error, 180) || null,
      stale_test: !lastTestedAt || current - lastTestedAt > Math.max(60_000, Number(weeklyMs) || MEL_SELF_AUDIT_CADENCE_MS.WEEKLY),
    };
  }

  return next;
}

export function capabilityLedgerSummary(ledger = {}) {
  const rows = Object.values(ledger || {});
  return {
    total: rows.length,
    healthy: rows.filter(row => row.enabled === true && row.health === 'HEALTHY').length,
    degraded: rows.filter(row => row.health === 'DEGRADED').length,
    unavailable: rows.filter(row => row.enabled === false || row.health === 'UNAVAILABLE').length,
    stale_tests: rows.filter(row => row.stale_test === true).length,
    last_test_failures: rows.filter(row => Boolean(row.last_test_failure_at)
      && Number(row.last_test_failure_at) >= Number(row.last_test_success_at || 0)).length,
  };
}

function compactTaskResult(value) {
  if (!value || typeof value !== 'object') return value;
  const status = clean(value.status || value.reason || '', 160) || null;
  return {
    ok: value.ok !== false,
    skipped: value.skipped === true,
    status,
    error: clean(value.error || value.code || '', 180) || null,
    job_id: clean(value.job_id || value.id || '', 200) || null,
    prevalidated: Number.isFinite(Number(value.prevalidated)) ? Number(value.prevalidated) : undefined,
    blocked: Number.isFinite(Number(value.blocked)) ? Number(value.blocked) : undefined,
    candidate_count: Number.isFinite(Number(value.candidate_count)) ? Number(value.candidate_count) : undefined,
    source_sha: clean(value.source_sha || '', 80) || undefined,
    ...(typeof value.measurement_complete === 'boolean' ? {
      measurement_complete: value.measurement_complete,
      unmeasured_sources: (Array.isArray(value.unmeasured_sources) ? value.unmeasured_sources : [])
        .slice(0, 20).map(name => clean(name, 80)),
    } : {}),
    ...(value.reconciliation?.status === 'RECONCILIATION_REQUIRED' ? {
      reconciliation: {
        status: 'RECONCILIATION_REQUIRED',
        truncated: value.reconciliation.truncated === true,
        missing_jobs: (Array.isArray(value.reconciliation.missing_jobs) ? value.reconciliation.missing_jobs : []).slice(0,20).map(row => ({
          job_id: clean(row?.job_id, 200) || null,
          generation: nonNegativeNumberOrNull(row?.generation),
          snapshot_present: row?.snapshot_present === true,
        })),
      },
    } : {}),
    ...(value.proof === 'SET_ASIDE' ? { proof: 'SET_ASIDE', passed: false, required: false } : {}),
  };
}

async function captureTask(name, fn) {
  try {
    const value = await fn();
    const status = String(value?.status || '');
    const failed = value?.ok === false
      || /(?:ERROR|FAILED|BLOCKED|EMERGENCY|MIGRATION_REQUIRED)$/i.test(status)
      || status === 'DEGRADED';
    return { name, ok: !failed, value, compact: compactTaskResult(value), error: failed ? clean(value?.error || value?.code || value?.status, 180) : null };
  } catch (error) {
    return { name, ok: false, value: null, compact: { ok: false, error: safeError(error) }, error: safeError(error) };
  }
}

// Count observations on the configured cadence, not the number of manual
// invocations. A change of cause, unavailable sample or long gap breaks a run.
function coordinationStreak(previous, active, observed, now, cadenceMs) {
  if (!observed) return {streak:null,counted_at:null};
  if (!active) return {streak:0,counted_at:null};
  const at=previous?.observed_at;
  const counted=previous?.counted_at ?? at;
  const streak=previous?.streak;
  if (!Number.isSafeInteger(streak)||streak<1||!Number.isSafeInteger(at)
    ||!Number.isSafeInteger(counted)||counted>at||at>now||now-at>2*cadenceMs)
    return {streak:1,counted_at:now};
  if (now-counted<cadenceMs) return {streak:Math.min(MAX_FAILURE_STREAK,streak),counted_at:counted};
  return {streak:Math.min(MAX_FAILURE_STREAK,streak+1),counted_at:now};
}

function updateFailureStreaks(previous = {}, results = []) {
  const next = { ...(previous || {}) };
  for (const result of results) {
    const key = clean(result?.name, 120);
    if (!key) continue;
    next[key] = result?.ok === true
      ? 0
      : Math.min(MAX_FAILURE_STREAK, Number(next[key] || 0) + 1);
  }
  return next;
}

function recurringTaskFailures(streaks = {}, threshold = 2) {
  return Object.entries(streaks)
    .filter(([, count]) => Number(count) >= threshold)
    .map(([name, count]) => ({ name, streak: Number(count) }))
    .slice(0, 20);
}

function failureFingerprint({ stressJobId = '', capabilityIds = [], recurring = [] } = {}) {
  const caps = [...new Set(capabilityIds.map(value => clean(value, 160)).filter(Boolean))].sort();
  const tasks = [...new Set(recurring.map(row => clean(row?.name, 120)).filter(Boolean))].sort();
  return [clean(stressJobId, 200), caps.join(','), tasks.join(',')].join('|').slice(0, 1200);
}

async function readLatestStress(env) {
  if (!env?.DB) return null;
  try { return await readPersistentCapabilityStress({ db: env.DB }); }
  catch { return null; }
}

async function currentSovereignty(env, maxAutonomy = false) {
  if (!env?.DB) return null;
  try {
    const registry = await new D1AlternativeRegistryStore(env.DB).load();
    const report = liveTechnicalSovereigntyReport(registry, { maxAutonomy, now: Date.now() });
    return {
      fully_sovereign: report?.fully_sovereign === true,
      ready_layer_count: Number(report?.ready_layer_count || 0),
      layer_count: Number(report?.layer_count || 0),
      blocked_layers: Array.isArray(report?.blocked_layers)
        ? report.blocked_layers.map(row => ({ id: clean(row?.id, 80), blockers: Array.isArray(row?.blockers) ? row.blockers.slice(0, 10) : [] }))
        : [],
      registry_count: Array.isArray(registry?.all) ? registry.all.length : 0,
      layers: Object.fromEntries(Object.entries(report?.layers || {}).map(([id, row]) => [id, {
        id,
        ready: row?.ready === true,
        current_adapter: clean(row?.current_adapter || '', 200) || null,
        alternative_adapters: Array.isArray(row?.alternative_adapters) ? row.alternative_adapters.slice(0, 20) : [],
        rollback_verified: row?.capabilities?.rollback === true,
        export_verified: row?.capabilities?.export === true,
        import_verified: row?.capabilities?.import === true,
        isolated_test_verified: row?.capabilities?.isolated_test === true,
        activate_verified: row?.capabilities?.activate === true,
        smoke_verified: row?.capabilities?.smoke === true,
        blockers: Array.isArray(row?.blockers) ? row.blockers.slice(0, 12) : [],
      }])),
    };
  } catch (error) {
    return { error: safeError(error), fully_sovereign: false, ready_layer_count: 0, layer_count: 10, blocked_layers: [], registry_count: 0 };
  }
}

// Advisory preflight only. The canonical repository still enforces admission
// atomically after Council; a free slot here is never an execution grant.
export async function readSelfAuditRepairAdmission(db) {
  if (!db?.prepare) return { available: false, reason: 'REPAIR_ADMISSION_UNAVAILABLE' };
  try {
    const row = await db.prepare(`SELECT
      EXISTS (${SINGLE_FLIGHT_AUTONOMY_JOB_SQL}) AS lane_busy,
      EXISTS (SELECT 1 FROM dev_jobs WHERE requested_by='mel-autonomy'
        AND status NOT IN ('CANCELLED','FAILED','COMPLETED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED')
        AND json_extract(optional_context,'$.roadmap_id')='MEL-AUDIT-01') AS objective_busy,
      EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'
        AND CASE WHEN json_valid(metadata_json) THEN json_type(metadata_json,'$.repair') IS NOT NULL
          AND json_type(metadata_json,'$.repair')<>'null' ELSE 1 END) AS repair_busy`).first();
    if (!row || !['lane_busy','objective_busy','repair_busy'].every(key => [0,1].includes(row[key])))
      return { available: false, reason: 'REPAIR_ADMISSION_UNAVAILABLE' };
    return row.lane_busy || row.objective_busy || row.repair_busy
      ? { available: false, reason: 'REPAIR_ADMISSION_BUSY' }
      : { available: true };
  } catch { return { available: false, reason: 'REPAIR_ADMISSION_UNAVAILABLE' }; }
}

async function runCouncilRepairAnalysis(bus, context, problem) {
  if (!bus || !problem) return null;
  try {
    const result = await bus.execute('model.council', {
      request: {
        kind: 'MEL_SELF_AUDIT_REPAIR',
        problem,
        instruction: 'Diagnose la cause probable, propose la correction la plus petite et testable, conserve les garde-fous, aucun coût ajouté, aucune suppression irréversible et aucun contournement des approbations.',
      },
      capability: 'GENERAL',
      maxCandidates: 4,
      timeoutMs: 30000,
    }, context);
    // The release and self-audit must agree on exactly the same evidence.
    const proof = evaluateCouncilReleaseProof({ ok: true, capability: 'model.council', result });
    return {
      ok: proof.ok,
      status: clean(result?.status || 'UNKNOWN', 120),
      reason: proof.ok ? null : proof.code,
      independent_response_count: proof.summary.reported_independent_count,
      unique_model_count: proof.summary.reported_unique_model_count,
      synthesis_status: clean(result?.synthesis?.status || '', 120) || null,
    };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

async function maybeQueueRepair({
  env,
  bus,
  control,
  failures,
  recurring,
  fingerprint,
  previousFingerprints,
  enqueueDevelopment = enqueueSupervisedDevelopmentRequest,
} = {}) {
  if (!fingerprint || previousFingerprints.includes(fingerprint)) {
    return { queued: false, reason: 'ALREADY_HANDLED' };
  }
  if (control?.paused === true) {
    return { queued: false, reason: 'AUTONOMY_PAUSED' };
  }
  if (control?.max_autonomy !== true) {
    return { queued: false, reason: 'MAX_AUTONOMY_REQUIRED' };
  }
  const firstCapability = failures?.[0]?.id || '';
  const taskNames = recurring.map(row => row.name.startsWith('outcome-audit:') ? 'outcome-audit' : clean(row.name,80));
  const goal = [
    '[MEL-SELF-AUDIT] Corriger une anomalie détectée automatiquement.',
    failures?.length ? `Capacités en échec runtime: ${clean(failures.map(row => row.id).join(', '),600)}.` : '',
    taskNames.length ? `Contrôles récurrents en échec: ${clean(taskNames.join(', '),400)}.` : '',
    ...recurring.flatMap(row => (row.findings || []).map(f => `${f.code.startsWith('SUPERVISION_COORD_') ? 'Diagnostic coordination' : 'Audit hebdomadaire'} ${clean(f.code,160)}: ${clean(f.detail,400)}.`)),
    'Inspecter les preuves, lancer Council, corriger sur branche candidate, tester, benchmarker et ne jamais déployer hors release gate.',
  ].filter(Boolean).join(' ');

  try {
    const result = await enqueueDevelopment({
      env,
      goal,
      requestKey: `self-audit:${fingerprint}`,
      requestedBy: 'mel-autonomy',
      source: 'self-audit-supervisor',
      // CODEX: preserve the existing roadmap retry boundary for repair jobs.
      roadmapId: 'MEL-AUDIT-01',
      priority: 'P0',
      extensionKind: 'module',
      allowBlockedExisting: true,
      allowExistingOptimization: true,
      targetCapabilityId: firstCapability,
      capabilities: bus?.list?.() || [],
      evidence: {
        fingerprint,
        capability_hint: firstCapability || null,
        citations_count: 0,
        observed_on: ['self-audit-supervisor'],
        sources: [],
      },
      inspectionQueries: failures.map(row => row.id).slice(0, 8),
    });
    const admitted = result?.ok !== false && typeof result?.job_id === 'string' && Boolean(result.job_id.trim());
    return {
      queued: admitted,
      job_id: admitted ? result.job_id : null,
      status: result?.status || null,
      reason: admitted ? null : 'NO_DEVELOPMENT_JOB_CREATED',
    };
  } catch (error) {
    return { queued: false, reason: safeError(error) };
  }
}

export async function readMelSelfAuditStatus(env, { stateStore = null } = {}) {
  if (!env?.DB && !stateStore) return { ok: false, status: 'SELF_AUDIT_DB_UNAVAILABLE' };
  const store = stateStore || new D1SelfAuditStateStore(env.DB);
  const state = await store.load();
  const stress = await readLatestStress(env);
  return {
    ok: true,
    status: 'SELF_AUDIT_STATUS',
    cadence_ms: resolvedCadence(env),
    state,
    latest_stress: stress ? {
      job_id: stress.job_id || stress.id || null,
      status: stress.status || null,
      progress: stress.progress || null,
      completed_at: stress.completed_at || null,
      failures: persistentStressFailures(stress),
    } : null,
  };
}

export async function runMelSelfAuditSupervisor(env = {}, options = {}) {
  // Injected non-D1 stores are used by isolated tests. Production uses one
  // durable lock shared by cron, release smoke and manual capability calls.
  if (!env?.DB || (options.stateStore && !(options.stateStore instanceof D1SelfAuditStateStore))) {
    return runSelfAuditCycle(env, options);
  }
  const owner = crypto.randomUUID();
  const args = { db: env.DB, owner, leaseKey: SELF_AUDIT_RUNTIME_LEASE_KEY };
  const acquired = await tryAcquireAutonomyRuntimeLease(args);
  if (!acquired.acquired) return { ok: true, skipped: true, status: 'SELF_AUDIT_LEASE_BUSY' };
  const stop = keepAutonomyRuntimeLeaseAlive(args);
  try {
    return await runSelfAuditCycle(env, options, owner);
  } catch (error) {
    if (error?.code === 'SELF_AUDIT_LEASE_LOST') return { ok: false, skipped: true, status: 'SELF_AUDIT_LEASE_LOST' };
    throw error;
  } finally {
    stop();
    await releaseAutonomyRuntimeLease(args).catch(() => false);
  }
}

async function runSelfAuditCycle(env = {}, {
  bus,
  waitUntil = null,
  now = Date.now(),
  maxLevel = 'MONTHLY',
  forceLevel = null,
  stateStore = null,
  repairEnabled = true,
  candidateLimit = 4,
  deps = {},
} = {}, leaseOwner = null) {
  if (!env?.DB && !stateStore) return { ok: true, skipped: true, status: 'SELF_AUDIT_DB_UNAVAILABLE' };
  if (!bus?.list || !bus?.execute) throw Object.assign(new Error('SELF_AUDIT_CAPABILITY_BUS_REQUIRED'), { code: 'SELF_AUDIT_CAPABILITY_BUS_REQUIRED' });

  const current = nowMs(now);
  const store = stateStore || new D1SelfAuditStateStore(env.DB);
  const state = await store.load();
  const cadence = resolvedCadence(env);
  const due = dueSelfAuditLevels(state, current, { maxLevel, forceLevel, cadence });
  if (!due.length) {
    return { ok: true, skipped: true, status: 'SELF_AUDIT_NOT_DUE', next: state.last_report || null };
  }

  const context = {
    owner: env.MELITURGOS_USER || 'owner',
    permissions: env.CAPABILITY_PERMISSIONS || [],
    approvedCapabilities: [],
    requestId: crypto.randomUUID(),
    ...(typeof waitUntil === 'function' ? { waitUntil } : {}),
  };
  const readControl = () => deps.getAutonomyControl
    ? deps.getAutonomyControl(env?.DB)
    : getAutonomyControl(env?.DB).catch(() => ({ max_autonomy: false, paused: true }));
  const control = await readControl();
  const assertLease = async () => {
    if (!leaseOwner) return;
    const valid = await renewAutonomyRuntimeLease({ db: env.DB, owner: leaseOwner, leaseKey: SELF_AUDIT_RUNTIME_LEASE_KEY });
    const fence = await env.DB.prepare('SELECT status FROM dev_bridge_state WHERE bridge_id=?').bind(MAINTENANCE_FENCE_ID).first();
    if (!valid || fence?.status === 'PAUSED') throw Object.assign(new Error('SELF_AUDIT_LEASE_LOST'), { code: 'SELF_AUDIT_LEASE_LOST' });
  };
  // Fail outside the task error catcher: loss of ownership is not a failed
  // capability and must stop this audit before the next task starts.
  // Only checkpoint explicitly selected tasks whose full return value is not
  // consumed downstream. Forced/smoke runs must never reuse scheduled evidence.
  const checkpointSha = clean(env.MEL_DEPLOYED_GIT_SHA, 80);
  const checkpointEnabled = !forceLevel && repairEnabled !== false && Boolean(checkpointSha);
  const checkpointable = new Map([
    ['sovereignty-ai-prevalidation', 'DAILY'],
    ['monthly-system-backup-drill', 'MONTHLY'],
  ]);
  const checkpointKeyFor = name => JSON.stringify([
    checkpointSha, name, state.last_runs[checkpointable.get(name)] || 0,
    ...(name === 'sovereignty-ai-prevalidation' ? [candidateLimit] : []),
  ]);
  const checkpoint = {};
  if (checkpointEnabled && state.task_checkpoint?.version === 2) {
    for (const name of checkpointable.keys()) {
      const entry = state.task_checkpoint.tasks?.[name];
      if (entry?.key === checkpointKeyFor(name) && entry.result?.ok === true && entry.result?.skipped !== true) {
        checkpoint[name] = entry;
      }
    }
  }
  const capture = async (name, fn) => {
    await assertLease();
    const eligible = checkpointEnabled && checkpointable.has(name);
    if (eligible && checkpoint[name]) {
      return { name, ok: true, value: null, compact: checkpoint[name].result, error: null };
    }
    const result = await captureTask(name, fn);
    await assertLease();
    if (eligible && result.ok === true && result.value?.ok === true && result.compact?.skipped !== true) {
      checkpoint[name] = { key: checkpointKeyFor(name), result: result.compact };
      await store.save({ ...state, task_checkpoint: { version: 2, tasks: checkpoint } }, { leaseOwner });
    }
    return result;
  };
  const previousStress = deps.readLatestStress
    ? await deps.readLatestStress()
    : await readLatestStress(env);
  const previousStressFailures = persistentStressFailures(previousStress);
  const usageEvidence = deps.readCapabilityUsageEvidence
    ? await deps.readCapabilityUsageEvidence()
    : await readCapabilityUsageEvidence(env);
  const results = [];

  // Coordination is observational: a queue can legitimately be busy or
  // deferred. Do not send a Council repair merely because a slot is occupied.
  // Persist the same aggregate evidence used by the dashboard on the existing
  // hourly cadence, even when MAX is disabled. Never preserve a healthy status
  // when the latest measurement failed.
  let queueObservation = state.queue_observation || null;
  let coordinationObservation = state.coordination_observation || null;
  if (due.includes('HEARTBEAT')) {
    await assertLease();
    const keys = ['total','terminal','dependency','deferred','passive','lane_candidates'];
    let row;
    try {
      row = await (deps.readMissionQueueHealth || readMissionQueueHealth)(env.DB);
    } catch { row = null; }
    const observed = row?.observed === true && keys.every(key=>Number.isSafeInteger(row[key])&&row[key]>=0)
      && row.total === keys.slice(1).reduce((n,key)=>n+row[key],0);
    const counts = Object.fromEntries(keys.map(key=>[key,observed?row[key]:null]));
    const contention = observed && counts.lane_candidates>1;
    const queueSeries = coordinationStreak(queueObservation?.status==='CONTENTION'
      ? {observed_at:queueObservation.observed_at,counted_at:queueObservation.contention_counted_at,streak:queueObservation.contention_streak}
      : null,contention,observed,current,cadence.HEARTBEAT);
    queueObservation = {
      observed_at:current, observed, ...counts,
      status:!observed?'UNMEASURED':contention?'CONTENTION':counts.deferred>0?'PROVIDER_DEFERRED':'OBSERVED',
      contention_streak:queueSeries.streak,
      contention_counted_at:queueSeries.counted_at,
      execution_authorized:false,
      concurrent_execution_verified:false,
    };
    await assertLease();
    // Read each existing execution register independently. A missing table
    // or inaccessible optional device is not an idle resource, nor a mandate
    // to run repair code. Do not retain opaque data or execution credentials.
    let coordination;
    try {
      coordination = await (deps.readCoordinationHealth || readCoordinationHealth)(env.DB, {now:current});
    } catch { coordination = null; }
    const project = (key, keys, warningKeys, consistent) => {
      const row = coordination?.[key];
      const observed = row?.observed === true && keys.every(k=>Number.isSafeInteger(row[k]) && row[k]>=0) && consistent(row);
      const counts = Object.fromEntries(keys.map(k=>[k,observed?row[k]:null]));
      const attention = observed && warningKeys.some(k=>counts[k]>0);
      const previous = coordinationObservation?.[key];
      const series=coordinationStreak(previous?.status==='ATTENTION'
        ? {observed_at:previous.observed_at,counted_at:previous.attention_counted_at,streak:previous.attention_streak}
        : null,attention,observed,current,cadence.HEARTBEAT);
      const causes=Object.fromEntries(warningKeys.map(k=>{
        const active=observed&&counts[k]>0;
        const prior=previous?.causes?.[k];
        const counter=coordinationStreak(prior?.active===true?prior:null,active,observed,current,cadence.HEARTBEAT);
        return [k,{observed_at:current,active:observed?active:null,count:observed?counts[k]:null,...counter}];
      }));
      return {observed_at:current,observed,...counts,
        status:!observed?'UNMEASURED':attention?'ATTENTION':'OBSERVED',
        attention_streak:series.streak,attention_counted_at:series.counted_at,causes,
        execution_authorized:false};
    };
    coordinationObservation = {
      work:project('work',
        ['total','running','running_with_lease','running_without_lease','waiting','blocked','completed','unknown_status'],
        ['running_without_lease','blocked','unknown_status'],
        row=>row.running===row.running_with_lease+row.running_without_lease
          && row.total===row.running+row.waiting+row.blocked+row.completed+row.unknown_status),
      companion_commands:project('companion_commands',
        ['total','pending','running','succeeded','failed','unknown_status','active_without_device','active_on_halted_device'],
        ['active_without_device','active_on_halted_device','unknown_status'],
        row=>row.total===row.pending+row.running+row.succeeded+row.failed+row.unknown_status
          && row.active_without_device+row.active_on_halted_device<=row.pending+row.running),
      // A delegated lease is not proof of a currently valid permission grant.
      // Expiry is an observation, not permission to reassign or replay work.
      delegated_work:project('delegated_work',
        ['total','terminal','other_status','unleased','invalid_lease','expired','leased'],
        ['invalid_lease','expired','other_status'],
        row=>row.total===row.terminal+row.other_status+row.unleased+row.invalid_lease+row.expired+row.leased),
      via:{observed_at:current,observed:false,status:'UNMEASURED',execution_authorized:false},
    };
    await assertLease();
  }

  if (due.includes('HEARTBEAT')) {
    const capabilities = bus.list();
    const counts = capabilities.reduce((acc, row) => {
      const health = clean(row?.health || 'UNKNOWN', 80).toUpperCase();
      acc[health] = (acc[health] || 0) + 1;
      return acc;
    }, {});
    results.push({
      name: 'capability-heartbeat',
      ok: true,
      value: { total: capabilities.length, counts },
      compact: { ok: true, status: 'HEARTBEAT_OK', total: capabilities.length, counts },
      error: null,
    });
  }

  if (due.includes('HEARTBEAT')) {
    // Golden rule: every recorded error becomes a MAX repair task.
    results.push(await capture('error-ledger', async () => {
      // Read-only release smoke must not admit repairs through the ledger.
      // Re-read STOP/MAX state even if it changed after the initial snapshot.
      if (repairEnabled === false) return { ok: true, skipped: true, status: 'ERROR_REPAIRS_DISABLED' };
      const admission = await readControl();
      if (admission?.paused === true || admission?.max_autonomy !== true) {
        return { ok: true, skipped: true, status: 'ERROR_REPAIRS_DEFERRED' };
      }
      return (deps.queueErrorRepairs || queueErrorRepairs)(env.DB, {
        enqueue: async options => {
          await assertLease();
          const latest = await readControl();
          if (latest?.paused === true || latest?.max_autonomy !== true) {
            return { error: 'AUTONOMY_REPAIR_DEFERRED' };
          }
          return (deps.enqueueDevelopment || enqueueSupervisedDevelopmentRequest)({ env, ...options });
        },
        now: current,
      });
    }));
  }

  if (due.includes('DAILY')) {
    results.push(await capture('capability-health-refresh', async () => {
      const rows = await bus.refreshHealthAll();
      const unhealthy = rows.filter(row => ['UNAVAILABLE','DEGRADED'].includes(String(row?.health || '').toUpperCase()));
      return { ok: true, status: 'HEALTH_REFRESHED', total: rows.length, unhealthy_count: unhealthy.length };
    }));
    results.push(await capture('data-integrity', async () => {
      const value = await bus.execute('system.integrity', {}, context);
      return { ...value, status: value?.ok === false ? 'INTEGRITY_FAILED' : 'INTEGRITY_OK' };
    }));
    results.push(await capture('lora-heartbeat', async () => {
      const value = await (deps.runLoraTrainingHeartbeat || runLoraTrainingHeartbeat)(env, { force: true, now: () => current });
      const status = String(value?.status || '');
      const unavailable = ['DISABLED','SKIPPED_NO_GITHUB_TOKEN','HEARTBEAT_ERROR'].includes(status);
      return { ...value, ok: !unavailable };
    }));
    // A mission blocked on a connection becomes one request to the owner.
    results.push(await capture('owner-requests', async () => (deps.raiseOwnerRequestsForFailedJobs || raiseOwnerRequestsForFailedJobs)(env.DB, { now: current })));
    // Survival mode: one year without the owner, MEL decides everything herself.
    results.push(await capture('survival-mode', async () => (deps.runSurvivalMode || runSurvivalMode)(env, {
      assertLease,
      readControl: deps.getAutonomyControl || readAutonomyControl,
      max2Only: max2OnlyRuntime(env),
      setMaxAutonomy: (db, version) => setOwnerMaxAutonomy(db, {
        enabled: true, paused: false, source: 'survival-mode', reason: 'owner-silent-one-year',
        expected_updated_at: version,
      }),
      getWatchStatus: getEcosystemCapabilityWatchStatus,
      approveProposal: (e, fingerprint) => applyEcosystemProposalDecision(e, { fingerprint, action: 'APPROVE', now: current }),
      installRevenue: installAllRevenueSources,
    }, { now: current })));
    results.push(await capture('ecosystem-watch', async () => (deps.runEcosystemCapabilityWatch || runEcosystemCapabilityWatch)(env, { force: true, sourceSha: clean(env.MEL_DEPLOYED_GIT_SHA, 80) || null })));
    results.push(await capture('dependency-longevity', async () => (deps.runDependencyLongevityWatchRuntime || runDependencyLongevityWatchRuntime)(env, { force: true, now: current })));
    results.push(await capture('sovereignty-watch', async () => (deps.runSovereigntyReplacementWatchRuntime || runSovereigntyReplacementWatchRuntime)(env, { force: true, now: current })));
    results.push(await capture('sovereignty-ai-prevalidation', async () => (deps.runConfiguredAiCandidateValidationRuntime || runConfiguredAiCandidateValidationRuntime)(env, { force: true, now: current, limit: candidateLimit })));
  }

  let startedStress = null;
  if (due.includes('WEEKLY')) {
    // Weekly retention of finished, known-fate data (FAILED/CANCELLED job
    // payloads, old audit logs, old PC command results).
    results.push(await capture('d1-retention', async () => (deps.runD1Retention || runD1Retention)(env.DB)));
    results.push(await capture('maturity-audit', async () => {
      const value = await bus.execute('system.maturity', {}, context);
      return { ...value, status: value?.ok === false ? 'MATURITY_FAILED' : 'MATURITY_OK' };
    }));
    // MEL audits its own development every week; findings queue a repair below.
    results.push(await capture('development-audit', async () => {
      const jobs = deps.listDevJobs ? await deps.listDevJobs() : await new D1DevJobRepository(env.DB).list();
      const probes = deps.probeCodeModels ? await deps.probeCodeModels() : await probeCodeModels(env);
      const report = auditDevelopment({ jobs: (jobs || []).filter(job => String(job?.requested_by || '') === 'mel-autonomy'), env, now: current, maxAutonomy: control?.max_autonomy === true, probes });
      // MEL-AUDIT-02: evidence must survive the next supervisor run; the
      // readonly analysis never admits or repairs jobs. Fail closed if D1
      // persistence fails instead of claiming a durable report was saved.
      const persistence = env?.DB?.prepare
        ? await persistWeeklyDevelopmentAudit(env.DB, report, { now: current })
        : { persisted: false, reason: 'DB_UNAVAILABLE' };
      return { ...report, persistence };
    }));
    results.push(await capture('domain-audit', async () => (deps.runDomainAudit || (() => runDomainAudit(env.DB, { now: current })))()));
    const stressResult = await capture('weekly-capability-stress', async () => bus.execute('capability.audit', { deep: true }, context));
    results.push(stressResult);
    startedStress = stressResult.value || null;
  }

  if (due.includes('MONTHLY')) {
    // Owner rule: once a month MEL re-activates its online backup shards,
    // re-checks every shard and repairs missing ones (forced full cycle).
    results.push(await capture('monthly-shardvault-reactivation', async () => {
      const value = await (deps.runShardVaultCycle || runShardVaultCycle)(env, { force: true });
      return { ...value, status: value?.enabled === false ? 'SHARDVAULT_DISABLED' : value?.ok === true ? 'SHARDVAULT_REACTIVATED' : 'SHARDVAULT_REPAIR_FAILED' };
    }));
    results.push(await capture('monthly-system-backup-drill', async () => (deps.runScheduledSystemBackup || runScheduledSystemBackup)(env, {
      force: true,
      compactPostPersistVerify: true,
      now: () => iso(current),
    })));
    results.push(await capture('monthly-isolated-recovery-drill', async () => {
      const value = await bus.execute('resilience.recovery.drill.latest', { approved: true }, context);
      return {
        ...value,
        status: value?.ok === true && value?.production_access_used === false && value?.activation_performed === false
          ? 'RECOVERY_DRILL_PASSED'
          : 'RECOVERY_DRILL_FAILED',
      };
    }));
    results.push(await capture('source-control-alternative-drill', async () => {
      const value = await (deps.runCompanionSourceControlPrevalidationRuntime || runCompanionSourceControlPrevalidationRuntime)(env, { force: true, now: current });
      return setAsideCompanionProof(value);
    }));
    results.push(await capture('infrastructure-alternative-drill', async () => {
      const value = await (deps.runCompanionInfrastructurePrevalidationRuntime || runCompanionInfrastructurePrevalidationRuntime)(env, { force: true, now: current });
      return setAsideCompanionProof(value);
    }));
  }

  await assertLease();
  // Golden rule registry: every failed background task (watch, LoRA, WORK,
  // memory, backups…) is recorded; its repair stays the streak → Council path.
  for (const row of results.filter(r => r.ok !== true && !['development-audit', 'domain-audit', 'error-ledger'].includes(r.name))) {
    await recordError(env?.DB, { source: 'cron ' + row.name, code: clean(row.error || 'TASK_FAILED', 120), now: current, covered: true }).catch(() => null);
  }
  const failureStreaks = updateFailureStreaks(state.failure_streaks, results);
  // A development finding is repaired the same week; its codes make the
  // fingerprint, so a new problem queues a new repair.
  const outcomeAudits = new Set(['development-audit', 'domain-audit']);
  const currentFindings = results
    .filter(row => outcomeAudits.has(row.name) && row.ok !== true)
    .flatMap(row => (Array.isArray(row.value?.findings) ? row.value.findings.filter(validOutcomeFinding) : []));
  // MEL-AUDIT-07: a repaired finding must be gone from a later audit; one
  // still present after its grace week reopens the repair with that proof.
  // A deferred initial finding must survive the weekly -> hourly transition.
  // Never reuse a previous observation as evidence that an admitted repair failed.
  // A failed/incomplete refresh blocks old observations until fresh evidence.
  const pending = {};
  const pendingCarry = [];
  const pendingMax = 100;
  const previousPending = state.pending_outcome_findings || {};
  const pendingEnabled = repairEnabled !== false;
  for (const name of outcomeAudits) {
    const row = results.find(item => item.name === name);
    const previous = previousPending[name];
    const validPrevious = previous && Array.isArray(previous.findings)
      && Number.isSafeInteger(previous.observed_at) && previous.observed_at > 0
      && previous.observed_at <= current;
    if (!pendingEnabled) {
      if (validPrevious) pending[name] = previous;
      continue;
    }
    const measured = Array.isArray(row?.value?.findings);
    const complete = completeOutcomeAudit(row?.value) && row.ok === row.value.ok;
    // Deduplicate before bounding storage, without losing the overflow
    // marker. Only a subsequent complete measurement may clear that marker.
    const fresh = measured && row.ok !== true
      ? [...new Map(row.value.findings.filter(f => validOutcomeFinding(f) && !Object.hasOwn(state.outcome_repairs || {},f.code))
        .map(f=>[f.code,{code:f.code,detail:clean(f.detail,1000)}])).values()]
      : [];
    if (complete) {
      if (fresh.length) pending[name] = {observed_at:current,findings:fresh.slice(0,pendingMax),needs_refresh:false,
        truncated:fresh.length>pendingMax};
    } else if (row) {
      // A partial measurement is not a negative result for omitted codes.
      // Preserve old and new positive evidence separately from admission:
      // only this pass's current findings are actionable until a full refresh.
      const prior = validPrevious ? previous.findings.filter(f => typeof f?.code === 'string'
        && f.code && !Object.hasOwn(state.outcome_repairs || {}, f.code)) : [];
      const merged = [...new Map([...prior, ...fresh].map(f => [f.code, f])).values()];
      const truncated = (validPrevious && previous.truncated === true) || merged.length > pendingMax;
      if (merged.length || truncated) pending[name] = {
        observed_at: validPrevious ? previous.observed_at : current,
        findings: merged.slice(0,pendingMax),
        needs_refresh:true,
        truncated,
      };
    } else if (validPrevious) {
      const findings = previous.findings.filter(f=>typeof f?.code==='string' && f.code && !Object.hasOwn(state.outcome_repairs || {},f.code)).slice(0,pendingMax);
      if (findings.length || previous.truncated === true) {
        const usable = previous.needs_refresh !== true && current-previous.observed_at < cadence.WEEKLY;
        pending[name] = {...previous,findings,needs_refresh:!usable || (!findings.length && previous.truncated === true)};
        if (usable) pendingCarry.push(...findings);
      }
    }
  }
  // Only structural anomalies qualify for a candidate diagnostic. An absent
  // lease, blocked work, owner HALT, provider deferral and ordinary contention
  // are not by themselves defects and must never authorize a repair.
  const coordinationRules = [
    {code:'SUPERVISION_COORD_WORK_UNKNOWN_STATUS',source:'work',cause:'unknown_status',
      detail:'Etat de travail hors contrat. Diagnostiquer uniquement la cohérence du registre et le contrat de statut.'},
    {code:'SUPERVISION_COORD_COMMAND_UNKNOWN_STATUS',source:'companion_commands',cause:'unknown_status',
      detail:'Etat de commande hors contrat. Diagnostiquer uniquement le contrat de statut et la projection centrale.'},
    {code:'SUPERVISION_COORD_COMMAND_ORPHAN',source:'companion_commands',cause:'active_without_device',
      detail:'Commande active sans appareil associé. Diagnostiquer la cohérence du registre sans rejouer ni supprimer de commande.'},
  ];
  const previousRepairs = state.outcome_repairs || {};
  const coordinationCodes = new Set(coordinationRules.map(rule=>rule.code));
  const selectLedger = predicate => Object.fromEntries(Object.entries(previousRepairs).filter(([code])=>predicate(code)));
  const outcomeLoop = measureOutcomeRepairs(selectLedger(code=>!coordinationCodes.has(code)), currentFindings, {
    // Without both audit reports, absence of a code is not proof of repair.
    measured: [...outcomeAudits].every(name => results.some(row =>
      row.name === name && completeOutcomeAudit(row.value) && row.ok === row.value.ok)),
    now: current,
  });
  const coordinationFindings = [];
  for (const rule of coordinationRules) {
    const source = coordinationObservation?.[rule.source];
    const sample = source?.causes?.[rule.cause];
    const measured = due.includes('HEARTBEAT') && source?.observed === true && source.observed_at===current
      && sample?.observed_at===current && typeof sample.active==='boolean';
    const present = measured && sample.active===true;
    const finding = {code:rule.code,detail:rule.detail+' Conserver STOP, autorisations, baux et moteurs existants; aucune exécution sur les appareils.'};
    const result = measureOutcomeRepairs(selectLedger(code=>code===rule.code),present?[finding]:[],{measured,now:current});
    Object.assign(outcomeLoop.ledger,result.ledger);
    outcomeLoop.resolved.push(...result.resolved);
    outcomeLoop.persisting.push(...result.persisting);
    outcomeLoop.escalated.push(...result.escalated);
    // Initial admission and retries require two distinct fresh cadence samples.
    // Already linked repairs still retain positive evidence at streak one.
    if (present && sample.streak>=2) coordinationFindings.push(finding);
  }
  // A grace deadline does not prove a linked repair has finished. Read the
  // canonical job by ID (the bounded weekly list can omit an older job).
  const deferredRepairs = [];
  const checkedJobs = new Map();
  const terminalStatuses = new Set(['CANCELLED','FAILED','COMPLETED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED']);
  const resolutionCandidates = new Set(outcomeLoop.resolved.map(row=>row.code));
  for (const row of [...outcomeLoop.persisting, ...outcomeLoop.escalated, ...outcomeLoop.resolved]) {
    const jobId = state.outcome_repairs?.[row.code]?.job_id;
    const resolving = resolutionCandidates.has(row.code);
    let status = 'REPAIR_ID_UNAVAILABLE';
    if (jobId) {
      if (!checkedJobs.has(jobId)) {
        let observed, finishedAt = null;
        try {
          const job = deps.getDevJob ? await deps.getDevJob(jobId)
            : env?.DB ? await new D1DevJobRepository(env.DB).get(jobId) : null;
          observed = job ? clean(job.status, 80).toUpperCase() || 'REPAIR_STATUS_UNKNOWN' : 'REPAIR_JOB_NOT_FOUND';
          if (job?.id != null && job.id !== jobId) observed = 'REPAIR_JOB_ID_MISMATCH';
          finishedAt = job?.updated_at ?? null;
          // Successful delivery needs a subsequent observation; an audit that
          // began before the terminal update cannot prove an ineffective fix.
          if (['COMPLETED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED'].includes(observed)) {
            if (!Number.isSafeInteger(finishedAt) || finishedAt <= 0)
              observed = 'REPAIR_COMPLETION_TIME_UNAVAILABLE';
            else if (finishedAt >= current) observed = 'REPAIR_POST_COMPLETION_MEASUREMENT_REQUIRED';
          }
        } catch { observed = 'REPAIR_LOOKUP_UNAVAILABLE'; }
        checkedJobs.set(jobId, {status:observed,finishedAt});
      }
      const observed = checkedJobs.get(jobId);
      status = observed.status;
      // Compare per finding, even when several share one canonical job lookup.
      if (terminalStatuses.has(status) && Number.isSafeInteger(observed.finishedAt)
          && observed.finishedAt < previousRepairs[row.code].repaired_at)
        status = 'REPAIR_COMPLETION_BEFORE_ADMISSION';
      if (resolving && terminalStatuses.has(status)) {
        if (!Number.isSafeInteger(observed.finishedAt) || observed.finishedAt <= 0)
          status = 'REPAIR_COMPLETION_TIME_UNAVAILABLE';
        else if (observed.finishedAt >= current) status = 'REPAIR_POST_COMPLETION_MEASUREMENT_REQUIRED';
      }
    }
    if (!terminalStatuses.has(status)) deferredRepairs.push({ code: row.code, job_id: jobId || null, status });
  }
  const deferredCodes = new Set(deferredRepairs.map(row => row.code));
  outcomeLoop.persisting = outcomeLoop.persisting.filter(row => !deferredCodes.has(row.code));
  outcomeLoop.escalated = outcomeLoop.escalated.filter(row => !deferredCodes.has(row.code));
  // Absence from a complete audit is not proof of completion while the
  // linked job can still execute. Restore the exact durable entry.
  for (const row of outcomeLoop.resolved.filter(row=>deferredCodes.has(row.code)))
    outcomeLoop.ledger[row.code] = state.outcome_repairs[row.code];
  outcomeLoop.resolved = outcomeLoop.resolved.filter(row=>!deferredCodes.has(row.code))
    .map(row=>({...row, linked_job_status:checkedJobs.get(row.job_id)?.status,
      resolution_basis:'complete_audit_after_terminal_job'}));
  // A confirmed resolution ends an episode. A later recurrence must not
  // replay the old completed mission, even after bounded history is pruned.
  // Keep the existing coordination state and seed weekly episodes separately.
  const history = [...(Array.isArray(state.resolved_findings) ? state.resolved_findings : []), ...outcomeLoop.resolved];
  const weeklyEpisodes = weeklyRepairEpisodes(state.weekly_repair_episodes, history, coordinationCodes,
    current, MAX_REPAIR_HISTORY * MAX_FINDINGS_PER_REPAIR);
  const coordinationEpisodes = {};
  for (const code of coordinationCodes) {
    const saved = state.coordination_repair_episodes?.[code];
    const latest = history
      .filter(row=>row?.code===code && Number.isSafeInteger(row.resolved_at) && row.resolved_at>0 && row.resolved_at<=current)
      .reduce((max,row)=>Math.max(max,row.resolved_at),0);
    const previous = Number.isSafeInteger(saved)&&saved>0&&saved<=current?saved:0;
    coordinationEpisodes[code]=Math.max(previous,latest);
  }
  const freshCodes = new Set(currentFindings.map(row=>row.code));
  const actionableFindings = [...currentFindings, ...pendingCarry.filter(row=>!freshCodes.has(row.code)), ...coordinationFindings];
  const uniqueFindings = [...new Map(actionableFindings.map(row=>[row.code,row])).values()];
  // Bound one repair's payload before Council and before durable admission.
  // Leave the remaining initial findings in the existing pending registry.
  const eligibleFindings = findingsForRepair(uniqueFindings.filter(row => !deferredCodes.has(row.code)), outcomeLoop);
  const developmentFindings = eligibleFindings.slice(0,MAX_FINDINGS_PER_REPAIR).map(row=>({...row,detail:clean(row.detail,400)}));
  const admittedCodes = new Set(developmentFindings.map(row=>row.code));
  const selectedReopens = outcomeLoop.persisting.filter(row=>admittedCodes.has(row.code));
  const reopenTag = selectedReopens.length
    ? ':reopen-' + selectedReopens.map(row => row.code + '#' + row.attempts).sort().join(',')
    : '';
  const recurring = [
    ...recurringTaskFailures(failureStreaks, 2).filter(row => !outcomeAudits.has(row.name)),
    ...(developmentFindings.length ? [{ name: 'outcome-audit:' + developmentFindings.map(row => row.code).sort().join(',') + reopenTag, streak: 1, findings: developmentFindings }] : []),
  ];
  const legacyFingerprint = failureFingerprint({
    stressJobId: previousStress?.job_id || previousStress?.id || '',
    capabilityIds: previousStressFailures.map(row => row.id),
    recurring,
  });
  // Long lists used to be clipped before request-key normalization. Distinct
  // batches could therefore be treated as an already handled repair.
  const fingerprint = developmentFindings.length
    ? 'outcome-v2:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([
        previousStress?.job_id || previousStress?.id || '',
        [...new Set(previousStressFailures.map(row=>row.id))].sort(),
        recurring.filter(row=>!row.findings).map(row=>row.name).sort(),
        developmentFindings.map(row=>{
          const identity=[row.code,selectedReopens.find(entry=>entry.code===row.code)?.attempts || 0];
          // Preserve the request key of a first episode and of each retry.
          const episode = coordinationEpisodes[row.code] || weeklyEpisodes[row.code];
          if (episode > 0) identity.push(episode);
          return identity;
        }).sort((a,b)=>a[0].localeCompare(b[0])),
      ]))))].map(byte=>byte.toString(16).padStart(2,'0')).join('')
    : legacyFingerprint;
  const repairNeeded = previousStressFailures.length > 0 || recurring.length > 0;

  let council = null;
  let repair = null;
  let repairFingerprints = Array.isArray(state.repair_fingerprints) ? [...state.repair_fingerprints] : [];
  let outcomeRepairs = outcomeLoop.ledger;
  if (repairEnabled !== false && repairNeeded && fingerprint && !repairFingerprints.includes(fingerprint)) {
    await assertLease();
    const beforeCouncil = await readControl();
    if (beforeCouncil?.paused === true) repair = { queued: false, reason: 'AUTONOMY_PAUSED' };
    else if (beforeCouncil?.max_autonomy !== true) repair = { queued: false, reason: 'MAX_AUTONOMY_REQUIRED' };
    else {
      const admission = await (deps.readRepairAdmission
        ? deps.readRepairAdmission(env?.DB)
        : readSelfAuditRepairAdmission(env?.DB));
      if (admission?.available !== true) repair = { queued: false, reason:
        admission?.reason === 'REPAIR_ADMISSION_BUSY' ? 'REPAIR_ADMISSION_BUSY' : 'REPAIR_ADMISSION_UNAVAILABLE' };
      else {
        await assertLease();
        const latestControl = await readControl();
        if (latestControl?.paused === true) repair = { queued: false, reason: 'AUTONOMY_PAUSED' };
        else if (latestControl?.max_autonomy !== true) repair = { queued: false, reason: 'MAX_AUTONOMY_REQUIRED' };
      }
    }
    if (!repair) {
      council = await runCouncilRepairAnalysis(bus, context, {
        stress_job_id: previousStress?.job_id || previousStress?.id || null,
        capability_failures: previousStressFailures,
        recurring_task_failures: recurring,
      });
      // The owner may STOP while Council is analysing; never admit work using
      // the stale control snapshot from the start of the audit.
      await assertLease();
      const repairControl = council?.ok === true ? await readControl() : control;
      repair = council?.ok === true
        ? await maybeQueueRepair({
            env,
            bus,
            control: repairControl,
            failures: previousStressFailures,
            recurring,
            fingerprint,
            previousFingerprints: repairFingerprints,
            enqueueDevelopment: deps.enqueueDevelopment || enqueueSupervisedDevelopmentRequest,
          })
        : { queued: false, reason: 'COUNCIL_INDEPENDENCE_NOT_PROVEN' };
    }
    // A durable replay after a crash may be valid. A retry pointing back
    // to the very job it should replace cannot count as a new admission.
    if (repair?.queued === true && selectedReopens.some(row=>previousRepairs[row.code]?.job_id===repair.job_id))
      repair = {...repair, queued:false, reason:'REPAIR_JOB_REPLAYED'};
    // A paused or unapproved handoff is not repaired. Preserve the fingerprint
    // for a future audit after release unpauses, rather than losing the retry.
    if (repair?.queued === true) {
      outcomeRepairs = recordRepairs(outcomeRepairs, developmentFindings, { now: current, jobId: repair.job_id });
      repairFingerprints.push(fingerprint);
      repairFingerprints = repairFingerprints.slice(-MAX_REPAIR_HISTORY);
    }
  }

  // Remove only findings actually handed to the canonical queue, never merely
  // because a fingerprint was considered or Council was called.
  if (pendingEnabled && repair?.queued === true) {
    const admitted = new Set(developmentFindings.map(row=>row.code));
    for (const name of Object.keys(pending)) {
      pending[name].findings = pending[name].findings.filter(row=>!admitted.has(row.code));
      if (!pending[name].findings.length) {
        if (pending[name].truncated === true) pending[name].needs_refresh = true;
        else delete pending[name];
      }
    }
  }
  const pendingSummary = Object.entries(pending).map(([source,row])=>({
    source, observed_at:row.observed_at, count:row.findings.length, needs_refresh:row.needs_refresh===true,
    truncated:row.truncated===true,
  }));
  const sovereignty = due.includes('MONTHLY') || due.includes('WEEKLY')
    ? await currentSovereignty(env, control?.max_autonomy === true)
    : null;
  const taskFailures = results.filter(row => row.ok !== true).map(row => ({ name: row.name, error: row.error || row.compact?.error || 'FAILED' }));
  const unresolvedFailureCount = taskFailures.length + previousStressFailures.length + recurring.length
    + pendingSummary.filter(row=>row.needs_refresh).reduce((n,row)=>n+row.count,0)
    + pendingSummary.filter(row=>row.truncated).length
    + deferredRepairs.length + outcomeLoop.escalated.length;
  const auditDegraded = unresolvedFailureCount > 0;

  const lastRuns = { ...(state.last_runs || {}) };
  for (const level of due) lastRuns[level] = current;

  const capabilityLedger = buildCapabilityHealthLedger(
    state.capability_ledger || {},
    bus.list(),
    previousStress,
    {
      now: current,
      heartbeatMs: cadence.HEARTBEAT,
      weeklyMs: cadence.WEEKLY,
      usageEvidence,
    },
  );
  const capabilityHealth = capabilityLedgerSummary(capabilityLedger);
  const survivalLedger = sovereignty?.layers
    ? Object.fromEntries(Object.entries(sovereignty.layers).map(([id, row]) => [id, {
        ...row,
        last_checked_at: current,
        next_check_at: current + cadence.MONTHLY,
      }]))
    : (state.survival_ledger || {});

  const report = {
    schema: 'mel.self-audit-report/v1',
    generated_at: iso(current),
    levels: due,
    max_autonomy: control?.max_autonomy === true,
    paused: control?.paused === true,
    capability_count: bus.list().length,
    capability_health: capabilityHealth,
    survival_health: {
      layer_count: Object.keys(survivalLedger).length,
      ready_layers: Object.values(survivalLedger).filter(row => row?.ready === true).length,
      rollback_verified_layers: Object.values(survivalLedger).filter(row => row?.rollback_verified === true).length,
    },
    queue_observation: queueObservation,
    coordination_observation: coordinationObservation,
    task_count: results.length,
    task_failure_count: taskFailures.length,
    unresolved_failure_count: unresolvedFailureCount,
    tasks: Object.fromEntries(results.map(row => [row.name, row.compact])),
    previous_stress: previousStress ? {
      job_id: previousStress.job_id || previousStress.id || null,
      status: previousStress.status || null,
      failure_count: previousStressFailures.length,
      failures: previousStressFailures,
    } : null,
    started_stress: startedStress ? {
      job_id: startedStress.job_id || startedStress.id || null,
      status: startedStress.status || null,
    } : null,
    recurring_failures: recurring,
    outcome_loop: {
      resolved: outcomeLoop.resolved,
      reopened: outcomeLoop.persisting,
      deferred: deferredRepairs,
      escalated: outcomeLoop.escalated,
      pending_initial_findings: pendingSummary,
      eligible_findings: eligibleFindings.length,
      selected_findings: developmentFindings.length,
      remaining_eligible_findings: eligibleFindings.length-developmentFindings.length,
      coordination_qualified_findings:coordinationFindings.map(row=>row.code),
    },
    council,
    repair,
    sovereignty,
    cadence_ms: cadence,
    policy: {
      hourly_lightweight_heartbeat: true,
      daily_health_and_watch: true,
      weekly_full_capability_stress: true,
      monthly_non_destructive_survival_drill: true,
      destructive_production_restore: false,
      repair_requires_max_autonomy: true,
      repair_enabled: repairEnabled !== false,
      council_before_repair: true,
      zero_added_cost: true,
      owner_shutdown_always_wins: true,
      companion_required: false,
      companion_role: 'bonus',
      companion_proofs_while_absent: 'set_aside',
      companion_tasks_when_online: 'active',
    },
  };

  // Consume only checkpoints belonging to tiers actually completed. Forced
  // and smoke runs invalidate completed tiers but cannot create checkpoints.
  const remainingCheckpoints = Object.fromEntries(Object.entries(checkpointEnabled ? checkpoint : (state.task_checkpoint?.version === 2 ? state.task_checkpoint.tasks || {} : {}))
    .filter(([name]) => checkpointable.has(name) && !due.includes(checkpointable.get(name))));
  await store.save({
    ...state,
    task_checkpoint: Object.keys(remainingCheckpoints).length ? { version: 2, tasks: remainingCheckpoints } : null,
    last_runs: lastRuns,
    queue_observation: queueObservation,
    coordination_observation: coordinationObservation,
    failure_streaks: failureStreaks,
    repair_fingerprints: repairFingerprints,
    outcome_repairs: outcomeRepairs,
    coordination_repair_episodes: coordinationEpisodes,
    weekly_repair_episodes: weeklyEpisodes,
    pending_outcome_findings: pending,
    resolved_findings: appendResolved(state.resolved_findings, outcomeLoop.resolved),
    capability_ledger: capabilityLedger,
    survival_ledger: survivalLedger,
    last_report: report,
  }, { leaseOwner });

  return {
    ok: !auditDegraded,
    skipped: false,
    status: auditDegraded ? 'SELF_AUDIT_DEGRADED' : 'SELF_AUDIT_OK',
    report,
  };
}
