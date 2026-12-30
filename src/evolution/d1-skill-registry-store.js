import { SKILL_REGISTRY_SCHEMA, SkillRegistry } from './skill-registry.js';

function requiredText(value, code) {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(code);
  return text;
}

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

export class D1SkillRegistryStore {
  constructor(db, { registryKey = 'system' } = {}) {
    if (!db) throw new Error('SKILL_REGISTRY_DB_REQUIRED');
    this.db = db;
    this.registryKey = requiredText(registryKey, 'SKILL_REGISTRY_KEY_REQUIRED');
    if (this.registryKey.length > 200) throw new Error('SKILL_REGISTRY_KEY_INVALID');
    this._ready = false;
    this._base = undefined;
    this._busy = false;
    this._uncertain = false;
  }

  async ready() {
    if (this._ready) return this;
    await this.db.prepare(`CREATE TABLE IF NOT EXISTS mel_skill_registry_snapshots (
      registry_key TEXT PRIMARY KEY,
      schema_version TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      checksum_sha256 TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`).run();
    this._ready = true;
    return this;
  }

  async load() {
    if (this._busy || this._uncertain || this._base !== undefined) throw new Error('SKILL_REGISTRY_STORE_RESTORE_REQUIRED');
    this._busy = true;
    try {
      await this.ready();
      const row = await this.db.prepare(
        'SELECT registry_key, schema_version, snapshot_json, checksum_sha256, updated_at FROM mel_skill_registry_snapshots WHERE registry_key=?'
      ).bind(this.registryKey).first();
      if (!row) {
        this._base = null;
        return null;
      }
      if (row.schema_version !== SKILL_REGISTRY_SCHEMA) throw new Error('SKILL_REGISTRY_STORE_SCHEMA_MISMATCH');
      if (typeof row.snapshot_json !== 'string' || row.registry_key !== this.registryKey ||
          !Number.isSafeInteger(row.updated_at) || row.updated_at < 0) throw new Error('SKILL_REGISTRY_STORE_CORRUPT');
      const actualChecksum = await sha256(row.snapshot_json);
      if (actualChecksum !== row.checksum_sha256) throw new Error('SKILL_REGISTRY_STORE_CHECKSUM_MISMATCH');
      let snapshot;
      try { snapshot = JSON.parse(row.snapshot_json); }
      catch { throw new Error('SKILL_REGISTRY_STORE_CORRUPT'); }
      if (snapshot?.schema !== SKILL_REGISTRY_SCHEMA) throw new Error('SKILL_REGISTRY_STORE_SCHEMA_MISMATCH');
      this._base = { ...row };
      return clone(snapshot);
    } catch (error) {
      this._uncertain = true;
      throw error;
    } finally { this._busy = false; }
  }

  async save(snapshot, {moduleLabFence=null}={}) {
    if (!snapshot || snapshot.schema !== SKILL_REGISTRY_SCHEMA || !Array.isArray(snapshot.entries)) {
      throw new Error('SKILL_REGISTRY_SNAPSHOT_INVALID');
    }
    if (this._busy || this._uncertain) throw new Error('SKILL_REGISTRY_STORE_RESTORE_REQUIRED');
    this._busy = true;
    try {
      // A store that has never loaded may create an absent registry, but
      // cannot overwrite a preexisting snapshot. Never auto-refresh on save.
      const base = this._base;
      const snapshotJson = JSON.stringify(snapshot);
      await this.ready();
      const checksum = await sha256(snapshotJson);
      const updatedAt = Math.max(Date.now(), (base?.updated_at ?? 0) + 1);
      if (!Number.isSafeInteger(updatedAt)) throw new Error('SKILL_REGISTRY_STORE_REVISION_INVALID');
      let result;
      // The private Module Lab production-candidate path must bind the live
      // owner row and proof expiry to the same SQL statement as the CAS.
      // Other registry operations retain their existing CAS contract.
      const fenced=moduleLabFence!==null;
      const exact=moduleLabFence?.exact,expires=moduleLabFence?.expires_at;
      if(fenced&&(!Array.isArray(exact)||exact.length!==5||exact[0]!=='mel-autonomy-control'||
        !Number.isSafeInteger(exact[1])||!['RUNNING','MAX_AUTONOMY'].includes(exact[2])||
        typeof exact[4]!=='string'||!Number.isSafeInteger(expires)||expires<=Date.now()))
        throw new Error('SKILL_REGISTRY_STORE_MODULE_FENCE_INVALID');
      const fenceSql=fenced?`EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND last_seen=?
        AND status=? AND metadata_json=?)
        AND ?>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)`:'';
      const fenceArgs=fenced?[exact[0],exact[1],exact[2],exact[4],expires]:[];
      try {
        result = base == null
          ? await this.db.prepare(`INSERT INTO mel_skill_registry_snapshots(
              registry_key, schema_version, snapshot_json, checksum_sha256, updated_at
            ) ${fenced?'SELECT ?,?,?,?,? WHERE '+fenceSql:'VALUES(?,?,?,?,?)'}
            ON CONFLICT(registry_key) DO NOTHING`).bind(
              this.registryKey, SKILL_REGISTRY_SCHEMA, snapshotJson, checksum, updatedAt,...fenceArgs).run()
          : await this.db.prepare(`UPDATE mel_skill_registry_snapshots SET
              schema_version=?, snapshot_json=?, checksum_sha256=?, updated_at=?
              WHERE registry_key=? AND schema_version=? AND snapshot_json=? AND checksum_sha256=? AND updated_at=?
              ${fenced?'AND '+fenceSql:''}`).bind(
              SKILL_REGISTRY_SCHEMA, snapshotJson, checksum, updatedAt, this.registryKey,
              base.schema_version, base.snapshot_json, base.checksum_sha256, base.updated_at,...fenceArgs).run();
      } catch {
        this._uncertain = true;
        throw new Error('SKILL_REGISTRY_STORE_WRITE_UNCONFIRMED_DO_NOT_RETRY');
      }
      if (result?.success !== true || ![0, 1].includes(result?.meta?.changes)) {
        this._uncertain = true;
        throw new Error('SKILL_REGISTRY_STORE_WRITE_UNCONFIRMED_DO_NOT_RETRY');
      }
      if (result.meta.changes !== 1) {
        this._uncertain = true;
        throw new Error('SKILL_REGISTRY_STORE_CONFLICT_RESTORE_REQUIRED');
      }
      this._base = {registry_key:this.registryKey, schema_version:SKILL_REGISTRY_SCHEMA,
        snapshot_json:snapshotJson, checksum_sha256:checksum, updated_at:updatedAt};
      return {registry_key:this.registryKey, schema:SKILL_REGISTRY_SCHEMA, checksum_sha256:checksum, updated_at:updatedAt};
    } finally { this._busy = false; }
  }
}

export async function restoreD1SkillRegistry(db, options = {}) {
  const store = new D1SkillRegistryStore(db, options);
  return SkillRegistry.restore(store);
}
