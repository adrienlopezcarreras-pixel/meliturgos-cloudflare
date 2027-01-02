import { flattenRoadmap } from '../roadmap/master-roadmap.js';

const DEFAULT_EXPORT_LIMIT = 10000;
const MAX_EXPORT_LIMIT = 25000;
const SECRET_KEY = /(?:secret|token|password|authorization|cookie|credential|private[_-]?key|api[_-]?key|recovery[_-]?code)/i;
const SECRET_VALUE = /(?:bearer\s+[A-Za-z0-9._~+\/-]{8,}|\bsk-[A-Za-z0-9_-]{8,}|\bgh[pousr]_[A-Za-z0-9]{12,})/i;

function sanitizeRecoveryValue(value, depth = 0) {
  if (depth > 8) return '[TRUNCATED]';
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return SECRET_VALUE.test(value) ? '[REDACTED]' : value;
  if (Array.isArray(value)) return value.map(item => sanitizeRecoveryValue(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEY.test(key)) out[key] = '[REDACTED]';
      else if (typeof item === 'string' && (/_json$/i.test(key) || /^\s*[\[{]/.test(item) && key === 'metadata')) {
        try { out[key] = JSON.stringify(sanitizeRecoveryValue(JSON.parse(item), depth + 1)); }
        catch { out[key] = '[REDACTED]'; }
      } else out[key] = sanitizeRecoveryValue(item, depth + 1);
    }
    return out;
  }
  return String(value);
}

const REQUIRED = new Set(['memories', 'conversations', 'archive_messages']);

async function readTable(db, table, limit, coverage) {
  if (!db?.prepare) throw new Error('SHARDVAULT_DB_REQUIRED');
  const pageSize = Math.max(1, Math.min(1000, Math.trunc(Number(limit)) || DEFAULT_EXPORT_LIMIT));
  const rows = [];
  let cursor = null;
  try {
    for (;;) {
      const size = Math.min(pageSize, MAX_EXPORT_LIMIT + 1 - rows.length);
      const statement = db.prepare(`SELECT CAST(rowid AS TEXT) AS __shardvault_cursor, * FROM ${table}
        ${cursor === null ? '' : 'WHERE rowid > CAST(? AS INTEGER)'} ORDER BY rowid LIMIT ?`);
      const result = await (cursor === null ? statement.bind(size) : statement.bind(cursor, size)).all();
      if (result?.success === false || !Array.isArray(result?.results) || result.results.length > size) throw new Error('SHARDVAULT_READ_FAILED');
      for (const resultRow of result.results) {
        const { __shardvault_cursor: next, ...row } = resultRow;
        if (typeof next !== 'string' || !/^-?(0|[1-9]\d*)$/.test(next) || (cursor !== null && BigInt(next) <= BigInt(cursor))) {
          throw new Error('SHARDVAULT_READ_FAILED');
        }
        cursor = next;
        rows.push(row);
      }
      if (rows.length > MAX_EXPORT_LIMIT) throw new Error('SHARDVAULT_TABLE_LIMIT');
      if (result.results.length < size) break;
    }
  } catch (error) {
    if (!REQUIRED.has(table) && rows.length === 0 && /no such table/i.test(error?.message)) {
      coverage[table] = {state:'ABSENT_OPTIONAL', total:null};
      return [];
    }
    const code = error?.message === 'SHARDVAULT_TABLE_LIMIT' ? error.message : 'SHARDVAULT_READ_FAILED';
    throw Object.assign(new Error(code), {code, table});
  }
  coverage[table] = {state:'READ', total:rows.length};
  return rows;
}

export async function buildShardVaultMemoryPayload(env, { now = new Date(), limit = DEFAULT_EXPORT_LIMIT } = {}) {
  const date = now instanceof Date ? now : new Date(now ?? Date.now());
  if (Number.isNaN(date.getTime())) throw new TypeError('INVALID_SHARDVAULT_EXPORT_DATE');

  const coverage = {};
  const safeRows = (db, table, size) => readTable(db, table, size, coverage);
  const [
    memories,
    conversations,
    archiveMessages,
    automations,
    automationRuns,
    devJobs,
    devBridgeState,
    mentorLessons,
    capabilityWatchState,
    timelineEvents,
    skillRegistrySnapshots,
    pluginVersions,
    pluginActiveVersions,
    pluginActivationHistory,
  ] = await Promise.all([
    safeRows(env?.DB, 'memories', limit),
    safeRows(env?.DB, 'conversations', limit),
    safeRows(env?.DB, 'archive_messages', limit),
    safeRows(env?.DB, 'automations', limit),
    safeRows(env?.DB, 'automation_runs', limit),
    safeRows(env?.DB, 'dev_jobs', limit),
    safeRows(env?.DB, 'dev_bridge_state', limit),
    safeRows(env?.DB, 'mentor_lessons', limit),
    safeRows(env?.DB, 'capability_watch_state', limit),
    safeRows(env?.DB, 'timeline_events', limit),
    safeRows(env?.DB, 'mel_skill_registry_snapshots', limit),
    safeRows(env?.DB, 'plugin_versions', limit),
    safeRows(env?.DB, 'plugin_active_versions', limit),
    safeRows(env?.DB, 'plugin_activation_history', limit),
  ]);

  const roadmap = flattenRoadmap().map(row => ({
    id: row.id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    phase: row.phase,
    next: row.next,
  }));

  const recoveryState = sanitizeRecoveryValue({
    automations,
    automation_runs: automationRuns,
    dev_jobs: devJobs,
    dev_bridge_state: devBridgeState,
    mentor_lessons: mentorLessons,
    capability_watch_state: capabilityWatchState,
    timeline_events: timelineEvents,
    skill_registry_snapshots: skillRegistrySnapshots,
    plugin_versions: pluginVersions,
    plugin_active_versions: pluginActiveVersions,
    plugin_activation_history: pluginActivationHistory,
    roadmap,
  });

  return {
    format: 'meliturgos-shardvault-memory-export',
    version: 2,
    exported_at: date.toISOString(),
    owner: String(env?.MELITURGOS_USER || ''),
    memories: sanitizeRecoveryValue(memories),
    conversations: sanitizeRecoveryValue(conversations),
    archive_messages: sanitizeRecoveryValue(archiveMessages),
    recovery_state: recoveryState,
    coverage: {tables:coverage, max_rows_per_table:MAX_EXPORT_LIMIT, consistency:'PAGED_NON_TRANSACTIONAL'},
    policy: {
      memory_candidates: 'EXCLUDED_PENDING_STATE_NOT_RESTORED',
      memory_recovery: 'Rebuild eligible candidates from archive_messages via syncToMemory. Review state and non-archived candidates require a separate D1 backup.',
      credential_tables_included: false,
      structured_secret_fields_redacted: true,
      secret_shaped_values_redacted: true,
      oauth_tokens_included: false,
      api_credentials_included: false,
      regeneration_role: 'STATE_AND_CONTROL_PLANE_RECOVERY',
    },
    counts: {
      memories: memories.length,
      conversations: conversations.length,
      archive_messages: archiveMessages.length,
      automations: automations.length,
      automation_runs: automationRuns.length,
      dev_jobs: devJobs.length,
      dev_bridge_state: devBridgeState.length,
      mentor_lessons: mentorLessons.length,
      capability_watch_state: capabilityWatchState.length,
      timeline_events: timelineEvents.length,
      skill_registry_snapshots: skillRegistrySnapshots.length,
      plugin_versions: pluginVersions.length,
      plugin_active_versions: pluginActiveVersions.length,
      plugin_activation_history: pluginActivationHistory.length,
      roadmap: roadmap.length,
    },
  };
}
