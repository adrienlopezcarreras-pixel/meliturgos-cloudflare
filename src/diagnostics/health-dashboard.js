import { ROTATABLE_PROVIDER_EXHAUSTION_SQL, PASSIVE_QUEUED_AUTONOMY_SQL } from '../evolution/provider-exhaustion-rotation.js';

import { companionFallbackAuthorized } from '../evolution/cloud-bridge-dispatch.js';

const BAD_CAPABILITY_STATES = new Set(['ERROR', 'FAILED', 'FAIL', 'DOWN', 'UNHEALTHY', 'BROKEN']);
const UNKNOWN_CAPABILITY_STATES = new Set(['UNKNOWN', 'UNTESTED', 'NOT_TESTED']);

function countHealth(health, matcher) {
  return Object.entries(health || {}).reduce((total, [state, count]) => {
    return matcher(String(state || '').toUpperCase()) ? total + Math.max(0, Number(count) || 0) : total;
  }, 0);
}

function component(id, label, status, detail, evidence = {}) {
  return { id, label, status, detail, evidence };
}

// Read only projected fields from the existing supervisor state; no schema
// initialization, audit execution, AI call or return of mission payloads.
export async function readSupervisionHealth(db, { now = Date.now(), env = {} } = {}) {
  const unknown = reason => ({ observed: false, reason });
  if (!db?.prepare) return unknown('DB_UNAVAILABLE');
  try {
    const hour = 3600000;
    const cadence = (value, fallback, min, max) => Number.isFinite(Number(value))
      ? Math.max(min, Math.min(max, Number(value))) : fallback;
    const weeklyCadence = cadence(env.MEL_SELF_AUDIT_WEEKLY_MS,7*24*hour,3*24*hour,14*24*hour);
    const row = await db.prepare(`SELECT
      json_extract(state_json,'$.last_runs.HEARTBEAT') AS heartbeat_at,
      json_extract(state_json,'$.last_runs.WEEKLY') AS weekly_at,
      json_extract(state_json,'$.last_runs.DAILY') AS daily_at,
      json_extract(state_json,'$.last_runs.MONTHLY') AS monthly_at,
      json_type(state_json,'$.failure_streaks') AS streak_type,
      (SELECT count(*) FROM json_each(state_json,'$.failure_streaks') WHERE type<>'integer' OR value<0 OR value>100) AS streak_invalid,
      (SELECT count(*) FROM json_each(state_json,'$.failure_streaks') WHERE type='integer' AND value>0) AS persistent_failures,
      (SELECT count(*) FROM json_each(state_json,'$.failure_streaks') WHERE type='integer' AND value>=2) AS recurring_failures,
      json_extract(state_json,'$.last_report.unresolved_failure_count') AS last_unresolved,
      json_type(state_json,'$.outcome_repairs') AS repair_type,
      (SELECT count(*) FROM json_each(state_json,'$.outcome_repairs')) AS tracked_repairs,
      json_type(state_json,'$.pending_outcome_findings') AS pending_type,
      (SELECT count(*) FROM json_each(state_json,'$.pending_outcome_findings') AS p
        WHERE p.type<>'object' OR p.key NOT IN ('domain-audit','development-audit')
        OR CASE WHEN p.type='object' THEN
          COALESCE(json_type(p.value,'$.findings'),'')<>'array'
          OR COALESCE(json_type(p.value,'$.observed_at'),'')<>'integer'
          OR json_extract(p.value,'$.observed_at')<=0
          OR json_extract(p.value,'$.observed_at')>?
          OR COALESCE(json_type(p.value,'$.needs_refresh'),'') NOT IN ('true','false')
          ELSE 1 END) AS pending_invalid,
      (SELECT COALESCE(sum(CASE WHEN p.type='object' THEN json_array_length(p.value,'$.findings') ELSE 0 END),0)
        FROM json_each(state_json,'$.pending_outcome_findings') AS p) AS pending_count,
      (SELECT COALESCE(sum(CASE WHEN p.type='object' THEN CASE WHEN
        json_extract(p.value,'$.needs_refresh')=1 OR json_extract(p.value,'$.observed_at')<=?
        THEN json_array_length(p.value,'$.findings') ELSE 0 END ELSE 0 END),0)
        FROM json_each(state_json,'$.pending_outcome_findings') AS p) AS pending_refresh,
      (SELECT count(*) FROM json_each(state_json,'$.pending_outcome_findings') AS p
        WHERE CASE WHEN p.type='object' THEN json_extract(p.value,'$.truncated')=1 ELSE 0 END) AS pending_truncated,
      json_extract(state_json,'$.last_report.task_failure_count') AS last_pass_failures,
      json_extract(state_json,'$.last_report.generated_at') AS last_pass_at
      FROM mel_self_audit_state WHERE id=?`).bind(now,now-weeklyCadence,'mel-self-audit-supervisor').first();
    if (!row) return unknown('NO_PERSISTED_STATE');
    const timestamp = value => Number.isFinite(Number(value)) && Number(value) > 0 && Number(value) <= now ? Number(value) : null;
    const heartbeat = timestamp(row.heartbeat_at);
    const weekly = timestamp(row.weekly_at);
    const daily = timestamp(row.daily_at);
    const monthly = timestamp(row.monthly_at);
    const dailyDue = !daily || now-daily > 2*cadence(env.MEL_SELF_AUDIT_DAILY_MS,7*24*hour,6*hour,14*24*hour);
    const monthlyDue = !monthly || now-monthly > 2*cadence(env.MEL_SELF_AUDIT_MONTHLY_MS,30*24*hour,14*24*hour,60*24*hour);
    const streakMeasured = row.streak_type==='object' && row.streak_invalid===0;
    const heartbeatDue = !heartbeat || now - heartbeat > 2 * cadence(env.MEL_SELF_AUDIT_HEARTBEAT_MS,hour,hour/4,6*hour);
    const weeklyDue = !weekly || now - weekly > 2 * weeklyCadence;
    const count = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
    const repairs = row.repair_type === 'object' ? count(row.tracked_repairs) : null;
    const pendingMeasured = row.pending_type === 'object' && row.pending_invalid === 0
      && Number.isSafeInteger(row.pending_count) && row.pending_count >= 0
      && Number.isSafeInteger(row.pending_refresh) && row.pending_refresh >= 0
      && row.pending_refresh <= row.pending_count;
    const lastPass = typeof row.last_pass_at === 'string' ? timestamp(Date.parse(row.last_pass_at)) : null;
    return { observed: true, heartbeat_at: heartbeat, weekly_at: weekly, daily_at:daily, monthly_at:monthly,
      daily_overdue:dailyDue, monthly_overdue:monthlyDue,
      persistent_failures:streakMeasured ? row.persistent_failures : null,
      recurring_failures:streakMeasured ? row.recurring_failures : null,
      last_unresolved:lastPass && row.last_unresolved!=null ? count(row.last_unresolved) : null,
      heartbeat_overdue: heartbeatDue, weekly_overdue: weeklyDue, tracked_repairs: repairs,
      pending_findings: pendingMeasured ? row.pending_count : null,
      pending_refresh: pendingMeasured ? row.pending_refresh : null,
      pending_truncated: pendingMeasured ? row.pending_truncated > 0 : null,
      last_pass_at: lastPass, last_pass_failures: lastPass && row.last_pass_failures != null ? count(row.last_pass_failures) : null };
  } catch { return unknown('STATE_READ_UNAVAILABLE'); }
}

// Count the existing canonical queue using the same predicates as admission.
// No jobs, payloads, permissions or execution leases are created by this read.
export async function readMissionQueueHealth(db) {
  const unknown = () => ({ observed: false });
  if (!db?.prepare) return unknown();
  try {
    const row = await db.prepare(`WITH classified AS (
      SELECT CASE
        WHEN status IN ('COMPLETED','CANCELLED','FAILED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED') THEN 'terminal'
        WHEN status='WAITING_DEPENDENCY' THEN 'dependency'
        WHEN COALESCE(${ROTATABLE_PROVIDER_EXHAUSTION_SQL},0) THEN 'deferred'
        WHEN COALESCE(${PASSIVE_QUEUED_AUTONOMY_SQL},0) THEN 'passive'
        ELSE 'lane_candidate'
      END AS kind FROM dev_jobs WHERE requested_by='mel-autonomy'
    ) SELECT count(*) AS total,
      count(CASE WHEN kind='terminal' THEN 1 END) AS terminal,
      count(CASE WHEN kind='dependency' THEN 1 END) AS dependency,
      count(CASE WHEN kind='deferred' THEN 1 END) AS deferred,
      count(CASE WHEN kind='passive' THEN 1 END) AS passive,
      count(CASE WHEN kind='lane_candidate' THEN 1 END) AS lane_candidates
      FROM classified`).first();
    const keys = ['total','terminal','dependency','deferred','passive','lane_candidates'];
    if (!row || !keys.every(key => Number.isSafeInteger(row[key]) && row[key] >= 0)
      || row.total !== keys.slice(1).reduce((n,key)=>n+row[key],0)) return unknown();
    return { observed: true, ...Object.fromEntries(keys.map(key=>[key,row[key]])) };
  } catch { return unknown(); }
}

// Cloud dispatch receipts are not execution claims. Count only records whose
// package identity matches the existing development job; never read payloads
// into the dashboard or interpret a stale fallback as a grant.
export async function readRoutingHealth(env={}, {now=Date.now()}={}) {
  const unknown=()=>({observed:false,companion_fallback_configured:companionFallbackAuthorized(env)});
  if (!env.DB?.prepare || !Number.isSafeInteger(now) || now<=0) return unknown();
  try {
    const row=await env.DB.prepare(`WITH receipts AS (
      SELECT b.status,b.last_seen,
        CASE WHEN json_valid(b.metadata_json) THEN b.metadata_json ELSE '{}' END AS meta
      FROM dev_bridge_state b WHERE b.bridge_id LIKE 'cloud-bridge-dispatch:%'
    ), joined AS (
      SELECT r.status,r.last_seen,r.meta,j.id,j.status AS job_status,
        CASE WHEN json_valid(j.result_json) THEN j.result_json ELSE '{}' END AS result
      FROM receipts r LEFT JOIN dev_jobs j ON j.id=json_extract(r.meta,'$.job_id')
    ), classified AS (
      SELECT CASE
        WHEN id IS NULL OR COALESCE(json_extract(meta,'$.package_created_at'),'')='' 
          OR COALESCE(json_extract(meta,'$.candidate_sha'),'')=''
          OR json_extract(meta,'$.package_created_at') IS NOT json_extract(result,'$.bridge_preparation.created_at')
          OR json_extract(meta,'$.candidate_sha') IS NOT json_extract(result,'$.bridge_preparation.candidate_sha')
          THEN 'unmatched'
        WHEN job_status NOT IN ('TEACHER_APPROVED','READY_FOR_REVIEW') THEN 'inactive'
        WHEN typeof(last_seen)<>'integer' OR last_seen<=0 OR last_seen>? OR last_seen<=? THEN 'stale'
        WHEN status='QUEUED' THEN 'queued'
        WHEN status='DISPATCHING' THEN 'dispatching'
        WHEN status='CLOUD_UNAVAILABLE' THEN 'cloud_unavailable'
        ELSE 'unknown_status' END AS kind FROM joined
    ) SELECT count(*) AS total,
      count(CASE WHEN kind='unmatched' THEN 1 END) AS unmatched,
      count(CASE WHEN kind='inactive' THEN 1 END) AS inactive,
      count(CASE WHEN kind='stale' THEN 1 END) AS stale,
      count(CASE WHEN kind='queued' THEN 1 END) AS queued,
      count(CASE WHEN kind='dispatching' THEN 1 END) AS dispatching,
      count(CASE WHEN kind='cloud_unavailable' THEN 1 END) AS cloud_unavailable,
      count(CASE WHEN kind='unknown_status' THEN 1 END) AS unknown_status
      FROM classified`).bind(now,now-30*60000).first();
    const keys=['total','unmatched','inactive','stale','queued','dispatching','cloud_unavailable','unknown_status'];
    if (!row || !keys.every(k=>Number.isSafeInteger(row[k])&&row[k]>=0)
      || row.total!==keys.slice(1).reduce((sum,k)=>sum+row[k],0)) return unknown();
    return {observed:true,...Object.fromEntries(keys.map(k=>[k,row[k]])),
      companion_fallback_configured:companionFallbackAuthorized(env)};
  } catch {return unknown();}
}

// Existing authoritative execution records, not another queue or scheduler.
// Independently fail closed for each source and expose counts only.
export async function readCoordinationHealth(db, {now=Date.now()}={}) {
  const unknown=()=>({observed:false});
  const read=async(sql,keys,args=[])=>{
    if (!db?.prepare) return unknown();
    try {
      const row=await db.prepare(sql).bind(...args).first();
      if (!row || !keys.every(key=>Number.isSafeInteger(row[key])&&row[key]>=0)) return unknown();
      return {observed:true,...Object.fromEntries(keys.map(key=>[key,row[key]]))};
    } catch {return unknown();}
  };
  const [work,companionCommands,delegatedWork]=await Promise.all([
    read(`SELECT count(*) AS total,
      count(CASE WHEN d.status='RUNNING' THEN 1 END) AS running,
      count(CASE WHEN d.status='RUNNING' AND l.lease_until>? THEN 1 END) AS running_with_lease,
      count(CASE WHEN d.status='RUNNING' AND (l.lease_until IS NULL OR l.lease_until<=?) THEN 1 END) AS running_without_lease,
      count(CASE WHEN d.status='WAITING' THEN 1 END) AS waiting,
      count(CASE WHEN d.status='BLOCKED' THEN 1 END) AS blocked,
      count(CASE WHEN d.status='COMPLETED' THEN 1 END) AS completed,
      count(CASE WHEN d.status NOT IN ('RUNNING','WAITING','BLOCKED','COMPLETED') OR d.status IS NULL THEN 1 END) AS unknown_status
      FROM work_dags d LEFT JOIN work_dag_run_leases l ON l.dag_id=d.id`,
      ['total','running','running_with_lease','running_without_lease','waiting','blocked','completed','unknown_status'],[now,now]),
    read(`SELECT count(*) AS total,
      count(CASE WHEN c.status='PENDING' THEN 1 END) AS pending,
      count(CASE WHEN c.status='RUNNING' THEN 1 END) AS running,
      count(CASE WHEN c.status='SUCCEEDED' THEN 1 END) AS succeeded,
      count(CASE WHEN c.status='FAILED' THEN 1 END) AS failed,
      count(CASE WHEN c.status NOT IN ('PENDING','RUNNING','SUCCEEDED','FAILED') OR c.status IS NULL THEN 1 END) AS unknown_status,
      count(CASE WHEN c.status IN ('PENDING','RUNNING') AND d.id IS NULL THEN 1 END) AS active_without_device,
      count(CASE WHEN c.status IN ('PENDING','RUNNING') AND d.halted=1 THEN 1 END) AS active_on_halted_device
      FROM computer_commands c LEFT JOIN computer_devices d ON d.id=c.device_id`,
      ['total','pending','running','succeeded','failed','unknown_status','active_without_device','active_on_halted_device']),
    // Dedicated mel.work.v1 leases are distinct from internal Work DAG leases.
    // These are stored on dev_jobs; an active lease is not a live grant check.
    read(`WITH dedicated AS (
      SELECT status,CASE WHEN json_valid(result_json) THEN result_json ELSE '{}' END AS result,
        CASE WHEN result_json IS NOT NULL AND NOT json_valid(result_json) THEN 1 ELSE 0 END AS corrupt
      FROM dev_jobs WHERE COALESCE(LOWER(TRIM(requested_by)),'')='mel-work'
    ), classified AS (
      SELECT CASE
        WHEN status IN ('COMPLETED','FAILED','CANCELLED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED') THEN 'terminal'
        WHEN status NOT IN ('QUEUED','CLAIMED') OR status IS NULL THEN 'other_status'
        WHEN corrupt=1 THEN 'invalid_lease'
        WHEN json_type(result,'$.mel_work.lease') IS NULL OR json_type(result,'$.mel_work.lease')='null' THEN 'unleased'
        WHEN COALESCE(json_type(result,'$.mel_work.lease'),'')<>'object'
          OR COALESCE(json_extract(result,'$.mel_work.lease.schema'),'')<>'mel.work.v1'
          OR COALESCE(json_type(result,'$.mel_work.lease.agent_id'),'')<>'text'
          OR length(trim(json_extract(result,'$.mel_work.lease.agent_id')))=0
          OR COALESCE(json_type(result,'$.mel_work.lease.idempotency_key'),'')<>'text'
          OR length(trim(json_extract(result,'$.mel_work.lease.idempotency_key')))=0
          OR COALESCE(json_type(result,'$.mel_work.lease.issued_at'),'')<>'integer'
          OR COALESCE(json_type(result,'$.mel_work.lease.expires_at'),'')<>'integer'
          OR json_extract(result,'$.mel_work.lease.issued_at')<=0
          OR json_extract(result,'$.mel_work.lease.issued_at')>?
          OR json_extract(result,'$.mel_work.lease.expires_at')<=json_extract(result,'$.mel_work.lease.issued_at')
          THEN 'invalid_lease'
        WHEN json_extract(result,'$.mel_work.lease.expires_at')<=? THEN 'expired'
        ELSE 'leased' END AS kind FROM dedicated
    ) SELECT count(*) AS total,
      count(CASE WHEN kind='terminal' THEN 1 END) AS terminal,
      count(CASE WHEN kind='other_status' THEN 1 END) AS other_status,
      count(CASE WHEN kind='unleased' THEN 1 END) AS unleased,
      count(CASE WHEN kind='invalid_lease' THEN 1 END) AS invalid_lease,
      count(CASE WHEN kind='expired' THEN 1 END) AS expired,
      count(CASE WHEN kind='leased' THEN 1 END) AS leased FROM classified`,
      ['total','terminal','other_status','unleased','invalid_lease','expired','leased'],[now,now]),
  ]);
  return {work,companion_commands:companionCommands,delegated_work:delegatedWork,via:{observed:false}};
}

/**
 * Build a non-secret, deterministic health dashboard from the readiness
 * snapshot. This function is pure: it performs no network calls or writes.
 */
export function buildHealthDashboard({
  readiness = {},
  bindings = {},
  selfCode = {},
  critical = {},
  capabilities = {},
  models = {},
  blockers = [],
  observability = null,
  supervision = null,
  companion = null,
  missionQueue = null,
  coordination = null,
  routing = null,
  now = new Date(),
} = {}) {
  const criticalFailures = Object.entries(critical)
    .filter(([, value]) => value !== true)
    .map(([id]) => id)
    .sort();

  const missingBindings = Object.entries(bindings)
    .filter(([key, value]) => key !== 'github_branch' && value !== true)
    .map(([key]) => key)
    .sort();

  const failedCapabilities = countHealth(capabilities.health, state => BAD_CAPABILITY_STATES.has(state));
  const unknownCapabilities = countHealth(capabilities.health, state => UNKNOWN_CAPABILITY_STATES.has(state));
  const totalCapabilities = Math.max(0, Number(capabilities.total) || 0);
  const zeroCostCatalogModels = Math.max(0, Number(models.explicit_zero_cost) || 0);
  const configuredModels = Math.max(0, Number(models.configured) || 0);
  const runtimeZeroCost = models.runtime_zero_cost && typeof models.runtime_zero_cost === 'object'
    ? models.runtime_zero_cost
    : null;
  const authorizedZeroCost = Math.max(0, Number(runtimeZeroCost?.authorized_zero_cost_count) || 0);
  const runtimeMinimum = Math.max(1, Number(runtimeZeroCost?.minimum) || 2);
  const runtimeQuorumReady = runtimeZeroCost?.status === 'ONLINE' && authorizedZeroCost >= runtimeMinimum;
  const exactDeploymentIdentity = selfCode.exact_identity_known === true;
  const blockerCount = Array.isArray(blockers) ? blockers.length : 0;
  const runtimeObservability = observability && typeof observability === 'object' ? observability : null;
  const runtimeMetrics = runtimeObservability?.metrics && typeof runtimeObservability.metrics === 'object'
    ? runtimeObservability.metrics
    : {};
  const runtimeQueryOk = runtimeObservability?.query_ok === true;
  const runtimeState = String(runtimeObservability?.status || 'UNKNOWN').toUpperCase();
  const runtimeEvents = Math.max(0, Number(runtimeMetrics.capability_events) || 0);
  const runtimeCompleted = Math.max(0, Number(runtimeMetrics.completed) || 0);
  const runtimeFailed = Math.max(0, Number(runtimeMetrics.failed) || 0);
  const runtimeDenied = Math.max(0, Number(runtimeMetrics.denied) || 0);
  const runtimeFailureRate = Math.max(0, Number(runtimeMetrics.failure_rate) || 0);
  const runtimeP95 = Number.isFinite(Number(runtimeMetrics.p95_duration_ms))
    ? Math.max(0, Number(runtimeMetrics.p95_duration_ms))
    : null;
  const runtimeComponentStatus = !runtimeObservability
    ? null
    : !runtimeQueryOk
      ? 'WARN'
      : runtimeState === 'ERROR'
        ? 'ERROR'
        : runtimeState === 'DEGRADED'
          ? 'WARN'
          : 'OK';

  const components = [
    component(
      'readiness',
      'Readiness critique',
      readiness.state === 'READY' ? 'OK' : readiness.state === 'DEGRADED' ? 'ERROR' : 'WARN',
      `${Number(readiness.percent) || 0}% des invariants critiques prêts`,
      { ready: Number(readiness.critical_ready) || 0, total: Number(readiness.critical_total) || 0 }
    ),
    component(
      'bindings',
      'Bindings runtime',
      missingBindings.length === 0 ? 'OK' : 'WARN',
      missingBindings.length === 0 ? 'Bindings requis présents' : `${missingBindings.length} binding(s) absent(s)`,
      { missing: missingBindings }
    ),
    component(
      'capabilities',
      'Capability Bus',
      failedCapabilities > 0 ? 'ERROR' : unknownCapabilities > 0 ? 'WARN' : totalCapabilities > 0 ? 'OK' : 'UNKNOWN',
      failedCapabilities > 0
        ? `${failedCapabilities} capacité(s) en échec`
        : unknownCapabilities > 0
          ? `${unknownCapabilities} capacité(s) sans état confirmé`
          : `${totalCapabilities} capacité(s) recensée(s)`,
      { total: totalCapabilities, failed: failedCapabilities, unknown: unknownCapabilities }
    ),
    component(
      'models',
      'Multi-IA zéro-euro',
      runtimeQuorumReady ? 'OK' : configuredModels > 0 ? 'WARN' : 'UNKNOWN',
      runtimeQuorumReady
        ? `${authorizedZeroCost} fournisseur(s) runtime autorisé(s), quorum ${runtimeMinimum} atteint`
        : `${authorizedZeroCost} fournisseur(s) runtime autorisé(s) sur quorum ${runtimeMinimum}; ${zeroCostCatalogModels} modèle(s) seulement catalogué(s) coût 0`,
      {
        configured: configuredModels,
        explicit_zero_cost_catalog: zeroCostCatalogModels,
        authorized_zero_cost_runtime: authorizedZeroCost,
        runtime_minimum: runtimeMinimum,
        runtime_status: runtimeZeroCost?.status || 'UNKNOWN',
        runtime_reason: runtimeZeroCost?.reason || null,
      }
    ),
    component(
      'deployment',
      'Identité du déploiement',
      exactDeploymentIdentity ? 'OK' : 'WARN',
      exactDeploymentIdentity ? 'Branche et commit exacts connus' : 'Identité exacte du déploiement incomplète',
      {
        branch_known: selfCode.branch_known === true,
        commit_known: selfCode.commit_known === true,
        exact_identity_known: exactDeploymentIdentity,
      }
    ),
    component(
      'roadmap',
      'Blocages roadmap',
      blockerCount === 0 ? 'OK' : 'WARN',
      blockerCount === 0 ? 'Aucun blocage humain/externe déclaré' : `${blockerCount} blocage(s) humain(s) ou externe(s)`,
      { count: blockerCount }
    ),
    ...(runtimeObservability ? [component(
      'runtime_observability',
      'Métriques runtime',
      runtimeComponentStatus,
      !runtimeQueryOk
        ? 'Agrégats runtime indisponibles'
        : runtimeEvents === 0
          ? 'Observabilité active; aucun événement CapabilityBus récent'
          : `${runtimeEvents} événement(s), ${runtimeFailed} échec(s), p95 ${runtimeP95 == null ? 'n/a' : Math.round(runtimeP95) + ' ms'}`,
      {
        query_ok: runtimeQueryOk,
        status: runtimeState,
        window_ms: Math.max(0, Number(runtimeObservability.window_ms) || 0),
        row_limit: Math.max(0, Number(runtimeObservability.row_limit) || 0),
        capability_events: runtimeEvents,
        completed: runtimeCompleted,
        succeeded: Math.max(0, Number(runtimeMetrics.succeeded) || 0),
        failed: runtimeFailed,
        denied: runtimeDenied,
        failure_rate: runtimeFailureRate,
        p95_duration_ms: runtimeP95,
        latest_event_at: runtimeMetrics.latest_event_at || null,
      }
    )] : []),
  ];

  if (supervision) {
    const observed = supervision.observed === true;
    const pending = Number.isSafeInteger(supervision.tracked_repairs) ? supervision.tracked_repairs : null;
    const failures = Number.isSafeInteger(supervision.last_pass_failures) ? supervision.last_pass_failures : null;
    const overdue = ['heartbeat','daily','weekly','monthly'].some(k=>supervision[k+'_overdue']===true);
    const validCount = value=>Number.isSafeInteger(value)&&value>=0?value:null;
    const persistent = validCount(supervision.persistent_failures);
    const recurring = validCount(supervision.recurring_failures);
    const unresolved = validCount(supervision.last_unresolved);
    const pendingFindings = Number.isSafeInteger(supervision.pending_findings) && supervision.pending_findings >= 0 ? supervision.pending_findings : null;
    const pendingRefresh = Number.isSafeInteger(supervision.pending_refresh) && supervision.pending_refresh >= 0 ? supervision.pending_refresh : null;
    const status = !observed ? 'UNKNOWN' : overdue || pending === null || pending > 0 || failures === null || failures > 0
      || pendingFindings === null || pendingFindings > 0 || pendingRefresh === null || supervision.pending_truncated === true
      || persistent===null || persistent>0 || recurring===null || unresolved===null || unresolved>0 ? 'WARN' : 'OK';
    components.push(component('self_audit_supervision', 'Supervision autonome', status,
      !observed ? 'État persistant non disponible' :
        overdue ? 'Un passage de supervision est en retard ou non prouvé' :
        pending === null ? 'Registre des réparations non mesuré' :
        `${pending} réparation(s) suivie(s); ${failures === null ? 'dernier passage non mesuré' : failures + ' échec(s) au dernier passage'}`,
      { observed, heartbeat_at: supervision.heartbeat_at ?? null, weekly_at: supervision.weekly_at ?? null,
        heartbeat_overdue: observed ? supervision.heartbeat_overdue === true : null,
        weekly_overdue: observed ? supervision.weekly_overdue === true : null,
        daily_at:supervision.daily_at??null, monthly_at:supervision.monthly_at??null,
        daily_overdue:observed?supervision.daily_overdue??null:null, monthly_overdue:observed?supervision.monthly_overdue??null:null,
        persistent_failures:persistent, recurring_failures:recurring, last_unresolved:unresolved,
        tracked_repairs: pending, pending_findings: pendingFindings, pending_refresh: pendingRefresh,
        pending_truncated: typeof supervision.pending_truncated === 'boolean' ? supervision.pending_truncated : null,
        last_pass_failures: failures, last_pass_at: supervision.last_pass_at ?? null }));
  }
  if (companion) {
    // Device presence is optional infrastructure, not an authorization or
    // proof that VIA is running. Preserve the explicit voluntary halt.
    const known = ['ONLINE','OFFLINE','HALTED','DEGRADED','PARTIAL','UNVERIFIED','UNKNOWN'];
    const state = companion.observed === true && known.includes(companion.state) ? companion.state : 'UNKNOWN';
    const countKeys = ['windows','engine_online','supervisor_only','engine_unconfirmed','offline','halted','archived','other'];
    const counts = Object.fromEntries(countKeys.map(key => [key,
      companion.observed === true && Number.isSafeInteger(companion.counts?.[key]) && companion.counts[key] >= 0
        ? companion.counts[key] : null]));
    const detail = {
      ONLINE: 'Moteur Companion Windows observé récemment',
      OFFLINE: 'Companion hors ligne; fonctionnement cloud indépendant',
      HALTED: 'Arrêt volontaire de Companion; ne pas relancer',
      DEGRADED: 'Présence partielle du moteur ou du superviseur',
      PARTIAL: 'Échantillon tronqué; présence globale non établie',
      UNVERIFIED: 'Aucun moteur Windows associé observé',
      UNKNOWN: 'Données Companion indisponibles',
    }[state];
    components.push(component('companion_supervision','Companion',
      state === 'ONLINE' ? 'OK' : ['UNKNOWN','UNVERIFIED'].includes(state) ? 'UNKNOWN' : 'WARN',
      detail,{ state, observed: companion.observed === true, truncated: companion.truncated === true, counts, authorization_verified:false }));
    components.push(component('via_supervision','VIA','UNKNOWN',
      'Aucune preuve applicative VIA indépendante disponible',
      { state:'UNVERIFIED', application_heartbeat_verified:false }));
  }
  if (missionQueue) {
    const observed = missionQueue.observed === true;
    const keys = ['total','terminal','dependency','deferred','passive','lane_candidates'];
    const evidence = Object.fromEntries(keys.map(key=>[key, observed && Number.isSafeInteger(missionQueue[key]) && missionQueue[key]>=0 ? missionQueue[key] : null]));
    const measured = observed && keys.every(key=>evidence[key]!==null)
      && evidence.total === keys.slice(1).reduce((n,key)=>n+evidence[key],0);
    const contention = measured && evidence.lane_candidates > 1;
    components.push(component('max_mission_queue','File canonique MAX',
      !measured ? 'UNKNOWN' : contention || evidence.deferred > 0 ? 'WARN' : 'OK',
      !measured ? 'File canonique non mesurée' : contention
        ? `${evidence.lane_candidates} missions prétendent au créneau unique; exécution concurrente non prouvée`
        : `${evidence.passive} en attente passive, ${evidence.dependency} dépendance(s), ${evidence.deferred} report(s), ${evidence.lane_candidates} candidat(s) au créneau`,
      {observed:measured,...evidence,contention,concurrent_execution_verified:false}));
  }
  if (coordination) {
    const project=(id,label,record,keys,warningKeys,detail)=>{
      const observed=record?.observed===true && keys.every(key=>Number.isSafeInteger(record[key])&&record[key]>=0);
      const counts=Object.fromEntries(keys.map(key=>[key,observed?record[key]:null]));
      const warn=observed && warningKeys.some(key=>counts[key]>0);
      components.push(component(id,label,!observed?'UNKNOWN':warn?'WARN':'OK',
        observed?detail(counts):'Registre non mesuré',{observed,...counts,execution_authorized:false}));
    };
    project('mel_work_coordination','MEL Work',coordination.work,
      ['total','running','running_with_lease','running_without_lease','waiting','blocked','completed','unknown_status'],
      ['running_without_lease','blocked','unknown_status'],
      c=>`${c.running_with_lease} travail(s) avec bail actif; ${c.running_without_lease} déclaré(s) en cours sans bail actif`);
    project('companion_command_coordination','Commandes Companion',coordination.companion_commands,
      ['total','pending','running','succeeded','failed','unknown_status','active_without_device','active_on_halted_device'],
      ['active_without_device','active_on_halted_device','unknown_status'],
      c=>`${c.pending} commande(s) en attente, ${c.running} déclarée(s) en cours; aucune autorisation déduite`);
    const delegatedKeys=['total','terminal','other_status','unleased','invalid_lease','expired','leased'];
    const delegated=coordination.delegated_work;
    const valid=delegated?.observed===true && delegatedKeys.every(k=>Number.isSafeInteger(delegated[k])&&delegated[k]>=0)
      && delegated.total===delegatedKeys.slice(1).reduce((sum,k)=>sum+delegated[k],0);
    project('delegated_work_coordination','Missions déléguées mel.work.v1',valid?delegated:null,
      delegatedKeys,['invalid_lease','expired','other_status'],
      c=>`${c.leased} bail(s) non expiré(s), ${c.expired} expiré(s), ${c.unleased} en attente de bail; autorisation non vérifiée`);
  }
  if (routing) {
    const keys=['total','unmatched','inactive','stale','queued','dispatching','cloud_unavailable','unknown_status'];
    const observed=routing.observed===true && keys.every(k=>Number.isSafeInteger(routing[k])&&routing[k]>=0)
      && routing.total===keys.slice(1).reduce((sum,k)=>sum+routing[k],0);
    const counts=Object.fromEntries(keys.map(k=>[k,observed?routing[k]:null]));
    const warn=observed&&(counts.unmatched+counts.stale+counts.cloud_unavailable+counts.unknown_status>0);
    components.push(component('cloud_routing','Routage des missions de développement',!observed?'UNKNOWN':warn?'WARN':'OK',
      observed?`${counts.queued} reçu(s) cloud, ${counts.cloud_unavailable} indisponibilité(s) récente(s); exécution non prouvée`:'Reçus de routage non mesurés',
      {observed,...counts,companion_fallback_configured:routing.companion_fallback_configured===true,
        fallback_execution_authorized:false,execution_verified:false,via_execution_verified:false}));
  }
  const alerts = [];
  if (routing) {
    const row=components.find(c=>c.id==='cloud_routing');
    if(row.status==='UNKNOWN')alerts.push({severity:'WARN',code:'CLOUD_ROUTING_UNMEASURED'});
    else if(row.status==='WARN')alerts.push({severity:'WARN',code:'CLOUD_ROUTING_ATTENTION'});
  }
  if (coordination) {
    for (const [id,code] of [['mel_work_coordination','MEL_WORK_REGISTER'],['companion_command_coordination','COMPANION_COMMAND_REGISTER'],['delegated_work_coordination','DELEGATED_WORK_REGISTER']]) {
      const row=components.find(c=>c.id===id);
      if (row.status==='UNKNOWN') alerts.push({severity:'WARN',code:code+'_UNMEASURED'});
      else if (row.status==='WARN') alerts.push({severity:'WARN',code:code+'_ATTENTION'});
    }
  }
  if (missionQueue) {
    const evidence = components.find(row=>row.id==='max_mission_queue').evidence;
    if (!evidence.observed) alerts.push({severity:'WARN',code:'MAX_QUEUE_UNMEASURED'});
    else {
      if (evidence.contention) alerts.push({severity:'WARN',code:'MAX_SINGLE_FLIGHT_CONTENTION',count:evidence.lane_candidates});
      if (evidence.deferred>0) alerts.push({severity:'WARN',code:'MAX_QUEUE_PROVIDER_DEFERRED',count:evidence.deferred});
    }
  }
  if (companion) {
    if (companion.observed !== true || companion.state === 'UNKNOWN' || companion.state === 'UNVERIFIED')
      alerts.push({severity:'WARN',code:'COMPANION_PRESENCE_UNVERIFIED'});
    else if (companion.state === 'HALTED') alerts.push({severity:'INFO',code:'COMPANION_OWNER_HALTED'});
    else if (companion.state !== 'ONLINE') alerts.push({severity:'WARN',code:'COMPANION_PRESENCE_PARTIAL'});
    alerts.push({severity:'INFO',code:'VIA_APPLICATION_PROOF_UNAVAILABLE'});
  }
  if (supervision && supervision.observed !== true) alerts.push({severity:'WARN',code:'SELF_AUDIT_STATE_UNAVAILABLE'});
  if (supervision?.observed === true) {
    if (['heartbeat','daily','weekly','monthly'].some(k=>supervision[k+'_overdue']===true)) alerts.push({severity:'WARN',code:'SELF_AUDIT_CADENCE_OVERDUE'});
    if (!Number.isSafeInteger(supervision.persistent_failures)) alerts.push({severity:'WARN',code:'SELF_AUDIT_FAILURE_STREAKS_UNMEASURED'});
    else if (supervision.persistent_failures>0) alerts.push({severity:'WARN',code:'SELF_AUDIT_PERSISTENT_FAILURES',count:supervision.persistent_failures});
    if (supervision.recurring_failures>0) alerts.push({severity:'WARN',code:'SELF_AUDIT_RECURRING_FAILURES',count:supervision.recurring_failures});
    if (supervision.last_unresolved>0) alerts.push({severity:'WARN',code:'SELF_AUDIT_UNRESOLVED_FAILURES',count:supervision.last_unresolved});
    if (supervision.tracked_repairs > 0) alerts.push({severity:'WARN',code:'SELF_AUDIT_REPAIRS_TRACKED',count:supervision.tracked_repairs});
    if (!Number.isSafeInteger(supervision.pending_findings)) alerts.push({severity:'WARN',code:'SELF_AUDIT_PENDING_UNMEASURED'});
    else if (supervision.pending_findings>0) alerts.push({severity:'WARN',code:'SELF_AUDIT_FINDINGS_PENDING',count:supervision.pending_findings});
    if (supervision.pending_refresh>0) alerts.push({severity:'WARN',code:'SELF_AUDIT_PENDING_REFRESH_REQUIRED',count:supervision.pending_refresh});
    if (supervision.pending_truncated===true) alerts.push({severity:'WARN',code:'SELF_AUDIT_PENDING_TRUNCATED'});
    if (supervision.last_pass_failures > 0) alerts.push({severity:'WARN',code:'SELF_AUDIT_PASS_FAILURES',count:supervision.last_pass_failures});
  }
  if (criticalFailures.length) alerts.push({ severity: 'ERROR', code: 'CRITICAL_NOT_READY', items: criticalFailures });
  if (failedCapabilities) alerts.push({ severity: 'ERROR', code: 'CAPABILITY_FAILURES', count: failedCapabilities });
  if (missingBindings.length) alerts.push({ severity: 'WARN', code: 'MISSING_BINDINGS', items: missingBindings });
  if (unknownCapabilities) alerts.push({ severity: 'WARN', code: 'CAPABILITY_HEALTH_UNKNOWN', count: unknownCapabilities });
  if (!exactDeploymentIdentity) alerts.push({ severity: 'WARN', code: 'DEPLOYMENT_IDENTITY_INCOMPLETE' });
  if (blockerCount) alerts.push({ severity: 'INFO', code: 'ROADMAP_BLOCKERS', count: blockerCount });
  if (runtimeObservability) {
    if (!runtimeQueryOk) {
      alerts.push({ severity: 'WARN', code: 'OBSERVABILITY_UNAVAILABLE' });
    } else {
      if (runtimeState === 'ERROR') {
        alerts.push({
          severity: 'ERROR',
          code: 'RUNTIME_CAPABILITY_FAILURE_RATE',
          failed: runtimeFailed,
          completed: runtimeCompleted,
          failure_rate: runtimeFailureRate,
        });
      } else if (runtimeFailed > 0) {
        alerts.push({ severity: 'WARN', code: 'RUNTIME_CAPABILITY_FAILURES', count: runtimeFailed });
      }
      if (runtimeP95 != null && runtimeP95 > 5000) {
        alerts.push({ severity: 'WARN', code: 'RUNTIME_CAPABILITY_LATENCY_HIGH', p95_duration_ms: Math.round(runtimeP95) });
      }
      if (runtimeDenied > 0) {
        alerts.push({ severity: 'INFO', code: 'RUNTIME_CAPABILITY_DENIALS', count: runtimeDenied });
      }
    }
  }

  const statusCounts = components.reduce((acc, row) => {
    acc[row.status] = (acc[row.status] || 0) + 1;
    return acc;
  }, { OK: 0, WARN: 0, ERROR: 0, UNKNOWN: 0 });

  const state = statusCounts.ERROR > 0
    ? 'ERROR'
    : statusCounts.WARN > 0 || statusCounts.UNKNOWN > 0
      ? 'WARN'
      : 'OK';

  const generatedAt = now instanceof Date ? now : new Date(now);
  return {
    ok: state !== 'ERROR',
    state,
    generated_at: Number.isNaN(generatedAt.getTime()) ? null : generatedAt.toISOString(),
    summary: {
      components: components.length,
      ...statusCounts,
      critical_failures: criticalFailures.length,
      alerts: alerts.length,
    },
    components,
    alerts,
  };
}
