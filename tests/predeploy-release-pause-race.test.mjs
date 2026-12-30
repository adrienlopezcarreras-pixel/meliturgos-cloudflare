import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { preparePredeployRelease } from '../release-tools/predeploy-backup-binder/worker.js';

const control = 'mel-autonomy-control';
const now = Date.now();
function setup(t, duringHead = () => {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE dev_bridge_state (bridge_id TEXT PRIMARY KEY, last_seen INTEGER NOT NULL, status TEXT, metadata_json TEXT NOT NULL);
    CREATE TABLE backup_objects (id TEXT PRIMARY KEY, object_key TEXT, metadata_json TEXT, created_at INTEGER);`);
  sqlite.prepare('INSERT INTO dev_bridge_state VALUES (?,?,?,?)').run(control, now-1, 'MAX_AUTONOMY', JSON.stringify({max_autonomy:true,paused:false}));
  sqlite.prepare('INSERT INTO backup_objects VALUES (?,?,?,?)').run('candidate','backups/system/candidate.enc.json',JSON.stringify({
    encrypted:true,verified:true,restoreVerified:true,integritySha256:'a'.repeat(64),restoreIntegritySha256:'a'.repeat(64),
    restoreDeployedGitSha:'b'.repeat(40),createdAt:new Date(now-1000).toISOString()
  }),now-1000);
  const DB = {prepare(sql) {
    const stmt = sqlite.prepare(sql);
    const wrap = (args) => ({
      bind: (...values) => wrap(values),
      async first() { return stmt.get(...args); },
      async all() { return {results:stmt.all(...args)}; },
      async run() { return {meta:stmt.run(...args)}; }
    });
    return wrap([]);
  }};
  const read = () => sqlite.prepare('SELECT * FROM dev_bridge_state WHERE bridge_id=?').get(control);
  const change = (status,patch) => {
    const row=read();
    sqlite.prepare('UPDATE dev_bridge_state SET status=?,last_seen=?,metadata_json=? WHERE bridge_id=?')
      .run(status,row.last_seen+1,JSON.stringify({...JSON.parse(row.metadata_json),...patch}),control);
  };
  return {env:{DB,MEDIA_BUCKET:{async head(key) {
    assert.equal(key,'backups/system/candidate.enc.json');
    assert.equal(read().status,'PAUSED');
    duringHead(change);
    return {size:123};
  }}},read};
}
test('unchanged release pause is verified through the object proof', async t => {
  const {env,read}=setup(t);
  const result=await preparePredeployRelease(env,{nowMs:now});
  assert.equal(result.ok,true);
  assert.equal(result.autonomy.max_autonomy,false);
  assert.equal(read().status,'PAUSED');
});
for (const [label,status,patch] of [
  ['owner resumes while R2 head is pending','MAX_AUTONOMY',{paused:false,max_autonomy:true}],
  ['owner changes the pause revision while R2 head is pending','PAUSED',{paused:true,owner_control_version:now+1000,reason:'owner-stop'}],
  ['contradictory active flag while R2 head is pending','PAUSED',{paused:true,max_autonomy:true}],
]) test(label, async t => {
  const {env,read}=setup(t,change=>change(status,patch));
  await assert.rejects(preparePredeployRelease(env,{nowMs:now}),/PREDEPLOY_AUTONOMY_CONTROL_CHANGED/);
  assert.equal(read().status,status);
  for(const [key,value] of Object.entries(patch)) assert.equal(JSON.parse(read().metadata_json)[key],value);
});
