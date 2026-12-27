import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,writeFileSync,statSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCipheriv,randomBytes} from 'node:crypto';
import worker,{preparePredeployRelease} from '../release-tools/predeploy-backup-binder/worker.js';

const target='c'.repeat(40),integrity='a'.repeat(64),source='b'.repeat(40);
const id='fixture-backup',key='backups/system/'+id+'.enc.json';
function setup(t,{duringHead, beforeInsert}={}){
 const now=Date.now();
 const dir=mkdtempSync(join(tmpdir(),'binder-race-'));
 const sql=new DatabaseSync(join(dir,'index.sqlite'));
 t.after(()=>{sql.close();rmSync(dir,{recursive:true,force:true});});
 sql.exec(`CREATE TABLE dev_bridge_state (bridge_id TEXT PRIMARY KEY,last_seen INTEGER NOT NULL,status TEXT,metadata_json TEXT NOT NULL);
 CREATE TABLE backup_objects (id TEXT PRIMARY KEY,object_key TEXT,metadata_json TEXT,created_at INTEGER);`);
 sql.prepare('INSERT INTO dev_bridge_state VALUES (?,?,?,?)').run('mel-autonomy-control',now-1,'PAUSED',JSON.stringify({paused:true,owner_stopped:true,max_autonomy:false,owner_control_version:42}));
 const metadata={createdAt:new Date(now-1000).toISOString(),integritySha256:integrity,restoreIntegritySha256:integrity,
  encrypted:true,verified:true,restoreVerified:true,restoreDeployedGitSha:source,encryptionKeyId:'fixture-key'};
 sql.prepare('INSERT INTO backup_objects VALUES (?,?,?,?)').run(id,key,JSON.stringify(metadata),now-1000);
 // Actual encrypted fixture bytes on disk; the binder only sees HEAD/size.
 // This test checks the index race, not MEL snapshot decryption.
 const cipher=createCipheriv('aes-256-gcm',randomBytes(32),randomBytes(12));
 const bytes=Buffer.concat([cipher.update('fixture encrypted backup'),cipher.final(),cipher.getAuthTag()]);
 const file=join(dir,'backup.enc');writeFileSync(file,bytes);
 const change=kind=>{
  if(kind==='delete')sql.prepare('DELETE FROM backup_objects WHERE id=?').run(id);
  if(kind==='revoke')sql.prepare('UPDATE backup_objects SET metadata_json=? WHERE id=?').run(JSON.stringify({...metadata,restoreVerified:false}),id);
  if(kind==='replace')sql.prepare('UPDATE backup_objects SET metadata_json=? WHERE id=?').run(JSON.stringify({...metadata,integritySha256:'d'.repeat(64),restoreIntegritySha256:'d'.repeat(64)}),id);
 };
 const DB={prepare(q){const stmt=sql.prepare(q);const wrap=args=>({bind(...values){return wrap(values);},
  async first(){return stmt.get(...args);},async all(){return {results:stmt.all(...args)};},
  async run(){if(q.includes('INSERT OR REPLACE INTO release_backup_bindings'))beforeInsert?.(change);const result=stmt.run(...args);return {success:true,meta:{changes:Number(result.changes)}};}
 });return wrap([]);}};
 const env={DB,MEDIA_BUCKET:{async head(actual){assert.equal(actual,key);duringHead?.(change);return {size:statSync(file).size};}},MEL_PREDEPLOY_BINDER_TOKEN:'fixture-token'};
 const bind=()=>worker.fetch(new Request('https://binder.fixture/bind',{method:'POST',
  headers:{'content-type':'application/json','x-mel-predeploy-binder':'fixture-token'},body:JSON.stringify({target_sha:target})}),env);
 const count=()=>sql.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name='release_backup_bindings'").get().n
  ?sql.prepare('SELECT count(*) n FROM release_backup_bindings').get().n:0;
 const stop=()=>JSON.parse(sql.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").get().metadata_json);
 return {env,now,bind,count,stop};
}
test('stable indexed encrypted object is prepared and bound, STOP remains intact',async t=>{
 const f=setup(t);const p=await preparePredeployRelease(f.env,{nowMs:f.now});assert.equal(p.ok,true);
 assert.equal(p.backup.integrity_sha256,integrity);
 const result=await f.bind();assert.equal(result.status,200);assert.equal((await result.json()).snapshot_id,id);
 assert.equal(f.count(),1);assert.equal(f.stop().owner_stopped,true);assert.equal(f.stop().max_autonomy,false);
});
for(const kind of ['delete','revoke','replace']){
 test('prepare refuses index '+kind+' during object HEAD',async t=>{
  const f=setup(t,{duringHead:change=>change(kind)});
  const result=await preparePredeployRelease(f.env,{nowMs:f.now});
  assert.equal(result.ok,false);assert.equal(result.status,'BACKUP_INDEX_CHANGED');assert.equal(f.count(),0);assert.equal(f.stop().owner_stopped,true);
 });
 test('bind refuses index '+kind+' during object HEAD',async t=>{
  const f=setup(t,{duringHead:change=>change(kind)});
  const response=await f.bind();assert.equal(response.status,409);assert.equal((await response.json()).status,'BACKUP_INDEX_CHANGED');assert.equal(f.count(),0);
 });
}
test('bind refuses index revocation at the exact D1 insertion boundary',async t=>{
 const f=setup(t,{beforeInsert:change=>change('revoke')});
 const response=await f.bind();assert.equal(response.status,409);assert.equal((await response.json()).status,'BACKUP_INDEX_CHANGED');assert.equal(f.count(),0);
});
