import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,writeFileSync,statSync} from 'node:fs';
import {randomBytes,createCipheriv} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {preparePredeployRelease} from '../release-tools/predeploy-backup-binder/worker.js';
import {isOwnerAutonomyStop} from '../src/evolution/autonomy-control.js';
const control='mel-autonomy-control';
function setup(t,status,metadata){
 const root=mkdtempSync(join(tmpdir(),'predeploy-owner-stop-')),db=new DatabaseSync(join(root,'state.db'));
 t.after(()=>{db.close();rmSync(root,{recursive:true,force:true})});
 const now=Date.now();
 db.exec(`CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,last_seen INTEGER NOT NULL,status TEXT,metadata_json TEXT NOT NULL);
 CREATE TABLE backup_objects(id TEXT PRIMARY KEY,object_key TEXT,metadata_json TEXT,created_at INTEGER);`);
 db.prepare('INSERT INTO dev_bridge_state VALUES (?,?,?,?)').run(control,now-1,status,JSON.stringify({...metadata,owner_control_version:42}));
 const candidate={createdAt:new Date(now-1000).toISOString(),encrypted:true,verified:true,restoreVerified:true,integritySha256:'a'.repeat(64),restoreIntegritySha256:'a'.repeat(64),restoreDeployedGitSha:'b'.repeat(40),encryptionKeyId:'fixture'};
 db.prepare('INSERT INTO backup_objects VALUES (?,?,?,?)').run('backup','backups/system/backup.enc.json',JSON.stringify(candidate),now-1000);
 // Disk-backed ciphertext fixture; binder proves presence only, not decryption.
 const cipher=createCipheriv('aes-256-gcm',randomBytes(32),randomBytes(12));
 const path=join(root,'backup.enc');writeFileSync(path,Buffer.concat([cipher.update('fixture'),cipher.final(),cipher.getAuthTag()]));
 const DB={prepare(sql){const stmt=db.prepare(sql);const wrap=args=>({bind:(...v)=>wrap(v),async first(){return stmt.get(...args)},async all(){return {results:stmt.all(...args)}},async run(){return {success:true,meta:stmt.run(...args)}}});return wrap([])}};
 return {env:{DB,MEDIA_BUCKET:{async head(key){assert.equal(key,'backups/system/backup.enc.json');return {size:statSync(path).size}}}},read:()=>{const r=db.prepare('SELECT * FROM dev_bridge_state WHERE bridge_id=?').get(control);return {...JSON.parse(r.metadata_json),rowStatus:r.status}}};
}
for(const [name,status,metadata] of [
 ['legacy owner-ui disabled before pause bit existed','RUNNING',{source:'owner-ui',paused:false,max_autonomy:false,max_remembered:false}],
 ['explicit STOP wins over contradictory running MAX flag','MAX_AUTONOMY',{source:'release-launch-bootstrap',reason:'predeploy-release-safety',owner_stopped:true,paused:false,max_autonomy:true,max_remembered:true}],
 ['explicit STOP wins over release pause remembered MAX','PAUSED',{source:'release-predeploy-binder',reason:'predeploy-release-safety',owner_stopped:true,paused:true,max_autonomy:false,max_remembered:true}],
 ['historical textual owner-stop on a running row','RUNNING',{source:'owner-control-legacy',reason:'owner-stop',paused:false,max_autonomy:false}],
 ['paused owner stop gets canonical persistent veto','PAUSED',{source:'owner-ui',reason:'owner-pause',paused:true,max_autonomy:false,max_remembered:true}],
])test(name,async t=>{
 const f=setup(t,status,metadata);for(let n=0;n<2;n++){const result=await preparePredeployRelease(f.env);assert.equal(result.ok,true);const state=f.read();assert.equal(state.rowStatus,'PAUSED');assert.equal(state.owner_stopped,true);assert.equal(isOwnerAutonomyStop(state),true);assert.equal(state.max_autonomy,false);assert.equal(state.max_remembered,false);assert.equal(state.owner_control_version,42);assert.equal(result.autonomy.max_remembered,false);}
});
test('genuinely running MAX without owner veto retains technical pause memory',async t=>{
 const f=setup(t,'MAX_AUTONOMY',{source:'owner-ui-launch-gate',paused:false,max_autonomy:true});const result=await preparePredeployRelease(f.env);assert.equal(result.ok,true);assert.equal(f.read().owner_stopped,undefined);assert.equal(f.read().max_remembered,true);assert.equal(f.read().source,'release-predeploy-binder');
});
