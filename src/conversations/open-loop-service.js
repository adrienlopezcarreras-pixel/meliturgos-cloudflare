const ACTIVE_STATUSES = new Set(['open', 'waiting', 'resumable', 'failed']);
const RECOVERABLE_STATUSES = new Set([...ACTIVE_STATUSES, 'resuming']);
const TERMINAL_STATUSES = new Set(['completed', 'cancelled']);

function asText(value) {
  return String(value ?? '').trim();
}

function asNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function assertLoopIdentity(previous, { owner, taskId, conversationId }) {
  if (!previous) return;
  if (previous.owner !== asText(owner) ||
      (taskId != null && previous.taskId !== asText(taskId)) ||
      (conversationId != null && previous.conversationId !== asText(conversationId))) {
    throw Object.assign(new Error('OPEN_LOOP_IDENTITY_MISMATCH'), {
      code: 'OPEN_LOOP_IDENTITY_MISMATCH', status: 403,
    });
  }
}

function assertLoopUnclaimed(previous) {
  // Only the claim protocol can settle or recover a claimed mission. In
  // particular, a late event must not release an expired claim either.
  if (previous?.leaseToken) {
    throw Object.assign(new Error('OPEN_LOOP_CLAIM_ACTIVE'), {
      code: 'OPEN_LOOP_CLAIM_ACTIVE', status: 409,
    });
  }
}

// Compare the entire mutable snapshot, not only updatedAt: two legitimate
// writers can observe the same clock tick. No schema migration is necessary.
const SNAPSHOT_COLUMNS = [
  'source_event_id', 'status', 'priority', 'next_action', 'resume_at',
  'checkpoint_json', 'metadata_json', 'created_at', 'updated_at',
  'completed_at', 'lease_token', 'lease_until',
];
function loopSnapshot(loop) {
  return loop ? [
    loop.sourceEventId, loop.status, loop.priority, loop.nextAction, loop.resumeAt,
    JSON.stringify(loop.checkpoint || {}), JSON.stringify(loop.metadata || {}),
    loop.createdAt, loop.updatedAt, loop.completedAt, loop.leaseToken, loop.leaseUntil,
  ] : SNAPSHOT_COLUMNS.map(() => null);
}
function loopWriteConflict() {
  return Object.assign(new Error('OPEN_LOOP_WRITE_CONFLICT'), {
    code: 'OPEN_LOOP_WRITE_CONFLICT', status: 409,
  });
}
function assertExpectedIdentity(expected, loop) {
  if (expected && expected.id !== loop.id) throw loopWriteConflict();
  assertLoopIdentity(expected, loop);
}

function normalizeStatus(status) {
  const value = asText(status).toLowerCase();
  if (ACTIVE_STATUSES.has(value) || TERMINAL_STATUSES.has(value) || value === 'resuming') return value;
  return 'open';
}

function eventStatus(type, payload = {}) {
  const value = asText(type).toLowerCase();
  if (['task.completed', 'work.completed', 'job.completed'].includes(value)) return 'completed';
  if (['task.cancelled', 'work.cancelled', 'job.cancelled'].includes(value)) return 'cancelled';
  if (['task.failed', 'work.failed', 'job.failed'].includes(value)) {
    return payload.retryable === false ? 'cancelled' : 'failed';
  }
  if (['task.paused', 'work.paused', 'task.waiting', 'work.waiting'].includes(value)) return 'waiting';
  if (['task.resumable', 'work.resumable', 'followup.due', 'checkpoint.ready'].includes(value)) return 'resumable';
  return null;
}

export function openLoopId({ taskId, conversationId }) {
  const task = asText(taskId);
  const conversation = asText(conversationId);
  if (!task) throw new Error('taskId required');
  if (!conversation) throw new Error('conversationId required');
  // The new form contains no literal separator, so legacy IDs never collide.
  if (conversation.includes('::') || task.includes('::') || conversation.endsWith(':') || task.startsWith(':')) {
    return 'pair-' + encodeURIComponent(JSON.stringify([conversation, task]));
  }
  return `${conversation}::${task}`;
}

function normalizeLoop(input = {}, now = Date.now()) {
  const taskId = asText(input.taskId);
  const conversationId = asText(input.conversationId);
  const id = asText(input.id) || openLoopId({ taskId, conversationId });
  if (!taskId) throw new Error('taskId required');
  if (!conversationId) throw new Error('conversationId required');

  const status = normalizeStatus(input.status);
  return {
    id,
    owner: asText(input.owner),
    taskId,
    conversationId,
    sourceEventId: asText(input.sourceEventId),
    status,
    priority: asNumber(input.priority, 0),
    nextAction: asText(input.nextAction),
    resumeAt: Math.max(0, asNumber(input.resumeAt, 0)),
    checkpoint: clone(input.checkpoint || {}),
    metadata: clone(input.metadata || {}),
    createdAt: asNumber(input.createdAt, now),
    updatedAt: asNumber(input.updatedAt, now),
    completedAt: TERMINAL_STATUSES.has(status) ? asNumber(input.completedAt, now) : null,
    leaseToken: input.leaseToken ? asText(input.leaseToken) : null,
    leaseUntil: input.leaseUntil == null ? null : asNumber(input.leaseUntil, null),
  };
}

function rowToLoop(row) {
  if (!row) return null;
  return normalizeLoop({
    id: row.id,
    owner: row.owner,
    taskId: row.task_id,
    conversationId: row.conversation_id,
    sourceEventId: row.source_event_id,
    status: row.status,
    priority: row.priority,
    nextAction: row.next_action,
    resumeAt: row.resume_at,
    checkpoint: row.checkpoint_json ? JSON.parse(row.checkpoint_json) : {},
    metadata: row.metadata_json ? JSON.parse(row.metadata_json) : {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    leaseToken: row.lease_token,
    leaseUntil: row.lease_until,
  }, row.updated_at || Date.now());
}

export class D1OpenLoopStore {
  constructor(db) {
    if (!db) throw new Error('D1 database required');
    this.db = db;
    this._ready = false;
  }

  async ready() {
    if (this._ready) return this;
    await this.db.prepare(`CREATE TABLE IF NOT EXISTS mel_open_loops (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL DEFAULT '',
      task_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      source_event_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      next_action TEXT NOT NULL DEFAULT '',
      resume_at INTEGER NOT NULL DEFAULT 0,
      checkpoint_json TEXT NOT NULL DEFAULT '{}',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER,
      lease_token TEXT,
      lease_until INTEGER
    )`).run();
    await this.db.prepare('CREATE INDEX IF NOT EXISTS idx_mel_open_loops_due ON mel_open_loops(status, resume_at, priority, updated_at)').run();
    await this.db.prepare('CREATE INDEX IF NOT EXISTS idx_mel_open_loops_owner ON mel_open_loops(owner, status, updated_at)').run();
    this._ready = true;
    return this;
  }

  async get(id) {
    await this.ready();
    return rowToLoop(await this.db.prepare('SELECT * FROM mel_open_loops WHERE id=?').bind(id).first());
  }

  async upsert(input, { expected = null } = {}) {
    await this.ready();
    const loop = normalizeLoop(input, input.updatedAt || Date.now());
    assertExpectedIdentity(expected, loop);
    const result = await this.db.prepare(`INSERT INTO mel_open_loops(
      id, owner, task_id, conversation_id, source_event_id, status, priority,
      next_action, resume_at, checkpoint_json, metadata_json, created_at,
      updated_at, completed_at, lease_token, lease_until
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      owner=excluded.owner,
      task_id=excluded.task_id,
      conversation_id=excluded.conversation_id,
      source_event_id=excluded.source_event_id,
      status=excluded.status,
      priority=excluded.priority,
      next_action=excluded.next_action,
      resume_at=excluded.resume_at,
      checkpoint_json=excluded.checkpoint_json,
      metadata_json=excluded.metadata_json,
      updated_at=excluded.updated_at,
      completed_at=excluded.completed_at,
      lease_token=excluded.lease_token,
      lease_until=excluded.lease_until
    WHERE mel_open_loops.owner=excluded.owner
      AND mel_open_loops.task_id=excluded.task_id
      AND mel_open_loops.conversation_id=excluded.conversation_id
      AND mel_open_loops.lease_token IS NULL
      AND ?=1
      ${SNAPSHOT_COLUMNS.map(column => `AND mel_open_loops.${column} IS ?`).join('\n      ')}`).bind(
      loop.id,
      loop.owner,
      loop.taskId,
      loop.conversationId,
      loop.sourceEventId,
      loop.status,
      loop.priority,
      loop.nextAction,
      loop.resumeAt,
      JSON.stringify(loop.checkpoint || {}),
      JSON.stringify(loop.metadata || {}),
      loop.createdAt,
      loop.updatedAt,
      loop.completedAt,
      loop.leaseToken,
      loop.leaseUntil,
      expected ? 1 : 0,
      ...loopSnapshot(expected),
    ).run();
    const changed = result?.meta?.changes;
    if (changed === 0) {
      const current = await this.get(loop.id);
      assertLoopIdentity(current, loop);
      assertLoopUnclaimed(current);
      // A claim may have settled between the rejected write and this read.
      // Still reject the stale write; do not retry an obsolete snapshot.
      throw loopWriteConflict();
    }
    if (result?.success === false || changed !== 1) throw new Error('OPEN_LOOP_UPSERT_UNVERIFIED');
    const saved = await this.get(loop.id);
    assertLoopIdentity(saved, loop);
    return saved;
  }

  // A completed resume may commit only while it still owns the exact D1
  // claim. An expired/replaced worker cannot overwrite a successor's result.
  async commitClaim(input, expectedToken, { now = Date.now() } = {}) {
    await this.ready();
    const token = asText(expectedToken);
    if (!token) throw new Error('commit claim token required');
    const loop = normalizeLoop(input, input.updatedAt || Date.now());
    const result = await this.db.prepare(`UPDATE mel_open_loops SET
      status=?, next_action=?, resume_at=?, checkpoint_json=?, metadata_json=?,
      updated_at=?, completed_at=?, lease_token=NULL, lease_until=NULL
      WHERE id=? AND status='resuming' AND lease_token=? AND lease_until>?`).bind(
      loop.status, loop.nextAction, loop.resumeAt,
      JSON.stringify(loop.checkpoint || {}), JSON.stringify(loop.metadata || {}),
      loop.updatedAt, loop.completedAt, loop.id, token, now,
    ).run();
    const changed = Number(result?.meta?.changes);
    if (!Number.isFinite(changed)) throw new Error('OPEN_LOOP_CLAIM_COMMIT_UNVERIFIED');
    return changed === 1 ? this.get(loop.id) : null;
  }

  async renewClaim(id, { token, now = Date.now(), leaseMs = 60_000 } = {}) {
    await this.ready();
    const leaseToken = asText(token);
    const until = now + leaseMs;
    if (!leaseToken || !Number.isSafeInteger(now) || !Number.isSafeInteger(leaseMs) || leaseMs < 1000 || !Number.isSafeInteger(until)) {
      throw new Error('OPEN_LOOP_CLAIM_RENEW_INVALID');
    }
    const result = await this.db.prepare(`UPDATE mel_open_loops
      SET lease_until=MAX(lease_until, ?)
      WHERE id=? AND status='resuming' AND lease_token=? AND lease_until>?`)
      .bind(until, id, leaseToken, now).run();
    const changed = result?.meta?.changes;
    if (changed !== 0 && changed !== 1) throw new Error('OPEN_LOOP_CLAIM_RENEW_UNVERIFIED');
    return changed === 1;
  }

  async listDue({ owner = '', now = Date.now(), limit = 25 } = {}) {
    await this.ready();
    const capped = Math.max(1, Math.min(100, Math.trunc(asNumber(limit, 25))));
    const result = owner
      ? await this.db.prepare(`SELECT * FROM mel_open_loops
          WHERE owner=? AND status IN ('open','waiting','resumable','failed','resuming')
            AND resume_at<=? AND (lease_until IS NULL OR lease_until<?)
          ORDER BY priority DESC, resume_at ASC, updated_at ASC LIMIT ?`).bind(owner, now, now, capped).all()
      : await this.db.prepare(`SELECT * FROM mel_open_loops
          WHERE status IN ('open','waiting','resumable','failed','resuming')
            AND resume_at<=? AND (lease_until IS NULL OR lease_until<?)
          ORDER BY priority DESC, resume_at ASC, updated_at ASC LIMIT ?`).bind(now, now, capped).all();
    return (result.results || []).map(rowToLoop);
  }

  async claim(id, { token, now = Date.now(), leaseMs = 60_000 } = {}) {
    await this.ready();
    const leaseToken = asText(token);
    if (!leaseToken) throw new Error('claim token required');
    const leaseUntil = now + Math.max(1_000, asNumber(leaseMs, 60_000));
    const result = await this.db.prepare(`UPDATE mel_open_loops
      SET status='resuming', lease_token=?, lease_until=?, updated_at=?
      WHERE id=? AND status IN ('open','waiting','resumable','failed','resuming')
        AND resume_at<=? AND (lease_until IS NULL OR lease_until<?)`).bind(
      leaseToken, leaseUntil, now, id, now, now,
    ).run();
    if (!result?.meta?.changes) return null;
    return this.get(id);
  }
}

export class MemoryOpenLoopStore {
  constructor() {
    this.rows = new Map();
  }

  async get(id) {
    return clone(this.rows.get(id) || null);
  }

  async upsert(input, { expected = null } = {}) {
    const loop = normalizeLoop(input, input.updatedAt || Date.now());
    assertExpectedIdentity(expected, loop);
    const previous = this.rows.get(loop.id);
    assertLoopIdentity(previous, loop);
    assertLoopUnclaimed(previous);
    if (Boolean(previous) !== Boolean(expected) || (previous && JSON.stringify(loopSnapshot(previous)) !== JSON.stringify(loopSnapshot(expected)))) {
      throw loopWriteConflict();
    }
    if (previous && !input.createdAt) loop.createdAt = previous.createdAt;
    this.rows.set(loop.id, clone(loop));
    return this.get(loop.id);
  }

  async commitClaim(input, expectedToken, { now = Date.now() } = {}) {
    const token = asText(expectedToken);
    if (!token) throw new Error('commit claim token required');
    const loop = normalizeLoop(input, input.updatedAt || Date.now());
    const current = this.rows.get(loop.id);
    if (!current || current.status !== 'resuming' || current.leaseToken !== token || !(current.leaseUntil > now)) return null;
    this.rows.set(loop.id, clone(loop));
    return this.get(loop.id);
  }

  async renewClaim(id, { token, now = Date.now(), leaseMs = 60_000 } = {}) {
    const leaseToken = asText(token);
    const until = now + leaseMs;
    if (!leaseToken || !Number.isSafeInteger(now) || !Number.isSafeInteger(leaseMs) || leaseMs < 1000 || !Number.isSafeInteger(until)) {
      throw new Error('OPEN_LOOP_CLAIM_RENEW_INVALID');
    }
    const current = this.rows.get(id);
    if (!current || current.status !== 'resuming' || current.leaseToken !== leaseToken || !(current.leaseUntil > now)) return false;
    current.leaseUntil = Math.max(current.leaseUntil, until);
    this.rows.set(id, clone(current));
    return true;
  }

  async listDue({ owner = '', now = Date.now(), limit = 25 } = {}) {
    return [...this.rows.values()]
      .filter((loop) => (!owner || loop.owner === owner)
        && RECOVERABLE_STATUSES.has(loop.status)
        && loop.resumeAt <= now
        && (!loop.leaseUntil || loop.leaseUntil < now))
      .sort((a, b) => (b.priority - a.priority) || (a.resumeAt - b.resumeAt) || (a.updatedAt - b.updatedAt))
      .slice(0, limit)
      .map(clone);
  }

  async claim(id, { token, now = Date.now(), leaseMs = 60_000 } = {}) {
    const loop = this.rows.get(id);
    if (!loop || !RECOVERABLE_STATUSES.has(loop.status) || loop.resumeAt > now || (loop.leaseUntil && loop.leaseUntil >= now)) return null;
    loop.status = 'resuming';
    loop.leaseToken = asText(token);
    loop.leaseUntil = now + leaseMs;
    loop.updatedAt = now;
    this.rows.set(id, clone(loop));
    return clone(loop);
  }
}

// Keep the scheduler claim alive only while its execution callback is active.
// Loss of ownership cannot authorize another execution or a stale commit.
function startOpenLoopClaimHeartbeat(store, claimed, { now, leaseMs, schedule, cancel }) {
  let expiry = claimed.leaseUntil;
  let timer = null, pending = null, stopped = false, lost = false;
  const interval = Math.max(1, Math.floor(leaseMs / 3));
  const arm = () => {
    if (!stopped && !lost) timer = schedule(tick, Math.min(interval, Math.max(0, expiry - now())));
  };
  function tick() {
    timer = null;
    if (stopped || lost || pending) return;
    const at = now();
    if (at >= expiry) { lost = true; return; }
    pending = Promise.resolve().then(async () => {
      if (await store.renewClaim(claimed.id, { token: claimed.leaseToken, now: at, leaseMs })) {
        expiry = Math.max(expiry, at + leaseMs);
      } else lost = true;
    }).catch(() => { lost = true; }).finally(() => { pending = null; arm(); });
    return pending;
  }
  arm();
  return {
    async stop() {
      stopped = true;
      if (timer !== null) { cancel(timer); timer = null; }
      await pending;
      return !lost && now() < expiry;
    },
  };
}

export class OpenLoopService {
  constructor(store, { now = () => Date.now(), id = () => crypto.randomUUID(), schedule = setTimeout, cancel = clearTimeout } = {}) {
    if (!store) throw new Error('open-loop store required');
    this.store = store;
    this.now = now;
    this.id = id;
    this.schedule = schedule;
    this.cancel = cancel;
  }

  async resolveId(input) {
    const id = asText(input.id) || openLoopId(input);
    if (input.id || !id.startsWith('pair-') || id.includes('::')) return id;
    const legacy = asText(input.conversationId) + '::' + asText(input.taskId);
    const previous = await this.store.get(legacy);
    return previous && previous.taskId === asText(input.taskId) && previous.conversationId === asText(input.conversationId) ? legacy : id;
  }

  async capture(input = {}, { onlyIfMissing = false } = {}) {
    const now = this.now();
    const id = await this.resolveId(input);
    const previous = await this.store.get(id);
    assertLoopIdentity(previous, input);
    if (previous && onlyIfMissing) return previous;
    if (previous && input.sourceEventId && previous.sourceEventId === input.sourceEventId) return previous;
    assertLoopUnclaimed(previous);
    return this.store.upsert(normalizeLoop({
      ...previous,
      ...input,
      id,
      createdAt: previous?.createdAt || now,
      updatedAt: now,
      metadata: { ...(previous?.metadata || {}), ...(input.metadata || {}) },
      checkpoint: input.checkpoint ?? previous?.checkpoint ?? {},
      leaseToken: null,
      leaseUntil: null,
    }, now), { expected: previous });
  }

  async recordEvent({ id = '', type, taskId, conversationId, owner = '', payload = {}, at } = {}) {
    const now = asNumber(at, this.now());
    const loopId = await this.resolveId({ id, taskId, conversationId });
    const previous = await this.store.get(loopId);
    assertLoopIdentity(previous, { owner, taskId, conversationId });
    if (!previous) {
      if (!taskId || !conversationId) throw new Error('unknown loop requires taskId and conversationId');
      return this.store.upsert(normalizeLoop({
        id: loopId,
        taskId,
        conversationId,
        owner,
        sourceEventId: payload.eventId || '',
        status: eventStatus(type, payload) || 'open',
        nextAction: payload.nextAction || '',
        resumeAt: payload.resumeAt ?? 0,
        checkpoint: payload.checkpoint || {},
        metadata: { ...(payload.metadata || {}), lastEventType: asText(type) },
        createdAt: now,
        updatedAt: now,
      }, now), { expected: null });
    }

    if (TERMINAL_STATUSES.has(previous.status) && now < previous.updatedAt) return previous;
    const eventId = asText(payload.eventId);
    if (eventId && previous.sourceEventId === eventId) return previous;
    assertLoopUnclaimed(previous);
    const status = eventStatus(type, payload) || previous.status;
    return this.store.upsert(normalizeLoop({
      ...previous,
      sourceEventId: eventId || previous.sourceEventId,
      status,
      nextAction: payload.nextAction ?? previous.nextAction,
      resumeAt: payload.resumeAt ?? previous.resumeAt,
      checkpoint: payload.checkpoint ?? previous.checkpoint,
      metadata: {
        ...(previous.metadata || {}),
        ...(payload.metadata || {}),
        lastEventType: asText(type),
      },
      updatedAt: now,
      completedAt: TERMINAL_STATUSES.has(status) ? now : null,
      leaseToken: null,
      leaseUntil: null,
    }, now), { expected: previous });
  }

  async resumeDue({ owner = '', limit = 10, execute, leaseMs = 60_000, retryDelayMs = 60_000 } = {}) {
    if (typeof execute !== 'function') throw new Error('execute callback required');
    leaseMs = Math.max(1000, Math.trunc(asNumber(leaseMs, 60_000)));
    const now = this.now();
    const due = await this.store.listDue({ owner, now, limit });
    const outcomes = [];

    for (const candidate of due) {
      const token = this.id();
      const claimed = await this.store.claim(candidate.id, { token, now: this.now(), leaseMs });
      if (!claimed || claimed.leaseToken !== token || !(claimed.leaseUntil > this.now())) continue;
      const heartbeat = startOpenLoopClaimHeartbeat(this.store, claimed, {
        now: this.now, leaseMs, schedule: this.schedule, cancel: this.cancel,
      });
      const deferLost = async () => ({ id: candidate.id, ok: false, advanced: false, deferred: true,
        error: 'OPEN_LOOP_CLAIM_SUPERSEDED', loop: await this.store.get(candidate.id) });
      try {
        const result = await execute(clone(claimed));
        if (!await heartbeat.stop()) { outcomes.push(await deferLost()); continue; }
        const settledAt = this.now();
        const completed = result?.completed === true;
        const status = completed ? 'completed' : normalizeStatus(result?.status || 'resumable');
        const saved = await this.store.commitClaim(normalizeLoop({
          ...claimed,
          status,
          nextAction: result?.nextAction ?? claimed.nextAction,
          resumeAt: completed ? 0 : Math.max(settledAt, asNumber(result?.resumeAt, settledAt)),
          checkpoint: result?.checkpoint ?? claimed.checkpoint,
          metadata: { ...(claimed.metadata || {}), ...(result?.metadata || {}) },
          updatedAt: settledAt,
          completedAt: completed ? settledAt : null,
          leaseToken: null,
          leaseUntil: null,
        }, settledAt), token, { now: settledAt });
        if (!saved) {
          outcomes.push({ id: candidate.id, ok: false, advanced: false, deferred: true,
            error: 'OPEN_LOOP_CLAIM_SUPERSEDED', loop: await this.store.get(candidate.id) });
          continue;
        }
        outcomes.push({ id: candidate.id, ok: true, advanced: result?.advanced === true, deferred: result?.deferred === true, loop: saved });
      } catch (error) {
        if (!await heartbeat.stop()) { outcomes.push(await deferLost()); continue; }
        const settledAt = this.now();
        const saved = await this.store.commitClaim(normalizeLoop({
          ...claimed,
          status: 'failed',
          resumeAt: settledAt + Math.max(1_000, asNumber(retryDelayMs, 60_000)),
          metadata: {
            ...(claimed.metadata || {}),
            lastError: asText(error?.message || error),
          },
          updatedAt: settledAt,
          completedAt: null,
          leaseToken: null,
          leaseUntil: null,
        }, settledAt), token, { now: settledAt });
        if (!saved) {
          outcomes.push({ id: candidate.id, ok: false, advanced: false, deferred: true,
            error: 'OPEN_LOOP_CLAIM_SUPERSEDED', loop: await this.store.get(candidate.id) });
          continue;
        }
        outcomes.push({ id: candidate.id, ok: false, advanced: false, deferred: false, error: saved.metadata.lastError, loop: saved });
      }
    }
    return outcomes;
  }
}

export function createOpenLoopService(env, options = {}) {
  if (!env?.DB) throw new Error('env.DB required');
  return new OpenLoopService(new D1OpenLoopStore(env.DB), options);
}
