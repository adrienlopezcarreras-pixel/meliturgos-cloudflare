import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {posix} from 'node:path';
import {proofImports} from '../../src/learning/max2-proof-edits.js';
import {runAutonomyRuntimeTick} from '../../src/evolution/autonomy-runtime-core.js';
import {prepareLocalDevelopmentRequest} from '../../src/evolution/development-preflight.js';
import {proofRecipeRoadmapItem} from '../../src/roadmap/proof-recipe-contracts.js';
import {roadmapCodeMissionGoal,roadmapCodeMissionContext} from '../../src/evolution/roadmap-code-missions.js';
import {makeMax2OneClickIntent} from '../../src/evolution/max2-one-click-policy.js';
import {recoverIncompleteCode} from '../../src/evolution/max2-incomplete-code.js';

const item=proofRecipeRoadmapItem({id:'GEN2-06',title:'Conversation Service',priority:'P0'});
const plan={decision:'IMPLEMENT',path:item.code_paths[0],live_checks:'',fix:'check history',reuse:'conversation service',
 test:'reject missing entries',risk:'empty archive',rollback:'revert changes',acceptance:'two cases pass'};
const valid={handler:'async input=>{if(!env.history?.length)throw Error("EMPTY");return {ok:env.history.length>0}}',fixture:{history:[1]}};
export function registerCodeRejection({fixture,sha}){
 for(const rotate of [false,true])test('V7 code rejection reopens only a confirmed invalid proposal '+(rotate?'after release':'in place'),()=>fixture(async f=>{
  const {db,env,control,canonical,job}=f;
  let head=sha;
  const goal=roadmapCodeMissionGoal(item);
  const context={roadmap_id:item.id,...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof};
  const preflight=prepareLocalDevelopmentRequest({goal,context:{job_id:job.id}});
  await db.prepare("UPDATE dev_jobs SET goal=?,optional_context=?,status='PLANNING',plan_json=?,result_json='{}' WHERE id=?")
   .bind(goal,JSON.stringify(context),JSON.stringify({max2_execution_policy:'LOCAL_ONLY',preflight}),job.id).run();
  const read=()=>canonical.get(job.id);
  const write=c=>db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'")
   .bind(c.updated_at,JSON.stringify(c)).run();
  Object.assign(env,{MEL_CANONICAL_CANDIDATE_SHA:head,MEL_GITHUB_BRANCH:'candidate/mel-clean-autonomy',
   MEL_MAX2_LOCAL_PUBLICATION_ENABLED:'OWNER_SIGNED_CANDIDATE',MEL_TEACHER_BRANCH:'candidate/mel-clean-autonomy'});
  control.max_remembered=true;control.source='owner-release-command';control.reason='owner-delivery-17';
  control.max2_continuity={schema:'mel.max2.continuity/v1',ownerVersion:control.owner_control_version,
   decisionAt:control.owner_control_version,deliveryRun:17,policy:f.policy};
  await write(control);
  const paths=new Set(item.code_paths.flatMap(file=>proofImports(readFileSync(file,'utf8')).map(
   dep=>posix.join(posix.dirname(file),dep))));
  const tree=[...paths].map(path=>({path,type:'blob',mode:'100644',sha:'a'.repeat(40),size:statSync(path).size}));
  const fetchImpl=async input=>{
   const url=new URL(String(input)),path=url.pathname.split('/contents/')[1];
   if(url.pathname.includes('/git/ref/heads/'))return Response.json({object:{sha:head}});
   if(url.pathname.endsWith('/git/commits/'+head))return Response.json({sha:head,tree:{sha:'c'.repeat(40)}});
   if(url.pathname.endsWith('/git/trees/'+'c'.repeat(40)))return Response.json({sha:'c'.repeat(40),tree,truncated:false});
   if(url.pathname.includes('/commits/'))return Response.json({sha:head});
   if(path&&/^(src|tests)\/[a-zA-Z0-9._\/-]+$/.test(path)&&!path.includes('..')&&url.searchParams.get('ref')===head){
    try{
     const content=readFileSync(path);
     return Response.json({type:'file',path,sha:'a'.repeat(40),size:content.length,encoding:'base64',content:content.toString('base64')});
    }catch{}
   }
   return new Response('',{status:404});
  };
  const tick=()=>runAutonomyRuntimeTick(env,{repository:canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,roadmap:[item]});
  let last;
  for(let n=0;n<10&&f.dispatches()<4;n++)last=await tick();
  assert.equal(f.dispatches(),4,JSON.stringify(last.max2||last.progress));
  const pending=await read(),j=pending.result_json,rec=j.max2_local_journal.at(-1);
  assert.equal(j.teacher_bridge.request.spec.local_proof_code,'handler-fixture-v1');
  const row=async()=>db.prepare('SELECT * FROM computer_commands WHERE id=?').bind(rec.commandId).first();
  const original=await row(),result=JSON.parse(original.result_json);
  const c=JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
  if(rotate){
   head='5'.repeat(40);
   const v=Math.max(c.owner_control_version+1,Date.now());
   delete c.max2_cutover;delete c.max2_one_click_review;
   Object.assign(c,{launch_approved_sha:head,updated_at:v,owner_control_version:v,source:'verified-release-restore',reason:'owner-max-autonomy'});
   c.max2_continuity.ownerVersion=v;
   c.max2_one_click_intent=makeMax2OneClickIntent(f.policy,c,v);
   await write(c);
   Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
  }
  const attempt=()=>recoverIncompleteCode({env,job:pending,runtimeLeaseOwner:f.lease});
  const update=value=>db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(value,rec.commandId).run();
  for(const partial of [{text:JSON.stringify(valid)},{done:false},{network_scope:'remote'},{model_digest:'0'.repeat(64)}]){
   await update(JSON.stringify({outputs:[{...result.outputs[0],...partial}]}));
   assert.equal(await attempt(),null);
  }
  await update(original.result_json);
  await write({...c,owner_stopped:true,paused:true,max_autonomy:false});
  assert.equal(await attempt(),null);
  await write(c);
  assert.deepEqual(await read(),pending);
  const out=await tick();
  assert.equal(out.max2?.kind,'LOCAL_CODE_REJECTION_ARCHIVED',JSON.stringify(out.max2));
  const saved=await read(),recovery=saved.result_json.max2_code_recovery;
  assert.equal(saved.id,job.id);
  assert.equal(saved.status,'PLANNING');
  assert.equal(recovery.reason,'MAX2_PROOF_EDITS_INVALID');
  const archived=await db.prepare('SELECT * FROM dev_bridge_state WHERE bridge_id=?').bind(recovery.archive).first();
  assert.equal(archived.status,'REJECTED');
  assert.deepEqual(JSON.parse(archived.metadata_json).job.result_json,j);
  assert.deepEqual(await row(),original);
  assert.equal(await attempt(),null);
  assert.equal(f.dispatches(),4);
  assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
  const fresh=(await read()).result_json.teacher_bridge.request;
  assert.notEqual(fresh.request_id,j.teacher_bridge.request.request_id);
  assert.equal(fresh.target_sha,head);
  assert.equal(fresh.spec.local_proof_code,'check-fixture-v2');
  assert.equal(f.dispatches(),4);
  for(let n=0;n<12&&!(await read()).result_json.bridge_preparation;n++)last=await tick();
  const corrected=await read();
  assert.equal(corrected.result_json.bridge_preparation?.status,'READY',JSON.stringify(last.max2||last.progress));
  assert.equal(f.dispatches(),8);
  assert.notEqual(corrected.result_json.max2_local_journal.at(-1).commandId,rec.commandId);
  assert.deepEqual(await row(),original);
  assert.equal(corrected.id,job.id);
  assert.equal(corrected.result_json.dev_bridge,undefined);
  assert.equal(corrected.result_json.max2_delivery_result,undefined);
  assert.equal(corrected.result_json.max2_council_journal,undefined);
 },{runtimeGenerated:true,correctedPrompt:true,proofTask:'text',planningVersion:7,
    replyToCode:n=>[2,3,6,7].includes(n)?plan:n===8?{check:'env.history?.length > 0',fixture:{history:[1]}}:n===4?{handler:'async input=>{return {ok:true}}',fixture:{history:[1]}}:null}));
}
