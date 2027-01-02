import { judgeCandidate } from './contingency-plan.js';

const EVENTS = Object.freeze([
  ['UPDATE_CI_FAILED', 'upgrade', 'La mise a jour n a pas passe ses tests.', 'KEEP_PREVIOUS_SHA'],
  ['UPDATE_DEPLOY_FAILED', 'upgrade', 'Le deploiement n a pas termine.', 'ROLLBACK_WORKER'],
  ['UPDATE_SMOKE_FAILED', 'upgrade', 'La nouvelle version ne repond pas au smoke.', 'ROLLBACK_WORKER'],
  ['UPDATE_PARTIAL', 'upgrade', 'Le worker et la memoire ne sont plus la meme version.', 'ROLLBACK_WORKER'],
  ['UPDATE_STUCK', 'upgrade', 'Une release est deja en cours.', 'DO_NOT_START_SECOND_RELEASE'],
  ['MIGRATION_EXPORT_FAILED', 'migration', 'La source n a pas ete exportee.', 'KEEP_SOURCE'],
  ['MIGRATION_IMPORT_FAILED', 'migration', 'La cible n a pas tout recu.', 'KEEP_SOURCE'],
  ['MIGRATION_SMOKE_FAILED', 'migration', 'La cible ne passe pas le smoke.', 'ROLLBACK_TO_SOURCE'],
  ['MIGRATION_NOT_BETTER', 'migration', 'La cible marche, mais elle n est pas meilleure.', 'ROLLBACK_TO_SOURCE'],
  ['MIGRATION_SOURCE_DIED', 'migration', 'La source est morte pendant la migration.', 'REBUILD_FROM_PRIVATE_KIT'],
  ['EVOLUTION_JOB_STUCK', 'evolution', 'La mission unique ne bouge plus.', 'REQUEUE_ONE_JOB'],
  ['EVOLUTION_BAD_PATCH', 'evolution', 'Le correctif casse le depot.', 'REJECT_CANDIDATE'],
  ['EVOLUTION_CI_RED', 'evolution', 'La candidate est rouge.', 'DO_NOT_MERGE'],
  ['EVOLUTION_IDLE', 'evolution', 'MAX est allumee et aucune mission n est creee.', 'ENSURE_NEXT_JOB'],
  ['CANDIDATE_MOVED', 'evolution', 'La branche a bouge avant que la CI ne tourne.', 'REBUILD_ON_CURRENT_HEAD'],
  ['OWNER_ABSENT', 'survival', 'Le proprietaire ne repond plus.', 'KEEP_MAX_RUNNING'],
  ['MAX_PAUSED_BY_MISTAKE', 'survival', 'MAX a ete mise en pause sans raison de securite.', 'RESTORE_MAX'],
  ['MAX_PAUSED_BY_SAFETY', 'survival', 'Une securite a arrete MAX.', 'KEEP_PAUSE'],
  ['MAX_STALLED', 'survival', 'MAX tourne sans progres.', 'REQUEUE_STALE_REVIEW'],
  ['MEMORY_CORRUPT', 'survival', 'La memoire courante n est plus fiable.', 'RESTORE_LAST_GOOD_BACKUP'],
  ['KEY_MISSING', 'survival', 'La cle de la sauvegarde manque.', 'OPEN_PRIVATE_KIT_NOT_PUBLIC_SHARD'],
]);

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

const STARTS_AUTONOMY = new Set([
  'RESTORE_MAX', 'KEEP_MAX_RUNNING', 'ENSURE_NEXT_JOB', 'REQUEUE_ONE_JOB',
  'REQUEUE_STALE_REVIEW', 'REBUILD_ON_CURRENT_HEAD',
]);

// Preserve the synchronous executor contract, but never let an acknowledgement
// contradict a negative observation or masquerade as a completed side effect.
const INCOMPLETE = new Set([
  'PENDING', 'ACCEPTED', 'QUEUED', 'RUNNING', 'IN_PROGRESS', 'DEFERRED', 'SKIPPED',
  'BLOCKED', 'PAUSED', 'FAILED', 'ERROR', 'CANCELLED', 'CANCELED', 'DRY_RUN',
]);

export function completedLifeAction(result, activating = true) {
  return result?.ok === true && !INCOMPLETE.has(String(result.status || '').trim().toUpperCase())
    && result.applied !== false && result.performed !== false && result.verified !== false
    && result.integrity_verified !== false && result.smoke_ok !== false
    && result.pending !== true && result.skipped !== true && result.deferred !== true
    && result.dry_run !== true && result.queued !== true
    && (!activating || result.activation_performed !== false);
}

export async function applyDueLifeCountermeasures(facts = {}, actions = {}) {
  const applied = [];
  const due = dueLifeEvents(facts);
  const safetyPaused = due.includes('MAX_PAUSED_BY_SAFETY');
  let rollback;
  for (const id of due) {
    const plan = respondToLifeEvent(id);
    // Evaluate the whole batch before any executor, including new work.
    if (safetyPaused && STARTS_AUTONOMY.has(plan.countermeasure)) {
      applied.push(Object.freeze({ ...plan, applied: false, activation_performed: false,
        reason: 'SAFETY_PAUSE_PRESERVED' }));
      continue;
    }
    // Deployment, smoke and version alarms target the same worker version.
    // Even a lost response may follow a completed rollback. Do not retry it
    // inside this observation or count one action as several activations.
    if (plan.countermeasure === 'ROLLBACK_WORKER' && rollback) {
      applied.push(Object.freeze({ ...plan, applied: rollback.applied, activation_performed: false,
        shared_with: rollback.id, reason: rollback.reason || 'ROLLBACK_SHARED' }));
      continue;
    }
    let outcome;
    try {
      outcome = await applyLifeCountermeasure(id, actions);
    } catch (error) {
      outcome = Object.freeze({ ...plan, applied: false, activation_performed: false,
        reason: String(error?.code || 'EXECUTOR_FAILED') });
    }
    if (plan.countermeasure === 'ROLLBACK_WORKER') rollback = outcome;
    applied.push(outcome);
  }
  return Object.freeze(applied);
}

const FACT_EVENTS = Object.freeze([
  ['updateCiFailed', 'UPDATE_CI_FAILED'],
  ['deployFailed', 'UPDATE_DEPLOY_FAILED'],
  ['smokeFailed', 'UPDATE_SMOKE_FAILED'],
  ['versionSplit', 'UPDATE_PARTIAL'],
  ['releaseAlreadyRunning', 'UPDATE_STUCK'],
  ['release_in_progress', 'UPDATE_STUCK'],
  ['migrationExportFailed', 'MIGRATION_EXPORT_FAILED'],
  ['migrationImportFailed', 'MIGRATION_IMPORT_FAILED'],
  ['migrationSmokeFailed', 'MIGRATION_SMOKE_FAILED'],
  ['migrationNotBetter', 'MIGRATION_NOT_BETTER'],
  ['migrationSourceDied', 'MIGRATION_SOURCE_DIED'],
  ['jobStuck', 'EVOLUTION_JOB_STUCK'],
  ['badPatch', 'EVOLUTION_BAD_PATCH'],
  ['ciRed', 'EVOLUTION_CI_RED'],
  ['idle', 'EVOLUTION_IDLE'],
  ['candidateMoved', 'CANDIDATE_MOVED'],
  ['ownerAbsent', 'OWNER_ABSENT'],
  ['pausedByMistake', 'MAX_PAUSED_BY_MISTAKE'],
  ['pausedBySafety', 'MAX_PAUSED_BY_SAFETY'],
  ['stalled', 'MAX_STALLED'],
  ['memoryCorrupt', 'MEMORY_CORRUPT'],
  ['keyMissing', 'KEY_MISSING'],
]);

// A stop can arrive with contradictory recovery observations. Preserve it
// before evaluating executors, including when observations came from signals.
function stopRequested(value) {
  return value?.owner_stopped === true || value?.ownerStopped === true ||
    ['OWNER_STOP','owner-stop','owner-pause','owner-emergency-stop'].includes(value?.reason) ||
    value?.source === 'owner-ui';
}

export function dueLifeEvents(facts = {}) {
  const known = new Set(EVENTS.map(row => row[0]));
  const due=[]; facts = facts && typeof facts === 'object' && !Array.isArray(facts) ? Object.assign(Object.create(null), facts) : Object.create(null);
  if (stopRequested(facts) || stopRequested(facts.control)) due.push('MAX_PAUSED_BY_SAFETY');
  for (const [fact, id] of FACT_EVENTS) {
    const snake = fact.replace(/[A-Z]/g, character => '_' + character.toLowerCase());
    if ((facts[fact] === true || facts[snake] === true) && !due.includes(id)) due.push(id);
  }
  for (const id of Array.isArray(facts.detected) ? facts.detected : []) {
    const name = String(id || '').trim().toUpperCase();
    if (known.has(name) && !due.includes(name)) due.push(name);
  }
  return Object.freeze(due);
}

export function lifeFactsFromSignals(signals = {}) {
  const facts = {};
  if (stopRequested(signals) || stopRequested(signals?.control)) facts.paused_by_safety = true;
  function ownRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? Object.assign(Object.create(null), value) : Object.create(null);
  }
  const input = ownRecord(signals);
  const release = ownRecord(input.release);
  const smoke = ownRecord(input.smoke);
  const memory = ownRecord(input.memory);
  const migration = ownRecord(input.migration);
  const patch = ownRecord(input.patch);
  if (release.ci === 'failure') facts.update_ci_failed = true;
  if (release.conclusion === 'failure') facts.deploy_failed = true;
  if (release.in_progress === true) facts.release_in_progress = true;
  if (smoke.ok === false) facts.smoke_failed = true;
  if (smoke.version_mismatch === true) facts.version_split = true;
  if (memory.corrupt === true) facts.memory_corrupt = true;
  if (memory.key_present === false) facts.key_missing = true;
  if (migration.export_ok === false) facts.migration_export_failed = true;
  if (migration.import_ok === false) facts.migration_import_failed = true;
  if (migration.smoke_ok === false) facts.migration_smoke_failed = true;
  if (migration.smoke_ok === true && migration.better === false) facts.migration_not_better = true;
  if (migration.source_up === false) facts.migration_source_died = true;
  if (patch.moved === true) facts.candidate_moved = true;
  if (patch.breaks_repo === true) facts.bad_patch = true;
  return Object.freeze(facts);
}

export function trialReplacement(input = {}, { independentlyVerified = false } = {}) {
  // A malformed persisted candidate must not abort an outage repair cycle.
  const row = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const part = row.part;
  const research = row.research && typeof row.research === 'object' && !Array.isArray(row.research) ? row.research : {};
  const judgement = judgeCandidate({ research });
  // Mission-supplied benchmarks are claims, not independent evidence.
  // Only trusted runtime verification may promote one into a ready candidate.
  const reportedBetter = judgement.status === 'BETTER_PROVEN';
  const ready = reportedBetter && independentlyVerified === true;
  return Object.freeze({
    part: String(part || '').trim().toLowerCase(),
    judgement,
    benchmark_reported_better: reportedBetter,
    evidence_status: ready ? 'INDEPENDENTLY_VERIFIED' : 'INDEPENDENT_PROOF_REQUIRED',
    replacement_ready: ready,
    activation_allowed: false,
    plan: CORE_BRICKS[String(part || '').trim().toLowerCase()]
      ? planCoreMigration({ part, replacementReady: ready })
      : null,
  });
}

export function respondToLifeEvent(id) {
  const found = EVENTS.find(row => row[0] === String(id || '').trim().toUpperCase());
  if (!found) fail('LIFE_EVENT_UNKNOWN');
  const [event, domain, implication, countermeasure] = found;
  return Object.freeze({
    schema: 'mel.life-contingency/v1',
    id: event,
    domain,
    implication,
    countermeasure,
    live_test: countermeasure === 'RUN_CODE_ON_GITHUB_ACTIONS' ? 'REQUIRED' : 'UNIT',
    activation_performed: false,
  });
}

export function allLifeEvents() {
  return Object.freeze(EVENTS.map(row => respondToLifeEvent(row[0])));
}

const EXECUTOR_KEYS = Object.freeze({
  KEEP_PREVIOUS_SHA: 'keepPrevious',
  ROLLBACK_WORKER: 'rollback',
  DO_NOT_START_SECOND_RELEASE: 'refuseSecondRelease',
  KEEP_SOURCE: 'keepSource',
  ROLLBACK_TO_SOURCE: 'rollbackToSource',
  REBUILD_FROM_PRIVATE_KIT: 'rebuild',
  REQUEUE_ONE_JOB: 'requeue',
  REJECT_CANDIDATE: 'reject',
  DO_NOT_MERGE: 'refuseMerge',
  ENSURE_NEXT_JOB: 'ensureNextJob',
  REBUILD_ON_CURRENT_HEAD: 'rebuildHead',
  KEEP_MAX_RUNNING: 'keepMax',
  RESTORE_MAX: 'restoreMax',
  REQUEUE_STALE_REVIEW: 'requeueReview',
  RESTORE_LAST_GOOD_BACKUP: 'restoreBackup',
  OPEN_PRIVATE_KIT_NOT_PUBLIC_SHARD: 'openKit',
});

// These responses only record or preserve a decision. They do not activate
// infrastructure or prove that the desired operational state was reached.
const NON_ACTIVATING_COUNTERMEASURES = new Set([
  'KEEP_PREVIOUS_SHA', 'DO_NOT_START_SECOND_RELEASE', 'KEEP_SOURCE',
  'ROLLBACK_TO_SOURCE', 'DO_NOT_MERGE', 'OPEN_PRIVATE_KIT_NOT_PUBLIC_SHARD',
]);

export async function applyLifeCountermeasure(id, actions = {}) {
  const plan = respondToLifeEvent(id);
  if (plan.countermeasure === 'KEEP_PAUSE') {
    return Object.freeze({ ...plan, applied: true, activation_performed: false });
  }
  const fn = actions[EXECUTOR_KEYS[plan.countermeasure]];
  if (typeof fn !== 'function') {
    return Object.freeze({ ...plan, applied: false, activation_performed: false, reason: 'NO_EXECUTOR' });
  }
  const result = await fn(plan);
  const activating = !NON_ACTIVATING_COUNTERMEASURES.has(plan.countermeasure);
  if (!completedLifeAction(result, activating)) {
    return Object.freeze({ ...plan, applied: false, activation_performed: false,
      ...(plan.countermeasure === 'ROLLBACK_WORKER' && result?.rollback_performed === true ? { rollback_performed: true } : {}),
      reason: String(result?.code || 'EXECUTOR_FAILED') });
  }
  return Object.freeze({ ...plan, applied: true, activation_performed: activating });
}

export function actionsRelayDecision({ workerUp = true, companionOnline = false } = {}) {
  if (workerUp === true) return Object.freeze({ run: false, status: 'STANDBY_NOT_NEEDED', activation_performed: false });
  if (companionOnline === true) return Object.freeze({ run: false, status: 'PC_HAS_PRIORITY', activation_performed: false });
  return Object.freeze({
    run: true,
    status: 'ACTIONS_RELAY_DUE',
    limit: 'CODE_ONLY_NO_D1',
    live_test: 'REQUIRED',
    activation_performed: false,
  });
}

export const CORE_BRICKS = Object.freeze({
  cloudflare: Object.freeze({ layer: 'runtime', label: 'Runtime Cloudflare' }),
  github: Object.freeze({ layer: 'source_control', label: 'Code GitHub' }),
  model: Object.freeze({ layer: 'ai', label: 'Modele' }),
});

export function planCoreMigration({ part, replacementReady = false } = {}) {
  const key = String(part || '').trim().toLowerCase();
  if (!Object.hasOwn(CORE_BRICKS, key)) fail('CORE_BRICK_UNKNOWN');
  const brick = CORE_BRICKS[key];
  if (replacementReady !== true) {
    return Object.freeze({
      part: String(part).trim().toLowerCase(),
      layer: brick.layer,
      status: 'MIGRATION_BLOCKED',
      countermeasure: 'KEEP_SOURCE',
      steps: Object.freeze([]),
      automatic: false,
      activation_performed: false,
    });
  }
  return Object.freeze({
    part: String(part).trim().toLowerCase(),
    layer: brick.layer,
    label: brick.label,
    status: 'MIGRATION_PLANNED',
    countermeasure: 'MIGRATE_TO_PROVEN_REPLACEMENT',
    steps: Object.freeze(['EXPORT', 'IMPORT_ON_TARGET', 'SMOKE', 'ACTIVATE', 'ROLLBACK_IF_SMOKE_FAILS']),
    automatic: false,
    activation_performed: false,
  });
}

export async function applyCoreMigration({ part, replacementReady = false, ownerApproved = false, migrate } = {}) {
  const plan = planCoreMigration({ part, replacementReady });
  if (plan.status !== 'MIGRATION_PLANNED') {
    return Object.freeze({ ...plan, applied: true, activation_performed: false });
  }
  // Readiness only permits a plan; a live switch needs separate owner approval.
  if (ownerApproved !== true) {
    return Object.freeze({ ...plan, applied: false, activation_performed: false, reason: 'OWNER_APPROVAL_REQUIRED' });
  }
  if (typeof migrate !== 'function') {
    return Object.freeze({ ...plan, applied: false, activation_performed: false, reason: 'NO_EXECUTOR' });
  }
  const result = await migrate(plan);
  if (!completedLifeAction(result)) {
    return Object.freeze({ ...plan, applied: false, activation_performed: false, reason: String(result?.code || 'EXECUTOR_FAILED') });
  }
  return Object.freeze({ ...plan, applied: true, activation_performed: true });
}

