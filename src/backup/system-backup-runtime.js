import { createVerifiedBackupService } from './backup-service.js';
import { requireValue } from '../core/contracts.js';
import { APP_VERSION, DB_SCHEMA_VERSION } from '../core/config.js';
import { migrate } from '../persistence/migrations.js';
import { ENCRYPTED_BACKUP_SCHEMA, createEnvBackupEncryptionCodec } from './encrypted-backup-storage.js';
import { backupR2ObjectBytes } from './r2-byte-backup.js';
import { inspectRestoreCandidate } from './restore-service.js';

function deployedGitSha(env = {}) {
  const direct = String(env?.MEL_DEPLOYED_GIT_SHA || '').trim();
  if (/^[a-f0-9]{40}$/i.test(direct)) return direct.toLowerCase();
  try {
    const built = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? String(MEL_DEPLOYED_GIT_SHA || '').trim() : '';
    return /^[a-f0-9]{40}$/i.test(built) ? built.toLowerCase() : null;
  } catch {
    return null;
  }
}

function deployedGitBranch(env = {}) {
  const direct = String(env?.MEL_DEPLOYED_GIT_BRANCH || '').trim();
  if (direct) return direct;
  try {
    const built = typeof MEL_DEPLOYED_GIT_BRANCH !== 'undefined' ? String(MEL_DEPLOYED_GIT_BRANCH || '').trim() : '';
    return built || null;
  } catch {
    return null;
  }
}

export const SYSTEM_BACKUP_PREFIX = 'backups/system/';
export const RELEASE_BACKUP_BINDING_SCHEMA = 'MEL_RELEASE_BACKUP_BINDING_V1';
export const DEFAULT_SYSTEM_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_RELEASE_BACKUP_MAX_AGE_MS = 26 * 60 * 60 * 1000;
const MIN_SYSTEM_BACKUP_INTERVAL_MS = 15 * 60 * 1000;
const MAX_SYSTEM_BACKUP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_ROWS_PER_PAGE = 1000;
const DEFAULT_MAX_ROWS_PER_TABLE = 50_000;

function rows(result) {
  return Array.isArray(result?.results) ? result.results : [];
}

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

export async function exportD1SystemState(db, {
  pageSize = DEFAULT_ROWS_PER_PAGE,
  maxRowsPerTable = DEFAULT_MAX_ROWS_PER_TABLE,
} = {}) {
  requireValue(db?.prepare, 'BACKUP_DB_UNAVAILABLE', 503);
  const safePageSize = Math.max(1, Math.min(5000, Number(pageSize) || DEFAULT_ROWS_PER_PAGE));
  const safeMaxRows = Math.max(safePageSize, Math.min(250_000, Number(maxRowsPerTable) || DEFAULT_MAX_ROWS_PER_TABLE));
  function checkedRows(result) {
    if (result?.success === false || !Array.isArray(result?.results)) throw new Error('BACKUP_DB_READ_FAILED');
    return result.results;
  }
  const discovered = checkedRows(await db.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all());
  const tables = [];

  for (const descriptor of discovered) {
    const name = String(descriptor?.name || '').trim();
    if (!name) continue;
    // Cloudflare D1 exposes internal bookkeeping tables (for example _cf_KV)
    // through sqlite_master but rejects direct reads with SQLITE_AUTH. They are
    // platform state, not MEL-owned recoverable data, so a logical MEL backup
    // must never attempt to export them.
    if (name.startsWith('_cf_')) continue;
    const columns = checkedRows(await db.prepare(`PRAGMA table_xinfo(${quoteIdentifier(name)})`).all());
    if (!columns.length || columns.some(column => typeof column?.name !== 'string')) {
      throw new Error(`BACKUP_TABLE_SCHEMA_UNAVAILABLE:${name}`);
    }
    const columnNames = new Set(columns.map(column => column.name.toLowerCase()));
    const rowidName = ['rowid', '_rowid_', 'oid'].find(key => !columnNames.has(key));
    if (!rowidName) throw new Error(`BACKUP_TABLE_ROWID_UNAVAILABLE:${name}`);
    let cursorName = '__mel_backup_rowid';
    while (columnNames.has(cursorName.toLowerCase())) cursorName += '_';
    const orderBy = rowidName, cursorKey = quoteIdentifier(cursorName);
    const tableRows = [];
    let offset = 0;
    let lastRowid = null;
    while (true) {
      // Re-read both the boundary row and its identity in the next statement.
      const overlap = offset > 0 ? 1 : 0;
      const limit = Math.min(safePageSize, safeMaxRows - offset);
      const page = checkedRows(await db.prepare(
        `SELECT *, CAST(${orderBy} AS TEXT) AS ${cursorKey} FROM ${quoteIdentifier(name)} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
      ).bind(limit + overlap, offset - overlap).all()).slice();
      if (overlap) {
        const boundary = page.shift();
        if (!boundary || boundary[cursorName] !== lastRowid) throw new Error(`BACKUP_TABLE_CHANGED:${name}`);
        const { [cursorName]: ignored, ...row } = boundary;
        if (JSON.stringify(row) !== JSON.stringify(tableRows.at(-1))) throw new Error(`BACKUP_TABLE_CHANGED:${name}`);
      }
      for (const resultRow of page) {
        const { [cursorName]: rowid, ...row } = resultRow;
        if (typeof rowid !== 'string' || !/^-?(0|[1-9]\d*)$/.test(rowid) ||
            (lastRowid !== null && BigInt(rowid) <= BigInt(lastRowid))) {
          throw new Error(`BACKUP_TABLE_CHANGED:${name}`);
        }
        lastRowid = rowid;
        tableRows.push(row);
      }
      if (page.length < limit) break;
      offset += page.length;
      if (tableRows.length >= safeMaxRows) {
        const probe = checkedRows(await db.prepare(
          `SELECT * FROM ${quoteIdentifier(name)} ORDER BY ${orderBy} LIMIT 1 OFFSET ?`
        ).bind(tableRows.length).all());
        if (probe.length) throw new Error(`BACKUP_TABLE_ROW_LIMIT:${name}`);
        break;
      }
    }
    tables.push({
      name,
      schema: descriptor?.sql || null,
      rowCount: tableRows.length,
      rows: tableRows,
    });
  }

  return {
    type: 'MEL_D1_LOGICAL_EXPORT_V1',
    tableCount: tables.length,
    tables,
  };
}

export async function exportR2Inventory(bucket, { prefix = '' } = {}) {
  requireValue(bucket?.list, 'BACKUP_R2_UNAVAILABLE', 503);
  const objects = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const object of page?.objects || []) {
      const key = String(object?.key || '');
      if (!key || key.startsWith(SYSTEM_BACKUP_PREFIX)) continue;
      objects.push({
        key,
        size: Number(object?.size || 0),
        etag: object?.etag || null,
        uploaded: object?.uploaded instanceof Date ? object.uploaded.toISOString() : (object?.uploaded || null),
      });
    }
    cursor = page?.truncated && page?.cursor ? page.cursor : undefined;
  } while (cursor);

  objects.sort((a, b) => a.key.localeCompare(b.key));
  return {
    type: 'MEL_R2_INVENTORY_V1',
    objectCount: objects.length,
    objects,
  };
}

function parseMetadata(raw) {
  try { return raw ? JSON.parse(raw) : {}; }
  catch { return {}; }
}

function backupMetadataRow(row) {
  if (!row) return null;
  const metadata = parseMetadata(row.metadata_json);
  return {
    id: row.id,
    objectKey: row.object_key,
    createdAt: metadata.createdAt || new Date(Number(row.created_at) || 0).toISOString(),
    integritySha256: metadata.integritySha256 || null,
    sourceCount: Number(metadata.sourceCount || 0),
    verified: metadata.verified === true,
    encrypted: metadata.encrypted === true,
    encryptionSchema: metadata.encryptionSchema || null,
    encryptionAlgorithm: metadata.encryptionAlgorithm || null,
    encryptionKeyId: metadata.encryptionKeyId || null,
    restoreVerified: metadata.restoreVerified === true,
    restoreCode: metadata.restoreCode || null,
    restoreIntegritySha256: metadata.restoreIntegritySha256 || null,
    restoreDeployedGitSha: metadata.restoreDeployedGitSha || null,
    restoreTableCount: Number(metadata.restoreTableCount || 0),
    restoreRowCount: Number(metadata.restoreRowCount || 0),
    restoreR2ObjectCount: Number(metadata.restoreR2ObjectCount || 0),
  };
}

export function createR2D1BackupStorage({ db, bucket, encryptionCodec = null, readOnly = false }) {
  requireValue(db?.prepare, 'BACKUP_DB_UNAVAILABLE', 503);
  requireValue(bucket?.get && (readOnly === true || (bucket?.put && bucket?.delete)), 'BACKUP_R2_UNAVAILABLE', 503);

  const storage = {
    async put(snapshot, context = {}) {
      const id = String(snapshot?.id || '');
      const cryptographicVerification = context?.verification?.ok === true ? context.verification : null;
      const restoreProof = cryptographicVerification
        ? inspectRestoreCandidate(snapshot, { integrity: cryptographicVerification })
        : null;
      requireValue(/^[A-Za-z0-9._-]{1,160}$/.test(id), 'BACKUP_ID_INVALID');
      const existing = await db.prepare('SELECT object_key FROM backup_objects WHERE id=?').bind(id).first();
      requireValue(!existing, 'BACKUP_ID_EXISTS', 409);
      const encrypted = Boolean(encryptionCodec);
      const objectKey = `${SYSTEM_BACKUP_PREFIX}${id}${encrypted ? '.enc' : ''}.json`;
      const storedValue = encrypted ? await encryptionCodec.seal(snapshot) : snapshot;
      const payload = JSON.stringify(storedValue);
      // The D1 precheck is not a lock. Two writers may see the same absent ID.
      // Let R2 atomically reserve the key; never replace any existing ciphertext,
      // including an orphan left by an interrupted index write.
      const written = await bucket.put(objectKey, payload, {
        onlyIf: new Headers({ 'If-None-Match': '*' }),
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });
      requireValue(written !== null, 'BACKUP_ID_EXISTS', 409);

      // D1 may commit before its acknowledgement is lost. Deleting the object
      // on failure would then destroy a committed backup. Leave the immutable
      // object for explicit reconciliation instead of guessing or retrying.
      const indexed = await db.prepare('INSERT INTO backup_objects(id, object_key, metadata_json, created_at) VALUES(?,?,?,?)')
        .bind(id, objectKey, JSON.stringify({
          schema: snapshot.schema,
          createdAt: snapshot.createdAt,
          integritySha256: snapshot.integritySha256,
          sourceCount: snapshot.sourceCount,
          verified: cryptographicVerification?.ok === true || snapshot.verified === true,
          encrypted,
          encryptionSchema: encrypted ? encryptionCodec.schema : null,
          encryptionAlgorithm: encrypted ? encryptionCodec.algorithm : null,
          encryptionKeyId: encrypted ? encryptionCodec.key_id : null,
          restoreVerified: restoreProof?.ok === true,
          restoreCode: restoreProof?.code || null,
          restoreIntegritySha256: restoreProof?.ok === true ? snapshot.integritySha256 : null,
          restoreDeployedGitSha: restoreProof?.ok === true ? (restoreProof?.runtime?.deployedGitSha || null) : null,
          restoreTableCount: restoreProof?.ok === true ? Number(restoreProof?.database?.tableCount || 0) : null,
          restoreRowCount: restoreProof?.ok === true ? Number(restoreProof?.database?.rowCount || 0) : null,
          restoreR2ObjectCount: restoreProof?.ok === true ? Number(restoreProof?.r2?.objectCount || 0) : null,
        }), Date.parse(snapshot.createdAt) || Date.now())
        .run();
      requireValue(indexed?.success !== false, 'BACKUP_INDEX_WRITE_UNCONFIRMED', 503);
    },

    async get(id) {
      const requestedId = String(id || '');
      const readIndex = async () => rows(await db.prepare('SELECT id, object_key, metadata_json FROM backup_objects WHERE id=?').bind(requestedId).all());
      const indexedRows = await readIndex();
      if (indexedRows.length === 0) return null;
      requireValue(indexedRows.length === 1 && indexedRows[0]?.id === requestedId,
        'BACKUP_STORAGE_OBJECT_KEY_MISMATCH', 409);
      const row = indexedRows[0];
      if (!row?.object_key) return null;
      const objectKey = row.object_key;
      const metadataRaw = row.metadata_json;
      if (readOnly === true && !String(objectKey).startsWith(SYSTEM_BACKUP_PREFIX)) return null;
      // The index cannot redirect a recovery request to another authentic object.
      requireValue(/^[A-Za-z0-9._-]{1,160}$/.test(requestedId) &&
        [`${SYSTEM_BACKUP_PREFIX}${requestedId}.json`, `${SYSTEM_BACKUP_PREFIX}${requestedId}.enc.json`].includes(objectKey),
        'BACKUP_STORAGE_OBJECT_KEY_MISMATCH', 409);
      // A valid envelope with the same ID is not necessarily the indexed
      // snapshot. Bind the decrypted (or legacy) payload to its D1 digest.
      const expectedIntegrity = parseMetadata(metadataRaw)?.integritySha256;
      requireValue(typeof expectedIntegrity === 'string' && /^[a-f0-9]{64}$/.test(expectedIntegrity),
        'BACKUP_STORAGE_INTEGRITY_MISMATCH', 409);
      const requireIntegrity = snapshot => requireValue(snapshot?.integritySha256 === expectedIntegrity,
        'BACKUP_STORAGE_INTEGRITY_MISMATCH', 409);
      // Reject a revoked or rebound index observed across the asynchronous read.
      const requireCurrentIndex = async () => {
        const current = await readIndex();
        requireValue(current.length === 1 && current[0]?.id === requestedId &&
          current[0].object_key === objectKey && current[0].metadata_json === metadataRaw,
        'BACKUP_STORAGE_INDEX_CHANGED', 409);
      };
      const object = await bucket.get(objectKey);
      if (!object) return null;
      let parsed;
      try { parsed = JSON.parse(await object.text()); }
      catch { return null; }
      if (parsed?.schema === ENCRYPTED_BACKUP_SCHEMA) {
        requireValue(encryptionCodec?.open, 'BACKUP_ENCRYPTION_CODEC_REQUIRED', 503);
        const snapshot = await encryptionCodec.open(parsed);
        requireValue(snapshot?.id === requestedId, 'BACKUP_STORAGE_SNAPSHOT_ID_MISMATCH', 409);
        requireIntegrity(snapshot);
        await requireCurrentIndex();
        return snapshot;
      }
      if (encryptionCodec || String(objectKey).endsWith('.enc.json')) {
        throw Object.assign(new Error('BACKUP_ENCRYPTION_EXPECTED'), { code: 'BACKUP_ENCRYPTION_EXPECTED', status: 409 });
      }
      requireValue(parsed?.id === requestedId, 'BACKUP_STORAGE_SNAPSHOT_ID_MISMATCH', 409);
      requireIntegrity(parsed);
      await requireCurrentIndex();
      return parsed;
    },

    async metadata(id) {
      const row = await db.prepare(
        "SELECT id, object_key, metadata_json, created_at FROM backup_objects WHERE id=? AND object_key LIKE 'backups/system/%'"
      ).bind(String(id || '')).first();
      return backupMetadataRow(row);
    },

    async list({ limit = 20 } = {}) {
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
      const result = await db.prepare(
        "SELECT id, object_key, metadata_json, created_at FROM backup_objects WHERE object_key LIKE 'backups/system/%' ORDER BY created_at DESC LIMIT ?"
      ).bind(safeLimit).all();
      return rows(result).map(backupMetadataRow).filter(Boolean);
    },
  };
  if (readOnly === true) return Object.freeze({ get: storage.get, list: storage.list, metadata: storage.metadata });
  return storage;
}

function releaseBackupMaxAgeMs(env, override) {
  const requested = Number(override ?? env?.MEL_RELEASE_BACKUP_MAX_AGE_MS ?? DEFAULT_RELEASE_BACKUP_MAX_AGE_MS);
  if (!Number.isFinite(requested) || requested <= 0) return DEFAULT_RELEASE_BACKUP_MAX_AGE_MS;
  return Math.max(15 * 60 * 1000, Math.min(48 * 60 * 60 * 1000, requested));
}

async function sha256HexText(value) {
  const bytes = new TextEncoder().encode(String(value || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function releaseBindingCanonical(value = {}) {
  return JSON.stringify({
    schema: RELEASE_BACKUP_BINDING_SCHEMA,
    deployed_sha: String(value.deployed_sha || '').toLowerCase(),
    snapshot_id: String(value.snapshot_id || ''),
    snapshot_integrity_sha256: String(value.snapshot_integrity_sha256 || '').toLowerCase(),
    snapshot_deployed_sha: String(value.snapshot_deployed_sha || '').toLowerCase(),
    snapshot_created_at: String(value.snapshot_created_at || ''),
    bound_at: Number(value.bound_at || 0),
  });
}

function verifiedRestoreMetadata(row) {
  const integrity = String(row?.integritySha256 || '').toLowerCase();
  const restoreIntegrity = String(row?.restoreIntegritySha256 || '').toLowerCase();
  const restoreSha = String(row?.restoreDeployedGitSha || '').toLowerCase();
  return Boolean(row?.id)
    && row?.verified === true
    && row?.restoreVerified === true
    && /^[a-f0-9]{64}$/.test(integrity)
    && integrity === restoreIntegrity
    && /^[a-f0-9]{40}$/.test(restoreSha);
}

export function backupStorageForEnv(env, { readOnly = false } = {}) {
  const keyId = String(env?.MEL_BACKUP_ENCRYPTION_KEY_ID || '').trim();
  const key = String(env?.MEL_BACKUP_ENCRYPTION_KEY_B64 || '').trim();
  const requested = Boolean(keyId || key);
  requireValue(!requested || Boolean(keyId && key), 'BACKUP_ENCRYPTION_CONFIG_INCOMPLETE', 503);
  const codec = requested ? createEnvBackupEncryptionCodec(env) : null;
  return createR2D1BackupStorage({ db: env.DB, bucket: env.MEDIA_BUCKET, encryptionCodec: codec, readOnly });
}

export async function createReleaseBackupBinding(env, {
  now = () => new Date().toISOString(),
  maxAgeMs,
} = {}) {
  requireValue(env?.DB?.prepare, 'BACKUP_DB_UNAVAILABLE', 503);
  requireValue(env?.MEDIA_BUCKET?.put && env?.MEDIA_BUCKET?.get, 'BACKUP_R2_UNAVAILABLE', 503);
  await migrate(env.DB);

  const deployedSha = deployedGitSha(env);
  if (!deployedSha) return { ok: false, status: 'DEPLOYED_SHA_INVALID' };

  const currentIso = now();
  const currentMs = Date.parse(currentIso);
  if (!Number.isFinite(currentMs)) return { ok: false, status: 'BACKUP_TIME_INVALID' };

  const maxAge = releaseBackupMaxAgeMs(env, maxAgeMs);
  const storage = backupStorageForEnv(env);
  const candidates = await storage.list({ limit: 100 });
  const snapshot = candidates.find((row) => {
    if (!verifiedRestoreMetadata(row)) return false;
    const createdMs = Date.parse(row?.createdAt || '');
    return Number.isFinite(createdMs) && createdMs <= currentMs && currentMs - createdMs <= maxAge;
  }) || null;

  if (!snapshot) {
    return {
      ok: false,
      status: 'NO_RECENT_VERIFIED_SYSTEM_BACKUP',
      max_age_ms: maxAge,
    };
  }

  const boundAt = currentMs;
  const payload = {
    schema: RELEASE_BACKUP_BINDING_SCHEMA,
    deployed_sha: deployedSha,
    snapshot_id: snapshot.id,
    snapshot_integrity_sha256: String(snapshot.integritySha256 || '').toLowerCase(),
    snapshot_deployed_sha: String(snapshot.restoreDeployedGitSha || '').toLowerCase(),
    snapshot_created_at: snapshot.createdAt,
    bound_at: boundAt,
  };
  const bindingSha256 = await sha256HexText(releaseBindingCanonical(payload));

  await env.DB.prepare(`INSERT OR REPLACE INTO release_backup_bindings(
    deployed_sha,snapshot_id,snapshot_integrity_sha256,snapshot_deployed_sha,snapshot_created_at,bound_at,binding_sha256
  ) VALUES(?,?,?,?,?,?,?)`)
    .bind(
      payload.deployed_sha,
      payload.snapshot_id,
      payload.snapshot_integrity_sha256,
      payload.snapshot_deployed_sha || null,
      payload.snapshot_created_at,
      payload.bound_at,
      bindingSha256,
    )
    .run();

  return {
    ok: true,
    status: 'RELEASE_BACKUP_BOUND',
    deployed_sha: deployedSha,
    snapshot_id: snapshot.id,
    snapshot_integrity_sha256: payload.snapshot_integrity_sha256,
    snapshot_deployed_sha: payload.snapshot_deployed_sha || null,
    snapshot_created_at: payload.snapshot_created_at,
    binding_sha256: bindingSha256,
    max_age_ms: maxAge,
  };
}

export async function readReleaseBackupBinding(env, sha = deployedGitSha(env)) {
  requireValue(env?.DB?.prepare, 'BACKUP_DB_UNAVAILABLE', 503);
  await migrate(env.DB);
  const deployedSha = String(sha || '').trim().toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(deployedSha)) return { ok: false, status: 'DEPLOYED_SHA_INVALID' };

  const row = await env.DB.prepare(`SELECT deployed_sha,snapshot_id,snapshot_integrity_sha256,snapshot_deployed_sha,
    snapshot_created_at,bound_at,binding_sha256 FROM release_backup_bindings WHERE deployed_sha=?`)
    .bind(deployedSha)
    .first();
  if (!row) return { ok: false, status: 'RELEASE_BACKUP_BINDING_MISSING', deployed_sha: deployedSha };

  const payload = {
    schema: RELEASE_BACKUP_BINDING_SCHEMA,
    deployed_sha: String(row.deployed_sha || '').toLowerCase(),
    snapshot_id: String(row.snapshot_id || ''),
    snapshot_integrity_sha256: String(row.snapshot_integrity_sha256 || '').toLowerCase(),
    snapshot_deployed_sha: String(row.snapshot_deployed_sha || '').toLowerCase(),
    snapshot_created_at: String(row.snapshot_created_at || ''),
    bound_at: Number(row.bound_at || 0),
  };
  const expected = await sha256HexText(releaseBindingCanonical(payload));
  const valid = payload.deployed_sha === deployedSha
    && Boolean(payload.snapshot_id)
    && /^[a-f0-9]{64}$/.test(payload.snapshot_integrity_sha256)
    && Number.isFinite(payload.bound_at)
    && payload.bound_at > 0
    && String(row.binding_sha256 || '').toLowerCase() === expected;

  return valid
    ? { ok: true, status: 'RELEASE_BACKUP_BINDING_VERIFIED', ...payload, binding_sha256: expected }
    : { ok: false, status: 'RELEASE_BACKUP_BINDING_INVALID', deployed_sha: deployedSha };
}

export function systemBackupSources(env) {
  const sources = {
    database: () => exportD1SystemState(env.DB, {
      maxRowsPerTable: Number(env.MEL_SYSTEM_BACKUP_MAX_ROWS_PER_TABLE) || DEFAULT_MAX_ROWS_PER_TABLE,
    }),
    r2_inventory: () => exportR2Inventory(env.MEDIA_BUCKET),
    runtime: async () => ({
      type: 'MEL_RUNTIME_DESCRIPTOR_V1',
      appVersion: APP_VERSION,
      dbSchemaVersion: DB_SCHEMA_VERSION,
      worker: 'meliturgos',
      candidateBranch: env.MEL_GITHUB_BRANCH || null,
      deployedGitSha: deployedGitSha(env),
      deployedGitBranch: deployedGitBranch(env),
      runtimeEnvironment: env.MEL_RUNTIME_ENV || 'production',
    }),
  };

  if (String(env?.MEL_SYSTEM_BACKUP_COPY_R2_BYTES || '').trim().toLowerCase() === 'true') {
    sources.r2_objects = input => backupR2ObjectBytes(env.MEDIA_BUCKET, {
      snapshotId: String(input?.id || ''),
      maxObjects: Number(env.MEL_SYSTEM_BACKUP_R2_MAX_OBJECTS) || undefined,
      maxObjectBytes: Number(env.MEL_SYSTEM_BACKUP_R2_MAX_OBJECT_BYTES) || undefined,
    });
  }

  return sources;
}

export function createSystemBackupService(env, { now = () => new Date().toISOString() } = {}) {
  requireValue(env?.DB?.prepare, 'BACKUP_DB_UNAVAILABLE', 503);
  requireValue(env?.MEDIA_BUCKET?.put, 'BACKUP_R2_UNAVAILABLE', 503);

  const encryptionKeyId = String(env?.MEL_BACKUP_ENCRYPTION_KEY_ID || '').trim();
  const encryptionKey = String(env?.MEL_BACKUP_ENCRYPTION_KEY_B64 || '').trim();
  const encryptionRequested = Boolean(encryptionKeyId || encryptionKey);
  requireValue(
    !encryptionRequested || Boolean(encryptionKeyId && encryptionKey),
    'BACKUP_ENCRYPTION_CONFIG_INCOMPLETE',
    503,
  );
  const encryptionCodec = encryptionRequested ? createEnvBackupEncryptionCodec(env) : null;

  return createVerifiedBackupService({
    now,
    storage: createR2D1BackupStorage({
      db: env.DB,
      bucket: env.MEDIA_BUCKET,
      encryptionCodec,
    }),
    sources: systemBackupSources(env),
  });
}

function resolvedInterval(env, override) {
  const requested = Number(override ?? env?.MEL_SYSTEM_BACKUP_INTERVAL_MS ?? DEFAULT_SYSTEM_BACKUP_INTERVAL_MS);
  if (!Number.isFinite(requested) || requested <= 0) return DEFAULT_SYSTEM_BACKUP_INTERVAL_MS;
  return Math.max(MIN_SYSTEM_BACKUP_INTERVAL_MS, Math.min(MAX_SYSTEM_BACKUP_INTERVAL_MS, requested));
}

function snapshotId(iso) {
  return `system-${iso.replace(/[^0-9]/g, '').slice(0, 17)}`;
}

export async function runScheduledSystemBackup(env, {
  now = () => new Date().toISOString(),
  intervalMs,
  force = false,
  service: injectedService = null,
  compactPostPersistVerify = false,
} = {}) {
  if (String(env?.MEL_PREVIEW_ISOLATED || '').toLowerCase() === 'true' || String(env?.MEL_RUNTIME_ENV || '').toLowerCase() === 'preview') {
    return { ok: true, status: 'SKIPPED_PREVIEW' };
  }

  let service = injectedService;
  if (!service) {
    requireValue(env?.DB?.prepare, 'BACKUP_DB_UNAVAILABLE', 503);
    requireValue(env?.MEDIA_BUCKET?.put, 'BACKUP_R2_UNAVAILABLE', 503);
    await migrate(env.DB);
    service = createSystemBackupService(env, { now });
  }

  const currentIso = now();
  const currentMs = Date.parse(currentIso);
  requireValue(Number.isFinite(currentMs), 'BACKUP_TIME_INVALID');
  const interval = resolvedInterval(env, intervalMs);
  const latest = (await service.list({ limit: 1 }))[0] || null;

  const latestMs = Date.parse(latest?.createdAt || '');
  const expectedSha = deployedGitSha(env);
  // Never download/decrypt a large obsolete backup just to discover that it
  // cannot be reused. A fresh snapshot of a different release is also due.
  const currentByAge = Number.isFinite(latestMs) && latestMs <= currentMs && currentMs - latestMs < interval;
  const currentBySha = !expectedSha || (verifiedRestoreMetadata(latest)
    && String(latest.restoreDeployedGitSha).toLowerCase() === expectedSha);
  if (latest?.id && force !== true && currentByAge && currentBySha) {
    let verification;
    try {
      verification = await service.verify({ id: latest.id });
    } catch (error) {
      // Only proven envelope corruption permits renewal. Wrong keys, access,
      // transport and unexpected errors remain fail-closed.
      if (!['BACKUP_ENCRYPTED_CIPHERTEXT_INTEGRITY_MISMATCH',
            'BACKUP_ENCRYPTED_PLAINTEXT_INTEGRITY_MISMATCH',
            'BACKUP_DECRYPTED_JSON_INVALID',
            'BACKUP_DECRYPTED_SNAPSHOT_ID_MISMATCH',
            'BACKUP_DECRYPTED_SCHEMA_MISMATCH',
            'BACKUP_DECRYPTED_INTEGRITY_BINDING_MISMATCH'].includes(error?.code)) throw error;
      verification = { ok: false, code: error.code };
    }
    if (verification?.ok) {
      return {
        ok: true,
        status: 'VERIFIED_CURRENT',
        id: latest.id,
        integritySha256: verification.integritySha256,
        nextDueAt: new Date(latestMs + interval).toISOString(),
      };
    }
  }

  const created = await service.create({ id: snapshotId(currentIso) }, { requestId: `scheduled-backup:${currentIso}` });
  if (compactPostPersistVerify === true) {
    const persistedRows = await service.list({ limit: 5 });
    const persisted = (Array.isArray(persistedRows) ? persistedRows : [])
      .find(row => String(row?.id || '') === String(created.id || '')) || null;
    requireValue(persisted, 'BACKUP_COMPACT_METADATA_MISSING', 503);
    requireValue(persisted.verified === true, 'BACKUP_COMPACT_CRYPTO_PROOF_MISSING', 503);
    requireValue(persisted.restoreVerified === true, 'BACKUP_COMPACT_RESTORE_PROOF_MISSING', 503);
    requireValue(
      String(persisted.integritySha256 || '') === String(created.integritySha256 || ''),
      'BACKUP_COMPACT_INTEGRITY_MISMATCH',
      503,
    );
    const expectedSha = deployedGitSha(env);
    if (expectedSha) {
      requireValue(
        String(persisted.restoreDeployedGitSha || '').toLowerCase() === expectedSha,
        'BACKUP_COMPACT_RESTORE_SHA_MISMATCH',
        503,
      );
    }
  } else {
    const verification = await service.verify({ id: created.id });
    requireValue(verification?.ok, 'BACKUP_POST_PERSIST_VERIFY_FAILED', 503);
  }
  return {
    ok: true,
    status: 'CREATED_VERIFIED',
    id: created.id,
    integritySha256: created.integritySha256,
    sourceCount: created.sourceCount,
    nextDueAt: new Date(currentMs + interval).toISOString(),
    postPersistVerification: compactPostPersistVerify === true ? 'COMPACT_METADATA' : 'FULL_PAYLOAD',
  };
}


/**
 * Explicit encrypted system backup service.
 *
 * The canonical scheduled path now also selects encryption automatically when both
 * MEL_BACKUP_ENCRYPTION_KEY_B64 and MEL_BACKUP_ENCRYPTION_KEY_ID are provisioned.
 * A partial encryption configuration fails closed instead of silently downgrading.
 */
export function createEncryptedSystemBackupService(env, { now = () => new Date().toISOString(), codec = null } = {}) {
  requireValue(env?.DB?.prepare, 'BACKUP_DB_UNAVAILABLE', 503);
  requireValue(env?.MEDIA_BUCKET?.put, 'BACKUP_R2_UNAVAILABLE', 503);
  const encryptionCodec = codec || createEnvBackupEncryptionCodec(env);
  return createVerifiedBackupService({
    now,
    storage: createR2D1BackupStorage({
      db: env.DB,
      bucket: env.MEDIA_BUCKET,
      encryptionCodec,
    }),
    sources: systemBackupSources(env),
  });
}

// MEL-MANIFEST-04: a risky change waits for the exact-SHA backup receipt and
// the isolated restore comparison (verifyIsolatedRestore). A stale receipt, a
// missing or divergent comparison, or any production write blocks promotion.
function riskyChangeBackupGate({ binding = null, restoreProof = null, sha = '', now = Date.now(), maxAgeMs = DEFAULT_RELEASE_BACKUP_MAX_AGE_MS } = {}) {
  const block = code => ({ ok: false, promotion_allowed: false, code });
  if (!binding?.ok || !binding.snapshot_id) return block('BACKUP_RECEIPT_REQUIRED');
  if (sha && binding.deployed_sha !== sha) return block('BACKUP_RECEIPT_SHA_MISMATCH');
  const createdAt = Date.parse(String(binding.snapshot_created_at || ''));
  if (!Number.isFinite(createdAt) || !Number.isFinite(now) || createdAt > now || now - createdAt > maxAgeMs) return block('BACKUP_RECEIPT_STALE');
  if (!restoreProof || restoreProof.ok !== true || restoreProof.isolated !== true) return block('ISOLATED_RESTORE_PROOF_REQUIRED');
  if (restoreProof.production_written !== false) return block('RESTORE_WROTE_PRODUCTION');
  const tables = ['evolution_ledger','conversations','dev_jobs'].every(name => Object.hasOwn(restoreProof.tables || {}, name)) ? Object.values(restoreProof.tables).map(row => (Number.isSafeInteger(row?.before) && row.before >= 0 && row.before === row.after) ? row : {}) : [];
  if (restoreProof.identical !== true || !tables.length || tables.some(row => row.same !== true || row.fingerprint_match !== true)) return block('RESTORE_COMPARISON_DIVERGENT');
  return { ok: true, promotion_allowed: true, code: null, snapshot_id: binding.snapshot_id };
}

// Public gate for the persisted SQLite proof. The internal comparison still
// performs all existing table, freshness and production-write checks.
function verifiedSnapshotGate(options = {}) {
  const { binding, restoreProof, sha, maxAgeMs = DEFAULT_RELEASE_BACKUP_MAX_AGE_MS } = options;
  const block = code => ({ ok: false, promotion_allowed: false, code });
  if (binding?.ok !== true || typeof binding.snapshot_id !== 'string' || !binding.snapshot_id.trim()) return block('BACKUP_RECEIPT_REQUIRED');
  if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) return block('BACKUP_RECEIPT_SHA_MISMATCH');
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return block('BACKUP_RECEIPT_STALE');
  const comparison = riskyChangeBackupGate(options);
  if (!comparison.promotion_allowed) return comparison;
  const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  // A release can bind an earlier snapshot. Check its own source separately.
  if (!digest(binding.snapshot_integrity_sha256)
      || typeof binding.snapshot_deployed_sha !== 'string' || !/^[a-f0-9]{40}$/.test(binding.snapshot_deployed_sha)
      || ['snapshot_id', 'snapshot_created_at', 'snapshot_integrity_sha256', 'snapshot_deployed_sha']
        .some(key => binding[key] !== restoreProof[key])) return block('RESTORE_SNAPSHOT_MISMATCH');
  if (restoreProof.patrimony_identical !== true || Array.isArray(restoreProof.tables)
      || !digest(restoreProof.source_export_sha256)
      || restoreProof.source_export_sha256 !== restoreProof.restored_export_sha256) {
    return block('RESTORE_COMPARISON_DIVERGENT');
  }
  return comparison;
}

export { verifiedSnapshotGate as riskyChangeBackupGate };
