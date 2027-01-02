import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { proveD1SnapshotRestore } from '../release-tools/predeploy-backup-refresh/d1-restore-proof.mjs';
import { exportD1SystemState } from '../src/backup/system-backup-runtime.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { sanitize } from '../src/resilience/recovery-bundle.js';

async function snapshotFixture() {
  const source = sqliteD1();
  try {
    await source.prepare('CREATE TABLE evolution_ledger(event_id TEXT PRIMARY KEY, evidence_json TEXT NOT NULL)').run();
    await source.prepare('CREATE TABLE conversations(id TEXT PRIMARY KEY, title TEXT)').run();
    await source.prepare('CREATE TABLE dev_jobs(id TEXT PRIMARY KEY, result_json TEXT)').run();
    await source.prepare('CREATE TABLE extra_data(id INTEGER PRIMARY KEY, value INTEGER NOT NULL, doubled INTEGER GENERATED ALWAYS AS (value * 2) STORED)').run();
    await source.prepare('INSERT INTO evolution_ledger VALUES (?, ?)').bind('event-1', 'private-ledger-evidence').run();
    await source.prepare('INSERT INTO conversations VALUES (?, ?)').bind('conversation-1', 'private-conversation-title').run();
    await source.prepare('INSERT INTO dev_jobs VALUES (?, ?)').bind('job-1', 'private-job-result').run();
    await source.prepare('INSERT INTO extra_data(id, value) VALUES (?, ?)').bind(1, 21).run();
    return await exportD1SystemState(source);
  } finally {
    source.close();
  }
}

function table(snapshot, name) {
  return snapshot.tables.find(entry => entry.name === name);
}

async function rejectsSafely(snapshot, code) {
  await assert.rejects(proveD1SnapshotRestore(snapshot), error => {
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    assert.doesNotMatch(JSON.stringify(error), /private-|SELECT|CREATE TABLE/);
    return true;
  });
}

test('predeploy restores a real SQLite export, executes generated columns, and returns only hashes and counts', async () => {
  const snapshot = await snapshotFixture();
  const before = JSON.stringify(snapshot);
  const proof = await proveD1SnapshotRestore(snapshot);
  assert.equal(JSON.stringify(snapshot), before, 'the captured production export is not mutated');
  assert.equal(proof.ok, true);
  assert.equal(proof.engine, 'sqlite');
  const { riskyChangeBackupGate } = await import('../src/backup/system-backup-runtime.js');
  const sha = 'a'.repeat(40);
  const binding = { ok: true, deployed_sha: sha, snapshot_integrity_sha256: 'c'.repeat(64), snapshot_deployed_sha: sha, snapshot_id: 'sqlite-test', snapshot_created_at: new Date().toISOString() };
  Object.assign(proof, snapshotIdentity(binding));
  const check = restoreProof => riskyChangeBackupGate({ binding, sha, restoreProof });
  assert.equal(check(proof).promotion_allowed, true);
  for (const name of ['evolution_ledger', 'conversations', 'dev_jobs']) {
    const tables = { ...proof.tables };
    delete tables[name];
    assert.equal(check({ ...proof, tables }).promotion_allowed, false);
    for (const change of [{ after: 2 }, { fingerprint_match: false }]) {
      tables[name] = { ...proof.tables[name], ...change };
      assert.equal(check({ ...proof, tables }).promotion_allowed, false);
    }
  }
  assert.equal(proof.table_count, 4);
  assert.equal(proof.row_count, 4);
  assert.equal(proof.patrimony_identical, true);
  assert.equal(proof.production_written, false);
  assert.match(proof.source_export_sha256, /^[a-f0-9]{64}$/);
  assert.equal(proof.source_export_sha256, proof.restored_export_sha256);
  assert.doesNotMatch(JSON.stringify(proof), /private-|event-1|conversation-1|job-1|CREATE TABLE|extra_data/);
});

test('predeploy proof rejects a corrupt generated value despite unchanged counts and row identity', async () => {
  const snapshot = await snapshotFixture();
  table(snapshot, 'extra_data').rows[0].doubled = 999;
  await rejectsSafely(snapshot, 'BACKUP_SQLITE_RESTORE_MISMATCH');
});

test('predeploy proof compares complete non-patrimony rows and rejects lossy SQLite affinity', async () => {
  const snapshot = await snapshotFixture();
  table(snapshot, 'extra_data').rows[0].value = '021';
  await rejectsSafely(snapshot, 'BACKUP_SQLITE_RESTORE_MISMATCH');
});

test('predeploy proof cannot certify an absent mandatory patrimony table', async () => {
  const snapshot = await snapshotFixture();
  snapshot.tables = snapshot.tables.filter(entry => entry.name !== 'dev_jobs');
  snapshot.tableCount = snapshot.tables.length;
  await rejectsSafely(snapshot, 'BACKUP_SQLITE_PATRIMONY_INVALID');
});

test('predeploy proof cannot certify duplicate tables or duplicate patrimony identities', async () => {
  const snapshot = await snapshotFixture();
  snapshot.tables.push(structuredClone(snapshot.tables[0]));
  snapshot.tableCount += 1;
  await rejectsSafely(snapshot, 'BACKUP_SQLITE_PATRIMONY_INVALID');
  const duplicate = await snapshotFixture();
  const jobs = table(duplicate, 'dev_jobs');
  jobs.rows.push({ ...jobs.rows[0], result_json: 'different-private-result' });
  jobs.rowCount += 1;
  await rejectsSafely(duplicate, 'BACKUP_SQLITE_PATRIMONY_INVALID');
});

test('predeploy proof executes real CHECK constraints and sanitizes SQL error messages', async () => {
  const snapshot = await snapshotFixture();
  const extra = table(snapshot, 'extra_data');
  extra.schema = extra.schema.replace('value INTEGER NOT NULL', 'value INTEGER NOT NULL CHECK(value > 0)');
  extra.rows[0].value = -1;
  await rejectsSafely(snapshot, 'BACKUP_SQLITE_RESTORE_FAILED');
});

test('predeploy proof reports the failing stage and SQLite result code without names, SQL or values', async () => {
  const diagnosticOf = async snapshot => {
    let caught;
    await assert.rejects(proveD1SnapshotRestore(snapshot), error => { caught = error; return true; });
    assert.equal(caught.code, 'BACKUP_SQLITE_RESTORE_FAILED');
    assert.equal(caught.message, 'BACKUP_SQLITE_RESTORE_FAILED');
    assert.doesNotMatch(JSON.stringify(caught), /private-|SELECT|CREATE|INSERT|extra_data|constraint failed:/);
    assert.ok(caught.diagnostic.table_count >= 1);
    assert.ok(caught.diagnostic.table_row_count >= 1);
    return caught.diagnostic;
  };
  const duplicate = await snapshotFixture();
  const extra = table(duplicate, 'extra_data');
  extra.rows.push({ ...extra.rows[0] });
  extra.rowCount += 1;
  assert.deepEqual(await diagnosticOf(duplicate), {
    stage: 'insert',
    table_index: duplicate.tables.indexOf(extra),
    table_count: duplicate.tables.length,
    table_row_count: 2,
    row_index: 1,
    error_code: 'ERR_SQLITE_ERROR',
    sqlite_errcode: 1555, // SQLITE_CONSTRAINT_PRIMARYKEY
    sqlite_errstr: 'constraint failed',
  });
  const invalid = await snapshotFixture();
  const broken = table(invalid, 'extra_data');
  broken.schema = 'CREATE TABLE extra_data(id INTEGER PRIMARY KEY, value private-type(';
  assert.deepEqual(await diagnosticOf(invalid), {
    stage: 'schema',
    table_index: invalid.tables.indexOf(broken),
    table_count: invalid.tables.length,
    table_row_count: 1,
    row_index: null,
    error_code: 'ERR_SQLITE_ERROR',
    sqlite_errcode: 1, // SQLITE_ERROR
    sqlite_errstr: 'SQL logic error',
  });
});

test('snapshot sanitization keeps distinct secret digests so a hashed primary key restores', async () => {
  const snapshot = await snapshotFixture();
  snapshot.tables.push({
    name: 'web_sessions',
    schema: 'CREATE TABLE web_sessions (token_hash TEXT PRIMARY KEY, username TEXT NOT NULL, expires_at INTEGER NOT NULL, session_token TEXT)',
    rowCount: 2,
    rows: [
      { token_hash: 'a'.repeat(64), username: 'synthetic', expires_at: 1, session_token: 'private-plain-1' },
      { token_hash: 'b'.repeat(64), username: 'synthetic', expires_at: 2, session_token: 'private-plain-2' },
    ],
  });
  snapshot.tableCount += 1;
  // createVerifiedBackupService() sanitizes every export before the restore proof runs.
  const defaultSanitized = sanitize(snapshot);
  assert.deepEqual(table(defaultSanitized, 'web_sessions').rows.map(row => row.token_hash),
    ['[REDACTED]', '[REDACTED]']);
  const sanitized = sanitize(snapshot, { preserveDigests: true });
  const sessions = table(sanitized, 'web_sessions');
  assert.deepEqual(sessions.rows.map(row => row.session_token), ['[REDACTED]', '[REDACTED]']);
  assert.notEqual(sessions.rows[0].token_hash, sessions.rows[1].token_hash);
  assert.equal((await proveD1SnapshotRestore(sanitized)).ok, true);

  // The former constant redaction of token_hash collides on the second row.
  for (const row of sessions.rows) row.token_hash = '[REDACTED]';
  await assert.rejects(proveD1SnapshotRestore(sanitized), error => {
    assert.equal(error.code, 'BACKUP_SQLITE_RESTORE_FAILED');
    assert.equal(error.diagnostic.stage, 'insert');
    assert.equal(error.diagnostic.table_index, sanitized.tables.indexOf(sessions));
    assert.equal(error.diagnostic.row_index, 1);
    assert.equal(error.diagnostic.sqlite_errcode, 1555);
    return true;
  });
});

test('predeploy restores foreign keys without relying on table order and rejects broken references', async () => {
  const snapshot = await snapshotFixture();
  const jobs = table(snapshot, 'dev_jobs');
  jobs.schema = 'CREATE TABLE dev_jobs(id TEXT PRIMARY KEY, result_json TEXT REFERENCES conversations(id))';
  jobs.rows[0].result_json = 'conversation-1';
  snapshot.tables.reverse();
  assert.equal((await proveD1SnapshotRestore(snapshot)).ok, true);
  jobs.rows[0].result_json = 'missing-private-reference';
  await rejectsSafely(snapshot, 'BACKUP_SQLITE_FOREIGN_KEY_MISMATCH');
});

test('predeploy restores D1 byte-array BLOBs without coercing unsupported values', async () => {
  const snapshot = await snapshotFixture();
  const extra = table(snapshot, 'extra_data');
  extra.schema = 'CREATE TABLE extra_data(id INTEGER PRIMARY KEY, value BLOB)';
  extra.rows = [{ id: 1, value: [0, 9, 255] }];
  assert.equal((await proveD1SnapshotRestore(snapshot)).ok, true);
  extra.rows[0].value = { unknown: 'private-value' };
  await rejectsSafely(snapshot, 'BACKUP_SQLITE_VALUE_UNSUPPORTED');
});

test('predeploy refuses unsupported virtual schemas and partial rows instead of inventing compatibility', async () => {
  const snapshot = await snapshotFixture();
  const extra = table(snapshot, 'extra_data');
  extra.schema = 'CREATE VIRTUAL TABLE extra_data USING fts5(value)';
  await rejectsSafely(snapshot, 'BACKUP_SQLITE_SCHEMA_UNSUPPORTED');
  const incomplete = await snapshotFixture();
  delete table(incomplete, 'dev_jobs').rows[0].result_json;
  await rejectsSafely(incomplete, 'BACKUP_SQLITE_ROW_COLUMNS_MISMATCH');
});

test('predeploy runner requires the real restore before registering restoreVerified metadata', async () => {
  const runner = await readFile(new URL('../release-tools/predeploy-backup-refresh/runner.mjs', import.meta.url), 'utf8');
  const proof = runner.indexOf('await proveD1SnapshotRestore(snapshot.exports.database)');
  const registration = runner.indexOf('restoreVerified: true');
  assert.ok(proof > 0 && proof < registration);
  assert.match(runner, /sqliteRestoreProof,/);
  assert.match(runner, /isolated_restore: persisted\.sqliteRestoreProof/);
});

// MEL-MANIFEST-04: risky change gate on backup receipt + isolated restore.
test('a risky change waits for a fresh exact-SHA backup receipt and a matching isolated restore; stale or divergent blocks promotion', async () => {
  const { riskyChangeBackupGate, DEFAULT_RELEASE_BACKUP_MAX_AGE_MS } = await import('../src/backup/system-backup-runtime.js');
  const sha = 'a'.repeat(40), now = Date.parse('2026-11-01T00:00:00Z');
  const binding = { ok: true, deployed_sha: sha, snapshot_integrity_sha256: 'c'.repeat(64), snapshot_deployed_sha: sha, snapshot_id: 'snap-1', snapshot_created_at: new Date(now - 3_600_000).toISOString() };
  const table = { before: 2, after: 2, same: true, fingerprint_match: true };
  const proof = { ...snapshotIdentity(binding), patrimony_identical: true,
    source_export_sha256: 'd'.repeat(64), restored_export_sha256: 'd'.repeat(64),
    ok: true, isolated: true, identical: true, production_written: false, tables: { evolution_ledger: table, conversations: table, dev_jobs: table } };
  assert.equal(riskyChangeBackupGate({ binding, restoreProof: proof, sha, now }).promotion_allowed, true);
  const code = args => riskyChangeBackupGate({ binding, restoreProof: proof, sha, now, ...args }).code;
  assert.equal(code({ sha: '' }), 'BACKUP_RECEIPT_SHA_MISMATCH');
  assert.equal(code({ maxAgeMs: NaN }), 'BACKUP_RECEIPT_STALE');
  for (const key of Object.keys(snapshotIdentity(binding))) {
    assert.equal(code({ restoreProof: { ...proof, [key]: 'other' } }), 'RESTORE_SNAPSHOT_MISMATCH', key);
  }
  for (const restored_export_sha256 of [undefined, 'e'.repeat(64)]) {
    assert.equal(code({ restoreProof: { ...proof, restored_export_sha256 } }), 'RESTORE_COMPARISON_DIVERGENT');
  }
  assert.equal(code({ binding: null }), 'BACKUP_RECEIPT_REQUIRED');
  assert.equal(code({ sha: 'b'.repeat(40) }), 'BACKUP_RECEIPT_SHA_MISMATCH');
  assert.equal(code({ now: now + DEFAULT_RELEASE_BACKUP_MAX_AGE_MS }), 'BACKUP_RECEIPT_STALE');
  assert.equal(code({ binding: { ...binding, snapshot_created_at: new Date(now + 1).toISOString() } }), 'BACKUP_RECEIPT_STALE');
  assert.equal(code({ now: NaN }), 'BACKUP_RECEIPT_STALE');
  assert.equal(code({ restoreProof: null }), 'ISOLATED_RESTORE_PROOF_REQUIRED');
  assert.equal(code({ restoreProof: { ...proof, isolated: false } }), 'ISOLATED_RESTORE_PROOF_REQUIRED');
  assert.equal(code({ restoreProof: { ...proof, production_written: true } }), 'RESTORE_WROTE_PRODUCTION');
  assert.equal(code({ restoreProof: { ...proof, identical: false } }), 'RESTORE_COMPARISON_DIVERGENT');
  assert.equal(code({ restoreProof: { ...proof, tables: { ...proof.tables, dev_jobs: { ...table, fingerprint_match: false } } } }), 'RESTORE_COMPARISON_DIVERGENT');
});

function snapshotIdentity({ snapshot_id, snapshot_integrity_sha256, snapshot_created_at, snapshot_deployed_sha }) {
  return { snapshot_id, snapshot_integrity_sha256, snapshot_created_at, snapshot_deployed_sha };
}

test('D01 duplicate primary keys cannot pass the isolated SQLite restoration', async () => {
  const snapshot = await snapshotFixture();
  const extra = table(snapshot, 'extra_data');
  extra.rows.push({ ...extra.rows[0] });
  extra.rowCount = extra.rows.length;
  await rejectsSafely(snapshot, 'BACKUP_SQLITE_RESTORE_FAILED');
});

test('S04 same-bucket loss versus independent encrypted copy and isolated SQLite restore',async()=>{
  const {createHash}=await import('node:crypto');
  const {exportR2Inventory}=await import('../src/backup/system-backup-runtime.js');
  const {createColdObjectStoreAdapter}=await import('../src/resilience/cold-standby-object-adapter.js');
  const {createBackupEncryptionCodec}=await import('../src/backup/encrypted-backup-storage.js');
  const storage=()=>{const rows=new Map();return {rows,async put(k,b){rows.set(k,Uint8Array.from(b))},async get(k){const b=rows.get(k);return b?{async arrayBuffer(){return b.slice().buffer}}:null},async list(){return {objects:[...rows].map(([key,b])=>({key,size:b.length}))}}}};
  const original=storage(),separate=storage(),codec=createBackupEncryptionCodec({keyBytes:crypto.getRandomValues(new Uint8Array(32)),keyId:'isolated'});
  const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const plan={standby_id:'isolated',destination_id:'external-cold',activation_allowed:false};
  async function prepare(){
   const database=await snapshotFixture();plan.manifest_sha256=digest(database);
   const envelope=await codec.seal({id:'s04',schema:'test',integritySha256:plan.manifest_sha256,database});
   const bytes=new TextEncoder().encode(JSON.stringify(envelope));
   await original.put('source',bytes);
   const inventory=await exportR2Inventory(original);
   assert.deepEqual(Object.keys(inventory.objects[0]).sort(),['etag','key','size','uploaded']);
   return Promise.all([original,separate].map(store=>createColdObjectStoreAdapter({store}).prepare(plan,{encrypted_bundle:bytes})));
  }
  const [same,remote]=await prepare();
  original.rows.clear();
  const read=(store,receipt)=>createColdObjectStoreAdapter({store}).activate({...plan,activation_allowed:true},{expected_content_sha256:receipt.content_sha256});
  await assert.rejects(read(original,same),{code:'COLD_STANDBY_OBJECT_NOT_FOUND'});
  const material=await read(separate,remote);assert.equal(material.traffic_switched,false);
  const snapshot=await codec.open(JSON.parse(new TextDecoder().decode(await (await separate.get(remote.object_key)).arrayBuffer())));
  assert.equal(digest(snapshot.database),plan.manifest_sha256);
  const proof=await proveD1SnapshotRestore(snapshot.database);assert.ok(proof.identical&&proof.patrimony_identical&&proof.isolated&&!proof.production_written);
  separate.rows.get(remote.object_key)[0]^=1;
  await assert.rejects(read(separate,remote),{code:'COLD_STANDBY_OBJECT_INTEGRITY_MISMATCH'});
});
