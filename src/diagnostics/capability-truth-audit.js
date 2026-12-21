import { ISOLATED_CONTRACT_SAMPLES, matchesIsolatedContract } from './isolated-contract-samples.js';
import { createPortableMemorySnapshot } from '../memory/portable-export.js';

async function sampleRead(runtime, context, id, input = {}) {
  const result = await runtime.bus.execute(id, input, {
    owner: context?.owner || 'capability-audit',
    permissions: context?.permissions || [],
    requestId: context?.requestId || crypto.randomUUID(),
  });
  return result;
}

function firstArray(value, ...paths) {
  if (Array.isArray(value)) return value;
  for (const path of paths) {
    if (!path) continue;
    let cursor = value;
    for (const key of path.split('.')) cursor = cursor?.[key];
    if (Array.isArray(cursor)) return cursor;
  }
  return [];
}

function auditPcmWav() {
  const sampleRate = 8000;
  const frames = 64;
  const bytes = new Uint8Array(44 + frames * 2);
  const view = new DataView(bytes.buffer);
  const write = (offset, text) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  write(0, 'RIFF');
  view.setUint32(4, 36 + frames * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i += 1) view.setInt16(44 + i * 2, Math.round(Math.sin((Math.PI * 2 * 440 * i) / sampleRate) * 8000), true);
  return bytes;
}

function auditPatrimonyExport() {
  const tables = ['evolution_ledger', 'conversations', 'dev_jobs'].map(name => ({
    name,
    schema: `CREATE TABLE ${name}(id TEXT)`,
    rowCount: 0,
    rows: [],
  }));
  return { type: 'MEL_D1_LOGICAL_EXPORT_V1', tableCount: tables.length, tables };
}

const SAFE_SAMPLES = Object.freeze({
  ...ISOLATED_CONTRACT_SAMPLES,
  echo: { value: 'capability-audit' },
  // Pure provider-neutral dry-run: all adapters and contracts are invented
  // in-memory. No provider is called, nothing is migrated or activated.
  'portability.escape.plan': {
    manifest: {
      schema: 'mel.provider-neutral-bundle.v1',
      generated_at: '2026-10-14T00:00:00.000Z',
      source: { branch: 'audit-fixture', commit: 'no-production-sha' },
      contracts: [
        { id: 'ai', version: '1' },
        { id: 'storage', version: '1' },
        { id: 'runtime', version: '1' },
      ],
      artifacts: [],
      adapters: [
        { id: 'ai-local', contract_id: 'ai', provider: 'fixture-local', optional: true },
        { id: 'ai-alt', contract_id: 'ai', provider: 'fixture-alt', optional: true },
        { id: 'storage-local', contract_id: 'storage', provider: 'fixture-local', optional: true },
        { id: 'storage-alt', contract_id: 'storage', provider: 'fixture-alt', optional: true },
        { id: 'runtime-local', contract_id: 'runtime', provider: 'fixture-local', optional: true },
        { id: 'runtime-alt', contract_id: 'runtime', provider: 'fixture-alt', optional: true },
      ],
    },
    layers: {
      ai: { contract_ids: ['ai'], current_adapter_ids: ['ai-local'] },
      storage: { contract_ids: ['storage'], current_adapter_ids: ['storage-local'] },
      runtime: { contract_ids: ['runtime'], current_adapter_ids: ['runtime-local'] },
    },
  },
  'roadmap.read': {},
  'system.bindings': {},
  'chatgpt.archive.preview': { archive: { conversations: [] } },
  'capability.audit': { deep: false },
  'code.read': { path: 'package.json' },
  'code.search': { query: 'MELITURGOS' },
  'code.integrity': { paths: ['src/index.js', 'src/api/native-chat.js', 'package.json'] },
  'conversation.list': {},
  'rag.search': { query: 'MELITURGOS', limit: 1 },
  'autonomy.status': {},
  // Read-only, bounded D1 introspection: never invoke autonomy.tick/resume,
  // even when the scheduler is paused or the local Companion is offline.
  'autonomy.bridge.status': { limit: 1 },
  'autonomy.activity': { limit: 1 },
  'mentor.recent': { limit: 1 },
  'evolution.gap.detect': { goal: 'rechercher des informations récentes sur le web', threshold: 2 },
  'evolution.module.propose': { goal: 'prévisualiser une capacité locale de diagnostic sans écrire ni activer de code', threshold: 2 },
  // Plugin proposal is a pure manifest preview, not an external plugin install.
  'evolution.plugin.propose': { goal: 'prévisualiser un plugin de diagnostic local sans accès réseau ni modification', threshold: 2 },
  'device.policy.preview': { deviceId: 'audit-preview', capabilities: ['status.read'], action: 'status.read', ownerApproved: false, ownerShutdown: false, adapter: 'audit-preview' },
  'web.research': { query: 'Cloudflare Workers documentation', depth: 1 },

  // Bounded read-only production probes. These samples intentionally avoid
  // mutations and use tiny result windows so the persistent stress can prove
  // real execution instead of stopping at contract inspection.
  'github.repository.read': {},
  'github.actions.runs.read': { limit: 1 },
  'cloudflare.workers.read': {},
  'cloudflare.deployments.read': { script: 'meliturgos', limit: 1 },
  'gmail.messages.search': { query: 'newer_than:1d', limit: 1 },
  'calendar.events.read': { limit: 1 },
  'tasks.tasklists.read': { limit: 1 },
  'mail.messages.search': { limit: 1 },
  'files.list': { limit: 1 },
  'files.search': { query: 'mel', limit: 1 },
  'drive.files.list': { limit: 1 },
  'drive.files.search': { query: 'mel', limit: 1 },
  'roadmap.human-actions-required': {},
  'system.integrity': {},
  'system.maturity': {},
  'chatgpt.history.search': { query: 'MELITURGOS', limit: 1 },
  'computer.status': {},
  'work.plan.list': { limit: 1 },
  // Real low-risk Work metadata reads. Read-only even on a virgin D1 store:
  // no CREATE TABLE in the listing handlers.
  'work.list': { limit: 1 },
  'work.open': { limit: 1 },
  'conversation.quality.recent': { limit: 1 },
  'openloop.due': { limit: 1 },
  'timeline.list': { limit: 1 },
  'project.list': { limit: 1 },
  'decision.list': { limit: 1 },
  'lesson.list': { limit: 1 },
  'skill.list': { active_only: true },
  'skill.snapshot.export': {},
  'self.audit.status': {},
  'memory.status': {},
  // Cryptographically valid empty snapshot, generated only in memory.
  // Never inspect an actual owner's exported memories during this probe.
  'memory.export.verify': async () => createPortableMemorySnapshot({
    owner: 'audit-fixture',
    memories: [], conversations: [], archive_messages: [],
    source_counts: { memories: 0, conversations: 0, archive_messages: 0 },
    exportedAt: '2026-10-14T00:00:00.000Z',
  }),
  'memory.retrieve': { query: 'MELITURGOS', limit: 1, semantic: false },
  'memory.consolidate': { limit: 1 },
  'knowledge.search': { query: 'MELITURGOS', limit: 1 },
  'evolution.ledger.list': { limit: 1 },
  // A fixed limit of 50 returns {ok:false, code:LIMIT_EXCEEDED} for a healthy
  // ledger of 51+ rows, which was previously misclassified as runtime failure.
  // Probe COUNT cheaply with a one-entry cap; never claim a long ledger was
  // fully cryptographically checked by a short bounded stress sample.
  'evolution.ledger.verify': async ({ runtime, context }) => {
    const head = await sampleRead(runtime, context, 'evolution.ledger.verify', { limit: 1 });
    if (head?.ok === true && Number(head?.count) <= 1) return { limit: 1 };
    if (head?.code !== 'EVOLUTION_LEDGER_VERIFY_LIMIT_EXCEEDED') {
      // For zero/one row, the count probe already checked the full chain.
      // A corrupted short ledger MUST still be executed and classified as
      // failed, not converted into an unverified-but-harmless fixture.
      const count=Number(head?.count);
      return Number.isSafeInteger(count) && count >= 0 && count <= 1
        ? { limit: 1 }
        : undefined;
    }
    const count = Number(head?.count);
    return Number.isSafeInteger(count) && count > 1 && count <= 50
      ? { limit: count }
      : undefined;
  },
  'resilience.recovery.drill.latest': {},
  'resilience.cold-standby.prepare.latest': {},
  // One public column, one row. Never an unbounded table dump.
  'd1.read': async ({ runtime, context }) => {
    const listed = await sampleRead(runtime, context, 'd1.schema', {});
    const table = firstArray(listed, 'tables')[0];
    if (!table) return undefined;
    const detail = await sampleRead(runtime, context, 'd1.schema', { table: String(table) });
    const column = firstArray(detail, 'columns')[0]?.name;
    return column ? { table: String(table), columns: [String(column)], limit: 1 } : undefined;
  },
  // Read one existing relay job. Do not enqueue a dispatch just to have an id.
  'github.actions.workflow.dispatch.status': async ({ runtime, context }) => {
    let listed;
    try {
      listed = await sampleRead(runtime, context, 'd1.read', {
        table: 'github_action_relay_jobs',
        columns: ['id'],
        limit: 1,
      });
    } catch (error) {
      if (error?.code === 'D1_TABLE_NOT_FOUND') return undefined;
      throw error;
    }
    const id = listed?.rows?.[0]?.id;
    return typeof id === 'string' && /^gh-relay-[A-Za-z0-9-]+$/.test(id) ? { job_id: id } : undefined;
  },
  'media.audio.analyze': { bytes: auditPcmWav() },
  'media.music.analyze': { bytes: auditPcmWav() },
  'melwork.practice': { kind: 'writing' },
  'melwork.compute.chunk': { start: 1, count: 8 },
  // A conversation id that is not an owner thread. The read returns no rows
  // when that thread does not exist; it does not create one.
  'device.sync': { deviceId: 'stress-probe-device', conversationId: 'stress-probe-conversation' },
  'backup.patrimony.compare': { before: auditPatrimonyExport(), after: auditPatrimonyExport() },
  'event.list': { limit: 1 },
  'self.state': {},
  'presentation.layout.plan': { kind: 'chat' },
  'work.plan': {
    goal: 'Audit borné sans effet de bord',
    steps: [{ id: 'step-1', title: 'Lire la roadmap', capability: 'roadmap.read', input: {}, dependsOn: [], idempotent: true }],
  },

  // Dynamic read-only fixtures: derive a real identifier from a bounded list
  // instead of inventing IDs that would create false runtime failures.
  'gmail.messages.read': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'gmail.messages.search', { query: 'newer_than:30d', limit: 1 });
    const id = firstArray(result, 'messages')[0]?.id;
    return id ? { message_id: String(id) } : undefined;
  },
  'tasks.tasks.read': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'tasks.tasklists.read', { limit: 1 });
    const id = firstArray(result, 'tasklists')[0]?.id;
    return id ? { tasklist_id: String(id), limit: 1 } : undefined;
  },
  'mail.messages.read': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'mail.messages.search', { limit: 1 });
    const id = firstArray(result, 'messages')[0]?.id;
    return id ? { message_id: String(id) } : undefined;
  },
  'files.read': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'files.list', { limit: 1 });
    const id = firstArray(result, 'files')[0]?.id;
    return id ? { file_id: String(id), include_content: false } : undefined;
  },
  'drive.files.read': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'drive.files.list', { limit: 1 });
    const id = firstArray(result, 'files')[0]?.id;
    return id ? { file_id: String(id), include_content: false } : undefined;
  },
  'timeline.get': async ({ runtime, context }) => {
    const rows = await sampleRead(runtime, context, 'timeline.list', { limit: 1 });
    const id = firstArray(rows, '')[0]?.event_id;
    return id ? { event_id: String(id) } : undefined;
  },
  'project.get': async ({ runtime, context }) => {
    const rows = await sampleRead(runtime, context, 'project.list', { limit: 1 });
    const id = firstArray(rows, '')[0]?.project_id;
    return id ? { project_id: String(id) } : undefined;
  },
  'decision.get': async ({ runtime, context }) => {
    const rows = await sampleRead(runtime, context, 'decision.list', { limit: 1 });
    const id = firstArray(rows, '')[0]?.decision_id;
    return id ? { decision_id: String(id) } : undefined;
  },
  'lesson.get': async ({ runtime, context }) => {
    const rows = await sampleRead(runtime, context, 'lesson.list', { limit: 1 });
    const id = firstArray(rows, '')[0]?.lesson_id;
    return id ? { lesson_id: String(id) } : undefined;
  },
  'event.get': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'event.list', { limit: 1 });
    const id = firstArray(result, 'events', 'items')[0]?.event_id;
    return id ? { event_id: String(id) } : undefined;
  },
  'skill.resolve': async ({ runtime, context }) => {
    const rows = await sampleRead(runtime, context, 'skill.list', { active_only: true });
    const row = firstArray(rows, '')[0];
    return row?.skill_id ? { skill_id: String(row.skill_id), version: row.version ? String(row.version) : undefined } : undefined;
  },
  'skill.history': async ({ runtime, context }) => {
    const rows = await sampleRead(runtime, context, 'skill.list', { active_only: true });
    const row = firstArray(rows, '')[0];
    return row?.skill_id ? { skill_id: String(row.skill_id) } : undefined;
  },
  // These are read-only and use an actual Work DAG id, never a fabricated
  // placeholder. A virgin store yields NO_RUNTIME_FIXTURE, not fake success.
  'work.status': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'work.list', { limit: 1 });
    const id = firstArray(result, 'work')[0]?.id;
    return id ? { id: String(id) } : undefined;
  },
  'work.artifacts': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'work.list', { limit: 1 });
    const id = firstArray(result, 'work')[0]?.id;
    return id ? { id: String(id) } : undefined;
  },
  'work.plan.get': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'work.plan.list', { limit: 1 });
    const id = firstArray(result, 'plans')[0]?.id;
    return id ? { id: String(id) } : undefined;
  },
  'work.plan.history': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'work.plan.list', { limit: 1 });
    const id = firstArray(result, 'plans')[0]?.id;
    return id ? { id: String(id), limit: 1 } : undefined;
  },
  'conversation.get': async ({ runtime, context }) => {
    const rows = await sampleRead(runtime, context, 'conversation.list', {});
    const row = firstArray(rows, '')[0];
    return row?.id ? { id: String(row.id) } : undefined;
  },
  'conversation.messages.list': async ({ runtime, context }) => {
    const rows = await sampleRead(runtime, context, 'conversation.list', {});
    const row = firstArray(rows, '')[0];
    return row?.id ? { conversationId: String(row.id) } : undefined;
  },
  'knowledge.file.read': async ({ runtime, context }) => {
    const result = await sampleRead(runtime, context, 'knowledge.search', { query: 'MELITURGOS', limit: 1 });
    const row = firstArray(result, 'artifacts')[0];
    return row?.id ? { id: String(row.id) } : row?.filename ? { filename: String(row.filename) } : undefined;
  },
  'context.queue.verify': {},
  'lora.continuous-training.verify': {},
  'wordpress.public-boundary.verify': {},
  'connectors.installable-catalog.verify': {},
  'voice.wake-phrase.verify': {},
  'avatar.motion.verify': {},
  'avatar.lipsync.verify': {},
  'avatar.identity.verify': {},
  'pwa.manifest.verify': {},
  'android.companion-protocol.verify': {},
  'android.release-protocol.verify': {},
  'windows.companion-selection.verify': {},
  'device.power-confirmation.verify': {},
  'device.wake-on-lan.verify': {},
  'security.secret-harvest.verify': {},
  'sovereignty.regeneration.verify': {},
  'lora.daily-trace.verify': {},
  'ui.control-center.verify': {},
  'ui.home-minimal.verify': {},
  'ui.touch-avatar.verify': {},
  'ui.favicon.verify': {},
  'ui.file-paste.verify': {},
  'migration.gen1-contract.verify': {},
  'release.smoke-contract.verify': {},
});

// Automatic deep audits must be zero-added-cost by proof, not assumption.
// This includes obvious external/provider calls and reads backed by metered
// Cloudflare resources such as D1. A capability in this set may still be
// executed when the caller explicitly supplies its exact id in
// zeroCostCapabilityIds for the current run.
const COST_SENSITIVE_CAPABILITIES = new Set([
  'augmentio.fanout',
  'model.council',
  'council.state-of-play',
  'evolution.preflight',
  'work.plan.generate',
  'media.audio.transcribe',
  // Provider-backed analysis must be both explicitly sampled and cost-approved.
  'media.image.analyze',
  'media.video.analyze',
  'evolution.enqueue',
  'web.research',
  'github.repository.read',
  'github.actions.runs.read',
  'code.read',
  'code.search',
  'code.integrity',
  'conversation.list',
  'rag.search',
  'autonomy.status',
  'mentor.recent',

  // Live external connectors are proved by the exact-SHA platform/connections
  // production gates. The persistent global stress must inventory them
  // truthfully without reissuing network calls that can outlive a Worker
  // waitUntil and turn the global proof into a duplicate integration test.
  'cloudflare.workers.read',
  'cloudflare.deployments.read',
  'gmail.messages.search',
  'gmail.messages.read',
  'calendar.events.read',
  'tasks.tasklists.read',
  'tasks.tasks.read',
  'mail.messages.search',
  'mail.messages.read',
  'files.list',
  'files.search',
  'files.read',
  'drive.files.list',
  'drive.files.search',
  'drive.files.read',
]);

// Some bounded inputs discover a real ID via a second capability. Approval
// for the final read cannot authorize that discovery, or the reverse.
const SAMPLE_COST_DEPENDENCIES = new Map([
  ['conversation.get', 'conversation.list'],
  ['conversation.messages.list', 'conversation.list'],
  ['gmail.messages.read', 'gmail.messages.search'],
  ['mail.messages.read', 'mail.messages.search'],
  ['tasks.tasks.read', 'tasks.tasklists.read'],
  ['files.read', 'files.list'],
  ['drive.files.read', 'drive.files.list'],
]);

function costAllowed(id, sample, provenZeroCost) {
  if (COST_SENSITIVE_CAPABILITIES.has(id) && !provenZeroCost.has(id)) return false;
  // The self-state handler always invokes both reads, even with static input.
  if (id === 'self.state') return provenZeroCost.has('code.integrity') && provenZeroCost.has('autonomy.status');
  const dependency = SAMPLE_COST_DEPENDENCIES.get(id);
  return !dependency || typeof sample !== 'function' || provenZeroCost.has(dependency);
}

// Recovery drills and standby preparation explicitly require owner approval in
// their own input contracts. An unattended audit must not try to forge this.
const OWNER_APPROVAL_SENSITIVE_CAPABILITIES = new Set([
  'resilience.recovery.drill.latest',
  'resilience.cold-standby.prepare.latest',
]);

const DECLARED_IMPLEMENTATION_STATUSES = new Set([
  'IMPLEMENTED',
  'PARTIAL',
  'STUB',
  'NOT_IMPLEMENTED',
]);

export function declaredImplementationStatus(record) {
  const raw = String(record?.implementation_status || '').trim().toUpperCase();
  return DECLARED_IMPLEMENTATION_STATUSES.has(raw) ? raw : null;
}

/**
 * Single source of truth for capability claims exposed to diagnostics and chat.
 * A HEALTHY registration without a current execution proof stays explicitly
 * EXISTANT_NON_TESTE; only a successful execution may become EXISTANT_ET_TESTE.
 */
export function classifyCapabilityTruth(record, execution = null) {
  const declared = declaredImplementationStatus(record);
  if (declared === 'STUB') return 'STUB';
  if (declared === 'NOT_IMPLEMENTED') return 'NOT_IMPLEMENTED';
  if (record?.enabled === false) return 'BLOCKED';
  if (String(record?.health || '').toUpperCase() === 'UNAVAILABLE') return 'BLOCKED_EXTERNAL';
  if (execution?.ok) return 'EXISTANT_ET_TESTE';
  if (execution && !execution.ok) return 'EXISTANT_MAIS_ECHEC_RUNTIME';
  if (declared === 'PARTIAL') return 'PARTIEL';
  const health = String(record?.health || '').toUpperCase();
  if (health === 'HEALTHY') return 'EXISTANT_NON_TESTE';
  if (health === 'DEGRADED') return 'PARTIEL';
  return 'EXISTANT_NON_TESTE';
}

// These controls can alter durable state, schedule work, or run migrations.
// Deep runtime auditing must never invoke them automatically even when a
// future registry entry accidentally marks one LOW and supplies a sample.
const EXPLICIT_ONLY_AUDIT_CAPABILITIES = new Set([
  'autonomy.pause',
  'autonomy.resume',
  'autonomy.tick',
  'conversation.audit',
  'openloop.capture',
  'work.plan.sync',
  'self.audit.run',
]);

const STRICT_MUTATION = /(?:^|\.)(?:send|delete|write|create|dispatch|deploy|enqueue|pause|resume|tick|capture|update|drop|purge|reset)$/i;

function autoExecutionBlockReason({ deep, record, sample, declared, costApproved }) {
  if (!deep) return null;
  if (declared === 'STUB' || declared === 'NOT_IMPLEMENTED') return 'DECLARED_NON_EXECUTABLE';
  if (record?.enabled === false) return 'DISABLED';
  if (record?.risk !== 'LOW') return 'RISK_NOT_LOW';
  if (EXPLICIT_ONLY_AUDIT_CAPABILITIES.has(record?.id)) return 'REQUIRES_EXPLICIT_INVOCATION';
  if (record?.approval?.required === true || OWNER_APPROVAL_SENSITIVE_CAPABILITIES.has(record?.id)) return 'OWNER_APPROVAL_REQUIRED';
  if (STRICT_MUTATION.test(String(record?.id || ''))) return 'STRICT_MUTATION_REFUSED';
  const health = String(record?.health || '').toUpperCase();
  if (['UNAVAILABLE','OFFLINE','DISABLED','BLOCKED','DOWN','BROKEN','ERROR','FAILED','FAIL','UNHEALTHY'].includes(health)) return 'HEALTH_UNAVAILABLE';
  if (record?.health_refresh_verified === false) return 'HEALTH_REFRESH_UNVERIFIED';
  if (!costApproved) return 'UNKNOWN_OR_EXTERNAL_COST';
  // Missing input is not a runnable smoke sample. Fabricating {} produced
  // IMAGE_INPUT_REQUIRED / VIDEO_INPUT_REQUIRED false runtime failures.
  if (sample === undefined) return 'NO_BOUNDED_SAMPLE';
  return null;
}

export function strictVerdict(rows) {
  const failed = rows.filter(row => row.truth_status === 'EXISTANT_MAIS_ECHEC_RUNTIME').map(row => row.id);
  const untested = rows.filter(row => row.truth_status === 'EXISTANT_NON_TESTE').map(row => row.id);
  return {
    passed: failed.length === 0 && untested.length === 0,
    failed,
    untested,
  };
}

/**
 * Truthful audit of every registered MEL capability.
 * LOW-risk capabilities with a bounded sample are executed when deep=true,
 * except capabilities that may cross an external/provider or metered-runtime
 * cost boundary. Those remain fail-closed unless the caller explicitly proves
 * that exact capability is zero-added-cost for the current run through
 * zeroCostCapabilityIds.
 * The same gate applies to dynamic health probes: an unapproved provider or
 * metered-runtime path is inventoried from its registered state without
 * contacting that resource.
 * Explicit STUB / NOT_IMPLEMENTED records are never executed by the audit and
 * cannot masquerade as healthy-but-untested merely because a handler exists.
 * MEDIUM/HIGH or mutating capabilities are never auto-executed here; they are
 * still inventoried and reported with their real health/status and an explicit
 * auto_execution_blocked reason whenever deep execution was requested.
 */
export async function auditRuntimeCapabilities(runtime, {
  deep = false,
  strict = false,
  context = {},
  samples = SAFE_SAMPLES,
  zeroCostCapabilityIds = [],
  onProgress = null,
  executionTimeoutMs = 15_000,
  healthTimeoutMs = 4_000,
  startIndex = 0,
  maxRecords = null,
  recordIds = null,
} = {}) {
  if (!runtime?.bus) throw new TypeError('CAPABILITY_BUS_REQUIRED');

  const provenZeroCost = new Set(
    Array.isArray(zeroCostCapabilityIds)
      ? zeroCostCapabilityIds.map(value => String(value))
      : []
  );

  const allRecords = runtime.bus.list();
  // A durable caller supplies the canonical job-specific order. Filtering
  // the current registry would silently shift its numeric checkpoint whenever
  // capabilities are added/reordered between Worker deployments.
  const orderedIds = Array.isArray(recordIds)
    ? [...new Set(recordIds.map(value => String(value)))]
    : null;
  const byId = orderedIds ? new Map(allRecords.map(record => [String(record.id), record])) : null;
  const recordUniverse = orderedIds
    ? orderedIds.map(id => byId.get(id))
    : allRecords;
  const totalRecords = recordUniverse.length;
  const rangeStart = Math.max(0, Math.min(totalRecords, Number(startIndex) || 0));
  const requestedMax = maxRecords == null ? null : Math.max(0, Number(maxRecords) || 0);
  const rangeEnd = requestedMax == null
    ? totalRecords
    : Math.min(totalRecords, rangeStart + requestedMax);
  // Old receipts retain their original positions even after a deployment
  // removes an ID. A missing target in this batch invalidates the run.
  let records = recordUniverse.slice(rangeStart, rangeEnd);
  if (records.some(record => !record)) {
    const code = 'CAPABILITY_STRESS_REGISTRY_CHANGED';
    throw Object.assign(new Error(code), { code });
  }
  if (typeof runtime.bus.refreshHealth === 'function') {
    const healthDeadlineMs = Math.max(20, Math.min(60_000, Number(healthTimeoutMs) || 4_000));
    const healthConcurrency = 8;
    const refreshed = new Array(records.length);
    for (let offset = 0; offset < records.length; offset += healthConcurrency) {
      await Promise.all(records.slice(offset, offset + healthConcurrency).map(async (record, localIndex) => {
        const index = offset + localIndex;
        if ((Object.hasOwn(ISOLATED_CONTRACT_SAMPLES, record.id)
            && !matchesIsolatedContract(record, samples?.[record.id]))
            || !costAllowed(record.id, samples?.[record.id], provenZeroCost)) {
          refreshed[index] = { ...record, health_refresh_verified: null };
          return;
        }
        let timer;
        try {
          const observed = await Promise.race([
            runtime.bus.refreshHealth(record.id),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(Object.assign(
                new Error('CAPABILITY_AUDIT_HEALTH_TIMEOUT'),
                { code: 'CAPABILITY_AUDIT_HEALTH_TIMEOUT' },
              )), healthDeadlineMs);
            }),
          ]).finally(() => clearTimeout(timer));
          if (!observed || typeof observed !== 'object' || typeof observed.health !== 'string'
              || (observed.id != null && String(observed.id) !== String(record.id))) {
            throw Object.assign(new Error('CAPABILITY_AUDIT_HEALTH_RESULT_INVALID'), {
              code: 'CAPABILITY_AUDIT_HEALTH_RESULT_INVALID',
            });
          }
          refreshed[index] = { ...record, ...observed, health_refresh_verified: true };
        } catch (error) {
          // A failed refresh cannot substantiate a previously HEALTHY registration.
          // Keep approval-protected operations protected; never convert unknown
          // availability into a green status just because a stale record was green.
          const code = String(error?.code || error?.message || 'CAPABILITY_AUDIT_HEALTH_REFRESH_FAILED')
            .replace(/[^A-Za-z0-9_]/g, '_').slice(0, 120);
          // An unsuccessful health probe must never upgrade UNAVAILABLE or
          // any other hard error into merely DEGRADED. Keep the last known
          // blocking state, and prevent deep execution even for stale HEALTHY.
          const previous = String(record?.health || '').toUpperCase();
          const blocking = new Set([
            'UNAVAILABLE','OFFLINE','DISABLED','BLOCKED','DOWN','BROKEN',
            'ERROR','FAILED','FAIL','UNHEALTHY',
          ]);
          refreshed[index] = {
            ...record,
            health: previous === 'PROTECTED' || blocking.has(previous) ? previous : 'DEGRADED',
            health_detail: code,
            health_refresh_verified: false,
          };
        }
      }));
    }
    records = refreshed;
  }

  const rows = [];
  const progress = typeof onProgress === 'function' ? onProgress : null;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    let execution = null;
    let contract = null;
    if (typeof runtime.bus.contract === 'function') {
      try { contract = runtime.bus.contract(record.id); }
      catch { contract = { valid:false, inspection_error:true }; }
    }
    let sample = samples?.[record.id];
    const declared = declaredImplementationStatus(record);
    const declaredNonExecutable = declared === 'STUB' || declared === 'NOT_IMPLEMENTED';
    const costApproved = costAllowed(record.id, sample, provenZeroCost);
    let blockedReason = autoExecutionBlockReason({
      deep,
      record,
      sample,
      declared,
      costApproved,
    });
    const isolated = Object.hasOwn(ISOLATED_CONTRACT_SAMPLES, record.id);
    if (deep && blockedReason == null && isolated
        && (contract?.valid !== true || !matchesIsolatedContract(record, sample))) {
      blockedReason = 'ISOLATED_CONTRACT_CHANGED';
    }
    if (deep && blockedReason == null && typeof sample === 'function') {
      try {
        const sampleTimeoutMs = Math.max(50, Math.min(60_000, Number(executionTimeoutMs) || 15_000));
        let sampleTimer;
        sample = await Promise.race([
          sample({ runtime, context, record }),
          new Promise((_, reject) => {
            sampleTimer = setTimeout(() => reject(Object.assign(
              new Error('CAPABILITY_AUDIT_SAMPLE_TIMEOUT'),
              { code: 'CAPABILITY_AUDIT_SAMPLE_TIMEOUT' },
            )), sampleTimeoutMs);
          }),
        ]).finally(() => clearTimeout(sampleTimer));
        if (sample === undefined) blockedReason = 'NO_RUNTIME_FIXTURE';
      } catch (error) {
        blockedReason = 'SAMPLE_PREPARATION_FAILED:' + String(error?.code || error?.message || 'UNKNOWN').slice(0, 120);
        sample = undefined;
      }
    }
    const executable = deep
      && !declaredNonExecutable
      && record.enabled !== false
      && blockedReason == null
      && record.risk === 'LOW'
      && sample !== undefined
      && costApproved;
    if (executable) {
      const executionStartedAt = Date.now();
      try {
        const timeoutMs = Math.max(50, Math.min(60_000, Number(executionTimeoutMs) || 15_000));
        let timer;
        const result = await Promise.race([
          runtime.bus.execute(record.id, sample, {
            owner: context.owner || 'capability-audit',
            permissions: isolated ? [] : context.permissions || [],
            requestId: context.requestId || crypto.randomUUID(),
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(
              new Error('CAPABILITY_AUDIT_EXECUTION_TIMEOUT'),
              { code: 'CAPABILITY_AUDIT_EXECUTION_TIMEOUT' },
            )), timeoutMs);
          }),
        ]).finally(() => clearTimeout(timer));
        // A resolved handler can still report a domain/runtime failure.
        // The bus validates the output schema, not whether an explicit
        // { ok:false } is a successful functional result. Never count that
        // response as an executed-and-verified capability.
        if (isolated && (!result || typeof result !== 'object' || Array.isArray(result)
            || !Object.hasOwn(result, 'ok') || typeof result.ok !== 'boolean')) {
          execution = {
            ok: false,
            code: 'ISOLATED_RECEIPT_INVALID',
            result_type: Array.isArray(result) ? 'array' : typeof result,
            duration_ms: Math.max(0, Date.now() - executionStartedAt),
          };
        } else if (result && typeof result === 'object' && result.ok === false) {
          execution = {
            ok: false,
            code: 'CAPABILITY_RETURNED_NOT_OK',
            result_type: Array.isArray(result) ? 'array' : typeof result,
            duration_ms: Math.max(0, Date.now() - executionStartedAt),
          };
        } else {
          execution = {
            ok: true,
            result_type: Array.isArray(result) ? 'array' : typeof result,
            duration_ms: Math.max(0, Date.now() - executionStartedAt),
          };
        }
      } catch (error) {
        execution = {
          ok: false,
          code: String(error?.code || error?.message || 'CAPABILITY_FAILED'),
          duration_ms: Math.max(0, Date.now() - executionStartedAt),
        };
      }
    }
    const row = {
      id: record.id,
      name: record.name,
      category: record.category,
      provider: record.provider,
      risk: record.risk,
      enabled: record.enabled,
      health: record.health,
      health_detail: record.health_detail || null,
      health_refresh_verified: record.health_refresh_verified ?? null,
      implementation_status: declared,
      contract_valid: contract?.valid ?? null,
      contract,
      tested_now: Boolean(execution),
      auto_execution_blocked: blockedReason,
      execution,
      truth_status: (() => {
        const status = classifyCapabilityTruth(record, execution);
        if ((deep || strict) && blockedReason && status === 'EXISTANT_NON_TESTE') return 'REFUSEE';
        return status;
      })(),
    };
    rows.push(row);
    if (progress) {
      let progressTimer;
      try {
        await Promise.race([
          progress({ index: rangeStart + index + 1, total: totalRecords, row }),
          new Promise((_, reject) => {
            progressTimer = setTimeout(() => reject(Object.assign(
              new Error('CAPABILITY_AUDIT_PROGRESS_TIMEOUT'),
              { code: 'CAPABILITY_AUDIT_PROGRESS_TIMEOUT' },
            )), 2_000);
          }),
        ]).finally(() => clearTimeout(progressTimer));
      } catch (error) {
        // Progress persistence is diagnostic bookkeeping, not capability
        // execution. A stalled D1/status write must never freeze the entire
        // global audit. The final report remains authoritative.
      }
    }
  }

  const counts = rows.reduce((acc, row) => {
    acc[row.truth_status] = (acc[row.truth_status] || 0) + 1;
    return acc;
  }, {});
  const contracts = {
    inspected: rows.filter(row => row.contract_valid !== null).length,
    valid: rows.filter(row => row.contract_valid === true).length,
    invalid: rows.filter(row => row.contract_valid === false).length,
  };
  const verdict = strict ? strictVerdict(rows) : null;
  return {
    ok: verdict ? verdict.passed : true,
    total: totalRecords,
    deep: Boolean(deep),
    strict: Boolean(strict),
    strict_verdict: verdict,
    counts,
    contracts,
    capabilities: rows,
    range: {
      start_index: rangeStart,
      end_index: rangeEnd,
      next_index: rangeEnd,
      processed: rows.length,
      complete: rangeEnd >= totalRecords,
    },
  };
}

export { SAFE_SAMPLES, COST_SENSITIVE_CAPABILITIES, DECLARED_IMPLEMENTATION_STATUSES };
