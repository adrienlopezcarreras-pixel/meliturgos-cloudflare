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
