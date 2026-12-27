import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVerifiedBackupService } from '../src/backup/backup-service.js';
import { createRestoreService } from '../src/backup/restore-service.js';

async function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'mel-restore-boundary-'));
  const source=new DatabaseSync(join(dir,'source.db'));
  const restored=new DatabaseSync(join(dir,'isolated.db'));
  t.after(()=>{source.close();restored.close();rmSync(dir,{recursive:true,force:true});});
  source.exec('CREATE TABLE dev_jobs(id TEXT PRIMARY KEY, status TEXT NOT NULL)');
  source.prepare('INSERT INTO dev_jobs VALUES (?,?)').run('job-1','PAUSED');
  const storage={async put(s){this.snapshot=structuredClone(s)},async get(){return this.snapshot}};
  const backups=createVerifiedBackupService({storage,sources:{
    database:async()=>({type:'MEL_D1_LOGICAL_EXPORT_V1',tableCount:1,tables:[{
      name:'dev_jobs',schema:source.prepare("SELECT sql FROM sqlite_master WHERE name='dev_jobs'").get().sql,
      rowCount:1,rows:source.prepare('SELECT * FROM dev_jobs').all()
    }]}),
    r2_inventory:async()=>({type:'MEL_R2_INVENTORY_V1',objectCount:0,objects:[]}),
    runtime:async()=>({type:'MEL_RUNTIME_DESCRIPTOR_V1',worker:'isolated-test',appVersion:'1',deployedGitSha:'a'.repeat(40)})
  }});
  await backups.create({id:'recovery-test'});
  const snapshot=storage.snapshot;
  const calls=[];
  const target={isolated:true,production:false,
    async verifyCriticalCode(){calls.push('code');return {ok:true,source:'fixture'}},
    async restoreDatabase(data){
      calls.push('db');
      for(const table of data.tables){
        restored.exec(table.schema);
        for(const row of table.rows)restored.prepare('INSERT INTO dev_jobs VALUES (?,?)').run(row.id,row.status);
      }
    },
    async activate({snapshot:s}){
      calls.push('activate');
      assert.equal(s.exports.database.tables[0].rows[0].status,'PAUSED');
      return {ok:true};
    }
  };
  return {source,restored,snapshot,target,calls,
    run(){return createRestoreService({storage,target}).restore({
      id:snapshot.id,approval:{approved:true,action:'RESTORE_SYSTEM',snapshot_id:snapshot.id}
    },{owner:true,permissions:['backup:restore']})}
  };
}

test('verified snapshot bytes survive caller and verifier mutation during code proof',async t=>{
  const f=await fixture(t);
  f.target.verifyCriticalCode=async ({snapshot})=>{
    f.calls.push('code');
    f.snapshot.exports.database.tables[0].rows[0].status='UNVERIFIED_CALLER';
    snapshot.exports.database.tables[0].rows[0].status='UNVERIFIED_ADAPTER';
    return {ok:true,source:'fixture'};
  };
  const result=await f.run();
  assert.equal(result.ok,true);
  assert.deepEqual(f.calls,['code','db','activate']);
  assert.equal(f.restored.prepare('SELECT status FROM dev_jobs').get().status,'PAUSED');
  assert.equal(f.source.prepare('SELECT status FROM dev_jobs').get().status,'PAUSED');
});

test('isolation revoked during code proof prevents any database write',async t=>{
  const f=await fixture(t);
  f.target.verifyCriticalCode=async()=>{f.calls.push('code');f.target.isolated=false;return {ok:true}};
  await assert.rejects(f.run(),/RESTORE_PERMISSION_RECONCILIATION_REQUIRED/);
  assert.deepEqual(f.calls,['code']);
  assert.equal(f.restored.prepare("SELECT count(*) n FROM sqlite_master WHERE name='dev_jobs'").get().n,0);
});

test('isolation revoked during database reconstruction prevents activation',async t=>{
  const f=await fixture(t);
  const write=f.target.restoreDatabase;
  f.target.restoreDatabase=async data=>{await write(data);f.target.production=true;};
  await assert.rejects(f.run(),/RESTORE_PERMISSION_RECONCILIATION_REQUIRED/);
  assert.deepEqual(f.calls,['code','db']);
  assert.equal(f.restored.prepare('SELECT status FROM dev_jobs').get().status,'PAUSED');
  assert.equal(f.source.prepare('SELECT status FROM dev_jobs').get().status,'PAUSED');
});

test('mutation by database adapter cannot change activation snapshot',async t=>{
  const f=await fixture(t);
  const write=f.target.restoreDatabase;
  f.target.restoreDatabase=async data=>{
    await write(data);
    data.tables[0].rows[0].status='UNVERIFIED_AFTER_WRITE';
  };
  const result=await f.run();
  assert.equal(result.ok,true);
  assert.equal(f.restored.prepare('SELECT status FROM dev_jobs').get().status,'PAUSED');
});
