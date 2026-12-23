import { awaitingOriginalReceipts, isCurrentRuntimeRecertificationJob } from '../roadmap/runtime-recertification.js';
import { ROADMAP_RETIRED_IDS } from '../roadmap/roadmap-code-contracts.js';
import { isAcceptedRoadmapCodeJob } from '../roadmap/roadmap-code-acceptance.js';
import { roadmapCodeMissionContext, roadmapCodeMissionGoal, refreshRoadmapCodeMissions } from './roadmap-code-missions.js';
import { staleCouncilDeferral } from '../teachers/council-inference-policy.js';
import { jobActivityTimestamp } from './autonomy-job-epoch.js';
import { approvedEvolutionRoadmap } from '../roadmap/evolution-autonomy-queue.js';
import { flattenRoadmap, ROADMAP_STATUSES, isClosedRoadmapStatus } from '../roadmap/master-roadmap.js';
import { isClaimedPreparedDevBridgeJob } from '../dev/bridge-job-state.js';
import { providerRetryContext, isRotatableProviderExhaustion, isLegacyRequeuedMission, isSecondPassQueued, singleFlightAutonomyMission } from './provider-exhaustion-rotation.js';
import { createSoftwarePrerequisiteChecker, preparedBypassesExhaustion } from './own-roadmap-advance.js';
export { providerRetryContext } from './provider-exhaustion-rotation.js';

// Strict category order: roadmap, recorded errors, then ecosystem watches.
export function autonomyQueueCategory(job) {
  const source = String(job?.optional_context?.source || job?.source || '').toLowerCase();
  // Débridé : roadmap en premier, erreurs et veille après
  if (source === 'error-ledger' || String(job?.id || '').startsWith('error-ledger-')) return 1; // après 0 (roadmap), avant la veille
  if (source.includes('watch') || source.includes('discovery') || source.includes('veille')) return 2;
  return 0;  // roadmap (et le reste) en priorité haute
}

const TERMINAL_JOB = new Set(['COMPLETED', 'CANCELLED', 'FAILED', 'DONE', 'DONE_VERIFIED', 'VERIFIED', 'ACCEPTED']);
const BLOCKED_ROADMAP = new Set([ROADMAP_STATUSES.BLOCKED_HUMAN, ROADMAP_STATUSES.BLOCKED_EXTERNAL, 'WAITING_PROOF_RECIPE']);
function isVerifiedRoadmap(item) { return isClosedRoadmapStatus(item?.status); }
const PRIORITY_WEIGHT = Object.freeze({ P0: 0, P1: 10, P2: 20, P3: 30 });
const STATUS_WEIGHT = Object.freeze({ IN_PROGRESS: 0, PARTIAL: 1, PLANNED: 2 });
const SUPERVISED_REQUESTERS = new Set(['owner-chat', 'mel-autonomy']);
export const MAX_AUTONOMOUS_ROADMAP_ATTEMPTS = 101;

// Autonomy-first ordering: finish the ability to keep working before cosmetics or devices.
const AUTONOMY_ORDER = [
  'MEL-FOUNDER-01',
  'MEL-FOUNDER-02',
  'MEL-FOUNDER-03',
  'MEL-FOUNDER-04',
  'MEL-FOUNDER-05',
  'MEL-FOUNDER-06',
  'MEL-FOUNDER-07',
  'MEL-FOUNDER-08',
  'MEL-MANIFEST-01',
  'MEL-MANIFEST-04',
  'MEL-WORK-01',
  'MEL-WORK-02',
  'MEL-MANIFEST-05',
  'MEL-MANIFEST-06',
  'MEL-MANIFEST-07',
  'MEL-MANIFEST-08',
  'GEN2-17',
  'MEL-EVOL-01',
  'MEL-EVOL-02',
  'MEL-EVOL-03',
  'MEL-COUNCIL-03',
  'GEN2-63',
  'GEN2-14',
  'GEN2-16',
  'GEN2-36',
  'MEL-CODE-01',
  'MEL-CODE-02',
  'MEL-CODE-03',
  'MEL-EVAL-02',
  'MEL-EVAL-03',
];
const AUTONOMY_INDEX = new Map(AUTONOMY_ORDER.map((id, index) => [id, index]));

// Owner-requested short-queue policy: prioritize independently testable,
// low-risk single-file missions before the large founder/release backlog.
// This is a conservative *estimate of scope*, never proof of acceptance.
// New code targets are NOT automatically whitelisted as "easy".
const QUICK_WIN_CODE_PATHS = new Set([
  'scripts/ui-production-audit.mjs',
  'scripts/workers-ai-catalog-diff.mjs',
  'src/api/chat-media-intent.js',
  'src/api/response-quality.js',
  'src/capabilities/github-code-capabilities.js',
  'src/diagnostics/architecture-audit-store.js',
  'src/diagnostics/development-audit.js',
  'src/diagnostics/domain-audit.js',
  'src/diagnostics/outcome-loop.js',
  'src/roadmap/manifest-01-acceptance.js',
]);

export function isMaxQuickWin(item) {
  if (!item || String(item.mode || '').toUpperCase() !== 'IMPLEMENT'
    || item.required_proof !== 'DIFF_TESTS_EXACT_SHA_CI'
    || item.verify_existing === false
    || BLOCKED_ROADMAP.has(String(item.external_acceptance?.status || '').toUpperCase())
    || !Array.isArray(item.code_paths) || item.code_paths.length !== 1
    || !QUICK_WIN_CODE_PATHS.has(item.code_paths[0])
    || !Array.isArray(item.test_paths) || item.test_paths.length < 1 || item.test_paths.length > 2
    || !item.test_paths.every(path => typeof path === 'string'
      && path.startsWith('tests/') && path.endsWith('.test.mjs') && !path.includes('..'))
    || !Array.isArray(item.acceptance) || item.acceptance.length < 1 || item.acceptance.length > 2) return false;
  return true;
}

function score(item) {
  const autonomy = AUTONOMY_INDEX.has(item.id) ? AUTONOMY_INDEX.get(item.id) : 1000;
  const priority = PRIORITY_WEIGHT[item.priority] ?? 40;
  const status = STATUS_WEIGHT[item.status] ?? 5;
  return autonomy * 100 + priority * 10 + status;
}

function isWaitingTeacher(job) {
  return String(job?.status || '').toUpperCase() === 'WAITING_TEACHER';
}

// Mentor rounds a bridge-phase job gets: 3 small-model rounds, then the large one.
export const BRIDGE_MENTOR_ROUNDS = 3;

// Set at the start of each tick from the monthly re-verification.
let runtimeRegressions = new Set();
export function setRuntimeRoadmapRegressions(ids = []) { runtimeRegressions = new Set(ids); }
export function currentRoadmap() {
  const items = flattenRoadmap();
  return runtimeRegressions.size ? items.map(item => runtimeRegressions.has(item.id) ? { ...item, status: 'REGRESSED' } : item) : items;
}

// CODEX: a durable, bounded provider delay is passive, not a global MAX lock.
function providerDeferred(job) {
  if (staleCouncilDeferral(job)) return false;
  const delay = job?.result_json?.autonomy_deferral;
  if (delay?.context && delay.context !== providerRetryContext(job)) return false;
  // One recorded failure is enough. The slot goes to the next mission.
  const exhausted = delay?.exhausted === true;
  // Keep exhausted identical retries parked until the approved context changes.
  // A mere elapsed cooldown must never reset the bounded provider budget.
  return exhausted || Number(delay?.retry_after || 0) > Date.now();
}

// Expose the bounded provider wait without changing job admission or retry budgets.
// Keep the initial attempt and three recovery sweeps available (including
// the larger Mentor after three rejected rounds), but do not reset forever
// on every empty-queue heartbeat. The budget is durable and context-bound.
const MAX_PROVIDER_RECOVERY_SWEEPS = 3;
function providerRecoverySweeps(job) {
  const marker = job?.result_json?.provider_recovery_sweep;
  return marker?.context === providerRetryContext(job)
    && Number.isSafeInteger(marker.count) && marker.count >= 0 ? marker.count : 0;
}
// An infrastructure-wide failure is not proof of invalid code. Once the
// normal recovery budget is spent, allow only sparse autonomous probes of
// the same approved mission. Structural failures still require new context.
function isProviderOutage(job) {
  return String(job?.result_json?.autonomy_deferral?.code || '').split(':')[0] === 'ALL_PROVIDERS_FAILED';
}
function providerRecoveryAt(job) {
  const delay = job?.result_json?.autonomy_deferral;
  const at = Number(delay?.retry_after);
  const count = providerRecoverySweeps(job);
  if (!Number.isFinite(at) || at <= 0) return null;
  if (count < MAX_PROVIDER_RECOVERY_SWEEPS) return at;
  if (!isProviderOutage(job)) return null;
  const observed = Number(delay?.observed_at);
  const resumed = Number(job?.result_json?.provider_recovery_sweep?.resumed_at);
  const base = Math.max(Number.isFinite(observed) && observed > 0 ? observed : at,
    Number.isFinite(resumed) && resumed > 0 ? resumed : 0);
  const backoff = Math.min(6, 2 ** Math.min(3, count - MAX_PROVIDER_RECOVERY_SWEEPS)) * 60 * 60_000;
  return Math.max(at, base + backoff);
}
function providerRecoveryDue(job, now) {
  const at = providerRecoveryAt(job);
  return at !== null && at <= now;
}

function providerDeferralProgress(job) {
  const delay = job?.result_json?.autonomy_deferral;
  const exhausted = delay?.exhausted === true;
  const retryAfter = Number(delay?.retry_after || 0);
  return {
    reason: exhausted ? 'PROVIDER_EXHAUSTED_CONTEXT_REQUIRED' : 'PROVIDER_RETRY_COOLDOWN',
    retry_after: !exhausted && Number.isFinite(retryAfter) && retryAfter > Date.now() ? retryAfter : null,
    // Diagnostic-only counters: do not grant another provider attempt.
    phase: ['implementation', 'bridge', 'council'].includes(delay?.phase) ? delay.phase : null,
    attempts: Number.isSafeInteger(delay?.attempts) && delay.attempts >= 0 ? delay.attempts : null,
    max_attempts: Number.isSafeInteger(delay?.max_attempts) && delay.max_attempts > 0 ? delay.max_attempts : null,
  };
}

function isPassiveRuntimeJob(job) {
  if (providerDeferred(job)) return true;
  const status = String(job?.status || '').toUpperCase();
  if (status === 'WAITING_TEACHER') return true;
  if (isClaimedPreparedDevBridgeJob(job)) return true;
  if (status === 'CANCELLED' || status === 'FAILED' || status === 'WAITING_DEPENDENCY') return true;

  // [MEL-MANIFEST-06] Protection against stale QUEUED jobs from before activity epoch.
  if (status === 'QUEUED') {
    const activityEpoch = job?.result_json?.activity_epoch;
    const jobCreatedAt = jobActivityTimestamp(job);
    if (activityEpoch && jobCreatedAt < activityEpoch) return true;
  }

  return status === 'READY_FOR_REVIEW' && job?.result_json?.dev_bridge?.needs_repair !== true;
}



function hasLiveExternalProgress(job) {
  if (providerDeferred(job)) return true;
  const status = String(job?.status || '').toUpperCase();
  if (status === 'WAITING_TEACHER') {
    return job?.result_json?.teacher_bridge?.status === 'WAITING_TEACHER';
  }
  if (isClaimedPreparedDevBridgeJob(job)) return true;
  if (status === 'READY_FOR_REVIEW' && job?.result_json?.dev_bridge?.needs_repair !== true) {
    return job?.result_json?.teacher_bridge?.status === 'ANSWERED'
      && job?.result_json?.dev_bridge?.status === 'READY_FOR_REVIEW';
  }
  return false;
}

function executionReadyRank(job) {
  const status = String(job?.status || '').toUpperCase();
  // Already-approved implementation or an explicit repair can make concrete
  // candidate progress immediately. Prefer that over preflight-only work so a
  // queue of CLAIMED/QUEUED owner requests cannot starve an approved internal
  // roadmap implementation forever. Owner priority is still preserved when
  // both jobs are equally implementation-ready.
  if (status === 'REPAIR_REQUIRED') return -1;
  if (status === 'TEACHER_APPROVED') return 0;
  if (status === 'READY_FOR_REVIEW' && job?.result_json?.dev_bridge?.needs_repair === true) return 0;
  return 1;
}

function revisionContinuationRank(job) {
  const status = String(job?.status || '').toUpperCase();
  const internalRevision = job?.requested_by === 'mel-autonomy'
    && ['QUEUED', 'CLAIMED', 'COUNCIL_COMPLETE'].includes(status)
    && Boolean(job?.plan_json?.revision?.previous_request_id || job?.result_json?.last_teacher_review?.request_id);
  // A stale-approval requeue is a continuation of an already-started internal
  // development cycle, not unrelated new background work. Let it finish the
  // fresh Council/Teacher preflight before unrelated owner preflights consume
  // every heartbeat. Implementation-ready owner work still wins via the rank
  // above, so this does not bypass explicit owner execution priority.
  return internalRevision ? 0 : 1;
}

function activeJobRank(job) {
  // Passive jobs stay persisted and untouched but cannot starve another job
  // that can genuinely advance. Implementation-ready work outranks preflight;
  // an internal revision outranks unrelated new preflight; within an otherwise
  // equal class explicit owner work still outranks background roadmap work.
  return {
    passive: isPassiveRuntimeJob(job) ? 1 : 0,
    category: autonomyQueueCategory(job),
    executionReady: executionReadyRank(job),
    revisionContinuation: revisionContinuationRank(job),
    requester: job?.requested_by === 'owner-chat' ? 0 : 1,
    createdAt: Number(job?.created_at || 0),
  };
}

function compareActiveJobs(left, right) {
  const a = activeJobRank(left);
  const b = activeJobRank(right);
  return a.passive - b.passive
    || a.category - b.category
    || a.executionReady - b.executionReady
    || a.revisionContinuation - b.revisionContinuation
    || a.requester - b.requester
    || a.createdAt - b.createdAt
    || String(left?.id || '').localeCompare(String(right?.id || ''));
}

// Match Array.find even if historical roadmap data contains duplicate IDs.
function firstRoadmapById(roadmap) {
  const byId = new Map();
  for (const row of roadmap) if (!byId.has(row.id)) byId.set(row.id, row);
  return byId;
}

export function selectActionableAutonomyJobs(jobs = [], { epochMs = 0, roadmap = flattenRoadmap(), completedIds = [], verifiedIds = [], excludeIds = [], limit = 4 } = {}) {
  const closedIds = new Set(roadmap.filter(isVerifiedRoadmap).map(item => item.id));
  const byId = firstRoadmapById(roadmap);
  const verified = new Set(verifiedIds);
  const hasUnverified = roadmap.some(row => !isVerifiedRoadmap(row) && !verified.has(row.id));
  const unmet = createSoftwarePrerequisiteChecker(roadmap, verifiedIds);
  const epoch = Number(epochMs) || 0;
  const excluded = new Set(excludeIds);
  return (Array.isArray(jobs) ? jobs : [])
    .filter(isSupervisedAutonomyJob)
    .filter(job => !ROADMAP_RETIRED_IDS[roadmapIdFromJob(job)])
    .filter(job => !closedIds.has(roadmapIdFromJob(job)))
    .filter(job => {
      const item = byId.get(roadmapIdFromJob(job));
      if (!item && hasUnverified) return false;
      return !item || (!BLOCKED_ROADMAP.has(String(item.status || '').toUpperCase())
        && !unmet(item).length);
    })
    .filter((job) => !TERMINAL_JOB.has(String(job?.status || '').toUpperCase()))
    .filter((job) => !isPassiveRuntimeJob(job) && !isSecondPassQueued(job))
    .filter((job) => !epoch || jobActivityTimestamp(job) >= epoch)
    .filter((job) => !excluded.has(job?.id))
    .sort(compareActiveJobs)
    .slice(0, Math.max(1, Math.min(4, Number(limit) || 1)));
}

export function selectActionableAutonomyJob(jobs = [], options = {}) {
  return selectActionableAutonomyJobs(jobs, { ...options, limit: 1 })[0] || null;
}

export function manifestObjective(roadmap = flattenRoadmap()) {
  return roadmap
    .filter((item) => item?.id && (item.id.startsWith('MEL-FOUNDER-') || item.id.startsWith('MEL-MANIFEST-')))
    .filter((item) => !isVerifiedRoadmap(item))
    .map((item) => item.id + ':' + item.status)
    .join(' ')
    .slice(0, 900);
}

export function selectNextAutonomyItem({ roadmap = flattenRoadmap(), completedIds = [], verifiedIds = [], blockedIds = [], activeIds = [], failedAttempts = {}, quickWinsFirst = false, skipRuntimeRecertification = false } = {}) {
  const completed = new Set(completedIds);
  const blocked = new Set(blockedIds);
  const active = new Set(activeIds);
  const unmet = createSoftwarePrerequisiteChecker(roadmap, verifiedIds);
  // First-pass admission only: never pre-empt the current job or promote a
  // second-pass QUEUED mission. All existing proof/dependency gates still run.
  const failures = item => Number.isSafeInteger(failedAttempts[item.id]) && failedAttempts[item.id] > 0 ? failedAttempts[item.id] : 0;
  const rank = (a, b) => failures(a) - failures(b)
    || Number(a.mode !== 'VERIFY_RUNTIME') - Number(b.mode !== 'VERIFY_RUNTIME')
    || (quickWinsFirst ? Number(!isMaxQuickWin(a)) - Number(!isMaxQuickWin(b)) : 0)
    || score(a) - score(b) || String(a.id).localeCompare(String(b.id));
  const open = roadmap
    .filter((item) => item && item.id)
    .filter((item) => !isVerifiedRoadmap(item))
    .filter((item) => !BLOCKED_ROADMAP.has(String(item.status || '').trim().toUpperCase()))
    .filter((item) => !active.has(item.id))
    .filter((item) => !completed.has(item.id) || String(item.status).toUpperCase() === 'REGRESSED')
    .filter((item) => !unmet(item).length)
    .filter((item) => !skipRuntimeRecertification || item.mode !== 'VERIFY_RUNTIME');
  // A live mission stays excluded. A prepared package is only eligible once
  // every item that has not spent its attempt budget is already taken.
  return open.filter((item) => !blocked.has(item.id)).sort(rank)[0]
    || open.filter((item) => blocked.has(item.id) && preparedBypassesExhaustion(item.id)).sort(rank)[0]
    || null;
}

// A capability-watch discovery cites GEN2-42 as its origin, not as the item it
// implements. GEN2-42 is closed, so every discovery was skipped as "already
// done" and the watch -> Mentor -> production chain never ran (JOB_STALLED
// for hours on 25/10). Discoveries are worked as their own goal.
function roadmapIdFromJob(job) {
  if (String(job?.optional_context?.source || '') === 'ecosystem-watch') return null;
  return job?.optional_context?.roadmap_id || null;
}

function jobAttemptId(itemId, attempt, epochMs = 0) {
  const suffix = `${epochMs > 0 ? `-e${epochMs}` : ''}-${attempt}`;
  const prefix = `mel-autonomy-${String(itemId).toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`;
  return prefix.slice(0, 180 - suffix.length) + suffix;
}

export function isSupervisedAutonomyJob(job) {
  return SUPERVISED_REQUESTERS.has(String(job?.requested_by || ''));
}

export async function listAutonomySchedulerJobs(repository) {
  const snapshot = typeof repository.listAutonomySchedulerSnapshot === 'function'
    ? await repository.listAutonomySchedulerSnapshot() : null;
  const recent = snapshot ? snapshot.recent : await repository.list();
  const active = snapshot ? snapshot.active : typeof repository.listActiveAutonomyJobs === 'function'
    ? await repository.listActiveAutonomyJobs() : [];
  const accepted = snapshot ? snapshot.accepted : typeof repository.listAutonomyAcceptanceJobs === 'function'
    ? await repository.listAutonomyAcceptanceJobs() : [];
  const ownerCancelled = typeof repository.listOwnerCancelledAutonomyJobs === 'function'
    ? await repository.listOwnerCancelledAutonomyJobs() : [];
  const byId = new Map([...accepted, ...ownerCancelled].map(job => [job.id, job]));
  // Retain the richer current row when it is already in the recent window.
  for (const job of recent) byId.set(job.id, job);
  for (const job of active) byId.set(job.id, job);
  return [...byId.values()];
}

export class AutonomySupervisor {
  constructor({ repository, ownerPreflightReady = null, roadmap = currentRoadmap(), runtimeTruth = null, evolutionLoader = null, epochMs = 0, onlyJobId = null, singleFlight = true, quickWinsFirst = true, skipRuntimeRecertification = false } = {}) {
    if (!repository || typeof repository.list !== 'function' || typeof repository.create !== 'function') {
      throw Object.assign(new Error('AUTONOMY_JOB_REPOSITORY_REQUIRED'), { code: 'AUTONOMY_JOB_REPOSITORY_REQUIRED' });
    }
    this.repository = repository;
    this.roadmap = roadmap;
    this.runtimeTruth = runtimeTruth;
    this.epochMs = Number(epochMs) || 0;
    this.onlyJobId = onlyJobId ? String(onlyJobId) : null;
    this.singleFlight = singleFlight === true;
    this.ownerPreflightReady = ownerPreflightReady;
    this.quickWinsFirst = quickWinsFirst === true;
    this.skipRuntimeRecertification = skipRuntimeRecertification === true;
    if (evolutionLoader !== null && typeof evolutionLoader !== 'function') throw new Error('EVOLUTION_QUEUE_INVALID_LOADER');
    this.evolutionLoader = evolutionLoader;
  }

  async listSchedulerJobs() {
    return listAutonomySchedulerJobs(this.repository);
  }

  async state({ runtimeTruth = this.runtimeTruth } = {}) {
    const jobs = await this.listSchedulerJobs();
    // Only jobs created by the supervised autonomy channels may advance, block
    // or consume roadmap attempts. Legacy/manual Professor jobs remain visible
    // in the repository but cannot forge roadmap completion evidence.
    const supervisedJobs = jobs
      .filter(isSupervisedAutonomyJob)
      .filter((job) => !this.epochMs || jobActivityTimestamp(job) >= this.epochMs);
    let evolutionItems = null;
    let evolution = { status: this.evolutionLoader ? 'NOT_CHECKED' : 'NOT_CONFIGURED', actionable_count: null, code: null };
    const readEvolution = async () => {
      try {
        const rows = await this.evolutionLoader();
        const approved = approvedEvolutionRoadmap(rows);
        evolutionItems = rows;
        evolution = { status: 'CONNECTED', actionable_count: approved.length, code: null };
        return approved;
      } catch {
        evolutionItems = [];
        evolution = { status: 'UNAVAILABLE', actionable_count: null, code: 'EVOLUTION_QUEUE_READ_FAILED' };
        return [];
      }
    };
    if (this.evolutionLoader && supervisedJobs.some(job => String(roadmapIdFromJob(job) || '').startsWith('EVOLUTION-'))) await readEvolution();
    const contractRevisions = Object.fromEntries(this.roadmap.filter(row => row.contract_revision).map(row => [row.id, row.contract_revision]));
    const verifiedRoadmapIds = new Set(this.roadmap.filter(isVerifiedRoadmap).map(item => item.id));
    const recertificationIds = new Set(this.roadmap.filter(row => row.recertification_only === true || row.mode === 'VERIFY_RUNTIME').map(row => row.id));
    const softwareVerifiedIds = new Set();
    const roadmapById = firstRoadmapById(this.roadmap);
    // Evaluate the full receipt once per freshly read state snapshot. Object
    // identity keeps the decision tied to the exact row, not just its ID.
    const acceptedCodeJobs = jobs.filter(isAcceptedRoadmapCodeJob);
    const acceptedCodeJobSet = new Set(acceptedCodeJobs);
    for (const job of acceptedCodeJobs) if (roadmapById.get(roadmapIdFromJob(job))?.status !== 'REGRESSED') {
      softwareVerifiedIds.add(roadmapIdFromJob(job));
      if (!recertificationIds.has(roadmapIdFromJob(job))) verifiedRoadmapIds.add(roadmapIdFromJob(job));
    }
    // A newly scheduled diagnostic must not be cancelled by a superseded
    // receipt. Use one verdict for both dependency and completion accounting.
    const verifiedRuntimeJobs = new Set(jobs.filter(job => recertificationIds.has(roadmapIdFromJob(job))
      && roadmapById.get(roadmapIdFromJob(job))?.status !== 'REGRESSED'
      && isCurrentRuntimeRecertificationJob(job, runtimeTruth)));
    for (const job of verifiedRuntimeJobs) verifiedRoadmapIds.add(roadmapIdFromJob(job));
    for (const item of evolutionItems || []) if (isClosedRoadmapStatus(item.status)) verifiedRoadmapIds.add('EVOLUTION-' + item.id);
    const reopenedIds = new Set(this.roadmap.filter(item => String(item.status).toUpperCase() === 'REGRESSED').map(item => item.id));
    for (const item of evolutionItems || []) if (item.status === 'REGRESSED') reopenedIds.add('EVOLUTION-' + item.id);
    const completedIds = [...new Set([
      ...supervisedJobs
        .filter(job => recertificationIds.has(roadmapIdFromJob(job)) ? verifiedRuntimeJobs.has(job) : contractRevisions[roadmapIdFromJob(job)] ? acceptedCodeJobSet.has(job) : ['COMPLETED'].includes(String(job.status).toUpperCase()) || isClosedRoadmapStatus(job.status))
        .map(roadmapIdFromJob),
      // Resetting the activity view cannot erase independently verified code.
      // The unchanged contract/SHA/CI checks still run; REGRESSED wins below.
      ...acceptedCodeJobs.filter(job => !recertificationIds.has(roadmapIdFromJob(job))).map(roadmapIdFromJob),
    ].filter(id => id && !reopenedIds.has(id)))];
    const completedSet = new Set(completedIds);
    // Terminal code delivery is not an acceptance verdict. Only exact roadmap
    // DONE_VERIFIED proof may unlock an objective that depends on this one.
    const verifiedDependencyIds = [...new Set([...verifiedRoadmapIds, ...softwareVerifiedIds])];
    const waiting = supervisedJobs.filter(job => String(job.status || '').toUpperCase() === 'WAITING_DEPENDENCY');
    const active = supervisedJobs.filter(job => !TERMINAL_JOB.has(String(job.status || '').toUpperCase())
      && String(job.status || '').toUpperCase() !== 'WAITING_DEPENDENCY')
      .filter(job => !verifiedRoadmapIds.has(roadmapIdFromJob(job)) && !completedSet.has(roadmapIdFromJob(job)))
      .filter(job => !(evolution.status === 'UNAVAILABLE' && String(roadmapIdFromJob(job) || '').startsWith('EVOLUTION-')));
    const activeIds = active.map(roadmapIdFromJob).filter(Boolean);
    const explicitlyBlockedIds = supervisedJobs
      .filter((job) => String(job.status || '').toUpperCase() === 'FAILED' && job?.result_json?.autonomy_blocked === true)
      .map(roadmapIdFromJob)
      .filter(Boolean);
    const ownerCancelledIds = jobs
      .filter(job => String(job.status || '').toUpperCase() === 'CANCELLED'
        && job?.result_json?.autonomy_owner_cancel?.schema === 'mel.autonomy-owner-cancel/v1')
      .map(roadmapIdFromJob)
      .filter(Boolean);
    const failedAttemptsByRoadmap = new Map();
    for (const job of supervisedJobs) {
      if (job?.requested_by !== 'mel-autonomy') continue;
      if (String(job?.status || '').toUpperCase() !== 'FAILED') continue;
      const roadmapId = roadmapIdFromJob(job);
      if (contractRevisions[roadmapId] && job.optional_context?.roadmap_contract_revision !== contractRevisions[roadmapId]) continue;
      if (!roadmapId) continue;
      failedAttemptsByRoadmap.set(roadmapId, (failedAttemptsByRoadmap.get(roadmapId) || 0) + 1);
    }
    // The recent UI window omits old terminal failures. Use the complete D1
    // counts for quarantine without duplicating failures present in this list.
    if (typeof this.repository.failedAutonomyObjectiveCounts === 'function') {
      const persisted = await this.repository.failedAutonomyObjectiveCounts({ contractRevisions });
      for (const [id, count] of Object.entries(persisted || {})) {
        failedAttemptsByRoadmap.set(id, Math.max(failedAttemptsByRoadmap.get(id) || 0, Number(count) || 0));
      }
    }
    const retryExhaustedIds = [...failedAttemptsByRoadmap.entries()]
      .filter(([, attempts]) => attempts >= MAX_AUTONOMOUS_ROADMAP_ATTEMPTS)
      .map(([roadmapId]) => roadmapId);
    const teacherBlockedIds = waiting.filter(job => job.requested_by === 'mel-autonomy'
      && job.result_json?.dependency_wait?.reason === 'MAX2_LOCAL_TEACHER_RETRY_LIMIT')
      .map(roadmapIdFromJob).filter(Boolean);
    const blockedIds = [...new Set([...explicitlyBlockedIds, ...retryExhaustedIds, ...teacherBlockedIds, ...ownerCancelledIds])];
    // The post-verification snapshot can still hold the old runnable roadmap.
    // Do not immediately schedule the same successful diagnostic again.
    const awaitingReceipts = jobs.filter(j => recertificationIds.has(roadmapIdFromJob(j))
      && awaitingOriginalReceipts(j, runtimeTruth)).map(roadmapIdFromJob);
    const selectionActiveIds = [...new Set([...activeIds, ...teacherBlockedIds, ...awaitingReceipts])];
    let next = selectNextAutonomyItem({
      roadmap: this.roadmap,
      completedIds,
      verifiedIds: verifiedDependencyIds,
      blockedIds,
      activeIds: selectionActiveIds,
      failedAttempts: Object.fromEntries(failedAttemptsByRoadmap),
      quickWinsFirst: this.quickWinsFirst,
      skipRuntimeRecertification: this.skipRuntimeRecertification,
    });
    if (!next && this.evolutionLoader && this.roadmap.every(row => verifiedRoadmapIds.has(row.id))) {
      const items = evolutionItems === null ? await readEvolution() : approvedEvolutionRoadmap(evolutionItems);
      next = selectNextAutonomyItem({ roadmap: items, completedIds, blockedIds, activeIds: selectionActiveIds,
        failedAttempts: Object.fromEntries(failedAttemptsByRoadmap) });
    }
    return { evolution,
      jobs,
      supervisedJobs,
      active,
      activeIds,
      waiting,
      completedIds,
      verifiedDependencyIds,
      outstandingRoadmapIds: this.roadmap.filter(item => !isVerifiedRoadmap(item) && !completedSet.has(item.id)).map(item => item.id),
      blockedIds,
      retryExhaustedIds,
      failedAttemptsByRoadmap: Object.fromEntries(failedAttemptsByRoadmap),
      next,
    };
  }

  teacherObjectiveEligible(job, state) {
    const id = roadmapIdFromJob(job), item = firstRoadmapById(this.roadmap).get(id);
    return Boolean(item && !isVerifiedRoadmap(item) && !state.completedIds.includes(id) &&
      !state.verifiedDependencyIds.includes(id) && !BLOCKED_ROADMAP.has(String(item.status || '').toUpperCase()) &&
      !createSoftwarePrerequisiteChecker(this.roadmap, state.verifiedDependencyIds)(item).length);
  }

  canReinspectTeacher(job, state) {
    return this.teacherObjectiveEligible(job,state) &&
      state.waiting.some(row => row.id === job.id && row.updated_at === job.updated_at) &&
      !state.active.some(row => roadmapIdFromJob(row) === roadmapIdFromJob(job));
  }

  async ensureNextJob() {
    await refreshRoadmapCodeMissions(this.repository, await this.listSchedulerJobs(), this.roadmap);
    // Upgrade a bounded number of legacy revisioned QUEUED rows in place.
    // No new D1 job, no model call, no state reset or rewrite of past reviews.
    // Historical rows outside the current MAX activity epoch stay untouched.
    if (!this.onlyJobId) {
      const queuedBeforeMarker = (await this.listSchedulerJobs())
        .filter(job => (!this.epochMs || jobActivityTimestamp(job) >= this.epochMs)
          && isLegacyRequeuedMission(job)).slice(0, 8);
      for (const job of queuedBeforeMarker) {
        try {
          await this.repository.update(job.id, {
            result_json: { ...(job.result_json || {}), autonomy_queue_pass: {
              passive: true, round: 2, deferred_at: Date.now(),
              previous_status: 'LEGACY_QUEUED_REVISION',
            } },
          }, { expected: job });
        } catch (error) {
          if (error?.code !== 'JOB_UPDATE_CONFLICT') throw error;
        }
      }
    }
    // Release stale non-executing D1 jobs only when the canonical roadmap
    // explicitly marks their objective verified. Never delete history or
    // interrupt Teacher, Bridge or review lanes.
    if (typeof this.repository.reconcileVerifiedAutonomyJob === 'function') {
      const verifiedStatuses = new Set(['DONE_VERIFIED', 'VERIFIED', 'ACCEPTED']);
      const explicitlyVerified = item => verifiedStatuses.has(String(item?.status || '').trim().toUpperCase());
      const verified = new Map(this.roadmap.filter(explicitlyVerified).map(item => [item.id, item]));
      // The persistent evolution backlog is separate from the base roadmap.
      // Only its explicitly verified entries may release an old D1 admission
      // fence, and a loader failure must never certify completion.
      if (this.evolutionLoader) {
        try {
          for (const item of await this.evolutionLoader()) {
            const id = String(item?.id || '');
            if (!/^[A-Z0-9-]+$/.test(id) || !explicitlyVerified(item)) continue;
            verified.set('EVOLUTION-' + id, { ...item, id: 'EVOLUTION-' + id });
          }
        } catch {
          // state() reports EVOLUTION_QUEUE_READ_FAILED when this matters.
        }
      }
      if (verified.size) {
        for (const job of await this.listSchedulerJobs()) {
          const item = job?.requested_by === 'mel-autonomy' ? verified.get(roadmapIdFromJob(job)) : null;
          if (!item || job?.optional_context?.work_mode === 'VERIFY_RUNTIME' || TERMINAL_JOB.has(String(job.status || '').toUpperCase())) continue;
          try {
            await this.repository.reconcileVerifiedAutonomyJob(job.id, item);
          } catch (error) {
            if (error?.code !== 'JOB_UPDATE_CONFLICT') throw error;
          }
        }
      }
    }
    const current = await this.state();
    const retiringExecution = current.active.find(job => ROADMAP_RETIRED_IDS[roadmapIdFromJob(job)]);
    if (retiringExecution) return { created: false, job: null, next: current.next, complete: false,
      external_progress: { job_id: retiringExecution.id, status: 'ROADMAP_RETIRED_EXECUTION_PENDING' } };

    // Use the same fresh state snapshot for all read-only admission guards.
    const verifiedIds = new Set(current.verifiedDependencyIds);
    const roadmapById = firstRoadmapById(this.roadmap);
    const unfinishedRoadmap = this.roadmap.filter(row => !verifiedIds.has(row.id));
    // Build the prerequisite index only if a guard needs it, once per pass.
    let prerequisiteChecker;
    const unmet = item => (prerequisiteChecker ??= createSoftwarePrerequisiteChecker(this.roadmap, current.verifiedDependencyIds))(item);
    if (unfinishedRoadmap.length && !this.onlyJobId) {
      const holder = singleFlightAutonomyMission(current.active);
      // QUEUED is passive until the runtime performs its atomic claim.
      // Only offer a verified repair to that claim when the slot is vacant.
      const candidate = holder || current.active.find(row=>row.status==='QUEUED' &&
        row.optional_context?.source==='error-ledger' && !isSecondPassQueued(row));
      const priorityRepair = candidate?.optional_context?.source==='error-ledger' &&
        await (await import('./core-repair.js')).verifiedCoreRepair(this.repository.db,candidate);
      if (!holder && priorityRepair) {
        // With continuous delivery, an idle slot belongs to an eligible
        // roadmap item first. A verified incident keeps its evidence and
        // waits through the ordinary dependency path. Never displace a holder.
        const {readAutonomyControl,continuousLocalPolicy}=await import('./autonomy-control.js');
        const c=await readAutonomyControl(this.repository.db);
        const roadmapTurn=c.max_autonomy&&!c.paused&&c.max2_continuity?.deliveryRun&&
          continuousLocalPolicy(c)&&(current.next||current.active.some(row=>{
            const item=roadmapById.get(roadmapIdFromJob(row));
            return row.status==='QUEUED'&&item&&!isVerifiedRoadmap(item)&&
              !BLOCKED_ROADMAP.has(item.status)&&!unmet(item).length;
          }));
        if(!roadmapTurn)return {created:false,job:candidate,next:current.next,complete:false};
      }
      const lower = current.active.find(job => job.requested_by === 'mel-autonomy'
        && !(priorityRepair && holder?.id===job.id)
        && !roadmapById.has(roadmapIdFromJob(job))
        && ['QUEUED','TEACHER_APPROVED','WAITING_TEACHER','COUNCIL_COMPLETE','REPAIR_REQUIRED'].includes(job.status)
        && !['RUNNING','IN_PROGRESS','CLAIMED','READY_FOR_REVIEW'].includes(job.result_json?.dev_bridge?.status));
      if (lower) {
        await this.repository.update(lower.id, { status: 'WAITING_DEPENDENCY', result_json: {
          ...(lower.result_json || {}), dependency_wait: { previous_status: lower.status,
            reason: 'ROADMAP_PRIORITY_ABSOLUTE', prerequisites: unfinishedRoadmap.map(row => row.id),
            observed_at: new Date().toISOString() },
        } }, { expected: lower });
        return this.ensureNextJob();
      }
    }
    // Preflight: if an old internal mission was selected before its foundations
    // were proved, park it durably instead of repeatedly running Mentor.
    // Only QUEUED / TEACHER_APPROVED are safe to park here; a published or
    // Bridge-claimed package is already in a separate delivery lane.
    if (!this.onlyJobId) {
      const blocked = current.active.find(job => {
        if (job.requested_by !== 'mel-autonomy'
            || isSecondPassQueued(job)
            || !['QUEUED', 'TEACHER_APPROVED'].includes(String(job.status || '').toUpperCase())) return false;
        const item = roadmapById.get(roadmapIdFromJob(job));
        return item && (BLOCKED_ROADMAP.has(String(item.status || '').toUpperCase())
          || unmet(item).length > 0);
      });
      if (blocked) {
        const item = roadmapById.get(roadmapIdFromJob(blocked));
        const dependencies = unmet(item);
        try {
          await this.repository.update(blocked.id, {
            status: 'WAITING_DEPENDENCY',
            result_json: {
              ...(blocked.result_json || {}),
              dependency_wait: {
                previous_status: blocked.status,
                prerequisites: dependencies,
                ...(BLOCKED_ROADMAP.has(String(item.status || '').toUpperCase()) ? { blocker: item.status } : {}),
                observed_at: new Date().toISOString(),
              },
            },
          }, { expected: blocked });
        } catch (error) {
          if (error?.code !== 'JOB_UPDATE_CONFLICT') throw error;
          // The contender owns this row now; do not loop on stale snapshots.
          return { created: false, job: null, next: current.next, complete: false,
            external_progress: { job_id: blocked.id, status: 'DEPENDENCY_PARK_CONFLICT' } };
        }
        // The next state is fresh: it may admit an independent prerequisite
        // without submitting a second generation call for the blocked job.
        return this.ensureNextJob();
      }
    }
    if (this.onlyJobId) {
      const wanted = current.active.find(job => job.id === this.onlyJobId) || null;
      const holder = singleFlightAutonomyMission(current.active);
      if (this.singleFlight && wanted?.requested_by === 'mel-autonomy' && holder && holder.id !== wanted.id) {
        return { created: false, job: null, next: current.next, complete: false,
          external_progress: { job_id: holder.id, status: 'AUTONOMY_SINGLE_FLIGHT_BUSY' } };
      }
      if (this.singleFlight && wanted?.requested_by === 'mel-autonomy' && !holder) {
        return { created: false, job: null, next: current.next, complete: false,
          external_progress: { job_id: wanted.id, status: 'AUTONOMY_FOCUS_NOT_SLOT_OWNER' } };
      }
      const item = roadmapById.get(roadmapIdFromJob(wanted));
      if (wanted && !item && unfinishedRoadmap.length) {
        // A focused tick may continue an already admitted CORE repair. It
        // cannot claim a queue entry, change priority or re-enter the Bridge.
        const eligible = this.singleFlight && holder?.id === wanted.id &&
          wanted.requested_by === 'mel-autonomy' && wanted.optional_context?.source === 'error-ledger' &&
          !isSecondPassQueued(wanted) && !providerDeferred(wanted) &&
          ['PLANNING','COUNCIL_COMPLETE','WAITING_TEACHER','TEACHER_APPROVED'].includes(wanted.status) &&
          !['RUNNING','IN_PROGRESS','CLAIMED','READY_FOR_REVIEW'].includes(wanted.result_json?.dev_bridge?.status);
        if (!eligible || !await (await import('./core-repair.js')).verifiedIncidentContract(
          this.repository.db, wanted, {requirePriority:true})) {
          return { created: false, job: null, next: current.next, complete: false,
            external_progress: { job_id: wanted.id, status: 'ROADMAP_PRIORITY_ABSOLUTE' } };
        }
      }
      if (item && (BLOCKED_ROADMAP.has(String(item.status || '').toUpperCase())
        || unmet(item).length)) {
        return { created: false, job: null, next: current.next, complete: false,
          external_progress: { job_id: wanted.id, status: 'ROADMAP_PREREQUISITES_PENDING' } };
      }
      return { created: false, job: wanted, next: current.next };
    }
    // A parked mission may receive a newly approved SHA while its rotated
    // successor still owns the only runnable slot. Never reactivate that old
    // mission in parallel; resume it once the successor has left the active set.
    // This remains a scheduler decision, never an invented completion signal.
    // Single-flight must not switch to a different internal objective just
    // because an older one is waiting for Teacher, Bridge or CI. Explicit
    // owner-chat requests retain their established priority.
    const activeInternal = singleFlightAutonomyMission(current.active);
    // The shared selector can rank a changed-context TEACHER_APPROVED job
    // above its QUEUED successor; constrain internal selection to the slot
    // holder while preserving explicit owner-chat priority.
    const selectableJobs = (this.singleFlight && activeInternal
      ? current.active.filter(job => job.requested_by !== 'mel-autonomy' || job.id === activeInternal.id)
      : current.active).filter(job => !isSecondPassQueued(job));
    // Preserve absolute roadmap priority and the active internal slot. Ignore
    // malformed identities and cooling requests without hiding them from state.
    let eligible=selectableJobs;
    if (this.ownerPreflightReady) {
      eligible=selectableJobs.filter(job=>job.requested_by!=='owner-chat');
      if (!activeInternal && !unfinishedRoadmap.length) {
        const owners=selectableJobs.filter(job=>job.requested_by==='owner-chat');
        const ready=await Promise.all(owners.map(this.ownerPreflightReady));
        eligible.push(...owners.filter((_,index)=>ready[index]));
      }
    }
    const actionable = selectActionableAutonomyJob(eligible, { epochMs: this.epochMs, roadmap: this.roadmap, completedIds: current.completedIds, verifiedIds: current.verifiedDependencyIds });
    if (this.singleFlight && activeInternal && actionable?.requested_by !== 'owner-chat') {
      // COMMITTED means the candidate was committed, not necessarily that the
      // release passed live verification. D1's admission fence still sees this
      // state as active; never run a second mission or re-enter COMMITTED.
      if (String(activeInternal.status || '').toUpperCase() === 'COMMITTED') {
        return {
          created: false, job: null, next: current.next, complete: false,
          external_progress: {
            job_id: activeInternal.id,
            status: 'DELIVERY_VERIFICATION_PENDING',
          },
        };
      }
      if (isClaimedPreparedDevBridgeJob(activeInternal) || providerDeferred(activeInternal)) {
        return {
          created: false, job: null, next: current.next, complete: false,
          external_progress: {
            job_id: activeInternal.id,
            status: providerDeferred(activeInternal) ? 'DEFERRED_PROVIDER_RETRY_PENDING' : 'BRIDGE_EXECUTION_IN_PROGRESS',
            ...(providerDeferred(activeInternal) ? providerDeferralProgress(activeInternal) : {}),
          },
        };
      }
      return { created: false, job: activeInternal, next: current.next };
    }
    if (actionable) return { created: false, job: actionable, next: current.next };

    // Never materialize another roadmap job while an existing internal
    // objective is still active, even when its external lane is passive.
    // Keep the old selection/owner-priority semantics for the active job.
    const inFlightInternal = current.active
      .filter(job => job.requested_by === 'mel-autonomy' && !isRotatableProviderExhaustion(job) && !isSecondPassQueued(job))
      .sort(compareActiveJobs)[0] || null;
    if (this.singleFlight && inFlightInternal) {
      if (String(inFlightInternal.status || '').toUpperCase() === 'COMMITTED') {
        return { created: false, job: null, next: current.next, complete: false,
          external_progress: { job_id: inFlightInternal.id, status: 'DELIVERY_VERIFICATION_PENDING' } };
      }
      // A Bridge-owned prepared CLAIMED job or a deferred provider must not
      // be re-entered by the generic runtime while its external lane owns it.
      if (isClaimedPreparedDevBridgeJob(inFlightInternal) || providerDeferred(inFlightInternal)) {
        return {
          created: false,
          job: null,
          next: current.next,
          complete: false,
          external_progress: {
            job_id: inFlightInternal.id,
            status: providerDeferred(inFlightInternal) ? 'DEFERRED_PROVIDER_RETRY_PENDING' : 'BRIDGE_EXECUTION_IN_PROGRESS',
            ...(providerDeferred(inFlightInternal) ? providerDeferralProgress(inFlightInternal) : {}),
          },
        };
      }
      return { created: false, job: inFlightInternal, next: current.next };
    }

    // Teacher, Bridge execution and CI/review are validation/execution lanes,
    // not global scheduler locks. A passive job remains persisted and keeps
    // reconciling while MEL may start the next compatible roadmap item.
    // Select a passive internal job only when its external progress has gone
    // stale; do not let one healthy passive lane hide another stale one.
    const passiveInternal = current.active
      .filter(isSupervisedAutonomyJob)
      .filter((job) => isPassiveRuntimeJob(job) && job.requested_by === 'mel-autonomy')
      .filter((job) => !isRotatableProviderExhaustion(job) && !isSecondPassQueued(job))
      .filter((job) => !hasLiveExternalProgress(job))
      .sort(compareActiveJobs)[0];
    if (passiveInternal) {
      return { created: false, job: passiveInternal, next: current.next };
    }

    if (!current.next && !unfinishedRoadmap.length) {
      const lower = current.waiting.find(job => job.result_json?.dependency_wait?.reason === 'ROADMAP_PRIORITY_ABSOLUTE');
      if (lower) {
        const resumed = await this.repository.resumeWaitingDependency(lower.id, { expected: lower });
        if (resumed) return { created: false, job: resumed, next: null, complete: false };
      }
    }
    if (!current.next) {
      // All first-pass eligible roadmap work has been visited. Re-queued
      // revisions get a SECOND turn; neither polling nor their D1 existence
      // consumes inference resources while they wait. CAS admits just one.
      const deferredSecondPass = current.active
        .filter(job => isSecondPassQueued(job)
          && Number(job.result_json?.autonomy_queue_pass?.round) === 2)
        // Do not revive historically retained work for a verified objective.
        // Candidate evidence is preserved for audits, never re-admitted.
        .filter(job => {
          const item = roadmapById.get(roadmapIdFromJob(job));
          return !item || !isVerifiedRoadmap(item);
        })
        .sort((a,b) => Number(a.result_json.autonomy_queue_pass.deferred_at||0)
          - Number(b.result_json.autonomy_queue_pass.deferred_at||0)
          || String(a.id).localeCompare(String(b.id)));
      // The oldest revision is not necessarily eligible today. Keep its D1
      // status and pass marker intact, and try the next passive candidate.
      // Otherwise one missing prerequisite starves every other second turn.
      const eligibleSecondPass = deferredSecondPass.find(job => {
        const item = roadmapById.get(roadmapIdFromJob(job));
        return !item || (!BLOCKED_ROADMAP.has(String(item.status || '').toUpperCase())
          && unmet(item).length === 0);
      });
      if (eligibleSecondPass) {
        if (typeof this.repository.resumeSecondPassQueued !== 'function') {
          return { created: false, job: null, next: null, complete: false,
            external_progress: { job_id: eligibleSecondPass.id, status: 'SECOND_PASS_ATOMIC_CLAIM_UNAVAILABLE' } };
        }
        const resumed = await this.repository.resumeSecondPassQueued(eligibleSecondPass.id, {expected: eligibleSecondPass});
        if (!resumed) return { created: false, job: null, next: null, complete: false,
          external_progress: {job_id: eligibleSecondPass.id, status: 'SECOND_PASS_SLOT_BUSY'} };
        return { created: false, job: resumed, next: null, complete: false };
      }
      if (deferredSecondPass.length) return { created: false, job: null, next: null,
        complete: false, external_progress: {job_id: deferredSecondPass[0].id,
          status: 'SECOND_PASS_PREREQUISITES_PENDING', blocked_count: deferredSecondPass.length} };
      const passiveOwner = current.active
        .filter(isSupervisedAutonomyJob)
        .filter((job) => isPassiveRuntimeJob(job) && !isRotatableProviderExhaustion(job) && !isSecondPassQueued(job))
        .sort(compareActiveJobs)[0] || null;
      // A prepared CLAIMED package is already executing outside the heartbeat.
      // Returning it as `job` would make autonomy-runtime-core run its generic
      // CLAIMED preflight path and race the Dev Bridge. Keep it visible in the
      // repository, but give the core no job to mutate until Bridge reports a
      // new persisted state.
      if (passiveOwner && (isClaimedPreparedDevBridgeJob(passiveOwner) || providerDeferred(passiveOwner))) {
        return {
          created: false,
          job: null,
          next: null,
          complete: false,
          external_progress: {
            job_id: passiveOwner.id,
            status: providerDeferred(passiveOwner) ? 'DEFERRED_PROVIDER_RETRY_PENDING' : 'BRIDGE_EXECUTION_IN_PROGRESS',
            ...(providerDeferred(passiveOwner) ? providerDeferralProgress(passiveOwner) : {}),
          },
        };
      }
      const parkedProviders = current.active.filter(isRotatableProviderExhaustion)
        .sort((a,b)=>Number(a.result_json?.autonomy_deferral?.priority_penalty||0)-Number(b.result_json?.autonomy_deferral?.priority_penalty||0)
          || Number(a.result_json?.autonomy_deferral?.retry_after||0)-Number(b.result_json?.autonomy_deferral?.retry_after||0)
          || String(a.id).localeCompare(String(b.id)));
      const now = Date.now();
      const retry = parkedProviders.find(job => providerRecoveryDue(job, now));
      if (!passiveOwner && retry) {
        // Fresh work wins. An eligible parked mission gets a bounded recovery
        // sweep; exhausted or cooling older entries cannot starve this one.
        const previous = retry.result_json.autonomy_deferral;
        const resumed = await this.repository.update(retry.id, { result_json: {
          ...retry.result_json,
          previous_provider_deferral: previous,
          provider_recovery_sweep: { context: providerRetryContext(retry),
            count: Math.min(Number.MAX_SAFE_INTEGER, providerRecoverySweeps(retry) + 1), resumed_at: now },
          autonomy_deferral: { ...previous, attempts: 0, exhausted: false, retry_after: 0 },
        } }, { expected: retry });
        return { created: false, job: resumed, next: null, complete: false };
      }
      if (!passiveOwner && parkedProviders.length) {
        const cooling = parkedProviders.filter(job => providerRecoveryAt(job) !== null && providerRecoveryAt(job) > now)
          .sort((a,b)=>providerRecoveryAt(a)-providerRecoveryAt(b))[0];
        const blocked = cooling || parkedProviders[0];
        return { created: false, job: null, next: null, complete: false,
          external_progress: { job_id: blocked.id, status: 'DEFERRED_PROVIDER_RETRY_PENDING',
            ...providerDeferralProgress(blocked),
            reason: cooling ? 'PROVIDER_RETRY_COOLDOWN' : 'PROVIDER_EXHAUSTED_CONTEXT_REQUIRED',
            retry_after: cooling ? providerRecoveryAt(cooling) : null,
            recovery_sweeps: providerRecoverySweeps(blocked),
            max_recovery_sweeps: isProviderOutage(blocked) ? null : MAX_PROVIDER_RECOVERY_SWEEPS } };
      }
      // No runnable entry does not mean all work is verified. Paused devices,
      // unmet hard dependencies and parked jobs are still open obligations.
      // Never publish 100 % completion from an empty runnable queue.
      const outstanding = unfinishedRoadmap;
      const waiting = current.waiting.find(job => job.requested_by === 'mel-autonomy') || null;
      if (!passiveOwner && (outstanding.length > 0 || waiting)) {
        return {
          created: false, job: null, next: null, complete: false,
          evolution: current.evolution,
          external_progress: waiting
            ? { job_id: waiting.id, status: 'ROADMAP_PREREQUISITES_PENDING' }
            : { status: 'ROADMAP_OBJECTIVES_UNVERIFIED', remaining_count: outstanding.length },
        };
      }
      if(this.ownerPreflightReady && !passiveOwner) {
        const pending=current.active.find(job=>job.requested_by==='owner-chat');
        if(pending)return {created:false,job:null,next:null,complete:false,
          external_progress:{job_id:pending.id,status:pending.plan_json?.chat_preflight_retry?.after>Date.now()
            ?'MAX2_OWNER_CHAT_RETRY_PENDING':'MAX2_OWNER_CHAT_PREFLIGHT_INELIGIBLE'}};
      }
      return { created: false, job: passiveOwner, next: null, complete: !passiveOwner && current.evolution?.status !== 'UNAVAILABLE', evolution: current.evolution };
    }

    const item = current.next;
    // A prerequisite-waiting mission is resumed, never duplicated. Resume is
    // an atomic D1 claim: another running mission or maintenance lease wins.
    const waiting = current.waiting.find(job => job.requested_by === 'mel-autonomy' && roadmapIdFromJob(job) === item.id);
    if (waiting) {
      if (typeof this.repository.resumeWaitingDependency !== 'function') {
        return { created: false, job: null, next: item, complete: false,
          external_progress: { job_id: waiting.id, status: 'DEPENDENCY_RESUME_UNAVAILABLE' } };
      }
      const resumed = await this.repository.resumeWaitingDependency(waiting.id, { expected: waiting });
      if (resumed) return { created: false, job: resumed, next: item };
      return { created: false, job: null, next: item, complete: false,
        external_progress: { job_id: waiting.id, status: 'DEPENDENCY_RESUME_SLOT_BUSY' } };
    }
    const listedAttempts = current.supervisedJobs.filter((job) => roadmapIdFromJob(job) === item.id).length;
    const persistedAttempts = typeof this.repository.countAutonomyObjectiveAttempts === 'function'
      ? await this.repository.countAutonomyObjectiveAttempts(item.id)
      : listedAttempts;
    const attempts = Math.max(listedAttempts, persistedAttempts);
    const deterministicId = jobAttemptId(item.id, attempts + 1, this.epochMs);
    const technicalMode = String(item.mode || 'IMPLEMENT').toUpperCase();
    const requiredProof = String(item.required_proof || 'DIFF_TESTS_EXACT_SHA_CI');
    // A new attempt learns why the last one failed: 31/10 MANIFEST-08 was
    // replanned four times into the same Council objection, blind.
    const lastFailure = current.supervisedJobs
      .filter(job => roadmapIdFromJob(job) === item.id && String(job.status || '').toUpperCase() === 'FAILED' && job.error)
      .sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0))[0];
    const previousFailure = lastFailure ? String(lastFailure.error).replace(/\s+/g, ' ').slice(0, 700) : '';
    const goal = roadmapCodeMissionGoal(item) + (previousFailure ? ` | ÉCHEC_PRÉCÉDENT ${previousFailure}` : '');
    const input = {
      id: deterministicId,
      requested_by: 'mel-autonomy',
      goal,
      optional_context: {
        roadmap_id: item.id,
        ...roadmapCodeMissionContext(item),
        phase_id: item.phase_id,
        phase: item.phase,
        priority: item.priority,
        work_mode: technicalMode,
        required_proof: requiredProof,
        depends_on: [...(item.depends_on || [])],
        source: 'autonomy-supervisor',
        candidate_branch_only: true,
        zero_added_cost: true,
        attempt: attempts + 1,
        ...(previousFailure ? { previous_failure: previousFailure } : {}),
      },
    };

    if (typeof this.repository.createIfAbsent === 'function') {
      const result = await this.repository.createIfAbsent(input);
      // The atomic D1 admission fence can return an older, different active
      // objective (e.g. a verified roadmap item still awaiting Bridge review).
      // Never feed that job to the runtime as though it were the next mission.
      if (!result.created && result.job?.requested_by === 'mel-autonomy'
          && roadmapIdFromJob(result.job) !== item.id) {
        return {
          created: false, job: null, next: item, complete: false,
          external_progress: {
            job_id: result.job.id,
            roadmap_id: roadmapIdFromJob(result.job),
            status: 'ACTIVE_OBJECTIVE_REQUIRES_RECONCILIATION',
          },
        };
      }
      if (result.job && this.epochMs && jobActivityTimestamp(result.job) < this.epochMs) {
        return {created:false,job:null,next:null,complete:false,external_progress:{job_id:result.job.id,status:'ACTIVE_OBJECTIVE_OUTSIDE_CURRENT_EPOCH'}};
      }
      return { created: result.created, job: result.job, next: item };
    }

    const job = await this.repository.create(input);
    return { created: true, job, next: item };
  }
}
