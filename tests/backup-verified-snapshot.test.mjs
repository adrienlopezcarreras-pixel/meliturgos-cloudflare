import test from 'node:test';
import assert from 'node:assert/strict';

import {
  VERIFIED_SNAPSHOT_SCHEMA,
  createVerifiedBackupService,
  verifySnapshot,
} from '../src/backup/backup-service.js';

function memoryStorage() {
  const rows = new Map();
  return {
    rows,
    async put(snapshot) { rows.set(snapshot.id, structuredClone(snapshot)); },
    async get(id) { return rows.has(id) ? structuredClone(rows.get(id)) : null; },
    async list() { return [...rows.values()].map(({ id, createdAt, integritySha256 }) => ({ id, createdAt, integritySha256 })); },
  };
}

test('GEN2-47 creates one complete verified snapshot before persistence', async () => {
  const storage = memoryStorage();
  const service = createVerifiedBackupService({
    sources: {
      memory: async () => ({ facts: ['a', 'b'], token: 'must-not-leak' }),
      roadmap: async () => ({ head: 'abc123', status: 'ok' }),
    },
    storage,
    now: () => '2026-09-16T10:30:00.000Z',
  });

  const created = await service.create({ id: 'gen2-47-snapshot' }, { requestId: 'req-1' });
  assert.equal(created.schema, VERIFIED_SNAPSHOT_SCHEMA);
  assert.equal(created.verified, true);
  assert.equal(created.sourceCount, 2);
  assert.equal(storage.rows.size, 1);

  const stored = storage.rows.get(created.id);
  assert.deepEqual(stored.entries.map(row => row.name), ['memory', 'roadmap']);
  assert.equal(stored.exports.memory.token, '[REDACTED]');

  const verified = await service.verify({ id: created.id });
  assert.deepEqual(verified, {
    ok: true,
    id: created.id,
    integritySha256: created.integritySha256,
    sourceCount: 2,
  });
});

test('GEN2-47 rejects tampering in an exported source', async () => {
  const storage = memoryStorage();
  const service = createVerifiedBackupService({
    sources: { state: async () => ({ version: 1, jobs: ['a'] }) },
    storage,
    now: () => '2026-09-16T10:31:00.000Z',
  });

  const created = await service.create({ id: 'tamper-test' });
  const snapshot = structuredClone(storage.rows.get(created.id));
  snapshot.exports.state.jobs.push('injected');

  const result = await verifySnapshot(snapshot);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SNAPSHOT_ENTRY_INTEGRITY_MISMATCH');
  assert.equal(result.source, 'state');
});

test('GEN2-47 never persists a partial snapshot when one exporter fails', async () => {
  const storage = memoryStorage();
  const service = createVerifiedBackupService({
    sources: {
      first: async () => ({ ok: true }),
      second: async () => { throw new Error('EXPORT_FAILED'); },
    },
    storage,
  });

  await assert.rejects(() => service.create({ id: 'partial' }), /EXPORT_FAILED/);
  assert.equal(storage.rows.size, 0);
});

test('GEN2-47 fails closed for incomplete manifests and missing snapshots', async () => {
  assert.deepEqual(await verifySnapshot({ schema: VERIFIED_SNAPSHOT_SCHEMA }), {
    ok: false,
    code: 'SNAPSHOT_MANIFEST_INCOMPLETE',
  });

  const storage = memoryStorage();
  const service = createVerifiedBackupService({
    sources: { state: async () => ({ ok: true }) },
    storage,
  });
  assert.deepEqual(await service.verify({ id: 'missing' }), { ok: false, code: 'SNAPSHOT_NOT_FOUND' });
});

test('GEN2-47 lists only storage-provided snapshot metadata', async () => {
  const storage = memoryStorage();
  const service = createVerifiedBackupService({
    sources: { state: async () => ({ ok: true }) },
    storage,
    now: () => '2026-09-16T10:32:00.000Z',
  });

  const created = await service.create({ id: 'listed' });
  assert.deepEqual(await service.list(), [{
    id: 'listed',
    createdAt: '2026-09-16T10:32:00.000Z',
    integritySha256: created.integritySha256,
  }]);
});


test('GEN2-47 runs read-only exporters concurrently but still persists only after all finish', async () => {
  const storage = memoryStorage();
  const started = [];
  let releaseAlpha;
  let releaseBeta;
  const alphaGate = new Promise(resolve => { releaseAlpha = resolve; });
  const betaGate = new Promise(resolve => { releaseBeta = resolve; });

  const service = createVerifiedBackupService({
    sources: {
      alpha: async () => {
        started.push('alpha');
        await alphaGate;
        return { source: 'alpha' };
      },
      beta: async () => {
        started.push('beta');
        await betaGate;
        return { source: 'beta' };
      },
    },
    storage,
    now: () => '2026-10-09T16:00:00.000Z',
  });

  const creating = service.create({ id: 'parallel-read-snapshot' });
  await Promise.resolve();
  await Promise.resolve();

  assert.deepEqual([...started].sort(), ['alpha', 'beta']);
  assert.equal(storage.rows.size, 0);

  releaseAlpha();
  await Promise.resolve();
  assert.equal(storage.rows.size, 0);

  releaseBeta();
  const created = await creating;
  assert.equal(created.verified, true);
  assert.equal(storage.rows.size, 1);
  assert.deepEqual(storage.rows.get(created.id).entries.map(row => row.name), ['alpha', 'beta']);
});

test('streamed V1 digests preserve canonical UTF-8 bytes and manifest compatibility',async()=>{
 const {digestCanonicalSnapshot}=await import('../release-tools/predeploy-backup-refresh/canonical-digest.mjs');
 const {stableStringify}=await import('../src/resilience/recovery-bundle.js');
 const {createHash}=await import('node:crypto');
 const value={z:[null,false,1,{},['😀','é','\\','\n']],a:{b:'x'.repeat(262142)+'😀'+'y'.repeat(300000),a:'\ud800'},token:'secret'};
 const canonical=stableStringify(value);
 assert.deepEqual(digestCanonicalSnapshot(value),{sha256:createHash('sha256').update(canonical).digest('hex'),bytes:Buffer.byteLength(canonical)});
 const now=()=> '2026-12-03T00:00:00Z';
 const make=async(canonicalDigest)=>{
  const storage=memoryStorage();
  const service=createVerifiedBackupService({sources:{database:async()=>value},storage,now,...(canonicalDigest?{canonicalDigest}:{})});
  await service.create({id:'compat'});
  return storage.rows.get('compat');
 };
 const original=await make(), streamed=await make(digestCanonicalSnapshot);
 assert.deepEqual(streamed,original);
 assert.equal((await verifySnapshot(streamed)).ok,true);
 assert.equal(streamed.exports.database.token,'[REDACTED]');
});

test('streaming digest handles logical JSON larger than V8 string ceiling',async()=>{
 const {digestCanonicalSnapshot}=await import('../release-tools/predeploy-backup-refresh/canonical-digest.mjs');
 const {createHash}=await import('node:crypto');
 const {constants}=await import('node:buffer');
 const block='x'.repeat(1024*1024);
 const count=Math.floor(constants.MAX_STRING_LENGTH/(block.length+3))+2;
 const value=Array(count).fill(block);
 const hash=createHash('sha256');
 hash.update('[');
 for(let i=0;i<count;i++){if(i)hash.update(',');hash.update('"');hash.update(block);hash.update('"');}
 hash.update(']');
 const bytes=2+count*(block.length+2)+(count-1);
 assert.ok(bytes>constants.MAX_STRING_LENGTH);
 assert.deepEqual(digestCanonicalSnapshot(value),{sha256:hash.digest('hex'),bytes});
});

test('streaming service refuses a changed digest before persistence',async()=>{
 const {digestCanonicalSnapshot}=await import('../release-tools/predeploy-backup-refresh/canonical-digest.mjs');
 let calls=0;
 const storage=memoryStorage();
 const service=createVerifiedBackupService({sources:{database:async()=>({rows:[1,2]})},storage,canonicalDigest(value){
  const digest=digestCanonicalSnapshot(value);
  return ++calls===3?{...digest,sha256:'0'.repeat(64)}:digest;
 }});
 await assert.rejects(service.create({id:'mismatch'}),/BACKUP_SELF_VERIFICATION_FAILED/);
 assert.equal(storage.rows.size,0);
});
