import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createVerifiedBackupService, verifySnapshot } from '../src/backup/backup-service.js';
import { createRestoreService, verifyRestoreCandidate } from '../src/backup/restore-service.js';

const database=()=>({type:'MEL_D1_LOGICAL_EXPORT_V1',tableCount:1,tables:[{name:'dev_jobs',schema:'CREATE TABLE dev_jobs(id TEXT PRIMARY KEY, status TEXT)',rowCount:1,rows:[{id:'safe',status:'PAUSED'}]}]});
const inventory=()=>({type:'MEL_R2_INVENTORY_V1',objectCount:1,objects:[{key:'retained/object',size:10}]});
async function snapshot(db,r2){
  const storage={async put(s){this.value=structuredClone(s)},async get(){return this.value}};
  const backup=createVerifiedBackupService({storage,sources:{database:async()=>db,r2_inventory:async()=>r2,
    runtime:async()=>({type:'MEL_RUNTIME_DESCRIPTOR_V1',appVersion:'1',worker:'isolated-fixture',deployedGitSha:'a'.repeat(40)})}});
  await backup.create({id:'recovery-fixture'});
  assert.equal((await verifySnapshot(storage.value)).ok,true,'Fixture must have real canonical integrity');
  return storage;
}
const cases=[
 ['D1 absent tables','RESTORE_D1_TABLES_REQUIRED',(d)=>{delete d.tables;d.tableCount=0}],
 ['D1 absent count','RESTORE_D1_TABLE_COUNT_MISMATCH',(d)=>{d.tables=[];delete d.tableCount}],
 ['D1 duplicate case-insensitive name','RESTORE_D1_DUPLICATE_TABLE',(d)=>{d.tables.push({...d.tables[0],name:'DEV_JOBS'});d.tableCount=2}],
 ['D1 missing schema','RESTORE_D1_TABLE_INVALID',(d)=>{delete d.tables[0].schema}],
 ['D1 scalar row','RESTORE_D1_ROW_INVALID',(d)=>{d.tables[0].rows=[null]}],
 ['D1 array row','RESTORE_D1_ROW_INVALID',(d)=>{d.tables[0].rows=[['safe','PAUSED']]}],
 ['D1 numeric string row count','RESTORE_D1_ROW_COUNT_MISMATCH',(d)=>{d.tables[0].rowCount='1'}],
 ['R2 absent objects','RESTORE_R2_OBJECTS_REQUIRED',(_d,r)=>{delete r.objects;r.objectCount=0}],
 ['R2 absent count','RESTORE_R2_OBJECT_COUNT_MISMATCH',(_d,r)=>{r.objects=[];delete r.objectCount}],
 ['R2 duplicate key','RESTORE_R2_DUPLICATE_OBJECT',(_d,r)=>{r.objects.push({...r.objects[0]});r.objectCount=2}],
 ['R2 nonnumeric size','RESTORE_R2_OBJECT_INVALID',(_d,r)=>{r.objects[0].size='not-a-number'}],
 ['R2 missing size','RESTORE_R2_OBJECT_INVALID',(_d,r)=>{delete r.objects[0].size}],
 ['R2 fractional size','RESTORE_R2_OBJECT_INVALID',(_d,r)=>{r.objects[0].size=0.5}],
 ['R2 aggregate exceeds safe integer','RESTORE_R2_TOTAL_BYTES_INVALID',(_d,r)=>{r.objects[0].size=Number.MAX_SAFE_INTEGER;r.objects.push({key:'other',size:1});r.objectCount=2}]
];
for(const [label,code,change] of cases)test('integrity-verified malformed '+label+' fails before restore',async()=>{
  const d=database(),r=inventory();change(d,r);const storage=await snapshot(d,r);
  const calls=[];const target={isolated:true,production:false,async verifyCriticalCode(){calls.push('code');return {ok:true}},async restoreDatabase(){calls.push('db')},async activate(){calls.push('activate');return {ok:true}}};
  const service=createRestoreService({storage,target});
  const proof=await verifyRestoreCandidate(storage.value);
  assert.equal(proof.ok,false,JSON.stringify(proof));assert.equal(proof.code,code);
  await assert.rejects(service.restore({id:storage.value.id,approval:{approved:true,action:'RESTORE_SYSTEM',snapshot_id:storage.value.id}},{owner:true,permissions:['backup:restore']}),{code});
  assert.deepEqual(calls,[]);
});
test('valid D1 and zero-byte R2 objects still restore on separate real SQLite, retaining PAUSED',async t=>{
  const source=new DatabaseSync(':memory:'),dest=new DatabaseSync(':memory:');t.after(()=>{source.close();dest.close()});
  source.exec(database().tables[0].schema);source.prepare('INSERT INTO dev_jobs VALUES (?,?)').run('safe','PAUSED');
  const d=database();d.tables[0].rows=source.prepare('SELECT * FROM dev_jobs').all();const r=inventory();r.objects[0].size=0;
  const storage=await snapshot(d,r);const calls=[];
  const target={isolated:true,production:false,async verifyCriticalCode(){calls.push('code');return {ok:true}},async restoreDatabase(data){calls.push('db');dest.exec(data.tables[0].schema);for(const row of data.tables[0].rows)dest.prepare('INSERT INTO dev_jobs VALUES (?,?)').run(row.id,row.status)},async activate(){calls.push('activate');return {ok:true}}};
  const service=createRestoreService({storage,target});const result=await service.restore({id:storage.value.id,approval:{approved:true,action:'RESTORE_SYSTEM',snapshot_id:storage.value.id}},{owner:true,permissions:['backup:restore']});
  assert.equal(result.ok,true);assert.deepEqual(calls,['code','db','activate']);assert.equal(dest.prepare('SELECT status FROM dev_jobs').get().status,'PAUSED');assert.equal(source.prepare('SELECT status FROM dev_jobs').get().status,'PAUSED');
});
