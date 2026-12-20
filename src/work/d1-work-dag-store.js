import { decodeLegacyWorkDraft, signWorkDagCheckpoint, validateWorkDag, verifyWorkDag } from './work-dag.js';

const MAX_RECORD_BYTES = 900_000;

function workError(code) {
  return Object.assign(new Error(code), { code });
}

/**
 * Durable store for general-purpose MEL Work DAGs. Each instance is pinned to
 * exactly one DAG id so a caller cannot accidentally read or overwrite another
 * task. The table bootstrap is additive and idempotent for existing D1 databases.
 */
export class D1WorkDagStore {
  constructor(db, dagId) {
    if (!db) throw workError('WORK_DAG_DB_REQUIRED');
    if (!dagId || String(dagId).length > 200) throw workError('WORK_DAG_ID_REQUIRED');
    this.db = db;
    this.dagId = String(dagId);
    this.ready = null;
    this.runLease = null;
  }

  // Bound only to the Work runner that acquired the D1 execution lease.
  // Unrelated read-only status and legitimate teacher writes stay unchanged.
  bindRunLease(lease) {
    if (!lease || lease.dagId !== this.dagId || !String(lease.token || '').trim()) {
      throw workError('WORK_DAG_LEASE_ID_MISMATCH');
    }
    this.runLease = { dagId: this.dagId, token: lease.token };
  }

  async init() {
    if (!this.ready) {
      this.ready = this.db.prepare(`CREATE TABLE IF NOT EXISTS work_dags (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        status TEXT NOT NULL,
        record_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`).run();
    }
    const pending = this.ready;
    try {
      await pending;
    } catch (error) {
      // A transient D1 failure must not permanently poison this store.
      if (this.ready === pending) this.ready = null;
      throw error;
    }
  }

  async load({ readOnly = false } = {}) {
    if (!readOnly) await this.init();
    let row;
    try {
      row = await this.db.prepare('SELECT record_json FROM work_dags WHERE id=?').bind(this.dagId).first();
    } catch (error) {
      // Only a confirmed virgin store is empty. Connection errors and
      // incompatible schemas must remain visible to the caller.
      if (readOnly && /no such table: (?:main\.)?work_dags\b/i.test(error?.message || '')) {
        const table = await this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='work_dags' LIMIT 1").first();
        if (table === null) return null;
      }
      throw error;
    }
    if (row === null) return null;
    if (!row || typeof row !== 'object') throw workError('WORK_DAG_STATUS_INVALID');
    let dag;
    try {
      dag = JSON.parse(row.record_json);
    } catch {
      throw workError('WORK_DAG_STORE_CORRUPT');
    }
    if (dag?.id !== this.dagId) throw workError('WORK_DAG_STORE_ID_MISMATCH');
    try {
      await verifyWorkDag(dag);
      return dag;
    } catch (error) {
      if (error?.code !== 'WORK_DAG_INTEGRITY_MISMATCH' || row.record_json.length > MAX_RECORD_BYTES
          || JSON.stringify(dag) !== row.record_json) throw error;
      const decoded = await decodeLegacyWorkDraft(dag);
      if (!decoded) throw error;
      // The late read also fences a concurrent update. A different row
      // or divergent queue index cannot authorize this historical view.
      const current = await this.db.prepare(`SELECT record_json FROM work_dags WHERE id=?
        AND job_id=? AND status=? AND created_at=? AND updated_at=?`)
        .bind(this.dagId, dag.job_id, dag.status, dag.created_at, dag.updated_at).first();
      if (current?.record_json !== row.record_json) throw error;
      return decoded;
    }
  }

  // Creation must never replace a running or completed DAG, even when two
  // requests both observed WORK_DAG_NOT_FOUND before either wrote to D1.
  async createNew(dag) {
    await this.init();
    validateWorkDag(dag);
    if (dag.id !== this.dagId) throw workError('WORK_DAG_STORE_ID_MISMATCH');
    const signed = await signWorkDagCheckpoint(dag);
    const serialized = JSON.stringify(signed);
    if (new TextEncoder().encode(serialized).length > MAX_RECORD_BYTES) {
      throw workError('WORK_DAG_STORE_RECORD_TOO_LARGE');
    }
    const inserted = await this.db.prepare(`INSERT OR IGNORE INTO work_dags
      (id,job_id,status,record_json,created_at,updated_at) VALUES(?,?,?,?,?,?)`)
      .bind(signed.id, signed.job_id, signed.status, serialized, Number(signed.created_at || Date.now()), Number(signed.updated_at || Date.now()))
      .run();
    const changed = inserted?.meta?.changes;
    if (inserted?.success === false || (changed !== 0 && changed !== 1)) throw workError('WORK_DAG_CREATE_UNVERIFIED');
    if (changed !== 1) throw workError('WORK_DAG_ALREADY_EXISTS');
    return signed;
  }

  async save(dag) {
    await this.init();
    validateWorkDag(dag);
    if (dag.id !== this.dagId) throw workError('WORK_DAG_STORE_ID_MISMATCH');
    const signed = await signWorkDagCheckpoint(dag);
    const serialized = JSON.stringify(signed);
    if (new TextEncoder().encode(serialized).length > MAX_RECORD_BYTES) {
      throw workError('WORK_DAG_STORE_RECORD_TOO_LARGE');
    }
    if (this.runLease) {
      // One conditional D1 statement proves lease ownership *at the instant
      // of persistence*. An expired worker can never overwrite a successor.
      const result = await this.db.prepare(`UPDATE work_dags SET
        job_id=?, status=?, record_json=?, updated_at=?
        WHERE id=? AND EXISTS (
          SELECT 1 FROM work_dag_run_leases
          WHERE dag_id=? AND lease_token=? AND lease_until>?
        )`)
        .bind(signed.job_id, signed.status, serialized, Number(signed.updated_at || Date.now()),
          signed.id, signed.id, this.runLease.token, Date.now())
        .run();
      const changes = Number(result?.meta?.changes);
      if (changes !== 1) throw workError('WORK_DAG_LEASE_LOST');
      return signed;
    }
    await this.db.prepare(`INSERT INTO work_dags(id,job_id,status,record_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET job_id=excluded.job_id,status=excluded.status,record_json=excluded.record_json,updated_at=excluded.updated_at`)
      .bind(signed.id, signed.job_id, signed.status, serialized, Number(signed.created_at || Date.now()), Number(signed.updated_at || Date.now()))
      .run();
    return signed;
  }
}
