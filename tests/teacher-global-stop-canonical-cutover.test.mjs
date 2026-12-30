import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readTeacherGlobalStop} from '../src/evolution/teacher-global-stop.js';
import {normalizeMax2OwnerCutover} from '../src/evolution/max2-owner-cutover.js';

const start=1_800_000_000_000;
const normal={paused:false,max_autonomy:true,source:'owner-ui-launch-gate',owner_control_version:start,updated_at:start};
const spec=(model,digest)=>({model,modelDigest:digest.repeat(64),deviceId:'fixture-device',outputLimit:32});
const valid={schema:'mel.max2.owner-cutover/v1',jobId:'fixture-job',candidateSha:'1'.repeat(40),
  workerSha:'2'.repeat(40),teacherRequestId:'fixture-request',safetyReviewDigest:'3'.repeat(64),
  executionPolicy:'LOCAL_ONLY',modelSpecs:[spec('fixture-a','a'),spec('fixture-b','b')],
  implementationSpec:spec('fixture-c','c'),ownerControlVersion:start,
  launchGateDigest:'4'.repeat(64),approvedAt:start,expiresAt:start+60_000};
function fixture(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,status TEXT,last_seen INTEGER,metadata_json TEXT)');
  const put=metadata=>db.prepare("INSERT OR REPLACE INTO dev_bridge_state VALUES('mel-autonomy-control','MAX_AUTONOMY',?,?)").run(start,JSON.stringify(metadata));
  const adapter={withSession(mode){assert.equal(mode,'first-primary');return {prepare(sql){return {bind(id){return {async first(){return db.prepare(sql).get(id)??null;}};}};}};}};
  return {put,adapter,db};
}
for(const [name,cutover] of [['empty object',{}],['malformed typed record',true],
  ['wrong schema',{...valid,schema:'other'}],['invalid grant lifetime',{...valid,expiresAt:start-1}],
  ['duplicate reviewer identity',{...valid,modelSpecs:[spec('fixture-a','a'),spec('fixture-a','a')]}]])test('canonical malformed cutover requires reauthorization: '+name,async t=>{
  assert.equal(normalizeMax2OwnerCutover(cutover),null);
  const f=fixture(t);
  f.put({...normal,max2_cutover:cutover,max2_release_reauthorization_required:false});
  assert.deepEqual(await readTeacherGlobalStop(f.adapter),{schema:'mel.teacher.global-stop/v1',allowed:false});
});
test('absent cutover and structurally valid cutover retain the original projection; explicit reauthorization still denies',async t=>{
  const f=fixture(t);assert.ok(normalizeMax2OwnerCutover(valid));
  f.put(normal);assert.equal((await readTeacherGlobalStop(f.adapter)).allowed,true);
  f.put({...normal,max2_cutover:valid});
  const row=f.db.prepare('SELECT * FROM dev_bridge_state').get();
  const result=await readTeacherGlobalStop(f.adapter);
  assert.equal(result.allowed,true);
  assert.deepEqual(Object.keys(result).sort(),['allowed','owner_control_version','revision','schema']);
  assert.deepEqual(f.db.prepare('SELECT * FROM dev_bridge_state').get(),row);
  f.put({...normal,max2_cutover:valid,max2_release_reauthorization_required:true});
  assert.equal((await readTeacherGlobalStop(f.adapter)).allowed,false);
});
