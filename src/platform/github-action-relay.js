function relayError(code, status = 500) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function parseJson(value, fallback = null) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function normalizeRow(row) {
  if (!row) return null;
  return {
    id: String(row.id || ''),
    status: String(row.status || ''),
    workflow: String(row.workflow || ''),
    ref: String(row.ref || ''),
    inputs: parseJson(row.inputs_json, {}),
    result: parseJson(row.result_json, null),
    error: row.error || null,
    created_at: Number(row.created_at || 0),
    updated_at: Number(row.updated_at || 0),
    claimed_at: row.claimed_at == null ? null : Number(row.claimed_at),
    completed_at: row.completed_at == null ? null : Number(row.completed_at),
  };
}

export class D1GitHubActionRelayStore {
  constructor(db) {
    if (!db || typeof db.prepare !== 'function') throw relayError('GITHUB_RELAY_DB_REQUIRED', 503);
    this.db = db;
    this.ready = null;
    this.transport = 'd1-github-actions-relay';
  }

  async init() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(`CREATE TABLE IF NOT EXISTS github_action_relay_jobs (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          workflow TEXT NOT NULL,
          ref TEXT NOT NULL,
          inputs_json TEXT NOT NULL DEFAULT '{}',
          result_json TEXT,
          error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          claimed_at INTEGER,
          completed_at INTEGER
        )`).run();
        await this.db.prepare(`CREATE INDEX IF NOT EXISTS idx_github_action_relay_jobs_status_created
          ON github_action_relay_jobs(status, created_at)`).run();
        await this.db.prepare(`CREATE TABLE IF NOT EXISTS github_action_relay_state (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          last_seen_at INTEGER NOT NULL,
          metadata_json TEXT NOT NULL DEFAULT '{}'
        )`).run();
      })();
    }
    await this.ready;
  }

  async heartbeat({ status = 'ONLINE', metadata = {}, now = Date.now() } = {}) {
    await this.init();
    await this.db.prepare(`INSERT INTO github_action_relay_state(id,status,last_seen_at,metadata_json)
      VALUES('primary',?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        status=excluded.status,
        last_seen_at=excluded.last_seen_at,
        metadata_json=excluded.metadata_json`)
      .bind(String(status || 'ONLINE').slice(0, 40), Number(now), JSON.stringify(metadata || {}))
      .run();
    return this.health({ now });
  }

  async health({ now = Date.now(), onlineWithinMs = 10 * 60 * 1000 } = {}) {
    await this.init();
    const row = await this.db.prepare(`SELECT status,last_seen_at,metadata_json
      FROM github_action_relay_state WHERE id='primary'`).first();
    const lastSeenAt = Number(row?.last_seen_at || 0);
    const online = Boolean(row && String(row.status || '').toUpperCase() === 'ONLINE' && now - lastSeenAt <= onlineWithinMs);
    const stale = await this.db.prepare(`SELECT COUNT(*) AS count FROM github_action_relay_jobs
      WHERE status='CLAIMED' AND claimed_at<=?`).bind(now - 10 * 60 * 1000).first();
    return {
      online,
      stale_claims: Number(stale?.count || 0),
      stale_claim_threshold_ms: 10 * 60 * 1000,
      status: row?.status || 'OFFLINE',
      last_seen_at: lastSeenAt || null,
      metadata: parseJson(row?.metadata_json, {}),
    };
  }

  // A bounded, read-only projection: no inputs, credentials or state changes.
  async reconciliationCandidates({ now = Date.now(), limit = 25 } = {}) {
    await this.init();
    const bounded = Number.isSafeInteger(limit) ? Math.max(1, Math.min(50, limit)) : 25;
    const rows = await this.db.prepare(`SELECT id,workflow,ref,claimed_at
      FROM github_action_relay_jobs
      WHERE status='CLAIMED' AND claimed_at<=?
      ORDER BY claimed_at ASC,id ASC LIMIT ?`)
      .bind(now - 10 * 60 * 1000, bounded).all();
    return (rows.results || []).map(row => ({
      id: String(row.id), workflow: String(row.workflow),
      ref: String(row.ref), claimed_at: Number(row.claimed_at),
    }));
  }

  async enqueue({ workflow, ref, inputs = {}, id = `gh-relay-${crypto.randomUUID()}`, now = Date.now() } = {}) {
    await this.init();
    await this.db.prepare(`INSERT INTO github_action_relay_jobs
      (id,status,workflow,ref,inputs_json,result_json,error,created_at,updated_at,claimed_at,completed_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, 'QUEUED', String(workflow), String(ref), JSON.stringify(inputs || {}), null, null, now, now, null, null)
      .run();
    return this.get(id);
  }

  async get(id) {
    await this.init();
    const row = await this.db.prepare('SELECT * FROM github_action_relay_jobs WHERE id=?')
      .bind(String(id || '')).first();
    return normalizeRow(row);
  }

  async claim({ now = Date.now() } = {}) {
    await this.init();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const row = await this.db.prepare(`SELECT id FROM github_action_relay_jobs
        WHERE status='QUEUED' ORDER BY created_at ASC LIMIT 1`).first();
      if (!row?.id) return null;
      const result = await this.db.prepare(`UPDATE github_action_relay_jobs
        SET status='CLAIMED',claimed_at=?,updated_at=?
        WHERE id=? AND status='QUEUED'`)
        .bind(now, now, row.id).run();
      const changes = Number(result?.meta?.changes ?? result?.changes ?? 0);
      // A zero-row compare-and-swap means a concurrent relay claimed it first.
      // Reading that other worker's CLAIMED row must never grant us its lease.
      if (changes === 1) {
        const claimed = await this.get(row.id);
        if (claimed?.status === 'CLAIMED' && claimed.claimed_at === now) return claimed;
      }
    }
    return null;
  }

  async complete(id, { status, result = null, error = null, now = Date.now() } = {}) {
    await this.init();
    const normalized = String(status || '').toUpperCase();
    if (!['DISPATCHED', 'FAILED'].includes(normalized)) throw relayError('GITHUB_RELAY_RESULT_STATUS_INVALID', 400);
    const current = await this.get(id);
    if (!current) throw relayError('GITHUB_RELAY_JOB_NOT_FOUND', 404);
    if (!['CLAIMED', 'QUEUED'].includes(current.status)) {
      if (current.status === normalized) return current;
      throw relayError('GITHUB_RELAY_JOB_NOT_CLAIMABLE', 409);
    }
    const write = await this.db.prepare(`UPDATE github_action_relay_jobs SET
      status=?,result_json=?,error=?,updated_at=?,completed_at=?
      WHERE id=? AND status=? AND updated_at=?`)
      .bind(
        normalized,
        result == null ? null : JSON.stringify(result),
        error ? String(error).slice(0, 500) : null,
        now,
        now,
        String(id),
        current.status,
        current.updated_at,
      ).run();
    const latest = await this.get(id);
    if (Number(write?.meta?.changes ?? write?.changes ?? 0) === 1) return latest;
    if (latest?.status === normalized) return latest;
    throw relayError('GITHUB_RELAY_JOB_NOT_CLAIMABLE', 409);
  }
}
