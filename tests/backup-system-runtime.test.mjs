import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  SYSTEM_BACKUP_PREFIX,
  exportD1SystemState,
  exportR2Inventory,
  createR2D1BackupStorage,
  createSystemBackupService,
  runScheduledSystemBackup,
  systemBackupSources,
} from '../src/backup/system-backup-runtime.js';

function d1ExportMock() {
  const tables = {
    beta: [{ id: 2, value: 'z' }, { id: 1, value: 'a' }],
    alpha: [{ id: 1, value: 'x' }],
  };
  return {
    prepare(sql) {
      if (sql.includes('sqlite_master')) return { async all(){ return {results:[{name:'alpha',sql:'CREATE TABLE alpha'},{name:'beta',sql:'CREATE TABLE beta'}]}; } };
      if (sql.startsWith('PRAGMA table_xinfo')) return { async all(){ return {results:[{name:'id'},{name:'value'}]}; } };
      const match = sql.match(/FROM "([^"]+)" ORDER BY rowid LIMIT (\?|1)/);
      if (!match) throw new Error(`unexpected sql ${sql}`);
      const table = match[1];
      return {
        bind(...args) {
          return {
            async all() {
              const source = [...(tables[table] || [])].sort((a,b)=>Number(a.id||0)-Number(b.id||0));
              if (sql.includes('LIMIT 1 OFFSET')) return { results: source.slice(args[0], args[0] + 1) };
              const [limit, offset] = args;
              return { results: source.slice(offset, offset + limit).map(row => ({...row,__mel_backup_rowid:String(row.id)})) };
            }
          };
        }
      };
    }
  };
}

test('GEN2-47 exports all discovered D1 tables deterministically', async () => {
  const out = await exportD1SystemState(d1ExportMock(), { pageSize: 1, maxRowsPerTable: 10 });
  assert.equal(out.type, 'MEL_D1_LOGICAL_EXPORT_V1');
  assert.deepEqual(out.tables.map(t=>t.name), ['alpha','beta']);
  assert.deepEqual(out.tables[1].rows.map(r=>r.id), [1,2]);
  assert.equal(out.tableCount, 2);
});



test('GEN2-47 deterministic D1 ordering is delegated to SQLite instead of Worker JSON sorting', async () => {
  const source = await readFile(new URL('../src/backup/system-backup-runtime.js', import.meta.url), 'utf8');
  assert.match(source, /ORDER BY \$\{orderBy\} LIMIT \? OFFSET \?/);
  assert.match(source, /ORDER BY \$\{orderBy\} LIMIT 1 OFFSET \?/);
  assert.doesNotMatch(source, /deterministicRows/);
  assert.doesNotMatch(source, /stableStringify\(row\)/);
});

test('GEN2-47 skips Cloudflare internal D1 tables that are visible but unreadable', async () => {
  const reads = [];
  const db = {
    prepare(sql) {
      if (sql.includes('sqlite_master')) {
        return { async all(){ return { results:[
          {name:'_cf_KV',sql:'CREATE TABLE _cf_KV'},
          {name:'mel_state',sql:'CREATE TABLE mel_state'},
        ]}; } };
      }
      if (sql.startsWith('PRAGMA table_xinfo')) return { async all(){ return {results:[{name:'id'}]}; } };
      const match = sql.match(/FROM "([^"]+)" ORDER BY rowid LIMIT (\?|1)/);
      if (!match) throw new Error('unexpected sql '+sql);
      const table = match[1];
      reads.push(table);
      if (table === '_cf_KV') throw new Error('D1_ERROR: access to _cf_KV.key is prohibited: SQLITE_AUTH');
      return {
        bind(...args) {
          return {
            async all() {
              const source=[{id:'ok'}];
              if (sql.includes('LIMIT 1 OFFSET')) return { results: source.slice(args[0], args[0] + 1) };
              const [limit, offset] = args;
              return { results: source.slice(offset, offset + limit).map(row=>({...row,__mel_backup_rowid:'1'})) };
            }
          };
        }
      };
    }
  };
  const out = await exportD1SystemState(db);
  assert.deepEqual(out.tables.map(row => row.name), ['mel_state']);
  assert.deepEqual(reads, ['mel_state']);
});

test('GEN2-47 fails closed instead of silently truncating a D1 table', async () => {
  await assert.rejects(
    () => exportD1SystemState(d1ExportMock(), { pageSize: 1, maxRowsPerTable: 1 }),
    /BACKUP_TABLE_ROW_LIMIT:beta/
  );
});

test('GEN2-47 inventories R2 across pages and excludes its own backup namespace', async () => {
  const calls = [];
  const bucket = {
    async list(args) {
      calls.push(args);
      if (!args.cursor) return { truncated:true, cursor:'next', objects:[
        {key:'media/a',size:3,etag:'a'},
        {key:`${SYSTEM_BACKUP_PREFIX}old.json`,size:99,etag:'skip'},
      ]};
      return { truncated:false, objects:[{key:'docs/b',size:4,etag:'b'}] };
    }
  };
  const out = await exportR2Inventory(bucket);
  assert.deepEqual(out.objects.map(x=>x.key), ['docs/b','media/a']);
  assert.equal(out.objectCount, 2);
  assert.equal(calls.length, 2);
});

function storageMocks() {
  const index = new Map();
  const objects = new Map();
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.startsWith('SELECT object_key')) {
                const row = index.get(args[0]);
                return row ? { object_key: row.object_key } : null;
              }
              return null;
            },
            async run() {
              if (sql.startsWith('INSERT INTO backup_objects')) {
                const [id, object_key, metadata_json, created_at] = args;
                index.set(id,{id,object_key,metadata_json,created_at});
              }
              return {success:true};
            },
            async all() {
              if (sql === 'SELECT id, object_key, metadata_json FROM backup_objects WHERE id=?') {
                const row = index.get(args[0]);
                return { results: row ? [row] : [] };
              }
              if (sql.includes('FROM backup_objects')) {
                const limit=args[0];
                return {results:[...index.values()].sort((a,b)=>b.created_at-a.created_at).slice(0,limit)};
              }
              return {results:[]};
            }
          };
        }
      };
    }
  };
  const bucket = {
    async put(key,value){ objects.set(key,String(value)); },
    async get(key){ const value=objects.get(key); return value == null ? null : { async text(){return value;} }; },
    async delete(key){ objects.delete(key); },
  };
  return {db,bucket,index,objects};
}

test('GEN2-47 stores verified snapshots in R2 and indexes metadata in D1', async () => {
  const {db,bucket,index,objects}=storageMocks();
  const storage=createR2D1BackupStorage({db,bucket});
  const snapshot={id:'system-20260916123000',schema:'MEL_VERIFIED_SNAPSHOT_V1',createdAt:'2026-09-16T12:30:00.000Z',integritySha256:'a'.repeat(64),sourceCount:3,verified:true};
  await storage.put(snapshot);
  assert.equal(index.size,1);
  assert.equal(objects.size,1);
  assert.deepEqual(await storage.get(snapshot.id),snapshot);
  const listed=await storage.list({limit:1});
  assert.equal(listed[0].id,snapshot.id);
  assert.equal(listed[0].verified,true);
});

test('GEN2-47 scheduled control verifies current backup instead of creating every minute', async () => {
  let creates=0, verifies=0;
  const service={
    async list(){ return [{id:'current',createdAt:'2026-09-16T10:00:00.000Z'}]; },
    async verify(){ verifies++; return {ok:true,integritySha256:'ok'}; },
    async create(){ creates++; throw new Error('should not create'); },
  };
  const result=await runScheduledSystemBackup({}, {now:()=> '2026-09-16T12:00:00.000Z', intervalMs:24*60*60*1000, service});
  assert.equal(result.status,'VERIFIED_CURRENT');
  assert.equal(verifies,1);
  assert.equal(creates,0);
});

test('GEN2-47 scheduled control replaces missing or invalid backup with a verified snapshot', async () => {
  let verifyCalls=0;
  const service={
    async list(){ return [{id:'broken',createdAt:'2026-09-15T12:00:00.000Z'}]; },
    async verify({id}){ verifyCalls++; return id==='broken'?{ok:false}:{ok:true,integritySha256:'new-hash'}; },
    async create({id}){ return {id,integritySha256:'new-hash',sourceCount:3}; },
  };
  const result=await runScheduledSystemBackup({}, {now:()=> '2026-09-16T12:30:00.000Z', service});
  assert.equal(result.status,'CREATED_VERIFIED');
  assert.match(result.id,/^system-/);
  assert.equal(verifyCalls,1, 'expired snapshot is not downloaded before renewal');
});

test('GEN2-47 scheduled backups stay disabled in isolated preview', async () => {
  const result=await runScheduledSystemBackup({MEL_PREVIEW_ISOLATED:'true'}, {service:{}});
  assert.deepEqual(result,{ok:true,status:'SKIPPED_PREVIEW'});
});

test('GEN2-47 is wired to the canonical scheduled entry and roadmap source', async () => {
  const [entry, roadmap] = await Promise.all([
    readFile(new URL('../src/professor-live-learning-entry.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/roadmap/master-roadmap.js', import.meta.url), 'utf8'),
  ]);
  assert.match(entry, /backup\/system-backup-runtime\.js/);
  assert.match(entry, /runScheduledSystemBackup/);
  assert.match(roadmap, /item\('GEN2-47', 'Backups \/ export système', 'DONE(?:_VERIFIED)?'/);
  assert.match(roadmap, /GEN2-47[\s\S]*(octets R2|R2)[\s\S]*(restore|restauration)/i);
});


test('GEN2-47 production backup runs on an isolated daily cron with bounded release grace', async () => {
  const [entry, wrangler, binder] = await Promise.all([
    readFile(new URL('../src/professor-live-learning-entry.js', import.meta.url), 'utf8'),
    readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'),
    readFile(new URL('../release-tools/predeploy-backup-binder/worker.js', import.meta.url), 'utf8'),
  ]);
  assert.match(entry, /cron === '43 2 \* \* \*'/);
  assert.match(entry, /dedicated daily snapshot/);
  assert.doesNotMatch(entry, /hourly maintenance snapshot skipped/);
  assert.match(wrangler, /"43 2 \* \* \*"/);
  assert.match(wrangler, /"MEL_RELEASE_BACKUP_MAX_AGE_MS": "172800000"/);
  assert.match(binder, /const MAX_AGE_MS=48\*60\*60\*1000;/);
});

test('GEN2-47 forced scheduled backup ignores a current snapshot for a new release SHA', async () => {
  let creates=0;
  const service={
    async list(){ return [{id:'current',createdAt:'2026-09-20T04:00:00.000Z'}]; },
    async verify(){ throw new Error('force must not reuse old snapshot'); },
    async create({id}){ creates++; return {id,integritySha256:'forced-hash',sourceCount:3}; },
  };
  service.verify=async ({id}) => id==='current'
    ? (()=>{ throw new Error('force must not verify/reuse current'); })()
    : {ok:true,integritySha256:'forced-hash'};
  const result=await runScheduledSystemBackup({}, {
    now:()=> '2026-09-20T04:01:00.123Z',
    intervalMs:24*60*60*1000,
    force:true,
    service,
  });
  assert.equal(result.status,'CREATED_VERIFIED');
  assert.equal(creates,1);
});


test('GEN2-47 scheduled backup encryption fails closed on partial key configuration', () => {
  const env = {
    DB:{prepare(){ return {}; }},
    MEDIA_BUCKET:{put(){},get(){},delete(){}},
    MEL_BACKUP_ENCRYPTION_KEY_ID:'scheduled-key',
  };
  assert.throws(
    () => createSystemBackupService(env),
    error => error?.code === 'BACKUP_ENCRYPTION_CONFIG_INCOMPLETE' && error?.status === 503,
  );
});

test('GEN2-47 scheduled backup service accepts complete AES-GCM configuration', () => {
  const keyBytes = Uint8Array.from({length:32}, (_, index) => index + 1);
  const env = {
    DB:{prepare(){ return {}; }},
    MEDIA_BUCKET:{put(){},get(){},delete(){}},
    MEL_BACKUP_ENCRYPTION_KEY_ID:'scheduled-key',
    MEL_BACKUP_ENCRYPTION_KEY_B64:btoa(String.fromCharCode(...keyBytes)),
  };
  const service = createSystemBackupService(env);
  assert.equal(typeof service.create,'function');
  assert.equal(typeof service.verify,'function');
  assert.equal(typeof service.list,'function');
});


test('GEN2-47 R2 byte-copy source is opt-in and never silently enabled', () => {
  const base = {
    DB: { prepare(){} },
    MEDIA_BUCKET: { list(){}, get(){}, put(){}, delete(){} },
  };
  const disabled = systemBackupSources(base);
  assert.equal(Object.hasOwn(disabled, 'r2_objects'), false);

  const enabled = systemBackupSources({
    ...base,
    MEL_SYSTEM_BACKUP_COPY_R2_BYTES: 'true',
  });
  assert.equal(typeof enabled.r2_objects, 'function');
});

test('daily backup skips obsolete payload reads and renews a fresh wrong-SHA snapshot', async () => {
  const sha='a'.repeat(40);
  const oldSha='b'.repeat(40);
  const integrity='c'.repeat(64);
  const now=()=> '2026-12-02T03:00:00.000Z';
  for (const [createdAt, restoreDeployedGitSha] of [
    ['2026-11-28T03:00:00.000Z',sha],
    ['2026-12-02T02:00:00.000Z',oldSha],
    ['2026-12-02T04:00:00.000Z',sha],
  ]) {
    const verified=[];
    const service={
      async list(){return [{id:'old',createdAt,restoreDeployedGitSha,verified:true,restoreVerified:true,integritySha256:integrity,restoreIntegritySha256:integrity}];},
      async verify({id}){verified.push(id);if(id==='old')throw Error('obsolete R2 read must not happen');return {ok:true,integritySha256:integrity};},
      async create({id}){return {id,integritySha256:integrity,sourceCount:3};},
    };
    const result=await runScheduledSystemBackup({MEL_DEPLOYED_GIT_SHA:sha},{now,service});
    assert.equal(result.status,'CREATED_VERIFIED');
    assert.deepEqual(verified,[result.id]);
  }
});

test('daily backup still fully verifies a fresh exact-SHA backup before reuse', async () => {
  const sha='a'.repeat(40),integrity='b'.repeat(64);
  const verified=[];
  const service={
    async list(){return [{id:'current',createdAt:'2026-12-02T02:00:00.000Z',restoreDeployedGitSha:sha,verified:true,restoreVerified:true,integritySha256:integrity,restoreIntegritySha256:integrity}];},
    async verify({id}){verified.push(id);return {ok:true,integritySha256:integrity};},
    async create(){throw Error('fresh exact-SHA backup should be reused');},
  };
  const result=await runScheduledSystemBackup({MEL_DEPLOYED_GIT_SHA:sha},{now:()=> '2026-12-02T03:00:00.000Z',service});
  assert.equal(result.status,'VERIFIED_CURRENT');
  assert.deepEqual(verified,['current']);
});

test('daily backup replaces proven corrupt envelope without masking key or access failures', async () => {
  const sha='a'.repeat(40),integrity='b'.repeat(64),now=()=> '2026-12-02T03:00:00.000Z';
  const corrupt=[
    'BACKUP_ENCRYPTED_CIPHERTEXT_INTEGRITY_MISMATCH',
    'BACKUP_ENCRYPTED_PLAINTEXT_INTEGRITY_MISMATCH',
    'BACKUP_DECRYPTED_JSON_INVALID',
    'BACKUP_DECRYPTED_SNAPSHOT_ID_MISMATCH',
    'BACKUP_DECRYPTED_SCHEMA_MISMATCH',
    'BACKUP_DECRYPTED_INTEGRITY_BINDING_MISMATCH',
  ];
  const denied=['BACKUP_ENCRYPTION_KEY_ID_MISMATCH','BACKUP_DECRYPTION_FAILED',
    'BACKUP_ENCRYPTION_CODEC_REQUIRED','R2_TIMEOUT','R2_ACCESS_DENIED'];
  for(const code of [...corrupt,...denied]) {
    const verified=[],created=[];
    const service={
      async list(){return [{id:'old',createdAt:'2026-12-02T02:00:00.000Z',restoreDeployedGitSha:sha,verified:true,restoreVerified:true,integritySha256:integrity,restoreIntegritySha256:integrity}];},
      async verify({id}){verified.push(id);if(id==='old')throw Object.assign(Error(code),{code});return {ok:true,integritySha256:integrity};},
      async create({id}){created.push(id);return {id,integritySha256:integrity,sourceCount:3};},
    };
    const operation=()=>runScheduledSystemBackup({MEL_DEPLOYED_GIT_SHA:sha},{now,service});
    if(corrupt.includes(code)){
      const result=await operation();
      assert.equal(result.status,'CREATED_VERIFIED',code);
      assert.notEqual(result.id,'old');
      assert.deepEqual(created,[result.id]);
      assert.deepEqual(verified,['old',result.id]);
    }else{
      await assert.rejects(operation,error=>error.code===code);
      assert.deepEqual(created,[]);
      assert.deepEqual(verified,['old']);
    }
  }
});

test('replacement after corrupt envelope must itself pass post-persistence verification', async()=>{
  const sha='a'.repeat(40),integrity='b'.repeat(64),now=()=> '2026-12-02T03:00:00.000Z';
  const service={
    async list(){return [{id:'old',createdAt:'2026-12-02T02:00:00.000Z',restoreDeployedGitSha:sha,verified:true,restoreVerified:true,integritySha256:integrity,restoreIntegritySha256:integrity}];},
    async verify({id}){if(id==='old')throw Object.assign(Error('BACKUP_ENCRYPTED_CIPHERTEXT_INTEGRITY_MISMATCH'),{code:'BACKUP_ENCRYPTED_CIPHERTEXT_INTEGRITY_MISMATCH'});return {ok:false};},
    async create({id}){return {id,integritySha256:integrity,sourceCount:3};},
  };
  await assert.rejects(()=>runScheduledSystemBackup({MEL_DEPLOYED_GIT_SHA:sha},{now,service}),error=>error.code==='BACKUP_POST_PERSIST_VERIFY_FAILED');
});

test('S02 a deletion before the next OFFSET or a failed read aborts the export', async()=>{
  for(const failure of [false,true]){
    const db=d1ExportMock(), prepare=db.prepare.bind(db);
    let reads=0;
    db.prepare=sql=>{
      if(sql.includes('FROM "beta"') && ++reads===2) return {bind:()=>({all:async()=>failure?
        {success:false,results:[]}:{results:[{id:2,value:'z',__mel_backup_rowid:'2'}]}})};
      return prepare(sql);
    };
    await assert.rejects(exportD1SystemState(db,{pageSize:1}),failure?/BACKUP_DB_READ_FAILED/:/BACKUP_TABLE_CHANGED:beta/);
  }
});
