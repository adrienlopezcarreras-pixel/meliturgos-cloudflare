import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyR2Roundtrip } from '../release-tools/predeploy-backup-refresh/r2-roundtrip.mjs';
import { readFile } from 'node:fs/promises';

test('predeploy backup retries transient Cloudflare R2 failures without weakening proof checks', async () => {
  const source = await readFile(new URL('../release-tools/predeploy-backup-refresh/runner.mjs', import.meta.url), 'utf8');
  assert.match(source, /WRANGLER_TRANSIENT_RE/);
  assert.match(source, /uploadEncryptedBackupMultipart/);
  assert.match(source, /MULTIPART_PART_BYTES = 16 \* 1024 \* 1024/);
  // Large backups upload parts with bounded concurrency; the final object
  // is committed only after all transfers settle in numbered order.
  assert.match(source, /MULTIPART_UPLOAD_CONCURRENCY = 4/);
  assert.match(source, /Array\(partCount\)\.fill\(null\)/);
  assert.match(source, /parts\[partNumber - 1\]/);
  assert.match(source, /await Promise\.all\(Array\.from\(/);
  assert.match(source, /Math\.min\(MULTIPART_UPLOAD_CONCURRENCY, partCount\)/);
  assert.match(source, /if \(firstFailure\) throw firstFailure/);
  assert.match(source, /BACKUP_MULTIPART_PARTS_INCOMPLETE/);
  assert.match(source, /UPLOAD_PART_BYTES|BACKUP_MULTIPART_PART_NOT_CONFIRMED|BACKUP_MULTIPART_COMPLETION_NOT_VERIFIED/);
  assert.match(source, /429\|500\|502\|503\|504\|520\|522\|524/);
  assert.match(source, /failed to fetch/);
  assert.match(source, /attempts:\s*6/);
  assert.match(source, /Transient Wrangler\/R2 failure on attempt/);
  assert.match(source, /await verifyR2Roundtrip/);
  assert.match(source, /sha256File/);
  assert.doesNotMatch(source, /'r2', 'object', 'put'/);
  assert.match(source, /BACKUP_OBJECT_NOT_PROVEN_AFTER_UPLOAD/);
  assert.match(source, /restore_candidate_verified:\s*true/);
});

test('R2 verification consumes the full body and rejects short or corrupt reads', async () => {
  const data = Buffer.from('encrypted backup');
  const expectedSha = createHash('sha256').update(data).digest('hex');
  const options = { url: 'https://api.cloudflare.com/backup', apiToken: 'test',
    expectedBytes: data.length, expectedSha };
  await verifyR2Roundtrip({ ...options, fetchImpl: async () => new Response(data) });
  for (const body of [data.subarray(0, 4), Buffer.alloc(data.length), Buffer.alloc(data.length + 1)]) {
    await assert.rejects(verifyR2Roundtrip({ ...options, fetchImpl: async () => new Response(body) }),
      /BACKUP_R2_ROUNDTRIP_MISMATCH/);
  }
});
