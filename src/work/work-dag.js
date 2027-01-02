import { isPublicWorkParameter } from './plan-fields.js';
import { applyTeacherReview } from '../teachers/teacher-request.js';

export const WORK_DAG_STATUS = Object.freeze({
  RUNNING: 'RUNNING',
  WAITING: 'WAITING',
  COMPLETED: 'COMPLETED',
  BLOCKED: 'BLOCKED',
});

export const WORK_NODE_STATUS = Object.freeze({
  PENDING: 'PENDING',
  RUNNING: 'RUNNING',
  WAITING_TEACHER: 'WAITING_TEACHER',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  BLOCKED: 'BLOCKED',
});

const NODE_KINDS = new Set(['TASK', 'AUGMENTIO', 'TEACHER']);
const SECRET_KEY = /(secret|token|password|authorization|cookie|api[_-]?key|otp|private[_-]?key|credential)/i;
const SECRET_VALUE = /(bearer\s+[a-z0-9._~+/=-]{8,}|\bsk-[a-z0-9_-]{8,}|\bgh[pousr]_[a-z0-9]{12,})/i;

function clean(value, depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return SECRET_VALUE.test(value) ? '[REDACTED]' : value.slice(0, 12000);
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => clean(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value).slice(0, 120)) {
      if (SECRET_KEY.test(key) && !isPublicWorkParameter(key, item)) continue;
      out[key] = clean(item, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, 12000);
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function unsignedDag(dag) {
  // Payloads remain bounded. Structural lists must be covered in full by the
  // digest, including dependencies beyond the first hundred local steps.
  const { nodes, audit, artifacts, integrity_sha256, ...fields } = dag;
  const value = clean(fields);
  value.nodes = nodes.map(({ depends_on, ...node }) => {
    const safe = clean(node, 2);
    if (depends_on !== undefined) safe.depends_on = depends_on.map(id => clean(id, 4));
    return safe;
  });
  for (const [key, list] of Object.entries({ audit, artifacts })) {
    if (Array.isArray(list)) value[key] = list.map(item => clean(item, 2));
    else if (list !== undefined) value[key] = clean(list, 1);
  }
  return value;
}

// Retain the request, one execution event per node and a bounded tail of
// diagnostic events. Repeated polls must not evict proof of earlier work.
export function appendWorkAudit(dag, entry) {
  const events = [...(dag.audit || []), clean(entry)];
  if (events.length <= 100) return events;
  const creation = events.findIndex(item => item?.event === 'WORK_DAG_CREATED');
  const completions = new Map();
  for (const [i, event] of events.entries()) {
    if (event?.event === 'WORK_NODE_COMPLETED' || event?.event === 'WORK_TEACHER_REVIEW_APPLIED') {
      completions.set(event.node_id, i);
    }
  }
  const keep = new Set([creation, ...dag.nodes.map(node => completions.get(node.id))]);
  return events.filter((_, i) => keep.has(i) || i >= events.length - 64);
}

function checkTeacherBinding(dag, request) {
  if (dag.candidate_sha && request?.target_sha !== dag.candidate_sha) {
    throw Object.assign(new Error('WORK_TEACHER_CANDIDATE_MISMATCH'), { code: 'WORK_TEACHER_CANDIDATE_MISMATCH' });
  }
}

function checkActiveJob(job) {
  if (!job) throw Object.assign(new Error('JOB_NOT_FOUND'), { code: 'JOB_NOT_FOUND' });
  if (job.status === 'CANCELLED') throw Object.assign(new Error('WORK_JOB_CANCELLED'), { code: 'WORK_JOB_CANCELLED' });
}

async function signDag(dag) {
  // D1 stores JSON. Omitted object properties and null array positions
  // must be identical before hashing and after a persisted checkpoint reload.
  // Never apply this normalization to verify or re-sign an existing record.
  const unsigned = JSON.parse(JSON.stringify(unsignedDag(dag)));
  return { ...unsigned, integrity_sha256: await sha256(stable(unsigned)) };
}

export async function signWorkDagCheckpoint(dag) {
  validateWorkDag(dag);
  return signDag({ ...dag, updated_at: Date.now() });
}

export async function verifyWorkDag(dag) {
  validateWorkDag(dag);
  const supplied = dag?.integrity_sha256;
  if (!supplied) throw Object.assign(new Error('WORK_DAG_INTEGRITY_REQUIRED'), { code: 'WORK_DAG_INTEGRITY_REQUIRED' });
  const unsigned = unsignedDag(dag);
  const expected = await sha256(stable(unsigned));
  if (expected !== supplied) throw Object.assign(new Error('WORK_DAG_INTEGRITY_MISMATCH'), { code: 'WORK_DAG_INTEGRITY_MISMATCH' });
  return true;
}

// Before JSON normalization (5f80334c7), Augmentio.fanOut always produced
// an own testsPassed property. Neither its winner nor its ranked copies
// kept that key in JSON when the adapter returned no test verdict. Decode
// only that representation in the separate general Work store. This is
// never used by the MAX2, Teacher or Bridge receipt verifiers.
export async function decodeLegacyWorkDraft(dag) {
  if (Object.hasOwn(dag, 'max2_authority') || dag.nodes.some(node => node.kind === 'TEACHER')
      || !Number.isSafeInteger(dag.updated_at) || dag.updated_at >= Date.UTC(2026, 11, 20, 10, 12, 10)
      || !Number.isSafeInteger(dag.created_at) || dag.created_at <= 0 || dag.created_at > dag.updated_at
      || !Array.isArray(dag.audit) || !Array.isArray(dag.artifacts)) return null;
  const { integrity_sha256, ...stored } = dag;
  // Do not accept extra fields that the historical sanitizer would omit
  // or truncate. All the original JSON must have been covered.
  if (!/^[a-f0-9]{64}$/.test(integrity_sha256) || stable(stored) !== stable(unsignedDag(dag))) return null;
  const restored = structuredClone(dag);
  let decoded = false;
  for (const node of restored.nodes) {
    if (node.kind !== 'AUGMENTIO' || node.status !== 'COMPLETED') continue;
    const { best, candidates } = node.result || {};
    if (!Array.isArray(candidates) || !candidates.length || candidates.length > 12
        || !best?.text || best.text !== candidates[0]?.text || best.adapterId !== candidates[0]?.adapterId
        || !restored.audit.some(a => a?.event === 'WORK_NODE_COMPLETED' && a.node_id === node.id)
        || !restored.artifacts.some(a => a?.node_id === node.id && a.artifact?.kind === 'work_draft_section'
          && a.artifact.node_id === node.id && a.artifact.text === best.text)) return null;
    for (const result of [best, ...candidates]) {
      if (!result?.adapterId || !result.model || !result.provider || typeof result.text !== 'string'
          || !result.text || !Number.isFinite(result.tournamentScore)) return null;
      if (!Object.hasOwn(result, 'testsPassed')) {
        result.testsPassed = undefined;
        decoded = true;
      }
    }
  }
  if (!decoded) return null;
  // One defined legacy decoding, one unchanged digest. Never synthesize
  // a verdict, re-sign, or write this object back during a read.
  await verifyWorkDag(restored);
  return restored;
}

function assertNoCycles(nodes) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw Object.assign(new Error('WORK_DAG_CYCLE'), { code: 'WORK_DAG_CYCLE' });
    visiting.add(id);
    for (const dep of byId.get(id)?.depends_on || []) visit(dep);
    visiting.delete(id);
    visited.add(id);
  }
  for (const node of nodes) visit(node.id);
}

export function validateWorkDag(dag) {
  if (!dag || dag.schema !== 'mel.work-dag' || dag.version !== 1 || !dag.id || !dag.job_id) {
    throw Object.assign(new Error('WORK_DAG_INVALID'), { code: 'WORK_DAG_INVALID' });
  }
  if (dag.candidate_branch && !String(dag.candidate_branch).startsWith('candidate/')) {
    throw Object.assign(new Error('WORK_DAG_NON_CANDIDATE_BRANCH'), { code: 'WORK_DAG_NON_CANDIDATE_BRANCH' });
  }
  if (!Array.isArray(dag.nodes) || dag.nodes.length === 0) {
    throw Object.assign(new Error('WORK_DAG_NODES_REQUIRED'), { code: 'WORK_DAG_NODES_REQUIRED' });
  }
  const ids = new Set();
  for (const node of dag.nodes) {
    if (!node?.id || ids.has(node.id)) throw Object.assign(new Error('WORK_DAG_NODE_ID_INVALID'), { code: 'WORK_DAG_NODE_ID_INVALID' });
    ids.add(node.id);
    if (!NODE_KINDS.has(node.kind)) throw Object.assign(new Error('WORK_DAG_NODE_KIND_INVALID'), { code: 'WORK_DAG_NODE_KIND_INVALID' });
  }
  for (const node of dag.nodes) {
    if (node.depends_on != null && !Array.isArray(node.depends_on)) {
      throw Object.assign(new Error('WORK_DAG_DEPENDENCY_INVALID'), { code: 'WORK_DAG_DEPENDENCY_INVALID' });
    }
    for (const dep of node.depends_on || []) {
      if (!ids.has(dep) || dep === node.id) throw Object.assign(new Error('WORK_DAG_DEPENDENCY_INVALID'), { code: 'WORK_DAG_DEPENDENCY_INVALID' });
    }
  }
  assertNoCycles(dag.nodes);
  return true;
}

export function createWorkDag({ id = crypto.randomUUID(), jobId, goal, conversationId = null, candidateBranch = null, candidateSha = null, nodes = [] } = {}) {
  // Recovery rejects a DAG created later than its first audit event.
  const createdAt = Date.now();
  const dag = {
    schema: 'mel.work-dag',
    version: 1,
    id: String(id),
    job_id: String(jobId || ''),
    goal: String(goal || '').slice(0, 4000),
    conversation_id: String(conversationId || '').trim().slice(0, 200) || null,
    candidate_branch: candidateBranch,
    candidate_sha: candidateSha,
    status: WORK_DAG_STATUS.RUNNING,
    nodes: nodes.map((node) => ({
      id: String(node.id || ''),
      kind: String(node.kind || 'TASK').toUpperCase(),
      depends_on: [...(node.depends_on || [])].map(String),
      idempotent: node.idempotent === true,
      payload: clean(node.payload || {}),
      status: WORK_NODE_STATUS.PENDING,
      attempts: 0,
      result: null,
      artifacts: [],
      error: null,
      teacher_request: null,
      teacher_review: null,
    })),
    artifacts: [],
    audit: [{ event: 'WORK_DAG_CREATED', at: createdAt }],
    created_at: createdAt,
    updated_at: createdAt,
  };
  validateWorkDag(dag);
  return dag;
}

export class DevJobWorkDagStore {
  constructor(repository, jobId) {
    if (!repository || !jobId) throw new Error('WORK_DAG_STORE_CONFIG_REQUIRED');
    this.repository = repository;
    this.jobId = jobId;
  }

  async load() {
    const job = await this.repository.get(this.jobId);
    checkActiveJob(job);
    const dag = job.result_json?.work_dag || null;
    if (!dag) return null;
    await verifyWorkDag(dag);
    if (dag.job_id !== job.id) throw Object.assign(new Error('WORK_DAG_JOB_MISMATCH'), { code: 'WORK_DAG_JOB_MISMATCH' });
    if (dag.candidate_branch && job.candidate_branch && dag.candidate_branch !== job.candidate_branch) {
      throw Object.assign(new Error('WORK_DAG_BRANCH_MISMATCH'), { code: 'WORK_DAG_BRANCH_MISMATCH' });
    }
    return structuredClone(dag);
  }

  async save(dag) {
    if (dag?.job_id !== this.jobId) throw Object.assign(new Error('WORK_DAG_JOB_MISMATCH'), { code: 'WORK_DAG_JOB_MISMATCH' });
    const signed = await signWorkDagCheckpoint(dag);
    const job = await this.repository.get(this.jobId);
    checkActiveJob(job);
    const result = job.result_json && typeof job.result_json === 'object' ? { ...job.result_json } : {};
    if (result.work_dag && (result.work_dag.id !== dag.id || result.work_dag.integrity_sha256 !== dag.integrity_sha256)) {
      throw Object.assign(new Error('WORK_DAG_CHECKPOINT_CONFLICT'), { code: 'WORK_DAG_CHECKPOINT_CONFLICT' });
    }
    result.work_dag = signed;
    const updated = await this.repository.update(this.jobId, { result_json: result }, { expected: job });
    // The D1 job repository leaves a cancelled row unchanged, even if the
    // cancellation landed between the read and update. Never return a fake save.
    if (updated) checkActiveJob(updated);
    return structuredClone(signed);
  }
}

export function createAugmentioWorkExecutor(augmentio) {
  if (!augmentio?.fanOut) throw new Error('AUGMENTIO_REQUIRED');
  return async (node) => augmentio.fanOut({
    capability: node.payload?.capability || 'GENERAL',
    input: node.payload?.input || '',
    context: node.payload?.context || {},
    maxCandidates: node.payload?.maxCandidates || 4,
  });
}

// Classify the action envelope, never the state of an unrelated object inside it.
// A reply acknowledging dispatch is not evidence of completion. Never replay an
// unconfirmed side effect just because its node claimed to be idempotent.
const UNFINISHED = new Set(['ACCEPTED','ENQUEUED','QUEUED','RUNNING','PROCESSING','IN_PROGRESS',
  'SCHEDULED','DEFERRED','SUBMITTED','DISPATCHED','ACKNOWLEDGED','NOT_STARTED','NOT_COMPLETED',
  'INCOMPLETE','PARTIAL','UNCONFIRMED','UNKNOWN']);
const UNSUCCESSFUL = new Set(['FAILED','BLOCKED','REJECTED','DENIED','CANCELED','CANCELLED',
  'EXPIRED','ERROR','TIMEOUT','TIMED_OUT','ABORTED','INTERRUPTED']);
const FINISHED = new Set(['COMPLETED','COMPLETE','DONE','SUCCEEDED','SUCCESS','EXECUTED']);
const POSITIVE_FLAGS = ['ok','success','completed','execution_started','execution_completed'];

function executionProblem(result, node) {
  const unconfirmed = 'WORK_EXECUTION_UNCONFIRMED';
  if (result == null || result === false || (typeof result === 'string' && !result.trim()) ||
      (typeof result === 'object' && !Object.keys(result).length)) return unconfirmed;

  const status = typeof result.status === 'string' ? result.status.trim().toUpperCase().replace(/[\s-]+/g,'_')
    : Number.isInteger(result.status) ? String(result.status) : '';
  if (result.ok === false || result.success === false || UNSUCCESSFUL.has(status) || /^[45]\d\d$/.test(status))
    return 'WORK_EXECUTOR_FAILED';
  if ((Object.hasOwn(result,'status') && !status) || UNFINISHED.has(status) ||
      /^(?:PENDING|WAITING|AWAITING)(?:_|$)/.test(status) ||
      (/^\d+$/.test(status) && (!/^2\d\d$/.test(status) || status === '202'))) return unconfirmed;
  // Legacy TASK executors return {completed: node.id} as their entire result.
  // Only the exact node may supply that receipt, never a stringified flag.
  if (node.kind === 'TASK' && Object.keys(result).length === 1 && Object.hasOwn(result,'completed') &&
      typeof result.completed === 'string' && result.completed === node.id &&
      !/^(?:false|true|null|undefined|[01])$/i.test(result.completed.trim())) return null;
  if (POSITIVE_FLAGS.some(key => Object.hasOwn(result,key) && result[key] !== true) ||
      (Object.hasOwn(result,'queued') && result.queued !== false) || result.approval_required) return unconfirmed;

  // A bounded list read can legitimately be truncated. A generated answer cannot.
  const command = Object.hasOwn(result,'command_id');
  if ((node.kind === 'AUGMENTIO' || command) && Object.hasOwn(result,'truncated') && result.truncated !== false)
    return unconfirmed;
  if (command && (typeof result.command_id !== 'string' || !result.command_id.trim())) return unconfirmed;
  if (command && result.completed !== true && result.execution_completed !== true && !FINISHED.has(status)) {
    // The local MAX2 adapter returns text plus the matching Ollama artifact
    // after checking the command receipt. It has no separate status field.
    const localOutput = !status && result.provider === 'local-companion-ai' &&
      result.backend === 'ollama-localhost' && result.added_cost === 0 &&
      typeof result.model === 'string' && result.model.trim() && !/cloud/i.test(result.model) &&
      typeof result.text === 'string' && result.text.trim() && Array.isArray(result.artifacts) &&
      result.artifacts.some(item => item?.type === 'ollama-result' &&
        item.command_id === result.command_id && item.model === result.model);
    if (!localOutput) return unconfirmed;
  }
  return null;
}

// A checkpoint hash establishes integrity, not the meaning of a prior result.
// Older signed checkpoints remain available to inspect, never silently rewritten.
export function unconfirmedWorkCheckpoint(dag) {
  return Boolean(dag.integrity_sha256) && dag.nodes.some(node =>
    node.status === WORK_NODE_STATUS.COMPLETED && node.kind !== 'TEACHER' && executionProblem(node.result, node));
}

export class WorkDagRunner {
  constructor({ store, executors = {}, expectedCandidateSha = null } = {}) {
    if (!store) throw new Error('WORK_DAG_STORE_REQUIRED');
    this.store = store;
    this.executors = executors;
    this.expectedCandidateSha = expectedCandidateSha;
  }

  assertBinding(dag) {
    if (this.expectedCandidateSha && dag.candidate_sha !== this.expectedCandidateSha) {
      throw Object.assign(new Error('WORK_DAG_CANDIDATE_SHA_MISMATCH'), { code: 'WORK_DAG_CANDIDATE_SHA_MISMATCH' });
    }
  }

  async persist(dag, event, detail = {}) {
    dag.audit = appendWorkAudit(dag, { event, at: Date.now(), ...detail });
    return this.store.save(dag);
  }

  async run(initialDag = null, { maxSteps = Infinity, assertActive = () => {}, deferIdempotent = false } = {}) {
    // A bounded number of nodes per invocation lets cron resume long jobs
    // without keeping a single HTTP request or Worker alive for the whole job.
    const budget = maxSteps === Infinity ? Infinity : Math.max(1, Math.min(16, Number(maxSteps) || 1));
    let completedNow = 0;
    let dag = initialDag || await this.store.load();
    if (!dag) throw Object.assign(new Error('WORK_DAG_NOT_FOUND'), { code: 'WORK_DAG_NOT_FOUND' });
    this.assertBinding(dag);
    if (initialDag?.integrity_sha256 && ![WORK_DAG_STATUS.BLOCKED, WORK_DAG_STATUS.COMPLETED].includes(dag.status)) {
      await verifyWorkDag(initialDag);
    }
    await assertActive();

    if (unconfirmedWorkCheckpoint(dag)) {
      await verifyWorkDag(dag);
      throw Object.assign(new Error('WORK_CHECKPOINT_RESULT_UNCONFIRMED'), { code: 'WORK_CHECKPOINT_RESULT_UNCONFIRMED' });
    }

    // A verified terminal checkpoint is a read, not another completion.
    if (dag.status === WORK_DAG_STATUS.COMPLETED &&
        dag.nodes.every(node => node.status === WORK_NODE_STATUS.COMPLETED)) {
      await verifyWorkDag(dag);
      return dag;
    }

    // A durably blocked mission must not be rewritten or prepare other nodes
    // for replay on each supervisor tick. Only an explicit resolution that
    // changes the blocking node state may make the mission runnable again.
    if (dag.status === WORK_DAG_STATUS.BLOCKED &&
        dag.nodes.some(node => [WORK_NODE_STATUS.BLOCKED, WORK_NODE_STATUS.FAILED].includes(node.status))) {
      await verifyWorkDag(dag);
      return dag;
    }

    // Persist may return a new object; never retain node references across
    // checkpoint writes. Refuse ambiguous side effects before any retry.
    const unsafe = dag.nodes.find(node => node.status === WORK_NODE_STATUS.RUNNING && !node.idempotent);
    if (unsafe) {
      unsafe.status = WORK_NODE_STATUS.BLOCKED;
      unsafe.error = 'INTERRUPTED_NON_IDEMPOTENT_NODE';
      dag.status = WORK_DAG_STATUS.BLOCKED;
      return this.persist(dag, 'WORK_DAG_FAIL_CLOSED_ON_INTERRUPTED_NODE', { node_id: unsafe.id });
    }
    const interruptedIds = deferIdempotent === true ? [] : dag.nodes.filter(node => node.status === WORK_NODE_STATUS.RUNNING).map(node => node.id);
    for (const id of interruptedIds) {
      await assertActive();
      const node = dag.nodes.find(candidate => candidate.id === id);
      node.status = WORK_NODE_STATUS.PENDING;
      node.result = null;
      node.artifacts = [];
      dag.artifacts = (dag.artifacts || []).filter((item) => item?.node_id !== node.id);
      node.error = null;
      dag = await this.persist(dag, 'WORK_NODE_RECOVERED_FOR_RETRY', { node_id: node.id });
    }

    while (true) {
      await assertActive();
      if (dag.nodes.every((node) => node.status === WORK_NODE_STATUS.COMPLETED)) {
        dag.status = WORK_DAG_STATUS.COMPLETED;
        return this.persist(dag, 'WORK_DAG_COMPLETED');
      }
      if (dag.nodes.some((node) => node.status === WORK_NODE_STATUS.WAITING_TEACHER)) {
        if (dag.status === WORK_DAG_STATUS.WAITING) return dag;
        dag.status = WORK_DAG_STATUS.WAITING;
        return this.store.save(dag);
      }
      if (dag.nodes.some((node) => [WORK_NODE_STATUS.FAILED, WORK_NODE_STATUS.BLOCKED].includes(node.status))) {
        dag.status = WORK_DAG_STATUS.BLOCKED;
        return this.store.save(dag);
      }

      const ready = (deferIdempotent === true ? dag.nodes.find(node => node.status === WORK_NODE_STATUS.RUNNING && node.idempotent === true) : null) || dag.nodes.find((node) => node.status === WORK_NODE_STATUS.PENDING &&
        (node.depends_on || []).every((dep) => dag.nodes.find((candidate) => candidate.id === dep)?.status === WORK_NODE_STATUS.COMPLETED));
      if (!ready) {
        dag.status = WORK_DAG_STATUS.BLOCKED;
        return this.persist(dag, 'WORK_DAG_NO_RUNNABLE_NODE');
      }

      // Receipt-backed deferrals retain the exact STARTED checkpoint across
      // polling ticks. No repeated STARTED writes while waiting for evidence.
      if (ready.status !== WORK_NODE_STATUS.RUNNING) {
        ready.status = WORK_NODE_STATUS.RUNNING;
        ready.attempts += 1;
        dag.status = WORK_DAG_STATUS.RUNNING;
        dag = await this.persist(dag, 'WORK_NODE_STARTED', { node_id: ready.id, kind: ready.kind, attempt: ready.attempts });
      }
      const node = dag.nodes.find((candidate) => candidate.id === ready.id);

      await assertActive();
      let result;
      try {
        if (node.kind === 'TEACHER') {
          const request = node.payload?.request;
          if (!request || request.type !== 'MEL_TEACHER_REVIEW_REQUEST' || !request.request_id) {
            throw Object.assign(new Error('WORK_TEACHER_REQUEST_REQUIRED'), { code: 'WORK_TEACHER_REQUEST_REQUIRED' });
          }
          checkTeacherBinding(dag, request);
          node.teacher_request = clean(request);
          node.status = WORK_NODE_STATUS.WAITING_TEACHER;
          dag.status = WORK_DAG_STATUS.WAITING;
          return this.persist(dag, 'WORK_NODE_WAITING_TEACHER', { node_id: node.id, request_id: request.request_id });
        }

        const executor = this.executors[node.kind] || this.executors[node.kind.toLowerCase()];
        if (!executor) throw Object.assign(new Error(`WORK_EXECUTOR_REQUIRED:${node.kind}`), { code: 'WORK_EXECUTOR_REQUIRED' });
        const raw = await executor(node, dag);
        // A long object can lose the final status field during sanitization.
        const problem = executionProblem(raw, node);
        if (problem) throw Object.assign(new Error(problem), { code: problem });
        result = clean(raw);
        const invalid = executionProblem(result, node);
        if (invalid) throw Object.assign(new Error(invalid), { code: invalid });
      } catch (error) {
        // Lost ownership is not a task failure; preserve the last durable
        // RUNNING checkpoint for the next legitimate owner.
        await assertActive();
        if (error?.code === 'WORK_DAG_LEASE_LOST') throw error;
        // Opt-in only: a receipt-backed idempotent executor may report WAIT.
        // Keep the durable RUNNING checkpoint, never invent completion or
        // mark failure. Its next invocation must reconcile the same identity.
        if (deferIdempotent === true && node.idempotent === true && error?.code === 'WORK_DAG_DEFERRED') throw error;
        if (error?.code === 'WORK_EXECUTION_UNCONFIRMED') {
          node.status = WORK_NODE_STATUS.BLOCKED;
          node.error = error.code;
          dag.status = WORK_DAG_STATUS.BLOCKED;
          return this.persist(dag, 'WORK_NODE_UNCONFIRMED', { node_id: node.id, code: node.error });
        }
        node.status = WORK_NODE_STATUS.FAILED;
        node.error = String(error?.code || error?.message || error).slice(0, 1000);
        dag.status = WORK_DAG_STATUS.BLOCKED;
        return this.persist(dag, 'WORK_NODE_FAILED', { node_id: node.id, code: node.error });
      }
      await assertActive();
      const artifacts = Array.isArray(result?.artifacts) ? clean(result.artifacts) : [];
      node.result = result;
      node.artifacts = artifacts;
      dag.artifacts = [
        ...(dag.artifacts || []).filter((item) => item?.node_id !== node.id),
        ...artifacts.map((artifact) => clean({ node_id: node.id, artifact })),
      ];
      node.status = WORK_NODE_STATUS.COMPLETED;
      node.error = null;
      dag = await this.persist(dag, 'WORK_NODE_COMPLETED', { node_id: node.id, kind: node.kind, artifact_count: artifacts.length });
      completedNow += 1;
      if (completedNow >= budget && dag.nodes.some(item => item.status !== WORK_NODE_STATUS.COMPLETED)) {
        await assertActive();
        return this.persist(dag, 'WORK_DAG_YIELDED_FOR_RESUME', { completed_now: completedNow, budget });
      }
    }
  }

  async submitTeacherReply(nodeId, review, { assertActive = () => {} } = {}) {
    await assertActive();
    let dag = await this.store.load();
    await assertActive();
    if (!dag) throw Object.assign(new Error('WORK_DAG_NOT_FOUND'), { code: 'WORK_DAG_NOT_FOUND' });
    this.assertBinding(dag);
    const node = dag.nodes.find((candidate) => candidate.id === nodeId);
    if (!node || node.status !== WORK_NODE_STATUS.WAITING_TEACHER || !node.teacher_request) {
      throw Object.assign(new Error('WORK_TEACHER_NODE_NOT_WAITING'), { code: 'WORK_TEACHER_NODE_NOT_WAITING' });
    }
    checkTeacherBinding(dag, node.teacher_request);
    const applied = applyTeacherReview(node.teacher_request, review);
    node.teacher_review = clean(applied);
    if (!applied.development_allowed) {
      node.status = WORK_NODE_STATUS.BLOCKED;
      node.error = `TEACHER_${applied.verdict}`;
      dag.status = WORK_DAG_STATUS.BLOCKED;
      return this.persist(dag, 'WORK_TEACHER_REVIEW_BLOCKED', { node_id: node.id, request_id: applied.request_id, verdict: applied.verdict });
    }
    node.status = WORK_NODE_STATUS.COMPLETED;
    node.result = clean(applied);
    node.error = null;
    dag = await this.persist(dag, 'WORK_TEACHER_REVIEW_APPLIED', { node_id: node.id, request_id: applied.request_id, verdict: applied.verdict });
    return this.run(dag, { assertActive });
  }
}

// MEL-FOUNDER-05: a Work mission is complete only with a persisted request,
// an execution event for every node, at least one artifact and an intact
// integrity hash. A merely enqueued DAG never completes the mission.
export async function workMissionReceipt(dag) {
  const reasons = [];
  const audit = Array.isArray(dag?.audit) ? dag.audit : [];
  const nodes = Array.isArray(dag?.nodes) ? dag.nodes : [];
  if (!audit.some(row => row?.event === 'WORK_DAG_CREATED')) reasons.push('WORK_REQUEST_NOT_PERSISTED');
  if (!nodes.length || nodes.every(node => node.status === WORK_NODE_STATUS.PENDING)) reasons.push('WORK_ENQUEUED_ONLY');
  const byId = new Map(nodes.map(node => [node?.id, node]));
  const executed = new Set();
  for (const event of audit) {
    const node = byId.get(event?.node_id);
    if (!node) continue;
    if (node.kind !== 'TEACHER' && executionProblem(node.result, node)) continue;
    if (node.result?.ok === false || node.result?.success === false) continue;
    if (node.kind === 'TEACHER') {
      const review = node.teacher_review;
      const request = node.teacher_request;
      if (event.event === 'WORK_TEACHER_REVIEW_APPLIED' && event.verdict === 'APPROVE_PLAN'
          && review?.development_allowed === true && review.verdict === event.verdict
          && request?.request_id && event.request_id === request.request_id && review.request_id === request.request_id
          && request.target_sha && (!dag.candidate_sha || dag.candidate_sha === request.target_sha)
          && review.target_sha === request.target_sha) executed.add(node.id);
    } else if (event.event === 'WORK_NODE_COMPLETED' && event.kind === node.kind) executed.add(node.id);
  }
  if (dag?.status !== WORK_DAG_STATUS.COMPLETED || nodes.some(node => node?.status !== WORK_NODE_STATUS.COMPLETED)) reasons.push('WORK_NOT_COMPLETED');
  else if (nodes.some(node => !executed.has(node.id))) reasons.push('WORK_EXECUTION_NOT_RECORDED');
  if (!(Array.isArray(dag?.artifacts) && dag.artifacts.length)) reasons.push('WORK_ARTIFACT_REQUIRED');
  else if (!dag.artifacts.every(item => {
    const node = byId.get(item?.node_id);
    const artifact = item?.artifact;
    return artifact && typeof artifact === 'object' && !Array.isArray(artifact) && Object.keys(artifact).length > 0
      && node?.kind !== 'TEACHER' && executed.has(node?.id) && Array.isArray(node.artifacts)
      && node.artifacts.some(saved => stable(saved) === stable(artifact));
  })) reasons.push('WORK_ARTIFACT_UNBOUND');
  let intact = false;
  try { intact = Boolean(dag) && await verifyWorkDag(dag) === true; } catch { intact = false; }
  if (!intact) reasons.push('WORK_INTEGRITY_INVALID');
  return { schema: 'mel.work-mission-receipt/v1', status: reasons.length ? 'NOT_COMPLETED' : 'COMPLETED',
    job_id: dag?.job_id || null, work_dag_id: dag?.id || null, artifacts: (dag?.artifacts || []).length, reasons };
}

// A completed job can have only technical artifacts. Do not present their
// filenames as a finished document. Callers must render sections as plain text.
export async function readWorkDraft(dag, { jobId, dagId } = {}) {
  if (!jobId || !dagId || dag?.job_id !== jobId || dag?.id !== dagId)
    throw new Error('WORK_DRAFT_IDENTITY_MISMATCH');
  const receipt = await workMissionReceipt(dag);
  if (receipt.status !== 'COMPLETED') return { available: false, receipt, sections: [] };
  const sections = [];
  for (const {node_id, artifact} of dag.artifacts) {
    if (artifact.kind !== 'work_draft_section') continue;
    const text = artifact.text;
    if (artifact.node_id !== node_id || typeof text !== 'string' || !text.trim() ||
        clean(text) !== text || ['[REDACTED]','[TRUNCATED]'].includes(text.trim()))
      return { available: false, receipt, sections: [] };
    sections.push({node_id, text});
  }
  return { available: sections.length > 0, receipt, sections };
}
