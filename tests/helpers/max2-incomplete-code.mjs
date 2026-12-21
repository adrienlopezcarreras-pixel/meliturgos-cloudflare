import assert from 'node:assert/strict';
import {makeMax2OneClickIntent} from '../../src/evolution/max2-one-click-policy.js';
import {recoverIncompleteCode} from '../../src/evolution/max2-incomplete-code.js';

export async function checkIncomplete({f,tick,read,stage,move}){
 const {db,env}=f;
 let last;
 for(let i=0;i<10&&f.dispatches()<6;i++)last=await tick();
 assert.equal(f.dispatches(),6,JSON.stringify(last.max2));
 const job=await read(),j=job.result_json,r=j.max2_local_journal.at(-1);
 assert.equal(r.nodeId,'max2-implement-1');
 const row=async()=>await db.prepare("SELECT * FROM computer_commands WHERE id=?").bind(r.commandId).first();
 const original=await row();
 assert.equal(original.status,'FAILED');
 const control=async()=>JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
 const write=async c=>db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(c.updated_at,JSON.stringify(c)).run();
 const c=await control();
 if(stage.endsWith('release')){
  const sha='5'.repeat(40),v=Math.max(c.owner_control_version+1,Date.now());
  delete c.max2_cutover;delete c.max2_one_click_review;
  Object.assign(c,{launch_approved_sha:sha,updated_at:v,owner_control_version:v,source:'verified-release-restore',reason:'owner-max-autonomy'});
  c.max2_continuity.ownerVersion=v;
  c.max2_one_click_intent=makeMax2OneClickIntent(f.policy,c,v);
  await write(c);move(sha);
  Object.assign(env,{MEL_DEPLOYED_GIT_SHA:sha,MEL_CANONICAL_CANDIDATE_SHA:sha});
 }
 const recover=(changes={})=>recoverIncompleteCode({env,job,runtimeLeaseOwner:f.lease,...changes});
 for(const partial of ['{}','{"outputs":[{"text":"partial"}]}']){
  await db.prepare("UPDATE computer_commands SET result_json=? WHERE id=?").bind(partial,r.commandId).run();
  assert.equal(await recover(),null);
 }
 await db.prepare("UPDATE computer_commands SET result_json=? WHERE id=?").bind(original.result_json,r.commandId).run();
 await write({...c,owner_stopped:true,paused:true,max_autonomy:false});
 assert.equal(await recover(),null);
 await write(c);
 assert.equal(await recover({job:{...job,files_json:[{}]}}),null);
 assert.equal(await recover({runtimeLeaseOwner:'stale'}),null);
 assert.equal(await recover({signal:AbortSignal.abort()}),null);
 assert.deepEqual(await read(),job);
 const out=await tick();
 assert.equal(out.max2?.kind,'LOCAL_CODE_FAILURE_ARCHIVED',JSON.stringify(out.max2));
 const saved=await read();
 assert.equal(saved.id,job.id);
 assert.equal(saved.status,'PLANNING');
 assert.equal(saved.result_json.max2_local_journal,undefined);
 assert.equal(saved.result_json.max2_code_recovery.attempt,1);
 const archived=await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?").bind(saved.result_json.max2_code_recovery.archive).first();
 assert.deepEqual(JSON.parse(archived.metadata_json).job.result_json,j);
 assert.deepEqual(await row(),original);
 assert.equal((await control()).max2_cutover,undefined);
 assert.equal(await recover(),null);
 assert.equal(f.dispatches(),6);
 assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
 const fresh=(await read()).result_json.teacher_bridge.request;
 assert.notEqual(fresh.request_id,j.teacher_bridge.request.request_id);
 assert.equal(fresh.target_sha,env.MEL_DEPLOYED_GIT_SHA);
 assert.equal(f.dispatches(),6);
}
