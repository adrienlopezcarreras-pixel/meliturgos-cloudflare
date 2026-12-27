import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createSystemBackupService, backupStorageForEnv, exportD1SystemState } from '../src/backup/system-backup-runtime.js';
import { createRestoreService, verifyIsolatedRestore } from '../src/backup/restore-service.js';

function d1(sqlite) {
  return {prepare(sql) {
    const stmt=sqlite.prepare(sql);
    const wrap=args=>({bind:(...v)=>wrap(v),async first(){return stmt.get(...args)??null},
      async all(){return {results:stmt.all(...args)}},async run(){return {meta:stmt.run(...args)}}});
    return wrap([]);
  }};
}
async function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'encrypted-recovery-'));
  const src=new DatabaseSync(join(root,'source.sqlite'));
  const dst=new DatabaseSync(join(root,'restored.sqlite'));
  t.after(()=>{src.close();dst.close();rmSync(root,{recursive:true,force:true})});
  src.exec(`CREATE TABLE backup_objects (id TEXT PRIMARY KEY,object_key TEXT NOT NULL,metadata_json TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE evolution_ledger(event_id TEXT PRIMARY KEY, evidence TEXT);
    INSERT INTO evolution_ledger VALUES ('e1','preserved');
    CREATE TABLE conversations(id TEXT PRIMARY KEY, title TEXT);
    INSERT INTO conversations VALUES ('c1','synthetic-private-marker');
    CREATE TABLE dev_jobs(id TEXT PRIMARY KEY,status TEXT);
    INSERT INTO dev_jobs VALUES ('j1','PAUSED');`);
  let reads=0;
  const objectPath=key=>join(root,'objects',key);
  const bucket={
    async put(key,value){const p=objectPath(key);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,value)},
    async get(key){reads++;const p=objectPath(key);return existsSync(p)?{async text(){return readFileSync(p,'utf8')}}:null},
    async delete(key){rmSync(objectPath(key),{force:true})},
    async list(){return {objects:[{key:'media/fixture',size:7}],truncated:false}}
  };
  const env={DB:d1(src),MEDIA_BUCKET:bucket,MEL_BACKUP_ENCRYPTION_KEY_ID:'isolated-test',
    MEL_BACKUP_ENCRYPTION_KEY_B64:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    MEL_DEPLOYED_GIT_SHA:'a'.repeat(40),MEL_RUNTIME_ENV:'qualification'};
  const service=createSystemBackupService(env,{now:()=>new Date().toISOString()});
  const first=await service.create({id:'first'});
  // Second snapshot is genuinely distinct and was created by the same real codec.
  src.prepare('UPDATE dev_jobs SET status=? WHERE id=?').run('SECOND','j1');
  const second=await service.create({id:'second'});
  const key=id=>'backups/system/'+id+'.enc.json';
  return {src,dst,env,service,first,second,key,objectPath,reads:()=>reads};
}
test('real AES-GCM backup is read and restored into separate SQLite with matching patrimony',async t=>{
  const f=await fixture(t);
  const path=f.objectPath(f.key('first'));
  assert.ok(statSync(path).size>0);
  assert.doesNotMatch(readFileSync(path,'utf8'),/synthetic-private-marker/);
  const storage=backupStorageForEnv(f.env);
  const snapshot=await storage.get('first');
  assert.equal(snapshot.id,'first');
  assert.equal(snapshot.integritySha256,f.first.integritySha256);
  const verifier=createRestoreService({storage});
  assert.equal((await verifier.verify({id:'first'})).ok,true);
  const result=await verifyIsolatedRestore(snapshot.exports.database,{isolated:true,production:false,async restore(data){
    for(const table of data.tables){
      f.dst.exec(table.schema);
      for(const row of table.rows){
        const cols=Object.keys(row);
        const q=x=>'"'+x.replaceAll('"','""')+'"';
        f.dst.prepare('INSERT INTO '+q(table.name)+' ('+cols.map(q).join(',')+') VALUES ('+cols.map(()=>'?').join(',')+')').run(...Object.values(row));
      }
    }
    return exportD1SystemState(d1(f.dst));
  }});
  assert.equal(result.identical,true);
  for(const name of ['evolution_ledger','conversations','dev_jobs'])assert.equal(result.tables[name].fingerprint_match,true);
  assert.equal(f.dst.prepare('SELECT status FROM dev_jobs').get().status,'PAUSED');
  assert.equal(f.src.prepare('SELECT status FROM dev_jobs').get().status,'SECOND');
});
test('index pointing to another valid encrypted object fails before object read',async t=>{
  const f=await fixture(t);
  f.src.prepare('UPDATE backup_objects SET object_key=? WHERE id=?').run(f.key('second'),'first');
  const reads=f.reads();
  await assert.rejects(f.service.verify({id:'first'}),/BACKUP_STORAGE_OBJECT_KEY_MISMATCH/);
  assert.equal(f.reads(),reads);
});
test('authenticated ciphertext swapped under canonical path is not a valid recovery of the requested ID',async t=>{
  const f=await fixture(t);
  writeFileSync(f.objectPath(f.key('first')),readFileSync(f.objectPath(f.key('second'))));
  const storage=backupStorageForEnv(f.env);
  await assert.rejects(f.service.verify({id:'first'}),/BACKUP_STORAGE_SNAPSHOT_ID_MISMATCH/);
  await assert.rejects(createRestoreService({storage}).plan({id:'first'}),/BACKUP_STORAGE_SNAPSHOT_ID_MISMATCH/);
});

// A filesystem-backed R2 conditional-write adapter. The exclusive create is
// the local analogue of R2's atomic If-None-Match: * contract.
function conditionalBucket(f, {rendezvous=false}={}) {
  const original=f.env.MEDIA_BUCKET;
  let entered=0,release;
  const barrier=new Promise(resolve=>{release=resolve});
  let deletes=0;
  return { ...original, get deletes(){return deletes},
    async put(key,value,options) {
      if(rendezvous){if(++entered===2)release();await barrier;}
      const path=f.objectPath(key);
      mkdirSync(dirname(path),{recursive:true});
      const condition=new Headers(options?.onlyIf).get('if-none-match');
      try{writeFileSync(path,value,condition==='*'?{flag:'wx'}:undefined);}
      catch(error){if(condition==='*'&&error.code==='EEXIST')return null;throw error;}
      return {key};
    },
    async delete(key){deletes++;return original.delete(key)}
  };
}

test('concurrent same-ID backup cannot overwrite or delete the winning ciphertext',async t=>{
  const f=await fixture(t),bucket=conditionalBucket(f,{rendezvous:true});
  const env={...f.env,MEDIA_BUCKET:bucket},service=createSystemBackupService(env);
  const a=service.create({id:'collision',createdAt:'2026-09-20T01:00:00Z'});
  const b=service.create({id:'collision',createdAt:'2026-09-20T02:00:00Z'});
  const results=await Promise.allSettled([a,b]);
  const committed=results.filter(x=>x.status==='fulfilled'),rejected=results.filter(x=>x.status==='rejected');
  assert.equal(committed.length,1);assert.equal(rejected.length,1);
  const stored=await backupStorageForEnv(env).get('collision');
  assert.ok(stored,'the winning backup must remain recoverable');
  assert.equal(stored.integritySha256,committed[0].value.integritySha256);
  assert.equal(bucket.deletes,0);
  assert.equal(rejected[0].reason.code,'BACKUP_ID_EXISTS');
  assert.equal((await service.verify({id:'collision'})).ok,true);
});

test('ambiguous index commit never removes the already-indexed backup',async t=>{
  const f=await fixture(t),bucket=conditionalBucket(f),realDb=f.env.DB;
  const db={prepare(sql){
    const query=realDb.prepare(sql);
    if(!sql.startsWith('INSERT INTO backup_objects'))return query;
    return {bind(...args){const bound=query.bind(...args);return {async run(){
      await bound.run();throw new Error('simulated lost D1 commit acknowledgement');
    }}}};
  }};
  const env={...f.env,DB:db,MEDIA_BUCKET:bucket};
  await assert.rejects(createSystemBackupService(env).create({id:'uncertain'}),/lost D1 commit acknowledgement/);
  const storage=backupStorageForEnv({...env,DB:realDb});
  const stored=await storage.get('uncertain');
  assert.ok(stored,'a committed index must never be left pointing at deleted bytes');
  assert.equal(bucket.deletes,0);
  assert.equal((await createRestoreService({storage}).verify({id:'uncertain'})).ok,true);
});

test('a pre-existing unindexed ciphertext is never overwritten by a retry',async t=>{
  const f=await fixture(t),bucket=conditionalBucket(f);
  const env={...f.env,MEDIA_BUCKET:bucket},service=createSystemBackupService(env);
  const created=await service.create({id:'orphan'});
  const path=f.objectPath(f.key('orphan')),original=readFileSync(path);
  f.src.prepare('DELETE FROM backup_objects WHERE id=?').run('orphan');
  await assert.rejects(service.create({id:'orphan',createdAt:'2026-09-20T03:00:00Z'}),{code:'BACKUP_ID_EXISTS'});
  assert.deepEqual(readFileSync(path),original);
  assert.equal(bucket.deletes,0);
  assert.equal(f.src.prepare('SELECT id FROM backup_objects WHERE id=?').get('orphan'),undefined);
  assert.ok(created.integritySha256);
});

import { createEnvBackupEncryptionCodec } from '../src/backup/encrypted-backup-storage.js';

test('same-ID authentic ciphertext must match indexed snapshot integrity',async t=>{
  const f=await fixture(t),storage=backupStorageForEnv(f.env);
  const second=await storage.get('second');
  const alternate={...second,id:'first'};
  assert.notEqual(alternate.integritySha256,f.first.integritySha256);
  const envelope=await createEnvBackupEncryptionCodec(f.env).seal(alternate);
  writeFileSync(f.objectPath(f.key('first')),JSON.stringify(envelope));
  await assert.rejects(f.service.verify({id:'first'}),{code:'BACKUP_STORAGE_INTEGRITY_MISMATCH'});
  await assert.rejects(createRestoreService({storage}).plan({id:'first'}),{code:'BACKUP_STORAGE_INTEGRITY_MISMATCH'});
});

test('same-ID legacy plaintext must match indexed snapshot integrity',async t=>{
  const f=await fixture(t);
  const env={...f.env};delete env.MEL_BACKUP_ENCRYPTION_KEY_B64;delete env.MEL_BACKUP_ENCRYPTION_KEY_ID;
  const service=createSystemBackupService(env),storage=backupStorageForEnv(env);
  const original=await service.create({id:'legacy-original'});
  f.src.prepare('UPDATE dev_jobs SET status=? WHERE id=?').run('DISTINCT','j1');
  await service.create({id:'legacy-other'});
  const other=await storage.get('legacy-other');
  assert.notEqual(other.integritySha256,original.integritySha256);
  writeFileSync(f.objectPath('backups/system/legacy-original.json'),JSON.stringify({...other,id:'legacy-original'}));
  await assert.rejects(service.verify({id:'legacy-original'}),{code:'BACKUP_STORAGE_INTEGRITY_MISMATCH'});
});

test('missing or malformed integrity index cannot authorize restoration',async t=>{
  const f=await fixture(t),storage=backupStorageForEnv(f.env);
  for(const metadata of ['{}','not JSON',JSON.stringify({integritySha256:'wrong'})]){
    f.src.prepare('UPDATE backup_objects SET metadata_json=? WHERE id=?').run(metadata,'first');
    await assert.rejects(storage.get('first'),{code:'BACKUP_STORAGE_INTEGRITY_MISMATCH'});
  }
});

test('recovery index race: deletion during object GET invalidates encrypted restore plan',async t=>{
  const f=await fixture(t),bucket=f.env.MEDIA_BUCKET,original=bucket.get;
  bucket.get=async key=>{
    const object=await original(key);
    f.src.prepare('DELETE FROM backup_objects WHERE id=?').run('first');
    return object;
  };
  await assert.rejects(createRestoreService({storage:backupStorageForEnv(f.env)}).plan({id:'first'}),{code:'BACKUP_STORAGE_INDEX_CHANGED'});
  assert.equal(f.dst.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table'").get().n,0);
});
test('recovery index race: same ID rebound to another authentic object during body read',async t=>{
  const f=await fixture(t),bucket=f.env.MEDIA_BUCKET,original=bucket.get;
  bucket.get=async key=>{
    const object=await original(key);
    return {async text(){const value=await object.text();
      f.src.prepare('UPDATE backup_objects SET object_key=? WHERE id=?').run(f.key('second'),'first');
      return value;}};
  };
  await assert.rejects(f.service.verify({id:'first'}),{code:'BACKUP_STORAGE_INDEX_CHANGED'});
});
test('recovery index race: raw metadata changes during body read even if digest stays equal',async t=>{
  const f=await fixture(t),bucket=f.env.MEDIA_BUCKET,original=bucket.get;
  bucket.get=async key=>{
    const object=await original(key);
    return {async text(){const value=await object.text();
      const raw=f.src.prepare('SELECT metadata_json FROM backup_objects WHERE id=?').get('first').metadata_json;
      const metadata=JSON.parse(raw);metadata.verified=false;
      f.src.prepare('UPDATE backup_objects SET metadata_json=? WHERE id=?').run(JSON.stringify(metadata),'first');
      return value;}};
  };
  await assert.rejects(backupStorageForEnv(f.env,{readOnly:true}).get('first'),{code:'BACKUP_STORAGE_INDEX_CHANGED'});
});
test('recovery index race: index mutation after actual authenticated decryption invalidates snapshot',async t=>{
  const f=await fixture(t);
  const {createR2D1BackupStorage}=await import('../src/backup/system-backup-runtime.js');
  const codec=createEnvBackupEncryptionCodec(f.env);
  const storage=createR2D1BackupStorage({db:f.env.DB,bucket:f.env.MEDIA_BUCKET,readOnly:true,encryptionCodec:{
    async open(envelope){const snapshot=await codec.open(envelope);
      f.src.prepare('UPDATE backup_objects SET metadata_json=? WHERE id=?').run('{}','first');return snapshot;}
  }});
  await assert.rejects(storage.get('first'),{code:'BACKUP_STORAGE_INDEX_CHANGED'});
});
test('recovery index race: legacy plaintext is equally fenced before return',async t=>{
  const f=await fixture(t),env={...f.env};
  delete env.MEL_BACKUP_ENCRYPTION_KEY_B64;delete env.MEL_BACKUP_ENCRYPTION_KEY_ID;
  const service=createSystemBackupService(env);
  await service.create({id:'legacy-race'});
  const bucket=env.MEDIA_BUCKET,original=bucket.get;
  bucket.get=async key=>{
    const object=await original(key);
    f.src.prepare('DELETE FROM backup_objects WHERE id=?').run('legacy-race');
    return object;
  };
  await assert.rejects(service.verify({id:'legacy-race'}),{code:'BACKUP_STORAGE_INDEX_CHANGED'});
});
