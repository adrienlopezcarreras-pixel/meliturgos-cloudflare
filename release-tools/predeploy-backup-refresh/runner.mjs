import { riskyChangeBackupGate } from '../../src/backup/system-backup-runtime.js';
import { verifyR2Roundtrip } from './r2-roundtrip.mjs';
import { copyR2Inventory } from './r2-copy.mjs';
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createVerifiedBackupService } from '../../src/backup/backup-service.js';
import {
  decodeBackupEncryptionKey,
} from '../../src/backup/encrypted-backup-storage.js';
import { writeVerifiedEncryptedBackupFile } from './stream-encrypted-envelope.mjs';
import { digestCanonicalSnapshot } from './canonical-digest.mjs';
import { inspectRestoreCandidate } from '../../src/backup/restore-service.js';
import { APP_VERSION, DB_SCHEMA_VERSION } from '../../src/core/config.js';
import { exportD1 } from './d1-export.mjs';
import { proveD1SnapshotRestore } from './d1-restore-proof.mjs';

const SYSTEM_BACKUP_PREFIX = 'backups/system/';
const MAX_R2_PAGES = 1000;
const SIDECAR_REQUEST_TIMEOUT_MS = 30_000;
const WRANGLER_ATTEMPT_TIMEOUT_MS = 180_000;
const MULTIPART_PART_BYTES = 16 * 1024 * 1024;
const MULTIPART_MAX_PARTS = 10_000;
const MULTIPART_UPLOAD_CONCURRENCY = 4;

function reportProgress(stage, details = '') {
  process.stderr.write(`[predeploy-backup] ${stage}${details ? ` ${details}` : ''}\n`);
}

function required(name) {
  const value = String(process.env[name] || '').trim();
  if (!value) throw new Error(`ENV_REQUIRED:${name}`);
  return value;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function sidecarJson({ baseUrl, token }, path, init = {}, { attempts = 12 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const url = new URL(path, baseUrl);
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(SIDECAR_REQUEST_TIMEOUT_MS),
        headers: {
          ...(init.headers || {}),
          'x-mel-predeploy-backup-refresh': token,
        },
      });
      const raw = await response.text();
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : {}; } catch {}
      if (response.ok && parsed?.ok === true) return parsed;
      lastError = new Error(`SIDECAR_HTTP_${response.status}:${parsed?.status || 'INVALID'}:${parsed?.code || ''}`);
      // Retrying the same oversized page cannot succeed: let exportD1 shrink it.
      if (/memory limit|too large/i.test(String(parsed?.code || ''))) throw lastError;
    } catch (error) {
      if (/memory limit|too large/i.test(String(error?.message || ''))) throw error;
      lastError = error;
    }
    if (attempt < attempts) await sleep(Math.min(2000, 500 * attempt));
  }
  throw lastError || new Error('SIDECAR_REQUEST_FAILED');
}

async function fetchInventory(sidecar) {
  const objects = [];
  let cursor = null;
  for (let pageNumber = 0; pageNumber < MAX_R2_PAGES; pageNumber += 1) {
    const qs = new URLSearchParams();
    if (cursor) qs.set('cursor', cursor);
    const path = `/inventory${qs.size ? `?${qs.toString()}` : ''}`;
    const payload = await sidecarJson(sidecar, path);
    if (payload?.status !== 'R2_INVENTORY_PAGE' || !Array.isArray(payload.objects)) {
      throw new Error('R2_INVENTORY_PAGE_INVALID');
    }

    for (const object of payload.objects) {
      const key = String(object?.key || '');
      if (!key || key.startsWith(SYSTEM_BACKUP_PREFIX)) continue;
      objects.push({
        key,
        size: Number(object?.size || 0),
        etag: object?.etag || null,
        uploaded: object?.uploaded || null,
      });
    }

    if (payload.truncated !== true) break;
    cursor = String(payload.cursor || '');
    if (!cursor) throw new Error('R2_INVENTORY_CURSOR_MISSING');
    if (pageNumber === MAX_R2_PAGES - 1) throw new Error('R2_INVENTORY_PAGE_LIMIT');
  }

  objects.sort((a, b) => a.key.localeCompare(b.key));
  return {
    type: 'MEL_R2_INVENTORY_V1',
    objectCount: objects.length,
    objects,
  };
}

async function registerMetadata(sidecar, registration) {
  const result = await sidecarJson(sidecar, '/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(registration),
  });
  if (result?.status !== 'BACKUP_METADATA_REGISTERED') throw new Error('BACKUP_METADATA_REGISTRATION_FAILED');
  if (result?.backup_object_present !== true || Number(result?.backup_object_bytes || 0) <= 0) {
    throw new Error('BACKUP_OBJECT_NOT_PROVEN_AFTER_UPLOAD');
  }
  return result;
}


async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function uploadEncryptedBackupMultipart(sidecar, { objectKey, uploadPath, expectedBytes }) {
  let uploadId = '';
  let fileHandle = null;
  try {
    const created = await sidecarJson(sidecar, '/upload/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ object_key: objectKey }),
    });
    if (created?.status !== 'BACKUP_MULTIPART_CREATED' || created?.key !== objectKey || !created?.upload_id) {
      throw new Error('BACKUP_MULTIPART_CREATE_UNCONFIRMED');
    }
    uploadId = String(created.upload_id);
    const info = await stat(uploadPath);
    if (info.size !== expectedBytes || info.size <= 0) throw new Error('BACKUP_MULTIPART_LOCAL_SIZE_MISMATCH');
    const partCount = Math.ceil(info.size / MULTIPART_PART_BYTES);
    if (!Number.isInteger(partCount) || partCount < 1 || partCount > MULTIPART_MAX_PARTS) {
      throw new Error('BACKUP_MULTIPART_PART_COUNT_INVALID');
    }

    fileHandle = await open(uploadPath, 'r');
    // R2 parts are independent. Bound concurrent 16 MiB buffers and keep
    // the original part ordering for the verified multipart completion.
    const parts = Array(partCount).fill(null);
    let nextPartNumber = 1;
    let firstFailure = null;
    async function uploadNextPart() {
      while (!firstFailure) {
        const partNumber = nextPartNumber++;
        if (partNumber > partCount) return;
        try {
          const position = (partNumber - 1) * MULTIPART_PART_BYTES;
          const length = Math.min(MULTIPART_PART_BYTES, info.size - position);
          const bytes = Buffer.allocUnsafe(length);
          const { bytesRead } = await fileHandle.read(bytes, 0, length, position);
          if (bytesRead !== length) throw new Error('BACKUP_MULTIPART_LOCAL_READ_INCOMPLETE');
          const qs = new URLSearchParams({
            key: objectKey,
            upload_id: uploadId,
            part_number: String(partNumber),
          });
          const result = await sidecarJson(sidecar, '/upload/part?' + qs.toString(), {
            method: 'PUT',
            headers: { 'content-type': 'application/octet-stream' },
            body: bytes,
          }, { attempts: 6 });
          if (result?.status !== 'BACKUP_MULTIPART_PART_UPLOADED' ||
              Number(result?.part?.partNumber) !== partNumber || !String(result?.part?.etag || '')) {
            throw new Error('BACKUP_MULTIPART_PART_NOT_CONFIRMED:' + partNumber);
          }
          parts[partNumber - 1] = { partNumber, etag: String(result.part.etag) };
          reportProgress('encrypted-r2-upload:part', `${partNumber}/${partCount} bytes=${length}`);
        } catch (error) {
          firstFailure ??= error;
        }
      }
    }
    // Drain all transfers before aborting so uploads cannot race the abort.
    await Promise.all(Array.from(
      { length: Math.min(MULTIPART_UPLOAD_CONCURRENCY, partCount) },
      () => uploadNextPart(),
    ));
    if (firstFailure) throw firstFailure;
    if (parts.some(part => part === null)) throw new Error('BACKUP_MULTIPART_PARTS_INCOMPLETE');

    const completed = await sidecarJson(sidecar, '/upload/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ object_key: objectKey, upload_id: uploadId, parts }),
    });
    const storedBytes = Number(completed?.object_bytes || 0);
    if (completed?.status !== 'BACKUP_MULTIPART_COMPLETED' || completed?.object_key !== objectKey ||
        storedBytes !== expectedBytes) {
      throw new Error('BACKUP_MULTIPART_COMPLETION_NOT_VERIFIED');
    }
    uploadId = '';
    return { parts: partCount, bytes: storedBytes, etag: String(completed?.etag || '') };
  } catch (error) {
    if (uploadId) {
      try {
        await sidecarJson(sidecar, '/upload/abort', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ object_key: objectKey, upload_id: uploadId }),
        }, { attempts: 3 });
      } catch {}
    }
    throw error;
  } finally {
    await fileHandle?.close().catch(() => {});
  }
}

const WRANGLER_TRANSIENT_RE = /(?:\b(?:429|500|502|503|504|520|522|524)\b|failed to fetch|fetch failed|econnreset|etimedout|socket hang up|temporar(?:y|ily)|network error)/i;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function runWrangler(args, { attempts = 1 } = {}) {
  let last = null;
  for (let attempt = 1; attempt <= Math.max(1, attempts); attempt += 1) {
    const result = spawnSync('npx', ['wrangler', ...args], {
      encoding: 'utf8',
      env: process.env,
      maxBuffer: 32 * 1024 * 1024,
      timeout: WRANGLER_ATTEMPT_TIMEOUT_MS,
      killSignal: 'SIGTERM',
    });
    last = result;
    if (result.status === 0) return result;

    const detail = String(result.stderr || result.stdout || result.error?.message || '').replace(/\s+/g, ' ').trim();
    const transient = WRANGLER_TRANSIENT_RE.test(detail) || result.error?.code === 'ETIMEDOUT';
    if (!transient || attempt >= attempts) {
      throw new Error(`WRANGLER_FAILED:${args.slice(0, 4).join(':')}:${detail.slice(0, 500)}`);
    }

    const delayMs = Math.min(20_000, 2_000 * (2 ** (attempt - 1)));
    process.stderr.write(`Transient Wrangler/R2 failure on attempt ${attempt}/${attempts}; retrying in ${delayMs}ms.\n`);
    sleepSync(delayMs);
  }

  const detail = String(last?.stderr || last?.stdout || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  throw new Error(`WRANGLER_FAILED:${args.slice(0, 4).join(':')}:${detail}`);
}

async function createBackup() {
  const accountId = required('CLOUDFLARE_ACCOUNT_ID');
  const apiToken = required('CLOUDFLARE_API_TOKEN');
  if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error('CLOUDFLARE_ACCOUNT_ID_INVALID');
  const bucketName = required('MEL_R2_BUCKET_NAME');
  const inventoryUrl = required('MEL_PREDEPLOY_BACKUP_REFRESH_URL');
  const inventoryToken = required('MEL_PREDEPLOY_BACKUP_REFRESH_TOKEN');
  const sourceSha = required('MEL_SOURCE_SHA').toLowerCase();
  const sourceBranch = required('MEL_SOURCE_BRANCH');
  const keyId = required('MEL_BACKUP_ENCRYPTION_KEY_ID');
  const keyB64 = required('MEL_BACKUP_ENCRYPTION_KEY_B64');

  if (!/^[0-9a-f]{40}$/.test(sourceSha)) throw new Error('SOURCE_SHA_INVALID');
  if (!sourceBranch.startsWith('release/')) throw new Error('SOURCE_BRANCH_INVALID');

  const sidecar = { baseUrl: inventoryUrl, token: inventoryToken };
  const backupKeyBytes = decodeBackupEncryptionKey(keyB64);
  const now = new Date().toISOString();
  const id = `system-${now.replace(/[^0-9]/g, '').slice(0, 17)}`;
  const workdir = await mkdtemp(join(tmpdir(), 'mel-predeploy-backup-'));

  let inventoryPromise;
  const inventory = () => inventoryPromise ||= fetchInventory(sidecar);
  const sources = {
    database: async () => {
      reportProgress('d1-export:start');
      const data = await exportD1(sidecar, sidecarJson, {
        onProgress: ({ completed, total, rows }) => reportProgress('d1-export:table', `tables=${completed}/${total} rows=${rows}`),
      });
      reportProgress('d1-export:complete');
      return data;
    },
    r2_inventory: async () => {
      reportProgress('r2-inventory:start');
      const data = await inventory();
      reportProgress('r2-inventory:complete', `objects=${data.objectCount}`);
      return data;
    },
    runtime: async () => ({
      type: 'MEL_RUNTIME_DESCRIPTOR_V1',
      appVersion: APP_VERSION,
      dbSchemaVersion: DB_SCHEMA_VERSION,
      worker: 'meliturgos',
      candidateBranch: sourceBranch,
      deployedGitSha: sourceSha,
      deployedGitBranch: sourceBranch,
      runtimeEnvironment: 'production',
    }),
  };

  if (process.env.MEL_SYSTEM_BACKUP_COPY_R2_BYTES === 'true') {
    sources.r2_objects = async () => copyR2Inventory({
      inventory:await inventory(),snapshotId:id,
      recovery:process.env.MEL_R2_STREAM_RECOVERY === 'true',
      copyObject:input=>sidecarJson(sidecar,'/r2-copy',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input),
      },{attempts:1}),
    });
  }

  let persisted = null;
  const storage = {
    async put(snapshot, context = {}) {
      const verification = context?.verification?.ok === true ? context.verification : null;
      if (!verification) throw new Error('BACKUP_CRYPTOGRAPHIC_VERIFICATION_REQUIRED');
      const restoreProof = inspectRestoreCandidate(snapshot, { integrity: verification });
      if (restoreProof?.ok !== true) throw new Error(`BACKUP_RESTORE_PROOF_FAILED:${restoreProof?.code || 'UNKNOWN'}`);
      reportProgress('isolated-sqlite-restore:start');
      const sqliteRestoreProof = await proveD1SnapshotRestore(snapshot.exports.database);
      Object.assign(sqliteRestoreProof, {
        snapshot_id: snapshot.id,
        snapshot_created_at: snapshot.createdAt,
        snapshot_integrity_sha256: snapshot.integritySha256,
        snapshot_deployed_sha: sourceSha,
      });
      reportProgress('isolated-sqlite-restore:complete', `tables=${sqliteRestoreProof.table_count} rows=${sqliteRestoreProof.row_count}`);

      const objectKey = `${SYSTEM_BACKUP_PREFIX}${snapshot.id}.enc.json`;
      const uploadPath = join(workdir, 'backup.enc.json');
      const encryptedFile = await writeVerifiedEncryptedBackupFile({
        snapshot, keyBytes: backupKeyBytes, keyId, filePath: uploadPath,
      });
      if (encryptedFile.verification?.authenticated !== true) {
        throw new Error('BACKUP_STREAM_CRYPTOSYSTEM_ROUNDTRIP_REQUIRED');
      }
      reportProgress('encrypted-local-roundtrip:complete', `bytes=${encryptedFile.bytes}`);
      const payloadBytes = encryptedFile.bytes;
      reportProgress('encrypted-r2-upload:start', `bytes=${payloadBytes} multipart=true`);
      const multipart = await uploadEncryptedBackupMultipart(sidecar, {
        objectKey, uploadPath, expectedBytes: payloadBytes,
      });
      reportProgress('encrypted-r2-upload:complete', `parts=${multipart.parts} bytes=${multipart.bytes}`);

      try {
        const objectPath = objectKey.split('/').map(encodeURIComponent).join('/');
        const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucketName)}/objects/${objectPath}`;
        const expectedSha = await sha256File(uploadPath);
        await verifyR2Roundtrip({ url, apiToken, expectedBytes: payloadBytes, expectedSha });
        reportProgress('encrypted-r2-download:verified', `bytes=${payloadBytes}`);

        const metadata = {
          schema: snapshot.schema,
          createdAt: snapshot.createdAt,
          integritySha256: snapshot.integritySha256,
          sourceCount: snapshot.sourceCount,
          verified: true,
          encrypted: true,
          encryptionSchema: 'MEL_ENCRYPTED_BACKUP_V1',
          encryptionAlgorithm: 'AES-GCM-256',
          encryptionKeyId: keyId,
          restoreVerified: true,
          restoreCode: restoreProof.code || 'RESTORE_CANDIDATE_VERIFIED',
          restoreIntegritySha256: snapshot.integritySha256,
          restoreDeployedGitSha: restoreProof?.runtime?.deployedGitSha || null,
          restoreTableCount: Number(restoreProof?.database?.tableCount || 0),
          restoreRowCount: Number(restoreProof?.database?.rowCount || 0),
          restoreR2ObjectCount: Number(restoreProof?.r2?.objectCount || 0),
          sqliteRestoreProof,
        };
        reportProgress('metadata-registration:start');
        const registration = await registerMetadata(sidecar, {
          id: snapshot.id,
          object_key: objectKey,
          metadata,
          created_at: Date.parse(snapshot.createdAt) || Date.now(),
        });
        reportProgress('metadata-registration:complete');
        persisted = {
          id: snapshot.id,
          createdAt: snapshot.createdAt,
          objectKey,
          restoreProof,
          sqliteRestoreProof,
          bytes: Number(registration.backup_object_bytes || payloadBytes),
        };
      } catch (error) {
        try {
          runWrangler(['r2', 'object', 'delete', `${bucketName}/${objectKey}`, '--remote'], { attempts: 4 });
        } catch {}
        throw error;
      }
    },
    async get() {
      return null;
    },
  };

  try {
    const service = createVerifiedBackupService({ sources, storage, now: () => now, canonicalDigest: digestCanonicalSnapshot });
    reportProgress('verified-backup:start');
    const created = await service.create({ id }, { requestId: `predeploy-runner:${now}` });
    reportProgress('verified-backup:complete');
    if (!persisted || persisted.id !== created.id) throw new Error('BACKUP_PERSISTENCE_NOT_CONFIRMED');
    if (!/^[0-9a-f]{64}$/.test(String(created.integritySha256 || '').toLowerCase())) {
      throw new Error('BACKUP_INTEGRITY_INVALID');
    }
    if (String(persisted.restoreProof?.runtime?.deployedGitSha || '').toLowerCase() !== sourceSha) {
      throw new Error('BACKUP_RESTORE_SHA_MISMATCH');
    }

    // Check this persisted snapshot before returning a successful refresh.
    // The release workflow must still obtain its separate release binding.
    const gate = riskyChangeBackupGate({
      sha: sourceSha,
      binding: {
        ok: persisted.id === created.id,
        snapshot_id: persisted.id,
        snapshot_integrity_sha256: created.integritySha256,
        snapshot_deployed_sha: sourceSha,
        snapshot_created_at: persisted.createdAt,
        deployed_sha: persisted.restoreProof.runtime.deployedGitSha.toLowerCase(),
      },
      restoreProof: persisted.sqliteRestoreProof,
    });
    if (!gate.promotion_allowed) throw new Error(gate.code);

    return {
      ok: true,
      status: 'PREDEPLOY_BACKUP_REFRESH_CREATED',
      backup: {
        id: created.id,
        integrity_sha256: created.integritySha256,
        source_count: Number(created.sourceCount || 0),
        source_sha: sourceSha,
        source_branch: sourceBranch,
        encrypted: true,
        restore_candidate_verified: true,
        isolated_restore: persisted.sqliteRestoreProof,
        backup_object_present: true,
        backup_object_bytes: persisted.bytes,
      },
    };
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
}

try {
  const result = await createBackup();
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  process.stdout.write(JSON.stringify({
    ok: false,
    status: 'PREDEPLOY_BACKUP_REFRESH_FAILED',
    code: String(error?.code || error?.message || error).slice(0, 500),
    ...(error?.diagnostic ? { diagnostic: error.diagnostic } : {}),
  }));
  process.exitCode = 1;
}
