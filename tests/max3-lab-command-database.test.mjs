import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,renameSync,linkSync,realpathSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {provisionLabCommandDatabase,openLabCommandDatabase,labMissionDatabaseName} from '../scripts/max3-lab-command-database.mjs';
import {createLabCommandDispatcher} from '../src/max3/lab-command-dispatch.js';
import {createLabCommandNonceClaim} from '../src/max3/lab-command-auth.js';
import {withCommandDatabase,configuration,answer} from './max3-command-fixture.mjs';

const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const fixture=t=>{
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'mel-max3-command-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'MEL-Max3-Lab','worker');mkdirSync(dir,{recursive:true});
  return {databasePath:join(dir,labMissionDatabaseName('lab-command-fixture')),labId:binding.lab_id,sourceSha:binding.source_sha};
};
const dispatch=db=>createLabCommandDispatcher({binding,db,configuration,supervisorAdmitted:async()=>true});
const req=(method,path,body=new Uint8Array())=>({method,path:'/api/computer/v1/'+path,body});
const data=o=>new TextEncoder().encode(JSON.stringify(o));

test('offline provision creates canonical empty authority tables, refuses repeat and persists HALTED',async t=>{
  const o=fixture(t);
  assert.deepEqual(await provisionLabCommandDatabase(o),{status:'HALTED',scope:'MAX3_LAB_COMMAND_ONLY'});
  const before=readFileSync(o.databasePath);
  await assert.rejects(provisionLabCommandDatabase(o),{code:'EEXIST'});
  assert.deepEqual(readFileSync(o.databasePath),before);
  for(let i=0;i<2;i++){
    const a=await openLabCommandDatabase(o);
    try{
      for(const name of ['dev_jobs','dev_bridge_state','computer_commands','computer_devices','max3_authorizations','permission_device_bindings','max3_lab_command_admission','max3_lab_command_nonces'])
        assert.equal(await a.db.prepare('SELECT COUNT(*) AS n FROM '+name).first('n'),0,name);
      assert.equal(await dispatch(a.db).isAdmitted(),false);
      assert.equal((await dispatch(a.db).dispatchAuthorized(req('GET','commands'))).status,409);
    }finally{a.close();}
  }
});

test('reject foreign paths, symlink/hard-link aliases, stale sidecars and modified identity/schema',async t=>{
  const o=fixture(t);
  await assert.rejects(provisionLabCommandDatabase({...o,databasePath:o.databasePath.replace('max3-lab-command-','max3-lab-pairing-')}),/PATH_INVALID/);
  writeFileSync(o.databasePath+'-wal','foreign');
  await assert.rejects(provisionLabCommandDatabase(o),/SIDECAR_PRESENT/);
  rmSync(o.databasePath+'-wal');
  const actualWorker=join(o.databasePath,'..'), moved=actualWorker+'-moved';
  renameSync(actualWorker,moved);
  symlinkSync(moved,actualWorker,process.platform==='win32'?'junction':'dir');
  await assert.rejects(provisionLabCommandDatabase(o),/PATH_INVALID/);
  rmSync(actualWorker);
  renameSync(moved,actualWorker);
  await provisionLabCommandDatabase(o);
  await assert.rejects(openLabCommandDatabase({...o,labId:'9'.repeat(64)}),/IDENTITY_MISMATCH/);
  const alias=o.databasePath+'.alias';linkSync(o.databasePath,alias);
  await assert.rejects(openLabCommandDatabase(o),/PATH_CHANGED/);rmSync(alias);
  const sql=new DatabaseSync(o.databasePath);
  sql.exec('CREATE TABLE foreign_table(x)');
  sql.close();
  await assert.rejects(openLabCommandDatabase(o),/SCHEMA_MISMATCH/);
});

test('persistent adapter rejects schema mutation, identity changes and foreign batch statements atomically',async t=>{
  const o=fixture(t);await provisionLabCommandDatabase(o);
  const a=await openLabCommandDatabase(o);
  try{
    await assert.rejects(a.db.prepare('CREATE TABLE forbidden(x)').run(),/SQL_REFUSED/);
    await assert.rejects(a.db.prepare("UPDATE max3_lab_database_identity SET scope='MAX3_LAB_PAIRING_ONLY'").run(),/IDENTITY_MISMATCH/);
    await assert.rejects(a.db.prepare('UPDATE schema_migrations SET applied_at=1').run(),/SCHEMA_MISMATCH/);
    await assert.rejects(a.db.batch([a.db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen) VALUES('probe',1)"),a.db.prepare("UPDATE max3_lab_database_identity SET scope='foreign'")]),/IDENTITY_MISMATCH/);
    assert.equal(await a.db.prepare('SELECT COUNT(*) n FROM dev_bridge_state').first('n'),0);
    await assert.rejects(a.db.batch([{}]),/BATCH_REFUSED/);
  }finally{a.close();}
  await assert.rejects(a.db.prepare('SELECT 1').first(),/CLOSED/);
});

test('canonical synthetic mission claim, receipt and nonce survive actual database close and restart; STOP is durable',async t=>{
  const o=fixture(t);await provisionLabCommandDatabase(o);
  let a=await openLabCommandDatabase(o);
  const nonceFields={...binding,nonce:'d7'.repeat(32),issued_at:Date.now()};
  try{
    await withCommandDatabase(binding,async({db,commandId})=>{
      const {dispatchAuthorized:run,isAdmitted}=dispatch(db);
      assert.equal(await isAdmitted(),true);
      assert.equal((await run(req('GET','commands'))).status,200);
      assert.equal((await run(req('POST','result',data({command_id:commandId,ok:true,result:answer})))).status,200);
      const claim=createLabCommandNonceClaim({db,binding});
      assert.equal(await claim(nonceFields),true);
      await assert.rejects(db.prepare('DELETE FROM max3_lab_command_nonces').run(),/NONCE_APPEND_ONLY/);
      await assert.rejects(db.prepare('UPDATE max3_lab_command_nonces SET issued_at=1').run(),/NONCE_APPEND_ONLY/);
      await assert.rejects(db.prepare('INSERT OR REPLACE INTO max3_lab_command_nonces SELECT lab_id,pairing_id,device_id,source_sha,key_id,nonce,1 FROM max3_lab_command_nonces').run(),/NONCE_APPEND_ONLY/);
      await db.prepare('UPDATE max3_lab_command_admission SET enabled=0').run();
    },'MEL-LIFE-01',a.db);
    a.close();a=await openLabCommandDatabase(o);
    assert.equal(await a.db.prepare('SELECT status FROM computer_commands').first('status'),'SUCCEEDED');
    assert.equal(await a.db.prepare('SELECT COUNT(*) n FROM max3_lab_command_nonces').first('n'),1);
    assert.equal(await createLabCommandNonceClaim({db:a.db,binding})(nonceFields),false);
    assert.equal(await dispatch(a.db).isAdmitted(),false);
    assert.equal((await dispatch(a.db).dispatchAuthorized(req('GET','commands'))).status,409);
  }finally{a.close();}
});
