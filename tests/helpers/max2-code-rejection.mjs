import test from 'node:test';
import {simulateCoderInterruption,interruptions} from './max2-code-interruption.mjs';
import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {beforeRecipe} from './max2-before-recipe.mjs';
import {posix} from 'node:path';
import {proofImports} from '../../src/learning/max2-proof-edits.js';
import {runAutonomyRuntimeTick} from '../../src/evolution/autonomy-runtime-core.js';
import {prepareLocalDevelopmentRequest} from '../../src/evolution/development-preflight.js';
import {proofRecipeRoadmapItem} from '../../src/roadmap/proof-recipe-contracts.js';
import {roadmapCodeMissionGoal,roadmapCodeMissionContext} from '../../src/evolution/roadmap-code-missions.js';
import {makeMax2OneClickIntent} from '../../src/evolution/max2-one-click-policy.js';
import {recoverIncompleteCode,recoverRejectedPlan} from '../../src/evolution/max2-incomplete-code.js';
import {coreMessages} from '../../src/evolution/max2-coordination.js';
import {singleFlightAutonomyMission} from '../../src/evolution/provider-exhaustion-rotation.js';
import {AutonomySupervisor} from '../../src/evolution/autonomy-supervisor.js';
import {recordAutonomyProgressWatchdog} from '../../src/evolution/autonomy-progress-watchdog.js';
import {renewAutonomyRuntimeLease} from '../../src/evolution/autonomy-runtime-lease.js';

const item=proofRecipeRoadmapItem({id:'GEN2-06',title:'Conversation Service',priority:'P0'});
const plan={decision:'IMPLEMENT',path:item.code_paths[0],live_checks:'',fix:'check history',reuse:'conversation service',
 test:'reject missing entries',risk:'empty archive',rollback:'revert changes',acceptance:'two cases pass'};
const valid={handler:'async input=>{if(!env.history?.length)throw Error("EMPTY");return {ok:env.history.length>0}}',fixture:{history:[1]}};
const {decision,path,live_checks,...details}=plan;
const labels=Object.entries({...details,test:'Reject a missing entry when the local history is empty'}).map(([k,v])=>k+': '+v).join('\n');
const nativePlan={DECISION:decision,FICHIERS:path,LIVE_CHECKS:live_checks,CHANGEMENTS:details.fix,
 REUTILISATION:details.reuse,TESTS:details.test,RISQUES:details.risk,ROLLBACK:details.rollback,CRITERES_DE_FIN:details.acceptance};
function planningReply(n,mode){
 if((n===6||n===7)&&mode==='plan switch')return labels.replace('risk:', 'reuse:');
 if((n===9||n===10)&&mode==='plan pair')return labels;
 if(n===6)return mode==='plan native'?{...nativePlan,FICHIERS:'src/wrong.js'}:{...plan,path:'src/wrong.js'};
 if(n===7)return mode==='plan native'?{...nativePlan,TESTS:''}:mode==='plan valid'?plan:{...plan,test:''};
 if(mode==='plan repeat'&&(n===12||n===13))return {...details,risk:''};
 if(n===9||n===10)return mode==='plan repeat'?{...details,risk:''}:details;
 if(n===11&&mode!=='plan repeat'||n===8&&mode==='plan valid')return {check:'env.history?.length > 0',fixture:{history:[1]}};
}
export function registerCodeRejection({fixture,sha,oldIsolatedReview}){
 for(const mode of ['in place','after release','yield','interrupt','exhausted','plan pair','plan native','plan valid','plan repeat','plan switch','learned','control first','control second','control coder','control unavailable first','control unavailable second','control unavailable coder','control isolated first','control isolated second','control rotated isolated first','control release isolated first','control owner cancel isolated first','control owner skip isolated first','control owner cancel coder','control owner skip coder','control owner skip coder runtime',...Object.keys(interruptions)])test('V7 code rejection reopens only a confirmed invalid proposal '+mode,
  {skip:mode==='exhausted'&&process.env.MEL_TEST_MAX2_LONG!=='1'},()=>fixture(async f=>{
  const rotate=mode==='after release'||mode==='unclaimed'||mode==='cancelledAfterRelease';
  const ownerAction=mode.startsWith('control owner ')?mode.split(' ')[2]:null;
  const rotated=Boolean(ownerAction)&&mode.includes('isolated')||mode==='control rotated isolated first'||mode==='control release isolated first';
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
  if(ownerAction)Object.assign(env,{MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'fixture'});
  control.max_remembered=true;control.source='owner-release-command';control.reason='owner-delivery-17';
  control.max2_continuity={schema:'mel.max2.continuity/v1',ownerVersion:control.owner_control_version,
   decisionAt:control.owner_control_version,deliveryRun:17,policy:f.policy};
  await write(control);
  if(mode.includes('isolated'))await oldIsolatedReview(f);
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
     const fixtureContent=beforeRecipe(item.verification_target_id,path);
     if(fixtureContent===null)return new Response('',{status:404});
     const content=Buffer.from(fixtureContent);
     return Response.json({type:'file',path,sha:'a'.repeat(40),size:content.length,encoding:'base64',content:content.toString('base64')});
    }catch(error){if(error.code!=='ENOENT')throw error;}
   }
   return new Response('',{status:404});
  };
  const tick=async(roadmap=[item])=>{
   // The long budget test spans multiple telemetry windows. Emulate a
   // fresh idle heartbeat on each tick, without changing production limits.
   const at=Date.now();
   if(mode==='exhausted')assert.equal(await renewAutonomyRuntimeLease({db,owner:f.lease,now:at}),true);
   await db.prepare("UPDATE computer_devices SET last_seen_at=?,metadata=json_set(metadata,'$.engine_heartbeat_at',?,'$.local_compute_telemetry.observed_at',?) WHERE id='pc-1'")
    .bind(at,at,at).run();
   const advance=()=>runAutonomyRuntimeTick(env,{repository:canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,roadmap});
   if(mode!=='in place')return advance();
   // A single heartbeat used to prepare up to 1,755 statements. Count on
   // the isolated SQLite adapter, independently of host timing or CPU load.
   let statements=0;
   const prepare=db.prepare;
   db.prepare=function(sql){statements++;return prepare.call(this,sql);};
   try{
    const result=await advance();
    assert.ok(statements<500,`${result.max2?.kind}: ${statements} SQL preparations in one heartbeat`);
    return result;
   }finally{db.prepare=prepare;}
  };
  let last;
  if(mode.startsWith('control ')){
   const turn=mode.endsWith('first')?2:mode.endsWith('second')?3:4;
   const failure=mode.includes('unavailable')?'SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE':'SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED';
   const batch=db.batch;
   let id;
   db.batch=async statements=>{
    const result=await batch.call(db,statements);
    if(!id&&f.dispatches()===turn){
     id=(await read()).result_json.max2_local_journal.at(-1).commandId;
     await db.prepare("UPDATE computer_commands SET status='FAILED',error_code=?,result_json=? WHERE id=?")
      .bind(failure,'{"outputs":[]}',id).run();
    }
    return result;
   };
   try{for(let n=0;n<12&&!id;n++)await tick();}finally{db.batch=batch;}
   assert.ok(id);
   const before=await read();
   assert.equal(before.status,'TEACHER_APPROVED');
   const {parkInterruptedPlan}=await import('../../src/evolution/max2-incomplete-code.js');
   const attempt=()=> (turn===4?recoverIncompleteCode:parkInterruptedPlan)({env,job:before,runtimeLeaseOwner:f.lease});
   const current=JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
   await new Promise(resolve=>setTimeout(resolve,5));
   if(rotated){
    delete current.max2_cutover;delete current.max2_one_click_review;
    current.owner_control_version=Math.max(current.owner_control_version+1,Date.now());
    current.updated_at=current.owner_control_version;
    if(mode==='control release isolated first'){
     head='5'.repeat(40);
     current.launch_approved_sha=head;
     Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
    }
    current.max2_continuity={...current.max2_continuity,ownerVersion:current.owner_control_version,decisionAt:current.owner_control_version};
    current.max2_one_click_intent=makeMax2OneClickIntent(f.policy,current,current.updated_at);
   }
   await db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.engine_heartbeat_at',?)").bind(Date.now()).run();
   await write({...current,paused:true,owner_stopped:true});
   assert.equal(await attempt(),null);
   await write(current);
   if(rotated){
    const intent=current.max2_one_click_intent;
    const expiredAt=Date.now()-1000;
    for(const invalid of [
     null,
     {...intent,workerSha:'6'.repeat(40)},
     {...intent,ownerControlVersion:intent.ownerControlVersion+1},
     {...intent,issuedAt:expiredAt-86400000,expiresAt:expiredAt}
    ]){
     await write({...current,max2_one_click_intent:invalid});
     assert.equal(await attempt(),null);
    }
    await write(current);
    let raced=false;
    db.batch=async commands=>{
     if(commands.length===3){raced=true;await write({...current,paused:true,owner_stopped:true});}
     return batch.call(db,commands);
    };
    try{assert.equal(await attempt(),null);assert.ok(raced);}
    finally{db.batch=batch;await write(current);}
    assert.deepEqual(await read(),before);
   }
   const alter=(code,body)=>db.prepare("UPDATE computer_commands SET error_code=?,result_json=? WHERE id=?").bind(code,body,id).run();
   await alter('SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED',null);assert.equal(await attempt(),null);
   await alter(failure,'{"outputs":[{}]}');assert.equal(await attempt(),null);
   await alter(failure,'{"outputs":[]}');
   const device=await db.prepare("SELECT metadata FROM computer_devices WHERE id='pc-1'").first();
   await db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.local_compute_telemetry.active_jobs',1) WHERE id='pc-1'").run();
   assert.equal(await attempt(),null);
   await db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'").bind(device.metadata).run();
   if(mode.includes('isolated')){
    const archive=await db.prepare("SELECT id,state_json FROM mel_sovereignty_runtime_state WHERE id GLOB 'max2:inference-isolated:*'").first();
    await db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=json_set(state_json,'$.replay_safe',json('true')) WHERE id=?").bind(archive.id).run();
    assert.equal(await attempt(),null);
    await db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?").bind(archive.state_json,archive.id).run();
    await db.prepare("UPDATE permission_grants SET status='REVOKED'").run();
    assert.equal(await attempt(),null);
    await db.prepare("UPDATE permission_grants SET status='ACTIVE'").run();
    const slot=await db.prepare("SELECT state_json FROM mel_sovereignty_runtime_state WHERE id='companion-ai-prevalidation:remote-receipt'").first();
    for(const [path,value] of [['$.session_id','other'],['$.plan_sha256','0'.repeat(64)],
     ['$.receipt.action','sovereignty.ai.other'],['$.receipt.deadline_at',1]]){
     await db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=json_set(state_json,?,?) WHERE id='companion-ai-prevalidation:remote-receipt'").bind(path,value).run();
     assert.equal(await attempt(),null);
     await db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id='companion-ai-prevalidation:remote-receipt'").bind(slot.state_json).run();
    }
    await db.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES('competitor','pc-1','other','{}','PENDING',?)").bind(Date.now()).run();
    assert.equal(await attempt(),null);
    await db.prepare("DELETE FROM computer_commands WHERE id='competitor'").run();
    let raced=false;
    db.batch=async commands=>{
     if(commands.length===3){raced=true;await db.prepare("UPDATE permission_grants SET status='REVOKED'").run();}
     return batch.call(db,commands);
    };
    try{assert.equal(await attempt(),null);assert.ok(raced);}
    finally{db.batch=batch;await db.prepare("UPDATE permission_grants SET status='ACTIVE'").run();}
    assert.deepEqual(await read(),before);
    raced=false;
    db.batch=async commands=>{
     if(commands.length===3){
      raced=true;
      await db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=json_set(state_json,'$.session_id','other') WHERE id='companion-ai-prevalidation:remote-receipt'").run();
     }
     return batch.call(db,commands);
    };
    try{assert.equal(await attempt(),null);assert.ok(raced);}
    finally{
     db.batch=batch;
     await db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id='companion-ai-prevalidation:remote-receipt'").bind(slot.state_json).run();
    }
    assert.deepEqual(await read(),before);
    if(turn===3){
     const firstId=before.result_json.max2_local_journal[0].commandId;
     const first=await db.prepare("SELECT result_json FROM computer_commands WHERE id=?").bind(firstId).first();
     raced=false;
     db.batch=async commands=>{
      if(commands.length===3){
       raced=true;
       await db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(firstId).run();
      }
      return batch.call(db,commands);
     };
     try{assert.equal(await attempt(),null);assert.ok(raced);}
     finally{db.batch=batch;await db.prepare("UPDATE computer_commands SET result_json=? WHERE id=?").bind(first.result_json,firstId).run();}
     assert.deepEqual(await read(),before);
    }
    raced=false;
    db.batch=async commands=>{
     if(commands.length===3){
      raced=true;
      await db.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES('later','pc-1','other','{}','SUCCEEDED',?)")
       .bind(before.updated_at+1).run();
     }
     return batch.call(db,commands);
    };
    try{assert.equal(await attempt(),null);assert.ok(raced);}
    finally{db.batch=batch;await db.prepare("DELETE FROM computer_commands WHERE id='later'").run();}
    assert.deepEqual(await read(),before);
   }
   const rows=()=>db.prepare('SELECT * FROM computer_commands ORDER BY id').all();
   const old=await rows();
   if(ownerAction){
    const {releaseAutonomyRuntimeLease}=await import('../../src/evolution/autonomy-runtime-lease.js');
    const {maybeHandleAutonomyApi}=await import('../../src/evolution/autonomy-api.js');
    const endpoint=ownerAction==='cancel'?'delete-mission':'next-mission';
    const request=()=>new Request('http://mel/api/gen2/autonomy/'+endpoint,{
     method:'POST',headers:{authorization:'Basic '+Buffer.from('owner:fixture').toString('base64')}
    });
    const invoke=()=>maybeHandleAutonomyApi(request(),env,{
     repository:canonical,roadmap:[item,proofRecipeRoadmapItem({id:'GEN2-16',title:'Module Lab',priority:'P0'})]
    });
    const command=old.results.find(row=>row.id===id);
    if(turn===4)await db.prepare("UPDATE computer_commands SET status='RUNNING',error_code=NULL,result_json=NULL,finished_at=NULL WHERE id=?").bind(id).run();
    const busy=await invoke();
    assert.equal(busy.status,202,JSON.stringify(await busy.clone().json()));
    assert.equal((await busy.json()).tick.status,'MISSION_STOP_REQUESTED');
    const requested=await read();
    assert.equal(requested.status,'TEACHER_APPROVED');
    assert.equal(requested.result_json.max2_owner_action_request.action,ownerAction);
    if(turn===4){
     const {readMax2LocalCommandClaimFence}=await import('../../src/evolution/max2-local-command-fence.js');
     const running=await db.prepare('SELECT * FROM computer_commands WHERE id=?').bind(id).first();
     assert.equal((await readMax2LocalCommandClaimFence({env,row:running,plan:JSON.parse(running.plan_json),mode:'running'})).code,'MAX2_OWNER_ACTION_REQUESTED');
    }
    assert.equal(await releaseAutonomyRuntimeLease({db,owner:f.lease}),true);
    const isolation=await db.prepare("SELECT id,state_json FROM mel_sovereignty_runtime_state WHERE id GLOB 'max2:inference-isolated:*'").first();
    const device=await db.prepare("SELECT metadata FROM computer_devices WHERE id='pc-1'").first();
    if(isolation)await db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=json_set(state_json,'$.replay_safe',json('true')) WHERE id=?").bind(isolation.id).run();
    else await db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.local_compute_telemetry.active_jobs',1) WHERE id='pc-1'").run();
    const unproven=await invoke();
    assert.equal(unproven.status,202);
    assert.deepEqual(await read(),requested);
    if(isolation)await db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?").bind(isolation.state_json,isolation.id).run();
    else await db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'").bind(device.metadata).run();
    if(turn===4)await db.prepare("UPDATE computer_commands SET status=?,error_code=?,result_json=?,finished_at=? WHERE id=?")
     .bind(command.status,command.error_code,command.result_json,command.finished_at,id).run();
    const previousBatch=db.batch;
    let raced=false;
    db.batch=async commands=>{
     if(commands.length===3){raced=true;await write({...current,paused:true,owner_stopped:true});}
     return previousBatch.call(db,commands);
    };
    try{assert.equal((await invoke()).status,202);assert.ok(raced);}
    finally{db.batch=previousBatch;await write(current);}
    assert.deepEqual(await read(),requested);
    if(mode.endsWith('runtime')){
     const {tryAcquireAutonomyRuntimeLease}=await import('../../src/evolution/autonomy-runtime-lease.js');
     assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:f.lease})).acquired,true);
     const result=await tick();
     assert.equal(result.max2?.kind,'LOCAL_TEACHER_OWNER_ACTION',JSON.stringify(result.max2||result.progress));
    }else{
     const response=await invoke();
     assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
     const result=await response.json();
     assert.equal(result.tick.status,ownerAction==='cancel'?'MISSION_CANCELLED':'MISSION_SKIPPED');
     assert.equal(result.tick.next_roadmap_id,'ROADMAP-PROOF-GEN2-16');
    }
    const saved=await read();
    assert.equal(saved.status,ownerAction==='cancel'?'CANCELLED':'QUEUED');
    assert.equal(saved.result_json[ownerAction==='cancel'?'autonomy_owner_cancel':'autonomy_owner_skip'].previous_status,'TEACHER_APPROVED');
    const archived=await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=? AND status='INTERRUPTED'")
     .bind(saved.result_json.max2_control_interruption.archive).first();
    assert.deepEqual(JSON.parse(archived.metadata_json).job.result_json,requested.result_json);
    assert.deepEqual(await rows(),old);
    assert.equal(f.dispatches(),turn);
    return;
   }
   const direct=rotated;
   if(turn===3){
    let raced=false;
    db.batch=async commands=>{
     if(commands.length===3){raced=true;await write({...current,paused:true,owner_stopped:true});}
     return batch.call(db,commands);
    };
    try{assert.equal(await attempt(),null);assert.ok(raced);}
    finally{db.batch=batch;await write(current);}
    assert.deepEqual(await read(),before);
   }
   if(turn===2){
    const raced=await Promise.all([attempt(),attempt()]);
    assert.equal(raced.filter(x=>x?.code===(direct?'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED':'MAX2_LOCAL_CONTROL_INTERRUPTED')).length,1);
   }else{
    const out=await tick();
    assert.equal(out.max2?.code,'MAX2_LOCAL_CONTROL_INTERRUPTED',JSON.stringify(out.max2||out.progress));
    assert.equal(out.progress.active_jobs,0);
   }
   const parked=await read();
   assert.equal(parked.status,direct?'PLANNING':'QUEUED');
   if(direct)assert.deepEqual(parked.result_json.autonomy_queue_pass,before.result_json.autonomy_queue_pass);
   else assert.equal(parked.result_json.autonomy_queue_pass.passive,true);
   const ref=parked.result_json.max2_control_interruption;
   assert.equal(ref.replaySafe,false);
   const saved=await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=? AND status='INTERRUPTED'").bind(ref.archive).first();
   const archive=JSON.parse(saved.metadata_json);
   assert.deepEqual(archive.job.result_json,before.result_json);
   assert.equal(archive.reason,failure);
   if(direct){
    const savedControl=JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
    assert.deepEqual(savedControl.max2_one_click_intent,current.max2_one_click_intent);
   }
   assert.equal(await attempt(),null);
   assert.deepEqual(await rows(),old);
   const other=proofRecipeRoadmapItem({id:'GEN2-16',title:'Module Lab',priority:'P0'});
   if(direct){
    for(let n=0;n<8&&f.dispatches()===turn;n++)last=await tick([item,other]);
    assert.ok(f.dispatches()>turn,JSON.stringify(last.max2||last.progress));
    const resumed=await read();
    assert.ok(resumed.result_json.teacher_bridge?.request?.request_id);
    assert.notEqual(resumed.result_json.teacher_bridge.request.request_id,before.result_json.teacher_bridge.request.request_id);
    return;
   }
   assert.equal((await tick([item,other])).job?.roadmap_id,other.id);
   assert.equal(f.dispatches(),turn);
   return;
  }
  if(mode==='learned'||mode==='plan switch'){
   const {preferLabelledProofPlan}=await import('../../src/evolution/max2-incident-learning.js');
   const now=Date.now();
   const record=(n,id,deviceId='pc-1',at=now,firstDeviceId=deviceId)=>db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,'REJECTED',?)")
    .bind('max2-rejected-plan:'+String(n).padStart(64,'0'),at,JSON.stringify({reason:'MAX2_LOCAL_PROOF_PAIR_REJECTED',replaySafe:false,
     job:{requested_by:'mel-autonomy',optional_context:{roadmap_id:'ROADMAP-PROOF-'+id,proof_recipe_only:true},
     result_json:{teacher_bridge:{request:{spec:{local_planning_prompt_version:7}}},max2_local_journal:[{deviceId:firstDeviceId,nodeId:'max2-plan-1'},{deviceId,nodeId:'max2-plan-2'}]}}})).run();
   await record(1,'GEN2-30');await record(2,'GEN2-30');await record(3,'GEN2-31','other');
   await record(4,'GEN2-31','pc-1',now-86400000);
   await record(5,'GEN2-32','pc-1',now,'other');
   assert.equal(await preferLabelledProofPlan(db,'pc-1',now),false);
   assert.equal(f.dispatches(),0);
   await record(6,'GEN2-31');
   assert.equal(await preferLabelledProofPlan(db,'pc-1',now),true);
  }
  for(let n=0;n<10&&f.dispatches()<4;n++)last=await tick();
  assert.equal(f.dispatches(),4,JSON.stringify(last.max2||last.progress));
  const pending=await read(),j=pending.result_json,rec=j.max2_local_journal.at(-1);
  assert.equal(j.teacher_bridge.request.spec.local_proof_code,'handler-fixture-v1');
  if(mode==='learned'||mode==='plan switch'){
   assert.equal(j.teacher_bridge.request.spec.local_proof_format,'details-en-v5');
   assert.equal(j.teacher_bridge.request.spec.local_proof_questions,undefined);
   assert.ok(!JSON.stringify(j.teacher_bridge.request).includes('GEN2-31'));
  }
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
  const failure=interruptions[mode];
  const cleanup=failure?await simulateCoderInterruption({db,rec,mode,attempt,original,lease:f.lease}):()=>{};
  try{
  const initial=failure?await row():original;
  if(failure){
   const batch=db.batch;
   let raced=false;
   db.batch=async statements=>{
    if(statements.length===3){raced=true;await update('{"outputs":[{"text":"late"}]}');}
    return batch.call(db,statements);
   };
   try{assert.equal(await attempt(),null);assert.ok(raced);}
   finally{db.batch=batch;await update(initial.result_json);}
   assert.equal(await db.prepare("SELECT bridge_id FROM dev_bridge_state WHERE bridge_id LIKE 'max2-incomplete-code:%'").first(),null);
  }
  await write({...c,owner_stopped:true,paused:true,max_autonomy:false});
  assert.equal(await attempt(),null);
  await write(c);
  assert.deepEqual(await read(),pending);
  const out=await tick();
  assert.equal(out.max2?.kind,failure?'LOCAL_CODE_FAILURE_ARCHIVED':'LOCAL_CODE_REJECTION_ARCHIVED',JSON.stringify(out.max2));
  const saved=await read(),recovery=saved.result_json.max2_code_recovery;
  assert.equal(saved.id,job.id);
  assert.equal(saved.status,'PLANNING');
  assert.equal(recovery.reason,failure||'MAX2_PROOF_EDITS_INVALID');
  const archived=await db.prepare('SELECT * FROM dev_bridge_state WHERE bridge_id=?').bind(recovery.archive).first();
  assert.equal(archived.status,failure?'INCOMPLETE':'REJECTED');
  assert.deepEqual(JSON.parse(archived.metadata_json).job.result_json,j);
  const timestamp=saved.updated_at+1;
  const status=await recordAutonomyProgressWatchdog(db,out,{maxAutonomy:true,now:timestamp});
  const notice=control=>coreMessages({control,access:{scope:'CANDIDATE_PENDING',delivery:true},
    active:saved,watchdog:status,now:timestamp+1}).map(m=>m.text).join(' ');
  assert.match(notice(c),/archivé le reçu.*sans renvoyer.*plus courte/);
  assert.doesNotMatch(notice({...c,paused:true,owner_stopped:true}),/archivé le reçu/);
  assert.deepEqual(await row(),initial);
  assert.equal(await attempt(),null);
  assert.equal(f.dispatches(),4);
  if(mode==='plan native')await db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.max2_structured_plan_contract','v1') WHERE id='pc-1'").run();
  assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
  const fresh=(await read()).result_json.teacher_bridge.request;
  assert.notEqual(fresh.request_id,j.teacher_bridge.request.request_id);
  assert.equal(fresh.target_sha,head);
  assert.equal(fresh.spec.local_proof_code,'check-fixture-v2');
  assert.equal(f.dispatches(),4);
  if(mode.startsWith('plan ')){
   for(let n=0;n<12&&(await read()).result_json.work_dag?.status!=='COMPLETED';n++)last=await tick();
   const pair=await read(),p=pair.result_json;
   assert.equal(f.dispatches(),7,JSON.stringify(last.max2||last.progress));
   const retry=()=>recoverRejectedPlan({env,job:pair,runtimeLeaseOwner:f.lease});
   const current=JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
   const rows=async()=>db.prepare('SELECT * FROM computer_commands ORDER BY id').all();
   const old=await rows();
   if(mode==='plan valid'){
    assert.equal(await retry(),null);
    assert.deepEqual(await rows(),old);
   }else{
    await write({...current,owner_stopped:true,paused:true,max_autonomy:false});
    assert.equal(await retry(),null);
    await write(current);
    if(mode==='plan native'){
     head='7'.repeat(40);
     const v=Math.max(current.owner_control_version+1,Date.now());
     delete current.max2_cutover;delete current.max2_one_click_review;
     Object.assign(current,{launch_approved_sha:head,updated_at:v,owner_control_version:v,source:'verified-release-restore',reason:'owner-max-autonomy'});
     current.max2_continuity.ownerVersion=v;
     current.max2_one_click_intent=makeMax2OneClickIntent(f.policy,current,v);
     await write(current);
     Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
    }
    const cmd=p.max2_local_journal[1].commandId;
    const replace=value=>db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(value,cmd).run();
    const raw=old.results.find(r=>r.id===cmd).result_json;
    const batch=db.batch;
    let raced=false;
    db.batch=async statements=>{
     if(statements.length===3){raced=true;await replace('{}');}
     return batch.call(db,statements);
    };
    try{assert.equal(await retry(),null);assert.ok(raced);}
    finally{db.batch=batch;await replace(raw);}
    assert.deepEqual(await read(),pair);
    const resume=await tick();
    assert.equal(resume.max2?.kind,'LOCAL_PLAN_REJECTION_ARCHIVED',JSON.stringify(resume.max2||resume.progress));
    const reset=await read(),hint=reset.result_json.max2_plan_recovery;
    assert.equal(reset.status,'PLANNING');
    assert.equal(hint.attempt,1);
    assert.deepEqual(reset.result_json.max2_code_recovery,recovery);
    const watch=await recordAutonomyProgressWatchdog(db,resume,{maxAutonomy:true,now:reset.updated_at+1});
    const messages=coreMessages({control:current,access:{scope:'CANDIDATE_PENDING',delivery:true},active:reset,watchdog:watch,now:reset.updated_at+2});
    assert.match(messages.map(m=>m.text).join(' '),/archivé deux plans.*Teacher/);
    assert.equal(await retry(),null);
    assert.deepEqual(await rows(),old);
    const snap=await db.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(hint.archive).first();
    assert.deepEqual(JSON.parse(snap.metadata_json).job.result_json,p);
    assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
    const req=(await read()).result_json.teacher_bridge.request;
    assert.notEqual(req.request_id,fresh.request_id);
    assert.equal(req.target_sha,head);
    if(mode==='plan switch'){
     assert.equal(fresh.spec.local_proof_format,'details-en-v5');
     assert.deepEqual(hint.issues,['FORMAT']);
     const {rejectedLabelledProofPlan}=await import('../../src/evolution/max2-incident-learning.js');
     assert.equal(await rejectedLabelledProofPlan(db,reset),true);
     assert.equal(await rejectedLabelledProofPlan(db,{...reset,id:'different'}),false);
     for(const change of [{previous_request:'wrong'},{archived_at:hint.archived_at-1},{archive:'other'}])
      assert.equal(await rejectedLabelledProofPlan(db,{...reset,result_json:{...reset.result_json,max2_plan_recovery:{...hint,...change}}}),false);
     assert.match(messages.map(m=>m.text).join(' '),/format de réponse invalide/);
    }
    assert.equal(req.spec.local_proof_format,['plan native','plan switch'].includes(mode)?'details-en-v4':'details-en-v5');
    assert.equal(req.spec.local_proof_path,item.code_paths[0]);
    assert.equal(req.spec.local_proof_code,'check-fixture-v2');
    assert.equal(f.dispatches(),7);
    if(mode==='plan repeat'){
     for(let n=0;n<12&&(await read()).status!=='QUEUED';n++)last=await tick();
     assert.equal(last.max2?.code,'MAX2_LOCAL_PLAN_DEFERRED',JSON.stringify(last.max2||last.progress));
     assert.equal(f.dispatches(),10);
     const parked=await read();
     assert.equal(parked.result_json.autonomy_queue_pass.passive,true);
     const watchdog=await recordAutonomyProgressWatchdog(db,last,{maxAutonomy:true,now:parked.updated_at+1});
     const latest=JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
     const notices=(control=latest)=>coreMessages({control,jobs:[parked],watchdog,now:parked.updated_at+10})
      .filter(m=>m.key.startsWith('plan-deferred-'));
     assert.equal(notices().length,1);
     assert.match(notices()[0].text,/format de réponse invalide.*second passage/);
     assert.equal(notices({...latest,owner_stopped:true}).length,0);
     const plan=parked.result_json.max2_plan_recovery;
     plan.issues=['PRIVATE'];
     assert.equal(notices().length,0);
     plan.issues=['LENGTH'];
     plan.archived_at--;
     assert.equal(notices().length,0);
     plan.archived_at++;
     assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
     for(let n=0;n<16&&(await read()).result_json.max2_plan_recovery?.attempt!==3;n++)last=await tick();
     const repeated=await read();
     assert.equal(repeated.status,'QUEUED',JSON.stringify(last.max2||last.progress));
     assert.equal(repeated.result_json.autonomy_queue_pass.round,3);
     assert.equal(repeated.result_json.autonomy_queue_pass.recovery,'plan');
     assert.equal(repeated.result_json.max2_plan_recovery.attempt,3);
     const nextWatchdog=await recordAutonomyProgressWatchdog(db,last,{maxAutonomy:true,now:repeated.updated_at+1});
     const nextControl=JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
     const nextNotices=coreMessages({control:nextControl,jobs:[repeated],watchdog:nextWatchdog,now:repeated.updated_at+10});
     assert.match(nextNotices.find(m=>m.key.startsWith('plan-deferred-'))?.text||'',/prochain passage/);
     assert.ok(await canonical.resumeSecondPassQueued(repeated.id,{expected:repeated}));
     return;
    }
   }
  }
  const repeat=['yield','interrupt','exhausted'].includes(mode);
  if(repeat){
   for(let n=0;n<12&&f.dispatches()<8;n++)last=await tick();
   assert.equal(f.dispatches(),8,JSON.stringify(last.max2||last.progress));
   const current=await read();
   assert.equal(current.result_json.max2_code_recovery.attempt,1);
   if(mode==='interrupt'){
    const code=current.result_json.max2_local_journal.at(-1);
    await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE',result_json=NULL WHERE id=?")
      .bind(code.commandId).run();
   }
   const retry=()=>recoverIncompleteCode({env,job:current,runtimeLeaseOwner:f.lease});
   const nowControl=JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
   await write({...nowControl,owner_stopped:true,paused:true,max_autonomy:false});
   assert.equal(await retry(),null);
   await write(nowControl);
   // Mutate the previous archive only after verification, before the CAS.
   const change=raw=>db.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?').bind(raw,recovery.archive).run();
   const originalBatch=db.batch;
   let changed=false;
   db.batch=async statements=>{
    if(statements.length===3){changed=true;await change('{}');}
    return originalBatch.call(db,statements);
   };
   try{assert.equal(await retry(),null);assert.ok(changed);}
   finally{db.batch=originalBatch;await change(archived.metadata_json);}
   assert.deepEqual(await read(),current);
   const out=await tick(),parked=await read();
   assert.equal(out.max2?.code,'MAX2_LOCAL_CODE_DEFERRED',JSON.stringify(out.max2||out.progress));
   assert.equal(out.progress.active_jobs,0);
   assert.equal(parked.status,'QUEUED');
   assert.equal(parked.result_json.autonomy_queue_pass.round,2);
   assert.equal(parked.result_json.autonomy_queue_pass.passive,true);
   assert.equal(parked.result_json.max2_code_recovery.attempt,2);
   assert.notEqual(parked.result_json.max2_code_recovery.archive,recovery.archive);
   assert.equal(parked.result_json.teacher_bridge,undefined);
   assert.equal(singleFlightAutonomyMission([parked])?.id,undefined);
   assert.equal(f.dispatches(),8);
   assert.equal(await retry(),null);
   const released=JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
   assert.equal(released.max2_cutover,undefined);
   assert.ok(released.max2_one_click_intent);
   const watchdog=await recordAutonomyProgressWatchdog(db,out,{maxAutonomy:true,now:parked.updated_at+1});
   assert.equal(watchdog.last_block_reason,'MAX2_LOCAL_CODE_DEFERRED');
   assert.equal(watchdog.status,'WAITING_EXTERNAL');
   const notices=control=>coreMessages({control,jobs:[parked],watchdog,now:parked.updated_at+10}).filter(m=>m.key.startsWith('code-deferred-'));
   assert.equal(notices(released).length,1);
   assert.equal(notices({...released,owner_stopped:true}).length,0);
   watchdog.last_job_id='other';
   assert.equal(notices(released).length,0);
   const other=proofRecipeRoadmapItem({id:'GEN2-16',title:'Module Lab',priority:'P0'});
   const supervisor=new AutonomySupervisor({repository:canonical,roadmap:[item,other]});
   assert.equal((await supervisor.state()).next?.id,other.id);
   if(mode==='interrupt'){
    const turn=await tick([item,other]);
    assert.equal(turn.job?.roadmap_id,other.id,JSON.stringify(turn.progress));
    assert.equal(f.dispatches(),8);
    assert.deepEqual(await read(),parked);
    return;
   }
   assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
   const next=await read();
   assert.equal(next.result_json.autonomy_queue_pass.passive,false);
   assert.equal(next.result_json.teacher_bridge.request.spec.local_proof_code,'pair-v3');
   assert.notEqual(next.result_json.teacher_bridge.request.request_id,fresh.request_id);
   if(mode==='exhausted'){
    for(let n=0;n<2500&&!(await read()).result_json.max2_code_recovery?.exhausted;n++)last=await tick();
    const spent=await read();
    assert.equal(spent.result_json.max2_code_recovery.exhausted,true,JSON.stringify(last.max2||last.progress));
    assert.equal(spent.result_json.max2_code_recovery.attempt,101);
    assert.equal(spent.result_json.autonomy_queue_pass.round,102);
    assert.equal(spent.status,'QUEUED');
    assert.equal(f.dispatches(),408);
    const spentWatchdog=await recordAutonomyProgressWatchdog(db,last,{maxAutonomy:true,now:spent.updated_at+1});
    const spentControl=JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
    const spentNotices=coreMessages({control:spentControl,jobs:[spent],watchdog:spentWatchdog,now:spent.updated_at+10});
    assert.match(spentNotices.find(m=>m.key.startsWith('code-deferred-'))?.text||'',/épuisés/);
    assert.equal(await canonical.resumeSecondPassQueued(spent.id,{expected:spent}),null);
    assert.equal((await supervisor.state()).next?.id,other.id);
    const nextTask=await tick([item,other]);
    assert.equal(nextTask.job?.roadmap_id,other.id,JSON.stringify(nextTask.progress));
    assert.equal(f.dispatches(),408);
    assert.equal((await read()).status,'QUEUED');
    assert.deepEqual(await row(),initial);
    return;
   }
  }
  for(let n=0;n<12&&!(await read()).result_json.bridge_preparation;n++)last=await tick();
  const corrected=await read();
  assert.equal(corrected.result_json.bridge_preparation?.status,'READY',JSON.stringify(last.max2||last.progress));
  assert.equal(f.dispatches(),repeat?12:['plan pair','plan native','plan switch'].includes(mode)?11:8);
  assert.notEqual(corrected.result_json.max2_local_journal.at(-1).commandId,rec.commandId);
  assert.deepEqual(await row(),initial);
  assert.equal(corrected.id,job.id);
  assert.equal(corrected.result_json.dev_bridge,undefined);
  assert.equal(corrected.result_json.max2_delivery_result,undefined);
  assert.equal(corrected.result_json.max2_council_journal,undefined);
  }finally{cleanup();}
 },{runtimeGenerated:true,correctedPrompt:true,proofTask:'text',planningVersion:7,
    replyToCode:n=>mode.startsWith('plan ')&&n>=6?planningReply(n,mode):[2,3].includes(n%4)?(mode==='learned'||mode==='plan switch'?labels:plan):n%4!==0?null:
      n===8&&!['yield','interrupt','exhausted'].includes(mode)?{check:'env.history?.length > 0',fixture:{history:[1]}}:
      n===12&&mode==='yield'?['env.history?.length > 0',{history:[1]}]:
      {handler:'async input=>{return {ok:true}}',fixture:{history:[1]}}}));
}
