import {hasValidMax2InspectionCoverage} from '../../src/evolution/max2-inspection-evidence.js';
import {finishPlanAttempt,checkCpuPlanRecovery,checkTestBridge} from '../helpers/max2-plan-cpu.mjs';
import {afterPair,pairCases,pairReply,fullTeacherHistory,changedAfterApproval,awaitCandidateRelease,reviewAfterCpuStops,checkCpuRecovery} from '../helpers/max2-core-teacher-recovery.mjs';
import {registerTeacherCpuReceiptTests} from "../helpers/max2-teacher-cpu-receipts.mjs";
import {registerTeacherFormatTests} from '../helpers/max2-teacher-format.mjs';
import {registerTeacherExpiryTests} from '../helpers/max2-teacher-expiry.mjs';
import {registerTeacherClaimTests} from '../helpers/max2-teacher-claims.mjs';
import {registerTeacherProofTurnTests} from '../helpers/max2-teacher-proof-turn.mjs';
import {registerTeacherDecisionTests} from '../helpers/max2-teacher-decision.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createTeacherReviewRequest} from '../../src/teachers/teacher-request.js';
import {queueRuntimeTeacherRequest} from '../../src/teachers/runtime-teacher-bridge.js';
import {readMax2LocalCommandClaimFence} from '../../src/evolution/max2-local-command-fence.js';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {D1DevJobRepository} from '../../src/dev/d1-dev-job-repository.js';
import {ensureCompanionSovereigntyTables} from '../../src/portability/companion-sovereignty-executor.js';
import {tryAcquireAutonomyRuntimeLease} from '../../src/evolution/autonomy-runtime-lease.js';
import {readMax2OneClickPolicy,makeMax2OneClickIntent} from '../../src/evolution/max2-one-click-policy.js';
import {hasUsableMax2TeacherInspection,buildLocalTeacherMessages,parseLocalTeacherVerdict,runMax2LocalTeacherReview,verifyMax2LocalTeacherApprovalReceipt,retireStaleMax2LocalTeacherApproval} from '../../src/evolution/max2-local-teacher-review.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
import {max2LocalTeacherComputeClaimCode} from '../../src/evolution/max2-local-teacher-command-fence.js';
import {isMax2TeacherPreExecutionFailure} from '../../src/evolution/max2-local-teacher-review.js';

const sha='a'.repeat(40),candidate='b'.repeat(40),model='qwen2.5:1.5b',modelDigest='d'.repeat(64);
const objective='Change only src/test.js and add a regression test for duplicate events.';
const feedback='The objective names the source and a testable regression.';
const answer={verdict:'APPROVE_PLAN',feedback};
function waiting(){
 return {id:'teacher-local-fixture',requested_by:'mel-autonomy',status:'WAITING_TEACHER',goal:objective,
 plan_json:{max2_execution_policy:'LOCAL_ONLY',preflight:{execution_policy:'LOCAL_ONLY',provider_invocation_attempted:false,
  cloud_fallback_allowed:false,council:{degraded:true,development_allowed:false}}},
 result_json:{teacher_bridge:{status:'WAITING_TEACHER',request:{type:'MEL_TEACHER_REVIEW_REQUEST',request_id:'review-1',
  objective,target_sha:candidate,candidate:{repository:'owner/repo',branch:'candidate/mel-clean-autonomy',sha:candidate},
  provenance:{job_id:'teacher-local-fixture'},spec:{execution_policy:'LOCAL_ONLY',code_generation_allowed:false,candidate_only:true,zero_added_cost:true},
  council:{status:'DEGRADED',development_allowed:false},
  inspection:{status:'COMPLETE',candidate_sha:candidate,candidate_remote_verified:true,evidence:[{kind:'CODE_READ',path:'src/test.js',branch:candidate,repository:'owner/repo',bytes:100}]},
  security:{candidate_only:true,no_secret_exposure:true,no_destructive_d1:true,zero_added_cost:true,production_deploy_allowed:false}},
  evidence:{execution_policy:'LOCAL_ONLY',candidate_sha:candidate}}}};
}
registerTeacherClaimTests({fixture,sha,model,modelDigest});
registerTeacherExpiryTests({fixture,candidate});
registerTeacherCpuReceiptTests({fixture,candidate});
registerTeacherProofTurnTests({fixture,sha,candidate});
import {registerCodeRejection} from '../helpers/max2-code-rejection.mjs';
registerCodeRejection({fixture,sha});
test('local Teacher requires exact inspected candidate and cannot accept bare or embellished approval',()=>{
 const j=waiting();assert.ok(buildLocalTeacherMessages(j));
 for(const mutate of [x=>x.result_json.teacher_bridge.request.inspection.candidate_remote_verified=false,
  x=>x.result_json.teacher_bridge.request.inspection.evidence=[],
  x=>x.result_json.teacher_bridge.request.inspection.evidence[0].branch=sha,
  x=>x.result_json.teacher_bridge.request.security.production_deploy_allowed=true]){
   const bad=structuredClone(j);mutate(bad);assert.equal(buildLocalTeacherMessages(bad),null);
 }
 assert.deepEqual(parseLocalTeacherVerdict(JSON.stringify(answer)),answer);
 for(const bad of ['APPROVE_PLAN','{}','{"verdict":"APPROVE_PLAN","feedback":"ok"}',
  JSON.stringify({...answer,publish:true}),JSON.stringify({...answer,verdict:'APPROVED'})])
   assert.equal(parseLocalTeacherVerdict(bad),null);
});
test('initial Teacher production contract is explicit, deterministic and preserves evidence',()=>{
 const j=waiting(),spec=j.result_json.teacher_bridge.request.spec;
 spec.local_teacher_prompt_version=2;
 const legacy=buildLocalTeacherMessages(j);
 assert.ok(legacy);
 spec.local_teacher_contract_version=1;
 const guided=buildLocalTeacherMessages(j);
 assert.ok(guided);
 assert.deepEqual(guided[1],legacy[1]);
 assert.match(guided[0].content,/Check objective, candidate scope and testable acceptance in that order/);
 assert.match(guided[0].content,/verify both JSON fields/);
 assert.deepEqual(buildLocalTeacherMessages(structuredClone(j)),guided);
 spec.local_teacher_contract_version=999;
 assert.equal(buildLocalTeacherMessages(j),null);
 spec.local_teacher_contract_version=1;
 delete spec.local_teacher_prompt_version;
 assert.equal(buildLocalTeacherMessages(j),null);
 delete spec.local_teacher_contract_version;
 assert.ok(buildLocalTeacherMessages(j));
});
test('local Ollama JSON fenced verdicts are accepted only without surrounding commentary',()=>{
 for(const prefix of ['```json\n','```JSON\r\n','```\n']){
  const wrapped=prefix+JSON.stringify(answer)+'\n```';
  assert.deepEqual(parseLocalTeacherVerdict(wrapped),answer);
 }
 for(const bad of [
  'Review: ```json\n'+JSON.stringify(answer)+'\n```',
  '```json\n'+JSON.stringify(answer)+'\n```\nApproved',
  '```javascript\n'+JSON.stringify(answer)+'\n```',
  '```json\n'+JSON.stringify({...answer,publish:true})+'\n```',
 ]) assert.equal(parseLocalTeacherVerdict(bad),null);
});
test('oversize optional inspection paths are compacted without changing objective, SHA or prior review',()=>{
 const j=waiting(),r=j.result_json.teacher_bridge.request;
 r.objective='A'.repeat(1450);
 r.spec.teacher_revision={verdict:'NEEDS_CHANGES',feedback:'B'.repeat(160)};
 r.inspection.evidence=Array.from({length:6},(_,i)=>({kind:'CODE_READ',path:'src/'+String(i)+'x'.repeat(160)+'.js',branch:candidate,repository:'owner/repo',bytes:100}));
 const messages=buildLocalTeacherMessages(j);
 assert.ok(messages);
 assert.ok(messages[1].content.length<=2000);
 const e=JSON.parse(messages[1].content);
 assert.equal(e.objective,r.objective);assert.equal(e.sha,candidate);
 assert.deepEqual(e.previousReview,r.spec.teacher_revision);
 assert.ok(e.inspectedFiles.length>=1&&e.inspectedFiles.length<6);
 assert.ok(e.inspectedFiles.every(path=>r.inspection.evidence.some(x=>x.path===path)));
 assert.deepEqual(buildLocalTeacherMessages(structuredClone(j)),messages);
});
test('roadmap Teacher keeps complete detailed objective beyond old raw 1500 cutoff inside 2000 serialized limit',()=>{
 const j=waiting(),r=j.result_json.teacher_bridge.request;
 r.objective='A'.repeat(1750);
 const messages=buildLocalTeacherMessages(j);
 assert.ok(messages,'the full objective and SHA fit inside the bounded local-only receipt');
 const payload=JSON.parse(messages[1].content);
 assert.equal(payload.objective,r.objective);
 assert.equal(payload.sha,candidate);
 assert.deepEqual(payload.inspectedFiles,['src/test.js']);
 assert.ok(messages[1].content.length<=2000);
 assert.equal(buildLocalTeacherMessages(structuredClone(j))[1].content,messages[1].content);
 // A raw goal may not be truncated to create a fictional approval:
 r.objective='A'.repeat(1950);
 assert.equal(buildLocalTeacherMessages(j),null);
 // JSON escaping can exceed the wire budget even below the raw length cap.
 r.objective='"'.repeat(1450);
 assert.equal(buildLocalTeacherMessages(j),null);
});
test('existing in-budget Teacher inputs stay identical and oversized mandatory evidence fails closed',()=>{
 const j=waiting(),r=j.result_json.teacher_bridge.request;
 assert.equal(buildLocalTeacherMessages(j)[1].content,JSON.stringify({objective:r.objective,sha:candidate,inspectedFiles:['src/test.js']}));
 r.objective='"'.repeat(1500);
 assert.equal(buildLocalTeacherMessages(j),null);
});
async function fixture(fn,{replyToCode=null,manualClaims=false,ownerProfile=null,cpuFailureAt=0,throughCode=false,badPlan=null,planningFixture=false,stop=false,head=candidate,withIntent=true,response=answer,outputFields={},terminalStatus='SUCCEEDED',driftAfterDispatch=false,firstFailure=false,redacted=false,stripped=false,receipt=false,archivedRetry=false,alreadyRequeued=false,missingBridge=false,bridgeState=null,existingReview=false,missingRequest=false,missingCandidate=false,incompleteInspection=false,claimAudit=null,receiptSlotBusy=false,missingLaunchSha=false,pinnedIncomplete=false,correctedPrompt=false,runtimeGenerated=false,paired=false,pairedId='MEL-LIFE-01',pairedMission=false,planningCpu=false,proofTask=false,planningVersion=undefined,repairRequired=false}={}){
 const db=sqliteD1();
 try{
  const at=Date.now(),canonical=new D1DevJobRepository(db),j=waiting();
  if(redacted||stripped||incompleteInspection){
   const b=j.result_json.teacher_bridge;
   b.request.version=2;b.request.provenance.source='MEL_RUNTIME_CRON';
   if(redacted)b.request.security.no_secret_exposure='[REDACTED]';
   if(stripped)delete b.request.security.no_secret_exposure;
   if(incompleteInspection)b.request.inspection.evidence=[{kind:'CODE_READ_FAILED',path:'src/test.js',code:'READ_UNAVAILABLE'}];
   b.evidence.runtime_generated=true;
   if(receipt)j.result_json.max2_local_teacher_receipts=[{requestId:b.request.request_id}];
   if(archivedRetry)j.result_json.max2_local_teacher_retry_archive=[{receipt:{requestId:b.request.request_id},reason:'TERMINAL_FAILURE'}];
   if(alreadyRequeued)j.result_json.teacher_bridge_history=[{request:{request_id:'older-review'},stale_reason:incompleteInspection?'TEACHER_CODE_EVIDENCE_INCOMPLETE':stripped?'TEACHER_SECURITY_FLAG_STRIPPED':'TEACHER_SECURITY_FLAG_REDACTED'}];
  }
  if(pinnedIncomplete||runtimeGenerated){
   const b=j.result_json.teacher_bridge;
   b.request.version=2;b.request.provenance.source='MEL_RUNTIME_CRON';b.evidence.runtime_generated=true;
   if(correctedPrompt)b.request.spec.local_teacher_prompt_version=2;
  }
  if(missingBridge)delete j.result_json.teacher_bridge;
  if(bridgeState!==null)j.result_json.teacher_bridge.status=bridgeState;
  if(existingReview)j.result_json.teacher_bridge.review={verdict:'REJECT',request_id:'review-1'};
  if(missingRequest)delete j.result_json.teacher_bridge.request;
  if(missingCandidate)delete j.result_json.teacher_bridge.request.candidate;
  let context={roadmap_id:'TEST-LOCAL-TEACHER'};
  if(paired){
   const {roadmapCodeContract,roadmapContractRevision}=await import('../../src/roadmap/roadmap-code-contracts.js');
   const id=pairedId,contract=roadmapCodeContract(id),request=j.result_json.teacher_bridge.request;
   context={roadmap_id:id,roadmap_contract_revision:roadmapContractRevision(id)};
   if(pairedMission){
    const {currentRoadmap}=await import('../../src/evolution/autonomy-supervisor.js');
    const {roadmapCodeMissionGoal,roadmapCodeMissionContext}=await import('../../src/evolution/roadmap-code-missions.js');
    const item=currentRoadmap().find(item=>item.id===id);
    request.objective=j.goal=roadmapCodeMissionGoal(item);
    context={roadmap_id:id,...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof};
   }
   const paths=[contract.code_paths[0],contract.test_paths[0]];
   request.inspection.evidence=paths.map(path=>({kind:'CODE_READ',path,repository:'owner/repo',branch:candidate,bytes:48}));
   request.spec={...request.spec,roadmap_id:id,local_coder_prompt_version:2,local_planning_prompt_version:5,
    local_focus:{schema:'mel.max2.local-focus/v1',candidateSha:candidate,
     ranges:paths.map(path=>({path,startLine:1,endLine:1,excerptSha256:'f'.repeat(64)}))}};
  }
  if(proofTask){
   const {proofRecipeRoadmapItem}=await import('../../src/roadmap/proof-recipe-contracts.js');
   const {roadmapCodeMissionContext}=await import('../../src/evolution/roadmap-code-missions.js');
   const item=proofRecipeRoadmapItem({id:'GEN2-16',title:'Module Lab',priority:'P0'});
   context={roadmap_id:item.id,...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof};
   j.result_json.teacher_bridge.request.spec.roadmap_id=item.id;
   if(proofTask==='text'||proofTask==='generic-text')Object.assign(j.result_json.teacher_bridge.request.spec,{
    local_proof_transport:'bounded-text-v1',local_proof_result:'ok-v1'});
   j.result_json.teacher_bridge.request.inspection.evidence=(proofTask==='generic-text'?['src/evaluation/capability-watch-runtime.js','src/roadmap/master-roadmap.js']:item.code_paths).map(path=>({kind:'CODE_READ',path,repository:'owner/repo',branch:candidate,bytes:120}));
  }
  if(planningVersion!==undefined)j.result_json.teacher_bridge.request.spec.local_planning_prompt_version=planningVersion;
  if(repairRequired)j.result_json.verify_existing_rejection={repair_required:true};
  const created=await canonical.create({id:j.id,requested_by:'mel-autonomy',goal:j.goal,optional_context:context});
  const job=await canonical.update(j.id,{status:j.status,plan_json:j.plan_json,result_json:j.result_json},{expected:created});
  const env={DB:db,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
   MEL_MAX2_LOCAL_TEACHER_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:sha,MEL_GITHUB_REPOSITORY:'owner/repo',
   MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceId:'pc-1',models:[{model,modelDigest},{model:'qwen2.5-coder:1.5b',modelDigest:'e'.repeat(64)}]})};
  Object.defineProperties(env,{AI:{get(){throw Error('NO_AI');}},MEL_CLOUD_AI:{get(){throw Error('NO_CLOUD');}}});
  const policy=readMax2OneClickPolicy(env),control={paused:false,max_autonomy:true,owner_control_version:at,
   updated_at:at,launch_approved_sha:sha,launch_gate_digest:'c'.repeat(64),source:'owner-ui'};
  const intent=makeMax2OneClickIntent(policy,control,at);
  if(withIntent)control.max2_one_click_intent=intent;
  if(missingLaunchSha)control.launch_approved_sha=null; // Simulates a revoked/missing owner launch proof after intent creation.
  if(stop){control.paused=true;control.owner_stopped=true;}
  await db.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',at,'MAX_AUTONOMY',JSON.stringify(control)).run();
  const lease='local-teacher-test';assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:lease,now:at})).acquired,true);
  const repository=canonical.scopeAutonomyRuntimeWrites({owner:lease,controlVersion:at});
  await ensureCompanionSovereigntyTables(db);
  if(receiptSlotBusy){
   await db.prepare(`CREATE TABLE IF NOT EXISTS mel_sovereignty_runtime_state (
    id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)`).run();
   const receipt={command_id:'source-control-held-command',device_id:'pc-1',action:'sovereignty.source_control.health',
    prepared_at:at,deadline_at:at+110000};
   const state={schema:'mel.source-control.remote-receipt/v1',status:'PREPARED',dispatch_phase:'RESERVED',
    source_sha:sha,receipt};
   await db.prepare('INSERT INTO mel_sovereignty_runtime_state(id,state_json,updated_at) VALUES(?,?,?)')
    .bind('companion-source-control-prevalidation:remote-receipt',JSON.stringify(state),at).run();
  }
  const metadata={engine_heartbeat_at:at,engine_version:'1.5.46',max2_observed_cpu_guard_contract:'v2',
   remote_access_enabled:true,local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',
   // A historical structured proof must start with a device that actually accepts it.
   ...((planningFixture&&badPlan!=='TEXT'&&!badPlan?.startsWith('PAIR_')||proofTask===true&&planningVersion===7)?{max2_structured_plan_contract:'v1'}:{}),
   local_compute_enabled:true,local_compute_profile:'light',local_compute_gpu_enabled:false,
   ...(ownerProfile?{engine_version:'1.5.50',max2_observed_cpu_guard_contract:'v3',local_compute_profile:ownerProfile}:{}),
   local_compute_telemetry:{observed_at:at,cpu_percent:ownerProfile?79:35,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
  await db.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
   .bind('pc-1','fixture','pc','windows','[]','[]',0,at,at,JSON.stringify(metadata)).run();
  let receiptJobId=j.id;
  let dispatches=0;const batch=db.batch.bind(db);
  if(!manualClaims)db.batch=async statements=>{
   const result=await batch(statements);
   const rows=(await db.prepare("SELECT * FROM computer_commands WHERE status='PENDING'").all()).results;
   for(const row of rows){
    dispatches++;const plan=JSON.parse(row.plan_json);
    // Controlled local outputs only after the actual native claim SQL passes.
    const reply=replyToCode?.(dispatches);
    if(reply){
     const payload=plan.steps[0].payload,fence=await readMax2LocalCommandClaimFence({env,row,plan,now:Date.now()});
     assert.ok(fence.ok&&fence.required);
     const claim=await db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='PENDING'"+fence.sql)
      .bind(row.id,row.device_id,...fence.bindings).first();
     assert.equal(claim?.id,row.id);
     const result={outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',network_scope:'localhost-only',
      ollama_cloud_disabled:true,model:payload.model,model_digest:payload.model_digest,text:typeof reply==='string'?reply:JSON.stringify(reply)}]};
     await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=?,claimed_at=created_at,finished_at=? WHERE id=?")
      .bind(JSON.stringify(result),Date.now(),row.id).run();
     continue;
    }
    if(planningCpu&&dispatches>=4){
     await finishPlanAttempt({env,db,row,plan,delivery:planningCpu==='delivery'||planningCpu==='incomplete',incomplete:planningCpu==='incomplete',expiry:planningCpu==='expiry',deadline:planningCpu==='deadline',dispatches,readMax2LocalCommandClaimFence});
     continue;
    }
    if(throughCode&&dispatches===11){
     const payload=plan.steps[0].payload;
     const fence=await readMax2LocalCommandClaimFence({env,row,plan,now:Date.now()});
     assert.ok(fence.ok&&fence.required);
     const claim=await db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='PENDING'"+fence.sql)
      .bind(row.id,row.device_id,...fence.bindings).first();
     assert.equal(claim?.id,row.id);
     assert.equal(payload.local_only,true);
     const context=payload.messages.at(-1).content;
     assert.ok(context.includes('MAX2_LOCAL_TERMINAL_FAILURE'));
     assert.ok(!context.includes('records.length>32'));
     const text=JSON.stringify({
      find:"row.claimed_at<=row.finished_at",
      replace:"row.claimed_at<=row.finished_at&&row.finished_at<=record.deadlineAt",
      add:"assert.equal(failed.replayAllowed,false);"
     });
     const answer={outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',network_scope:'localhost-only',
      ollama_cloud_disabled:true,model:payload.model,model_digest:payload.model_digest,text}]};
     await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=?,claimed_at=created_at,finished_at=? WHERE id=?")
      .bind(JSON.stringify(answer),Date.now(),row.id).run();
     continue;
    }
    const pair=badPlan?.startsWith('PAIR_');
    if(pair&&[2,3,5,7,8].includes(dispatches)){
     await pairReply({env,db,row,plan,dispatches,badPlan,job:await canonical.get(receiptJobId)});continue;
    }
    const boundedReview=badPlan==='TRANSPORT_BEFORE_GRANT';
    if(planningFixture&&!pair&&badPlan!=='ASK'&&(boundedReview?[3,4]:[2,3,6,7,9,10]).includes(dispatches)){
     const repeated=['REVISE','ALTER','ORDER','TEMPLATE'].includes(badPlan);
     assert.ok(dispatches<=3||boundedReview||badPlan==='MIGRATE'||repeated);
     const payload=plan.steps[0].payload;
     const approved=await canonical.get(receiptJobId);
     const ranges=approved.result_json.teacher_bridge.request.spec.local_focus.ranges;
     const fence=await readMax2LocalCommandClaimFence({env,row,plan,now:Date.now()});
     assert.ok(fence.ok&&fence.required);
     const claim=await db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='PENDING'"+fence.sql)
      .bind(row.id,row.device_id,...fence.bindings).first();
     assert.equal(claim?.id,row.id);
     assert.equal(payload.local_only,true);
     const textPlan=badPlan==='TEXT'||badPlan?.startsWith('TRANSPORT_')||dispatches>=6;
     assert.equal(payload.schema_mode,textPlan?undefined:'implement-v1');
     assert.match(payload.messages[0].content,/DECISION=IMPLEMENT/);
     if(textPlan){
      if(approved.result_json.teacher_bridge.request.spec.local_incident_format==='fields-v3'||badPlan==='TEMPLATE'&&dispatches>=9){
       assert.doesNotMatch(payload.messages[1].content,/<specific risk>|<fix cause>|<input expected>/);
       assert.match(payload.messages[0].content,/without a template/i);
       assert.match(payload.messages[1].content,/DECISION,FICHIERS,CHANGEMENTS,REUTILISATION,TESTS,RISQUES,ROLLBACK,CRITERES_DE_FIN,LIVE_CHECKS/);
       assert.ok(payload.messages[1].content.includes(ranges[0].path));
      }else{
      const template=JSON.parse(payload.messages[1].content.split('\n').at(-1));
      assert.equal(template.FICHIERS,ranges[0].path);
      assert.equal(template.DECISION,'IMPLEMENT');
      assert.equal(template.LIVE_CHECKS,'');
      assert.equal(Object.keys(template).length,9);
      if(approved.result_json.teacher_bridge.request.spec.local_incident_format==='compact-v2'){
       assert.match(payload.messages[0].content,/TWO words/);
       assert.equal(Object.values(template).filter(v=>!v).length,1);
      }
      }
     }else assert.ok(payload.messages[1].content.includes('FICHIERS: '+ranges[0].path));
     const text=JSON.stringify({DECISION:'IMPLEMENT',FICHIERS:badPlan==='PATH'||(repeated||['MIGRATE','TAMPER'].includes(badPlan))&&dispatches<=3||badPlan==='FIRST'&&dispatches===2?ranges[1].path:ranges[0].path,CHANGEMENTS:'Detect stale receipts',
      REUTILISATION:'Reuse admission checks',TESTS:'Verify stale receipts',RISQUES:'Stale plan',
      ROLLBACK:'Revert change',CRITERES_DE_FIN:'Regression passes',LIVE_CHECKS:'',
      ...(repeated&&dispatches===6?{CHANGEMENTS:'a'.repeat(49)}:{}),
      ...(repeated&&dispatches===7?{TESTS:' '}:{}),
      ...(repeated&&dispatches===9?{RISQUES:'<specific risk>'}:{}),
      ...(throughCode&&dispatches===6?{DECISION:'VERIFY_EXISTING',CHANGEMENTS:'Change this'}:{}),
      ...(badPlan==='TEMPLATE'&&(dispatches===7||!throughCode&&dispatches===6)?{CHANGEMENTS:'<fix cause>',TESTS:'<input expected>'}:{})});
     const result={outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',network_scope:'localhost-only',
      ollama_cloud_disabled:true,model:payload.model,model_digest:payload.model_digest,text}]};
     await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=?,claimed_at=created_at,finished_at=? WHERE id=?")
      .bind(JSON.stringify(result),Date.now(),row.id).run();
     continue;
    }
    const window=plan.steps[0].payload.owner_inference_deadline_ms-row.created_at;
    assert.ok(window>=100000&&window<=110000,`Teacher CPU-light inference window ${window}`);
    const persisted=await canonical.get(receiptJobId);
    assert.equal(persisted.result_json.max2_local_teacher_receipts.filter(r=>r.commandId===row.id).length,1);
    assert.equal(plan.steps[0].payload.local_only,true);assert.equal(plan.steps[0].payload.model_digest,modelDigest);
    // Exact native pre-cutover Teacher claims must be possible without a
    // grant to generate candidate code, and carry a complete SQL CAS.
    const fence=await readMax2LocalCommandClaimFence({env,row,plan,now:Date.now()});
    assert.equal(fence.ok,true,JSON.stringify(fence));
    assert.equal(fence.required,true);
    assert.ok(!control.max2_cutover,'Teacher must not manufacture implementation authority');
    const matches=async()=>await db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='PENDING'"+fence.sql)
     .bind(row.id,row.device_id,...fence.bindings).first();
    assert.equal((await matches())?.id,row.id,'atomic claim must bind the active receipt and owner snapshot');
    if(claimAudit)await claimAudit({db,row,plan,env,fence,matches,control});
    if(claimAudit&&!(await matches())){
     // A refused native claim cannot produce an Ollama success. The existing
     // mock executor used to fabricate success after a proven SQL rejection.
     await db.prepare("UPDATE computer_commands SET status='FAILED',finished_at=?,error_code=? WHERE id=? AND status='PENDING'")
      .bind(Date.now(),'MAX2_LOCAL_TEACHER_CLAIM_REVOKED',row.id).run();
     continue;
    }
    const output={outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',network_scope:'localhost-only',
     ollama_cloud_disabled:true,model,model_digest:modelDigest,text:JSON.stringify(badPlan==='ASK'&&dispatches===1?{verdict:'NEEDS_CHANGES',feedback:'Explain the cause and specify the regression input and expected result.'}:response),...outputFields}]};
    await db.prepare("UPDATE computer_commands SET status=?,result_json=?,finished_at=? WHERE id=?")
      .bind(firstFailure&&dispatches===1?'FAILED':terminalStatus,JSON.stringify(output),Date.now(),row.id).run();
    if(pinnedIncomplete||(badPlan?.startsWith('EXHAUST')&&(dispatches<=3||badPlan==='EXHAUST_AGAIN')))await db.prepare("UPDATE computer_commands SET status='FAILED',claimed_at=created_at,result_json='null',error_code=? WHERE id=?")
      .bind('SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE',row.id).run();
    if(badPlan==='EXHAUST_CPU_TICKS'&&dispatches<=3)
     await db.prepare("UPDATE computer_commands SET status='FAILED',claimed_at=created_at,result_json=?,error_code=? WHERE id=?")
      .bind('{"outputs":[]}',cpuGuard,row.id).run();
    if(cpuFailureAt===dispatches)await db.prepare("UPDATE computer_commands SET status='FAILED',claimed_at=created_at,result_json='null',error_code='SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED' WHERE id=?")
      .bind(row.id).run();
    if(driftAfterDispatch)head='f'.repeat(40);
   }
   return result;
  };
  const fetchImpl=async url=>{
   assert.match(String(url),/api\.github\.com\/repos\/owner\/repo\/git\/ref\/heads\//);
   return Response.json({object:{sha:head}});
  };
  const run=async()=>runMax2LocalTeacherReview({env,job:await canonical.get(j.id),repository,runtimeLeaseOwner:lease,fetchImpl});
  await fn({run,db,canonical,job,env,intent,policy,lease,control,repository,expectReceiptFor:id=>{receiptJobId=id;},dispatches:()=>dispatches});
 }finally{db.close();}
}
test('local Teacher retries only pre-admission receipt contention and preserves the no-dispatch proof on exhaustion',()=>fixture(async f=>{
 const out=await f.run();
 assert.equal(out.code,'MAX2_CONTENTION_RETRY_EXHAUSTED',JSON.stringify(out));
 assert.equal(out.advanced,false);
 assert.equal(out.releaseAuthorized,false);
 assert.equal(out.cloudFallbackAllowed,false);
 assert.equal(f.dispatches(),0);
 assert.equal((await f.canonical.get(f.job.id)).result_json.max2_local_teacher_receipts,undefined);
 const held=await f.db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
  .bind('companion-source-control-prevalidation:remote-receipt').first();
 assert.ok(held,'the competing receipt remains untouched');
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
 // Simulate time passing for the competing lease only. Keep the row
 // and let the normal next cycle prove absence and settle it by CAS.
 const state=JSON.parse(held.state_json);
 state.receipt.prepared_at=Date.now()-120000;
 state.receipt.deadline_at=Date.now()-10000;
 await f.db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE state_json=?')
  .bind(JSON.stringify(state),held.state_json).run();
 const next=await f.run();
 assert.equal(next.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(next));
 assert.equal(f.dispatches(),1);
 assert.equal((await f.canonical.get(f.job.id)).status,'TEACHER_APPROVED');
 await f.run();
 assert.equal(f.dispatches(),1);
},{receiptSlotBusy:true}));

test('native Teacher claim SQL fails closed on owner STOP after positive precheck',()=>fixture(async f=>{
 const out=await f.run();
 assert.equal(out.advanced,false,JSON.stringify(out));
 assert.equal(f.dispatches(),1);
 assert.equal((await f.canonical.get(f.job.id)).status,'WAITING_TEACHER');
},{claimAudit:async({db,control,matches})=>{
 const stopped={...control,paused:true,owner_stopped:true,max_autonomy:false};
 await db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?")
  .bind(JSON.stringify(stopped),'mel-autonomy-control').run();
 assert.equal(await matches(),null,'a concurrent owner STOP must revoke the SQL claim');
}}));
test('native Teacher claim SQL fails closed on local device opt-out',()=>fixture(async f=>{
 const out=await f.run();
 assert.notEqual(out.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(out));
 assert.notEqual((await f.canonical.get(f.job.id)).status,'TEACHER_APPROVED');
 assert.equal(f.dispatches(),1);
},{claimAudit:async({db,matches})=>{
 const before=await db.prepare("SELECT metadata FROM computer_devices WHERE id='pc-1'").first();
 await db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'")
  .bind(JSON.stringify({...JSON.parse(before.metadata),remote_access_enabled:false})).run();
 assert.equal(await matches(),null,'local opt-out must revoke the SQL claim');
}}));
test('canonical local Teacher dispatches exactly one receipt-bound simulated Ollama review; grant must re-read proof',()=>fixture(async f=>{
 const out=await f.run();
 assert.equal(out.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(out));
 assert.equal(out.verdict,'APPROVE_PLAN');
 const j=await f.canonical.get(f.job.id);
 assert.equal(j.status,'TEACHER_APPROVED');
 assert.equal(j.result_json.teacher_bridge.review.provenance.teacher,'MAX2_LOCAL_OLLAMA');
 assert.equal(await verifyMax2LocalTeacherApprovalReceipt({env:f.env,job:j,intent:f.intent,policy:f.policy}),true);
 assert.equal(f.dispatches(),1);
 assert.equal((await f.run()).advanced,false);
 assert.equal(f.dispatches(),1);
 await f.db.prepare("UPDATE computer_commands SET session_id='wrong-session'").run();
 assert.equal(await verifyMax2LocalTeacherApprovalReceipt({env:f.env,job:j,intent:f.intent,policy:f.policy}),false);
}));
test('missing owner launch SHA is reported as an Owner intent block before any Teacher dispatch',()=>fixture(async f=>{
 const out=await f.run();
 assert.equal(out.code,'MAX2_LOCAL_TEACHER_OWNER_INTENT_REQUIRED',JSON.stringify(out));
 assert.equal(out.advanced,false);
 assert.equal(out.releaseAuthorized,false);
 assert.equal(out.cloudFallbackAllowed,false);
 assert.equal(f.dispatches(),0);
 const saved=await f.canonical.get(f.job.id);
 assert.equal(saved.status,'WAITING_TEACHER');
 assert.equal(saved.result_json.max2_local_teacher_receipts,undefined);
},{missingLaunchSha:true}));

test('STOP and missing intent never dispatch; verified SHA drift archives request without losing mission',async()=>{
 for(const opts of [{stop:true},{withIntent:false},{head:'f'.repeat(40)}])await fixture(async f=>{
  const out=await f.run();
  assert.equal(f.dispatches(),0);
  const j=await f.canonical.get(f.job.id);
  if(opts.head){assert.equal(out.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));assert.equal(j.status,'QUEUED');
   assert.equal(j.result_json.teacher_bridge_history[0].stale_reason,'CANDIDATE_SHA_DRIFT');}
  else {assert.equal(out.advanced,false);assert.equal(j.status,'WAITING_TEACHER');}
 },opts);
});

test('local Teacher records negative verdicts as real state transitions, without granting implementation',async()=>{
 for(const [verdict,status] of [['NEEDS_CHANGES','QUEUED'],['REJECT','FAILED']]){
  const response={verdict,feedback:'The plan must explicitly identify the regression and its acceptance criteria.'};
  await fixture(async f=>{
   const out=await f.run();
   assert.equal(out.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(out));
   assert.equal(out.verdict,verdict);
   const j=await f.canonical.get(f.job.id);
   assert.equal(j.status,status);
   assert.equal(f.dispatches(),1);
   assert.equal(await verifyMax2LocalTeacherApprovalReceipt({env:f.env,job:j,intent:f.intent,policy:f.policy}),false);
   if(verdict==='REJECT'){
    assert.equal(j.result_json.teacher_bridge.review.verdict,verdict);
    assert.equal(j.result_json.autonomy_block_reason,'TEACHER_REJECT');
   }else{
    assert.equal(j.result_json.teacher_bridge,null);
    assert.equal(j.result_json.last_teacher_review.feedback,response.feedback);
   }
  },{response});
 }
});
test('a revised review sees the prior Teacher feedback as evidence',()=>{
 const j=waiting();
 j.result_json.teacher_bridge.request.spec.teacher_revision={verdict:'NEEDS_CHANGES',feedback:'Specify the test and acceptance criteria.'};
 const messages=buildLocalTeacherMessages(j);
 assert.equal(JSON.parse(messages[1].content).previousReview.feedback,'Specify the test and acceptance criteria.');
});

test('confirmed candidate drift archives a correlated terminal failure or malformed verdict without approving or replaying',async()=>{
 for(const opts of [{terminalStatus:'FAILED'},{response:{verdict:'INVALID'}}]){
  await fixture(async f=>{
   const out=await f.run();
   assert.equal(out.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
   const j=await f.canonical.get(f.job.id);
   assert.equal(j.status,'QUEUED');
   assert.equal(j.result_json.teacher_bridge_history[0].stale_reason,'CANDIDATE_SHA_DRIFT');
   assert.equal(j.result_json.max2_local_teacher_receipts.length,1);
   assert.equal(await verifyMax2LocalTeacherApprovalReceipt({env:f.env,job:j,intent:f.intent,policy:f.policy}),false);
   assert.equal(f.dispatches(),1);
  },{...opts,driftAfterDispatch:true});
 }
});
test('a proven terminal failure is archived; the next tick uses a different command, preserving the failed receipt',()=>fixture(async f=>{
 const first=await f.run();
 assert.equal(first.kind,'LOCAL_TEACHER_RETRY_ARCHIVED',JSON.stringify(first));
 assert.equal(f.dispatches(),1);
 const j=await f.canonical.get(f.job.id);
 assert.equal(j.status,'WAITING_TEACHER');
 assert.equal(j.result_json.max2_local_teacher_receipts.length,0);
 const old=j.result_json.max2_local_teacher_retry_archive[0];
 assert.equal(old.reason,'TERMINAL_FAILURE');
 const second=await f.run();
 assert.equal(second.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(second));
 const next=await f.canonical.get(f.job.id);
 assert.equal(next.status,'TEACHER_APPROVED');
 assert.equal(f.dispatches(),2);
 assert.notEqual(next.result_json.max2_local_teacher_receipts[0].commandId,old.receipt.commandId);
 assert.deepEqual(next.result_json.max2_local_teacher_retry_archive[0],old);
},{firstFailure:true}));
registerTeacherFormatTests({fixture,answer});

test('real Teacher request constructor retains only a boolean security assertion and keeps secrets redacted',()=>{
 const j=waiting(),b=j.result_json.teacher_bridge,r=b.request;
 const council={status:'DEGRADED',degraded:true,degraded_reason:'NOT_ENOUGH_ZERO_COST_PROVIDERS',
  phase:'STATE_OF_PLAY_BEFORE_DEVELOPMENT',teacher_required:true,council_ready_for_teacher:true,development_allowed:false};
 const make=flag=>createTeacherReviewRequest({goal:r.objective,council,inspection:r.inspection,
  spec:r.spec,candidate:r.candidate,provenance:{...r.provenance,source:'MEL_RUNTIME_CRON'},
  security:{...r.security,no_secret_exposure:flag,token:'sensitive',nested:{no_secret_exposure:'sensitive'}}});
 b.request=make(true);
 assert.equal(b.request.security.no_secret_exposure,true);
 assert.equal(b.request.security.token,'[REDACTED]');
 assert.equal(b.request.security.nested.no_secret_exposure,'[REDACTED]');
 assert.ok(buildLocalTeacherMessages(j));
 for(const flag of [false,'sensitive',undefined]){
  b.request=make(flag);
  assert.notEqual(b.request.security.no_secret_exposure,true);
  assert.equal(buildLocalTeacherMessages(j),null);
 }
});
test('canonical queue keeps only the Teacher boolean and never persists secret values',async()=>{
 const db=sqliteD1();
 try{
  const seed=waiting(),repo=new D1DevJobRepository(db);
  const created=await repo.create({id:seed.id,requested_by:'mel-autonomy',goal:objective,optional_context:{roadmap_id:'TEST-LOCAL-TEACHER'}});
  const planning=await repo.update(created.id,{status:'COUNCIL_COMPLETE',plan_json:seed.plan_json},{expected:created});
  const request=structuredClone(seed.result_json.teacher_bridge.request);
  request.security.token='do-not-store';
  request.security.nested={private_key:'do-not-store'};
  await queueRuntimeTeacherRequest(repo,created.id,request,seed.result_json.teacher_bridge.evidence,{expected:planning});
  const persisted=await repo.get(created.id),security=persisted.result_json.teacher_bridge.request.security;
  assert.equal(persisted.status,'WAITING_TEACHER');
  assert.equal(security.no_secret_exposure,true);
  assert.equal(security.token,undefined);
  assert.equal(security.nested?.private_key,undefined);
  assert.ok(buildLocalTeacherMessages(persisted));
 }finally{db.close();}
});
test('stripped historic runtime Teacher assertion archives only untouched requests and never dispatches',()=>fixture(async f=>{
 const before=await f.canonical.get(f.job.id);
 const out=await f.run();
 assert.equal(out.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(f.dispatches(),0);
 const after=await f.canonical.get(f.job.id);
 assert.equal(after.status,'QUEUED');
 assert.equal(after.result_json.teacher_bridge,null);
 assert.deepEqual(after.result_json.teacher_bridge_history.at(-1).request,before.result_json.teacher_bridge.request);
 assert.equal(after.result_json.teacher_bridge_history.at(-1).stale_reason,'TEACHER_SECURITY_FLAG_STRIPPED');
},{stripped:true}));
test('stripped historic flag cannot bypass STOP, missing delegation, receipt or prior recovery',async()=>{
 for(const opts of [{stop:true},{withIntent:false},{receipt:true},{archivedRetry:true},{alreadyRequeued:true}]){
  await fixture(async f=>{
   const before=await f.canonical.get(f.job.id),out=await f.run();
   assert.equal(out.advanced,false,JSON.stringify(out));
   assert.equal(f.dispatches(),0);
   assert.deepEqual((await f.canonical.get(f.job.id)).result_json,before.result_json);
  },{...opts,stripped:true});
 }
});
test('legacy redacted untouched request is archived and requeued with no model call',()=>fixture(async f=>{
 const before=await f.canonical.get(f.job.id);
 const out=await f.run();
 assert.equal(out.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(out.advanced,true);
 assert.equal(f.dispatches(),0);
 const after=await f.canonical.get(f.job.id);
 assert.equal(after.status,'QUEUED');assert.equal(after.result_json.teacher_bridge,null);
 const archived=after.result_json.teacher_bridge_history.at(-1);
 assert.deepEqual(archived.request,before.result_json.teacher_bridge.request);
 assert.equal(archived.stale_reason,'TEACHER_SECURITY_FLAG_REDACTED');
 assert.equal(await verifyMax2LocalTeacherApprovalReceipt({env:f.env,job:after,intent:f.intent,policy:f.policy}),false);
},{redacted:true}));
test('redacted request with STOP, missing delegation, current or archived receipt, or prior recovery never requeues or dispatches',async()=>{
 for(const opts of [{stop:true},{withIntent:false},{receipt:true},{archivedRetry:true},{alreadyRequeued:true}])await fixture(async f=>{
  const out=await f.run();
  assert.equal(out.advanced,false,JSON.stringify(out));assert.equal(f.dispatches(),0);
  assert.equal((await f.canonical.get(f.job.id)).status,'WAITING_TEACHER');
 },{...opts,redacted:true});
});

test('missing Teacher bridge reports inspection required without dispatch or generic reconciliation error',()=>fixture(async f=>{
 const out=await f.run();
 assert.equal(out.code,'MAX2_LOCAL_TEACHER_INSPECTION_REQUIRED',JSON.stringify(out));
 assert.equal(out.advanced,false);
 assert.equal(f.dispatches(),0);
 assert.equal((await f.canonical.get(f.job.id)).status,'WAITING_TEACHER');
},{missingBridge:true}));

test('inconsistent bridge state, prior review or missing request never initiates another review',async()=>{
 for(const opts of [{bridgeState:'ANSWERED'},{bridgeState:'STALE'},{existingReview:true},{missingRequest:true}]){
  await fixture(async f=>{
   const before=await f.canonical.get(f.job.id);
   const out=await f.run();
   assert.equal(out.code,'MAX2_LOCAL_TEACHER_INSPECTION_REQUIRED',JSON.stringify(out));
   assert.equal(out.advanced,false);
   assert.equal(out.releaseAuthorized,false);
   assert.equal(out.cloudFallbackAllowed,false);
   assert.equal(f.dispatches(),0);
   const after=await f.canonical.get(f.job.id);
   assert.equal(after.status,'WAITING_TEACHER');
   assert.deepEqual(after.result_json,before.result_json);
  },opts);
 }
});

test('redacted request missing candidate identity is rejected at inspection admission without dispatch',()=>fixture(async f=>{
 const before=await f.canonical.get(f.job.id);
 const out=await f.run();
 assert.equal(out.code,'MAX2_LOCAL_TEACHER_INSPECTION_REQUIRED',JSON.stringify(out));
 assert.equal(out.cloudFallbackAllowed,false);
 assert.deepEqual((await f.canonical.get(f.job.id)).result_json,before.result_json);
 assert.equal(out.advanced,false);
 assert.equal(out.releaseAuthorized,false);
 assert.equal(f.dispatches(),0);
 assert.equal((await f.canonical.get(f.job.id)).status,'WAITING_TEACHER');
},{redacted:true,missingCandidate:true}));

test('local inspection must contain a nonempty exact-SHA code read',()=>{
 const r=waiting().result_json.teacher_bridge.request;
 assert.equal(hasUsableMax2TeacherInspection(r.inspection,'owner/repo',candidate),true);
 for(const mutate of [i=>i.evidence=[{kind:'CODE_SEARCH',matches:['hit']}],
  i=>i.evidence[0].bytes=0,i=>i.evidence[0].branch=sha,i=>i.candidate_remote_verified=false]){
   const i=structuredClone(r.inspection);mutate(i);
   assert.equal(hasUsableMax2TeacherInspection(i,'owner/repo',candidate),false);
 }
});
test('untouched runtime request without code evidence requeues exactly the same job with no dispatch',()=>fixture(async f=>{
 const before=await f.canonical.get(f.job.id),out=await f.run();
 assert.equal(out.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(f.dispatches(),0);
 const after=await f.canonical.get(f.job.id);
 assert.equal(after.status,'QUEUED');assert.equal(after.result_json.teacher_bridge,null);
 const archived=after.result_json.teacher_bridge_history.at(-1);
 assert.deepEqual(archived.request,before.result_json.teacher_bridge.request);
 assert.equal(archived.stale_reason,'TEACHER_CODE_EVIDENCE_INCOMPLETE');
},{incompleteInspection:true}));
test('incomplete inspection with STOP, absent delegation, receipt or previous recovery cannot requeue',async()=>{
 for(const opts of [{stop:true},{withIntent:false},{receipt:true},{archivedRetry:true},{alreadyRequeued:true}]){
  await fixture(async f=>{
   const out=await f.run();
   assert.equal(out.advanced,false);assert.equal(f.dispatches(),0);
   assert.equal((await f.canonical.get(f.job.id)).status,'WAITING_TEACHER');
  },{...opts,incompleteInspection:true});
 }
});


test('only proven transient never-claimed Teacher commands have a distinct bounded retry budget',async()=>{
 const {max2TeacherRetryBudget,isMax2TeacherPreExecutionFailure}=await import('../../src/evolution/max2-local-teacher-review.js');
 const requestId='review-1',proof={createdAt:100,finishedAt:200,claimedAt:null,errorCode:'MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED'};
 const reason='TERMINAL_FAILURE',receipt={requestId};
 const row={receipt,reason,proof};
 assert.equal(isMax2TeacherPreExecutionFailure(reason,proof),true);
 for(const p of [{...proof,claimedAt:101},{...proof,errorCode:'LOCAL_AI_OWNER_HALT'},{...proof,errorCode:'SIGNATURE_REJECTED'},{...proof,errorCode:undefined},{...proof,finishedAt:99}])
  assert.equal(isMax2TeacherPreExecutionFailure(reason,p),false);
 assert.equal(max2TeacherRetryBudget([row,row],requestId,reason,proof).allowed,true);
 assert.equal(max2TeacherRetryBudget([row,row,row,row],requestId,reason,proof).allowed,false);
 const unknown={receipt,reason,proof:{createdAt:100,finishedAt:200,claimedAt:null}};
 assert.equal(max2TeacherRetryBudget([unknown,unknown],requestId,reason,proof).allowed,false);
 assert.equal(max2TeacherRetryBudget([row,row,unknown,unknown],requestId,'INVALID_VERDICT',{}).allowed,false);
 assert.equal(max2TeacherRetryBudget(Array(16).fill({...row,receipt:{requestId:'other'}}),requestId,reason,proof).allowed,false);
});


test('historic expiry is reclassified only with exact immutable terminal command proof',async()=>{
 const {recoverArchivedTeacherExpiry,max2TeacherRetryBudget}=await import('../../src/evolution/max2-local-teacher-review.js');
 const {planSha256}=await import('../../src/portability/atomic-dispatch.mjs');
 const messages=[{role:'user',content:'fixture'}],max_tokens=64;
 const identity={jobId:'job-1',requestId:'review-1',candidateSha:'a'.repeat(40),
  workerSha:'b'.repeat(40),ownerControlVersion:100,model:'fixture-model',
  modelDigest:'c'.repeat(64),deviceId:'pc-1',inputDigest:await planSha256(JSON.stringify({messages,max_tokens}))};
 const requestDigest='d'.repeat(64),deadlineAt=100100;
 const plan_json=JSON.stringify({schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
  steps:[{action:'sovereignty.ai.invoke',payload:{messages,max_tokens,model:identity.model,model_digest:identity.modelDigest,
   local_only:true,required_compute_profile:'light',owner_inference_deadline_ms:deadlineAt}}]});
 const record={schema:'mel.max2.local-teacher-receipt/v1',requestId:identity.requestId,identity,
  requestDigest,commandId:'command-1',sessionId:'session-1',planDigest:await planSha256(plan_json),deadlineAt};
 const entry={schema:'mel.max2.local-teacher-retry/v1',receipt:record,reason:'TERMINAL_FAILURE',
  proof:{createdAt:100,finishedAt:100101,claimedAt:null}};
 const row={status:'FAILED',session_id:record.sessionId,plan_json,result_json:null,
  created_at:100,claimed_at:null,finished_at:100101,error_code:'MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED'};
 const read=async value=>recoverArchivedTeacherExpiry({entry,identity,requestDigest,db:{prepare(sql){
  assert.match(sql,/SELECT .* FROM computer_commands WHERE id=\? AND device_id=\?/);
  return {bind(...args){assert.deepEqual(args,['command-1','pc-1']);return {first:async()=>value};}};
 }}});
 const verified=await read(row);
 assert.notEqual(verified,entry);
 assert.equal(verified.proof.errorCode,row.error_code);
 assert.equal(entry.proof.errorCode,undefined);
 assert.equal(max2TeacherRetryBudget([verified,verified],identity.requestId,entry.reason,verified.proof).allowed,true);
 for(const value of [null,{...row,claimed_at:101},{...row,status:'RUNNING'},{...row,session_id:'other'},
  {...row,plan_json:plan_json+' '},{...row,result_json:'{}'},{...row,finished_at:100},
  {...row,error_code:'SIGNATURE_REJECTED'}])assert.equal(await read(value),entry);
});


test('new owner grant may retire only a proven old-grant terminal expiry, never reuse its verdict',()=>fixture(async f=>{
 const {planSha256}=await import('../../src/portability/atomic-dispatch.mjs');
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 const j=await f.canonical.get(f.job.id),old=j.result_json.max2_local_teacher_retry_archive[0].receipt;
 const row=await f.db.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(old.commandId).first();
 const plan=JSON.parse(row.plan_json);
 const createdAt=Date.now()-110000,deadlineAt=createdAt+105000,finishedAt=deadlineAt+1;
 plan.steps[0].payload.owner_inference_deadline_ms=deadlineAt;
 const planJson=JSON.stringify(plan);
 const record={...old,identity:{...old.identity,workerSha:'f'.repeat(40),ownerControlVersion:old.identity.ownerControlVersion-1},
  deadlineAt,planDigest:await planSha256(planJson)};
 await f.db.prepare("UPDATE computer_commands SET plan_json=?,created_at=?,claimed_at=NULL,finished_at=?,result_json=NULL,error_code=? WHERE id=?")
  .bind(planJson,createdAt,finishedAt,'SIGNATURE_REJECTED',record.commandId).run();
 await f.canonical.update(j.id,{result_json:{...j.result_json,max2_local_teacher_receipts:[record],max2_local_teacher_retry_archive:[]}},{expected:j});
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED');
 assert.equal(f.dispatches(),1);
 await f.db.prepare('UPDATE computer_commands SET error_code=? WHERE id=?')
  .bind('MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED',record.commandId).run();
 const out=await f.run();
 assert.equal(out.kind,'LOCAL_TEACHER_RETRY_ARCHIVED',JSON.stringify(out));
 const saved=await f.canonical.get(j.id);
 assert.equal(saved.status,'WAITING_TEACHER');
 assert.deepEqual(saved.result_json.max2_local_teacher_retry_archive[0].receipt,record);
 assert.equal(saved.result_json.max2_local_teacher_retry_archive[0].proof.errorCode,'MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED');
 assert.equal(f.dispatches(),1,'retirement is not a replay or an approval');
},{terminalStatus:'FAILED'}));


test('rotated grant settles exact expired pending Teacher receipt without replay, then archives the terminal proof',()=>fixture(async f=>{
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 const j=await f.canonical.get(f.job.id),old=j.result_json.max2_local_teacher_retry_archive[0].receipt;
 const row=await f.db.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(old.commandId).first();
 const plan=JSON.parse(row.plan_json);
 const createdAt=Date.now()-115000,deadlineAt=createdAt+105000;
 plan.steps[0].payload.owner_inference_deadline_ms=deadlineAt;
 const planJson=JSON.stringify(plan);
 const record={...old,identity:{...old.identity,workerSha:'f'.repeat(40),ownerControlVersion:old.identity.ownerControlVersion-1},
  deadlineAt,planDigest:await planSha256(planJson)};
 const read=()=>f.db.prepare('SELECT * FROM computer_commands WHERE id=?').bind(old.commandId).first();
 const bindRecord=async rec=>{
  const current=await f.canonical.get(f.job.id);
  await f.canonical.update(current.id,{result_json:{...current.result_json,max2_local_teacher_receipts:[rec],max2_local_teacher_retry_archive:[]}},{expected:current});
 };
 await f.db.prepare("UPDATE computer_commands SET status='PENDING',plan_json=?,created_at=?,claimed_at=NULL,finished_at=NULL,result_json=NULL,error_code=NULL WHERE id=?")
  .bind(planJson,createdAt,record.commandId).run();
 for(const invalid of [{...record,identity:{...record.identity,inputDigest:'e'.repeat(64)}},
  {...record,planDigest:'e'.repeat(64)},{...record,sessionId:'different-session'}]){
  await bindRecord(invalid);
  assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED');
  assert.equal((await read()).status,'PENDING');
 }
 await bindRecord(record);
 await f.db.prepare("UPDATE computer_commands SET status='RUNNING',claimed_at=? WHERE id=?").bind(createdAt+1,record.commandId).run();
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED');
 assert.equal((await read()).status,'RUNNING');
 await f.db.prepare("UPDATE computer_commands SET status='PENDING',claimed_at=NULL WHERE id=?").bind(record.commandId).run();
 const settled=await f.run();
 assert.equal(settled.code,'MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED',JSON.stringify(settled));
 assert.equal(settled.advanced,false);
 const terminal=await read();
 assert.equal(terminal.status,'FAILED');
 assert.equal(terminal.claimed_at,null);
 assert.equal(terminal.result_json,null);
 assert.equal(terminal.error_code,'MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED');
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 const saved=await f.canonical.get(f.job.id);
 assert.equal(saved.status,'WAITING_TEACHER');
 assert.deepEqual(saved.result_json.max2_local_teacher_retry_archive[0].receipt,record);
 assert.equal(f.dispatches(),1,'settling and archiving must not dispatch or approve');
},{terminalStatus:'FAILED'}));


test('local Teacher compute readiness blocks preserve exact reason and never dispatch',async()=>{
 for(const [patch,expected] of [
  [{local_only_ollama_contract:'legacy'},'LOCAL_AI_STRICT_ENGINE_REQUIRED'],
  [{local_only_model_digest_contract:'legacy'},'LOCAL_AI_MODEL_DIGEST_ENGINE_REQUIRED'],
  [{max2_observed_cpu_guard_contract:'legacy'},'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED']
 ]){
  await fixture(async f=>{
   const row=await f.db.prepare("SELECT metadata FROM computer_devices WHERE id='pc-1'").first();
   const metadata={...JSON.parse(row.metadata),...patch};
   await f.db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'").bind(JSON.stringify(metadata)).run();
   const out=await f.run();
   assert.equal(out.code,expected,JSON.stringify(out));
   assert.equal(out.advanced,false);
   assert.equal(out.releaseAuthorized,false);
   assert.equal(out.cloudFallbackAllowed,false);
   assert.equal(f.dispatches(),0,'readiness refusal must happen before any local command claim');
   const saved=await f.canonical.get(f.job.id);
   assert.equal(saved.status,'WAITING_TEACHER');
   assert.equal(saved.result_json.max2_local_teacher_receipts,undefined);
  });
 }
});

test('local Teacher readiness preserves owner, device and exact local compute block reasons',async()=>{
 const {max2LocalTeacherReadinessBlock}=await import('../../src/evolution/max2-local-teacher-review.js');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:false,readiness:{ok:false,code:'LOCAL_AI_STRICT_ENGINE_REQUIRED'},expectedDeviceId:'pc-1'}),
  'MAX2_LOCAL_TEACHER_AUTHORITY_CHANGED');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:false,code:'LOCAL_AI_MODEL_DIGEST_ENGINE_REQUIRED'},expectedDeviceId:'pc-1'}),
  'LOCAL_AI_MODEL_DIGEST_ENGINE_REQUIRED');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:false,code:'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE'},expectedDeviceId:'pc-1'}),
  'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:false},expectedDeviceId:'pc-1'}),
  'MAX2_LOCAL_TEACHER_COMPUTE_WAIT');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:false,code:'PRIVATE_CREDENTIAL_LEAK'},expectedDeviceId:'pc-1'}),
  'MAX2_LOCAL_TEACHER_COMPUTE_WAIT','unknown diagnostic codes must never be reflected to the caller');

 const legitimate=[
  'MAX2_LOCAL_CANONICAL_DB_REQUIRED','MAX2_LOCAL_PC_NOT_READY','MAX2_LOCAL_DEVICE_UNVERIFIED',
  'COMPANION_REMOTE_ACCESS_DISABLED','MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED',
  'LOCAL_AI_STRICT_ENGINE_REQUIRED','LOCAL_AI_MODEL_DIGEST_ENGINE_REQUIRED',
  'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED','LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',
  'MAX2_LOCAL_READINESS_UNAVAILABLE','LOCAL_DB_UNAVAILABLE','COMPANION_DEVICE_LOOKUP_FAILED',
  'COMPANION_OFFLINE_OR_NOT_AUTHORIZED','COMPANION_MISSION_ROUTE_NOT_READY',
  'POWERSHELL_LOCAL_OPT_IN_REQUIRED','LOCAL_MODEL_ADMISSION_CHANGED','LOCAL_MODEL_ADMISSION_UNAVAILABLE',
  'LOCAL_COMPUTE_DISABLED','COMPUTE_PROFILE_DISABLED','COMPANION_UNAVAILABLE','PC_PRIORITY',
  'INSUFFICIENT_FREE_RAM','COMPUTE_BUSY','COMPUTE_TELEMETRY_MISSING','COMPUTE_TELEMETRY_STALE',
  'COMPUTE_TELEMETRY_INVALID','PC_CPU_BUSY','PERMISSION_OWNER_IDENTITY_NOT_CONFIGURED',
  'PERMISSION_BROKER_UNAVAILABLE','PERMISSION_GRANT_REQUIRED','PERMISSION_GRANT_ID_INVALID'
 ];
 for(const code of legitimate)
  assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:false,code},expectedDeviceId:'pc-1'}),code,code);
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:false,code:'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED'},expectedDeviceId:'pc-1'}),
  'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:false,code:'LOCAL_AI_COMPUTE_TELEMETRY_STALE'},expectedDeviceId:'pc-1'}),
  'LOCAL_AI_COMPUTE_TELEMETRY_STALE');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:false,code:'LOCAL_COMPUTE_DISABLED'},expectedDeviceId:'pc-1'}),
  'LOCAL_COMPUTE_DISABLED');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:false,code:'PERMISSION_GRANT_REQUIRED'},expectedDeviceId:'pc-1'}),
  'PERMISSION_GRANT_REQUIRED');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:true,device_id:'pc-2'},expectedDeviceId:'pc-1'}),
  'MAX2_LOCAL_TEACHER_DEVICE_MISMATCH');
 assert.equal(max2LocalTeacherReadinessBlock({authorized:true,readiness:{ok:true,device_id:'pc-1'},expectedDeviceId:'pc-1'}),null);
});


test('native Teacher claim preserves exact CPU/RAM/telemetry block and keeps bounded pre-execution retry accounting',()=>{
 const transient=[
  'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',
  'LOCAL_AI_COMPUTE_TELEMETRY_STALE','LOCAL_AI_COMPUTE_TELEMETRY_MISSING','LOCAL_AI_COMPUTE_TELEMETRY_INVALID',
  'LOCAL_AI_COMPUTE_BUSY','LOCAL_AI_PC_CPU_BUSY','LOCAL_AI_PC_PRIORITY',
  'LOCAL_AI_INSUFFICIENT_FREE_RAM','LOCAL_AI_ENGINE_OFFLINE'
 ];
 for(const code of transient){
  assert.equal(max2LocalTeacherComputeClaimCode({ok:false,code}),code);
  assert.equal(isMax2TeacherPreExecutionFailure('TERMINAL_FAILURE',{
   createdAt:100,claimedAt:null,finishedAt:200,errorCode:code
  }),true,code);
 }
 for(const code of ['LOCAL_AI_STRICT_ENGINE_REQUIRED','LOCAL_AI_MODEL_DIGEST_CONTRACT_REQUIRED',
  'LOCAL_AI_OWNER_HALT','LOCAL_AI_REQUEST_EXPIRED']){
  assert.equal(max2LocalTeacherComputeClaimCode({ok:false,code}),code);
  assert.equal(isMax2TeacherPreExecutionFailure('TERMINAL_FAILURE',{
   createdAt:100,claimedAt:null,finishedAt:200,errorCode:code
  }),false,code);
 }
 assert.equal(max2LocalTeacherComputeClaimCode({ok:false}), 'MAX2_LOCAL_TEACHER_CPU_ADMISSION_REQUIRED');
 assert.equal(isMax2TeacherPreExecutionFailure('TERMINAL_FAILURE',{
  createdAt:100,claimedAt:123,finishedAt:200,errorCode:'LOCAL_AI_PC_CPU_BUSY'
 }),false,'claimed commands are not pre-execution retries');
});


test('compact local Teacher prompt is explicitly versioned; historical input and full evidence stay unchanged',()=>{
 const legacy=waiting(),original=buildLocalTeacherMessages(legacy);
 assert.match(original[0].content,/20-400 characters/);
 const revised=structuredClone(legacy);
 revised.result_json.teacher_bridge.request.spec.local_teacher_prompt_version=2;
 const messages=buildLocalTeacherMessages(revised);
 assert.match(messages[0].content,/20-100 characters/);
 assert.match(messages[0].content,/no markdown or extra text/);
 assert.match(messages[0].content,/Never claim tests ran or authorize publication/);
 assert.equal(messages[1].content,original[1].content);
 assert.deepEqual(buildLocalTeacherMessages(legacy),original);
 assert.deepEqual(buildLocalTeacherMessages(structuredClone(revised)),messages);
 revised.result_json.teacher_bridge.request.spec.local_teacher_prompt_version=3;
 assert.equal(buildLocalTeacherMessages(revised),null);
});

test('three exact claimed V1 incomplete results retire only the old request and preserve all receipts',()=>fixture(async f=>{
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 const before=await f.canonical.get(f.job.id);
 const out=await f.run();
 assert.equal(out.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 const after=await f.canonical.get(f.job.id);
 assert.equal(after.status,'QUEUED');
 assert.equal(after.result_json.teacher_bridge,null);
 assert.equal(after.result_json.teacher_bridge_history.at(-1).stale_reason,'TEACHER_V1_PINNED_INCOMPLETE_EXHAUSTED');
 assert.deepEqual(after.result_json.max2_local_teacher_retry_archive,before.result_json.max2_local_teacher_retry_archive);
 assert.equal(after.result_json.max2_local_teacher_receipts.length,1);
 assert.equal(f.dispatches(),3);
 assert.equal(out.releaseAuthorized,false);
 assert.equal(out.cloudFallbackAllowed,false);
},{pinnedIncomplete:true}));
test('an unrelated terminal error cannot reset the exhausted V1 review',()=>fixture(async f=>{
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 const j=await f.canonical.get(f.job.id);
 const old=j.result_json.max2_local_teacher_retry_archive[0].receipt;
 await f.db.prepare('UPDATE computer_commands SET error_code=? WHERE id=?').bind('OTHER_FAILURE',old.commandId).run();
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.equal((await f.canonical.get(f.job.id)).status,'WAITING_TEACHER');
 assert.equal(f.dispatches(),3);
},{pinnedIncomplete:true}));
test('corrected V2 review keeps the same exhausted attempt cap',()=>fixture(async f=>{
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.equal(f.dispatches(),3);
},{pinnedIncomplete:true,correctedPrompt:true}));

 test('exhausted V1 retirement rejects tampered historical receipt and unresolved command',async()=>{
 for(const field of ['planDigest','sessionId','requestDigest','duplicate'])await fixture(async f=>{
  for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
  const j=await f.canonical.get(f.job.id),a=structuredClone(j.result_json.max2_local_teacher_retry_archive);
  if(field==='duplicate')a[1]=structuredClone(a[0]);
  else a[0].receipt[field]='e'.repeat(64);
  await f.canonical.update(j.id,{result_json:{...j.result_json,max2_local_teacher_retry_archive:a}},{expected:j});
  assert.notEqual((await f.run()).kind,'LOCAL_TEACHER_STALE_ARCHIVED');
  const saved=await f.canonical.get(j.id);
  assert.equal(saved.status,'WAITING_TEACHER');assert.equal(f.dispatches(),3);
 },{pinnedIncomplete:true});
 });
 test('exhausted V1 retirement preserves a prior recovery and cannot repeat',()=>fixture(async f=>{
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 const j=await f.canonical.get(f.job.id);
 const history=[{stale_reason:'TEACHER_V1_PINNED_INCOMPLETE_EXHAUSTED',request:{request_id:'older'}}];
 await f.canonical.update(j.id,{result_json:{...j.result_json,teacher_bridge_history:history}},{expected:j});
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 const saved=await f.canonical.get(j.id);assert.equal(saved.status,'WAITING_TEACHER');
 assert.deepEqual(saved.result_json.teacher_bridge_history,history);assert.equal(f.dispatches(),3);
 },{pinnedIncomplete:true}));
async function rotatedApproval(f,{stop=false,mutate=null,rotate=true,sameWorker=false,observers=1}={}){
 const review=await f.run();
 assert.equal(review.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(review));
 let job=await f.canonical.get(f.job.id);
 const old=structuredClone(job.result_json);
 const at=f.control.owner_control_version+1;
 const next={...f.control,updated_at:at,owner_control_version:at,launch_approved_sha:sameWorker?sha:'f'.repeat(40)};
 next.max2_one_click_intent=makeMax2OneClickIntent(f.policy,next);
 if(rotate){
  if(stop){next.paused=true;next.owner_stopped=true;}
  await f.db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(at,JSON.stringify(next)).run();
  f.env.MEL_DEPLOYED_GIT_SHA=next.launch_approved_sha;
 }
 if(mutate){await mutate(f,job);job=await f.canonical.get(f.job.id);}
 const repository=rotate?f.canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:at}):f.repository;
 const results=await Promise.all(Array.from({length:observers},()=>retireStaleMax2LocalTeacherApproval({env:f.env,job,repository,runtimeLeaseOwner:f.lease})));
 return {out:results[0],results,old,job:await f.canonical.get(job.id),next};
}
test('rotated exact owner grant archives verified successful Teacher review without transferring its authority',()=>fixture(async f=>{
 const {out,old,job,next}=await rotatedApproval(f);
 assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(job.status,'QUEUED');
 assert.equal(job.result_json.teacher_bridge,null);
 assert.equal(job.result_json.last_teacher_review,null);
 assert.deepEqual(job.result_json.max2_local_teacher_receipts,old.max2_local_teacher_receipts);
 assert.deepEqual(job.result_json.teacher_bridge_history.at(-1).review,old.teacher_bridge.review);
 assert.equal(job.result_json.teacher_bridge_history.at(-1).stale_reason,'TEACHER_APPROVAL_OWNER_GRANT_ROTATED');
 assert.equal(await verifyMax2LocalTeacherApprovalReceipt({env:f.env,job,intent:next.max2_one_click_intent,policy:f.policy}),false);
 assert.equal(f.dispatches(),1);
},{runtimeGenerated:true}));
test('approval retirement fails closed on current grant, STOP, or corrupted stored receipt',async()=>{
 for(const opts of [{rotate:false},{stop:true},{mutate:async f=>{await f.db.prepare("UPDATE computer_commands SET session_id='wrong-session'").run();}}])
  await fixture(async f=>{
   const {out,job}=await rotatedApproval(f,opts);
   assert.equal(out,null,JSON.stringify(out));assert.equal(job.status,'TEACHER_APPROVED');assert.equal(f.dispatches(),1);
  },{runtimeGenerated:true});
});
test('approval retirement cannot erase implementation evidence',()=>fixture(async f=>{
 const {out,job}=await rotatedApproval(f,{mutate:async(f,j)=>{
  await f.canonical.update(j.id,{result_json:{...j.result_json,implementation_proposal:{marker:'preserve'}}},{expected:j});
 }});
 assert.equal(out,null);assert.equal(job.status,'TEACHER_APPROVED');
 assert.equal(job.result_json.implementation_proposal.marker,'preserve');
},{runtimeGenerated:true}));

import {planInputs,failedPlan,checkpointBeforeDispatch} from '../helpers/max2-plan-checkpoint.mjs';
test('Teacher incident inspection can read its full regression file through code.read',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {createGitHubCodeReader}=await import('../../src/capabilities/github-code-capabilities.js');
 const path='tests/gen2/max2-local-teacher-review.test.mjs';
 const source=await readFile(new URL(import.meta.url));
 const reader=createGitHubCodeReader({repository:'mel/test',pinnedSha:'a'.repeat(40),
  fetchImpl:async()=>Response.json({type:'file',path,sha:'b'.repeat(40),size:source.length,encoding:'base64',content:source.toString('base64')})});
 const file=await reader.read(path);
 assert.equal(file.partial===true,false);
 assert.equal(file.content.length,source.toString('utf8').length);
 assert.ok(file.content===source.toString('utf8'));
});
test('rotated owner archives only the exact old failed planning checkpoint and never replays it',()=>fixture(async f=>{
 let historic;
 const {out,job}=await rotatedApproval(f,{mutate:async(f,j)=>{historic=await failedPlan(f,j);}});
 assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(job.status,'QUEUED');assert.equal(job.result_json.work_dag,null);
 assert.deepEqual(job.result_json.max2_local_journal,[]);
 const a=job.result_json.max2_local_planning_archive[0];
 assert.deepEqual(a.workDag,historic.dag);assert.deepEqual(a.localJournal,historic.journal);
 assert.equal(a.proof.errorCode,'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE');
 assert.equal(job.result_json.teacher_bridge_history.at(-1).stale_reason,'PLANNING_V1_PINNED_INCOMPLETE_OWNER_GRANT_ROTATED');
 assert.equal((await f.db.prepare("SELECT status FROM computer_commands WHERE id='failed-plan-1'").first()).status,'FAILED');
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,2);
 assert.equal(f.dispatches(),1);
 assert.equal(out.cloudFallbackAllowed,false);assert.equal(out.releaseAuthorized,false);
},{runtimeGenerated:true}));
test('failed planning archival rejects unknown, altered, completed and duplicate receipts, current grant and STOP',async()=>{
 for(const [variant,options] of [['running',{}],['otherError',{}],['dagTamper',{}],['planTamper',{}],['completed',{}],['duplicate',{}],['priorArchive',{}],['ok',{rotate:false}],['ok',{stop:true}]]){
  await fixture(async f=>{
   const {out,job}=await rotatedApproval(f,{...options,mutate:async(f,j)=>failedPlan(f,j,variant)});
   assert.equal(out,null,variant+': '+JSON.stringify(out));assert.equal(job.status,'TEACHER_APPROVED',variant);
   assert.ok(job.result_json.work_dag);if(variant==='priorArchive')assert.equal(job.result_json.max2_local_planning_archive.length,1);else assert.equal(job.result_json.max2_local_planning_archive,undefined);
   assert.equal(f.dispatches(),1);
  },{runtimeGenerated:true});
 }
});

for(const [version,paired,repairRequired] of [[5,false,false],[5,true,true],[6,true,false]]){
 test('new owner grant archives only the failed first local PLAN V'+version+' (repair required '+repairRequired+')',()=>fixture(async f=>{
  let evidence;
  const {out,job,old}=await rotatedApproval(f,{mutate:async(f,j)=>{evidence=await failedPlan(f,j);}});
  assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
  assert.equal(out.code,'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED');
  assert.equal(out.cloudFallbackAllowed,false);assert.equal(out.releaseAuthorized,false);
  assert.equal(job.status,'QUEUED');assert.equal(job.result_json.teacher_bridge,null);
  assert.equal(job.result_json.work_dag,null);assert.deepEqual(job.result_json.max2_local_journal,[]);
  assert.deepEqual(job.result_json.max2_local_teacher_receipts,old.max2_local_teacher_receipts);
  const history=job.result_json.teacher_bridge_history.at(-1);
  assert.deepEqual(history.request,old.teacher_bridge.request);
  assert.equal(history.stale_reason,'PLANNING_V'+version+'_PINNED_INCOMPLETE_OWNER_GRANT_ROTATED');
  const archive=job.result_json.max2_local_planning_archive[0];
  assert.deepEqual(archive.workDag,evidence.dag);assert.deepEqual(archive.localJournal,evidence.journal);
  assert.equal(archive.proof.errorCode,'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE');
  assert.equal((await f.db.prepare("SELECT status FROM computer_commands WHERE id='failed-plan-1'").first()).status,'FAILED');
  assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,2);
  assert.equal(f.dispatches(),1);
 },{runtimeGenerated:true,correctedPrompt:true,paired,planningVersion:version,repairRequired}));
}
test('current failing PLAN never grants replay, crosses STOP or discards unverifiable work',async()=>{
 for(const [variant,rotation={},options={}] of [
  ['ok',{stop:true}],['ok',{rotate:false}],['running'],['succeeded'],['otherError'],['planTamper'],['dagTamper'],
  ['wrongMode'],['warm'],['role'],['session'],['sibling'],['started'],['priorArchive'],['duplicate'],['completed'],
  ['ok',{}, {planningVersion:7}],['ok',{}, {planningVersion:'6'}],['ok',{}, {paired:false}],['ok',{}, {correctedPrompt:false}]
 ]){
  await fixture(async f=>{
   const {out,job}=await rotatedApproval(f,{...rotation,mutate:async(f,j)=>failedPlan(f,j,variant)});
   assert.equal(out,null,variant+JSON.stringify(options));assert.equal(job.status,'TEACHER_APPROVED');
   assert.ok(job.result_json.work_dag);assert.ok(job.result_json.max2_local_journal.length);
   assert.equal(f.dispatches(),1);
  },{runtimeGenerated:true,correctedPrompt:true,paired:true,planningVersion:6,...options});
 }
});

test('reviewed roadmap pair survives native claim and the subsequent one-click receipt reread',()=>fixture(async f=>{
 const {consumeMax2OneClickIntent}=await import('../../src/evolution/max2-one-click-consumer.js');
 const out=await f.run();
 assert.equal(out.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(out));
 const job=await f.canonical.get(f.job.id);
 assert.equal(job.status,'TEACHER_APPROVED');
 const result=await consumeMax2OneClickIntent({env:f.env,job,runtimeLeaseOwner:f.lease});
 assert.equal(result.ok,true,JSON.stringify(result));
 const row=await f.db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first();
 const grant=JSON.parse(row.metadata_json).max2_cutover;
 assert.equal(grant.localPublication,false);
 assert.equal(grant.executionPolicy,'LOCAL_ONLY');
 assert.equal(f.dispatches(),1);
},{paired:true,runtimeGenerated:true,correctedPrompt:true}));

test('a concurrent change to the reviewed contract invalidates the native claim even without a timestamp change',()=>fixture(async f=>{
 const out=await f.run();
 assert.equal(out.kind,'LOCAL_TEACHER_RETRY_ARCHIVED',JSON.stringify(out));
 assert.equal(out.releaseAuthorized,false);
 const row=await f.db.prepare('SELECT status,error_code FROM computer_commands LIMIT 1').first();
 assert.equal(row.status,'FAILED');
 assert.equal(row.error_code,'MAX2_LOCAL_TEACHER_CLAIM_REVOKED');
 assert.equal((await f.canonical.get(f.job.id)).status,'WAITING_TEACHER');
 assert.equal((await f.run()).advanced,false);
 assert.equal(f.dispatches(),1);
},{paired:true,claimAudit:async({db,matches})=>{
 await db.prepare("UPDATE dev_jobs SET optional_context='{}' WHERE status='WAITING_TEACHER'").run();
 assert.equal(await matches(),null);
}}));

test('a parseable local approval cannot override an incomplete Teacher generation',async()=>{
 for(const outputFields of [{done_reason:'length'},{truncated:true},{ok:'false'},{finish_reason:'max_tokens'}]){
  await fixture(async f=>{
   for(let read=0;read<2;read++){
    const outcome=await f.run();
    assert.equal(outcome.code,'MAX2_LOCAL_TEACHER_RESULT_UNVERIFIED');
    assert.equal(outcome.advanced,false);
    assert.equal(outcome.releaseAuthorized,false);
    assert.equal(outcome.cloudFallbackAllowed,false);
   }
   assert.equal((await f.canonical.get(f.job.id)).status,'WAITING_TEACHER');
   assert.equal(f.dispatches(),1);
  },{outputFields});
 }
});

// Real Work-DAG persistence with synthetic, pinned localhost results. An
// archived planning pair is not a quality verdict or a candidate package.
import {planningPairFixture} from '../helpers/max2-planning-pairs.mjs';
const completedPlans=planningPairFixture({planInputs,rotatedApproval,fixture});
import {registerProofRecovery} from '../helpers/max2-proof-recovery.mjs';
registerProofRecovery({fixture,rotatedApproval,completedPlans});
for(const v of [5,6,7])test('a new Worker and owner can archive a completed planning pair V'+v+' without publishing, replaying or changing commands',()=>fixture(async f=>{
 let prior;
 const {out,job,old}=await rotatedApproval(f,{mutate:async(f,j)=>{prior=await completedPlans(f,j);}});
 assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(out.releaseAuthorized,false);assert.equal(out.cloudFallbackAllowed,false);
 assert.equal(job.status,'QUEUED');assert.equal(job.result_json.teacher_bridge,null);
 const [a]=job.result_json.max2_local_planning_archive;
 assert.equal(a.schema,'mel.max2.completed-planning-archive/v1');
 assert.deepEqual(a.workDag,prior.work);assert.deepEqual(a.localJournal,prior.journal);
 assert.deepEqual(job.result_json.max2_local_teacher_receipts,old.max2_local_teacher_receipts);
 assert.equal(job.result_json.teacher_bridge_history.at(-1).stale_reason,'PLANNING_PAIR_WORKER_AND_OWNER_ROTATED');
 assert.equal(job.result_json.implementation_proposal,undefined);assert.equal(job.result_json.work_dag,null);
 assert.equal(f.dispatches(),1);
 assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM computer_commands WHERE status='SUCCEEDED'").first()).n,3);
},{runtimeGenerated:true,correctedPrompt:true,paired:v===6,proofTask:v===7,planningVersion:v}));
test('no change to a completed plan on STOP, current version, unbound evidence, partial work or implementation',async()=>{
 for(const [variant,options={}] of [['ok',{stop:true}],['ok',{rotate:false}],['ok',{sameWorker:true}],['running'],
   ['tamper'],['truncated'],['modified'],['duplicate'],['partial'],['implementation'],['proposal']]){
  await fixture(async f=>{
   const {out,job}=await rotatedApproval(f,{...options,mutate:async(f,j)=>completedPlans(f,j,variant)});
   assert.equal(out,null,variant+JSON.stringify(options));assert.equal(job.status,'TEACHER_APPROVED');
   assert.equal(job.result_json.max2_local_planning_archive,undefined);assert.ok(job.result_json.work_dag);
   assert.equal(f.dispatches(),1);
  },{runtimeGenerated:true,correctedPrompt:true,paired:true,planningVersion:6});
 }
});

// Run the scheduler across real SQLite claims and simulated isolated local reviews.
// A second owner launch may invalidate an approval before the first PLAN is sent.
for(const stage of ['approved','planned','resumed-expiry','roadmap-goal','cpu-plan','cpu-expiry','cpu-expiry-race','cpu-deadline','cpu-deadline-race','cpu-deadline-stop','cpu-delivery-incomplete','cpu-delivery-incomplete-release','cpu-delivery','cpu-delivery-heartbeat','cpu-stop','cpu-race','tampered','stop','failed-then-planned','failed-tampered','mixed-planned','mixed-tampered'])test('second-pass Teacher reinspection after a release: '+stage,()=>fixture(async f=>{
 const cpu=stage.startsWith('cpu-');
 const {readFileSync}=await import('node:fs');
 const {currentRoadmap}=await import('../../src/evolution/autonomy-supervisor.js');
 const {runAutonomyRuntimeTick}=await import('../../src/evolution/autonomy-runtime-core.js');
 const {prepareLocalDevelopmentRequest}=await import('../../src/evolution/development-preflight.js');
 const {consumeMax2OneClickIntent}=await import('../../src/evolution/max2-one-click-consumer.js');
 const preflight=prepareLocalDevelopmentRequest({goal:f.job.goal,context:{job_id:f.job.id}});
 await f.canonical.update(f.job.id,{plan_json:{...f.job.plan_json,preflight}},{expected:f.job});
 const revoke=({db})=>db.prepare("UPDATE computer_commands SET error_code='SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED' WHERE id='planned-1'").run();
 const {out,job,next}=await rotatedApproval(f,{mutate:async(f,j)=>stage.startsWith('failed-')?failedPlan(f,j):completedPlans(f,j,stage.startsWith('mixed-')?revoke:null)});
 assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
 assert.equal(job.result_json.autonomy_queue_pass.round,2);
 const item=currentRoadmap().find(i=>i.id===job.optional_context.roadmap_id);
 let head=next.launch_approved_sha;
 const paths=[...item.code_paths,...item.test_paths];
 const fetchImpl=async input=>{
  const url=String(input);
  if(url.includes('/git/ref/heads/'))return Response.json({object:{sha:head}});
  if(url.includes('/commits/'))return Response.json({sha:head});
  if(cpu){
   const path=new URL(url).pathname.split('/contents/')[1];
   if(path&&/^(src|tests|scripts)\/[a-zA-Z0-9._\/-]+$/.test(path)&&!path.includes('..')&&url.endsWith('?ref='+head)){
    try{
     const content=readFileSync(path);
     return Response.json({type:'file',path,sha:'a'.repeat(40),size:content.length,encoding:'base64',content:content.toString('base64')});
    }catch{}
   }
  }
  const path=paths.find(p=>url.endsWith('/contents/'+p+'?ref='+head));
  if(path)return Response.json({type:'file',sha:'f'.repeat(40),content:readFileSync(path).toString('base64')});
  return new Response('',{status:404});
 };
 const roadmap=[item];
 const tick=()=>runAutonomyRuntimeTick(f.env,{repository:f.canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,roadmap});
 const read=()=>f.canonical.get(job.id);
 Object.assign(f.env,{MEL_CANONICAL_CANDIDATE_SHA:head,MEL_GITHUB_BRANCH:'candidate/mel-clean-autonomy'});
 // Keep the production prerequisite check. The isolated roadmap first lacks both proofs.
 await tick();
 assert.equal((await read()).status,'QUEUED');
 assert.equal(f.dispatches(),1);
 roadmap.push(...item.depends_on.map(id=>({id,title:id,status:'DONE_VERIFIED',depends_on:[]})));
 assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
 assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
 const reviewed=await read();
 if(stage==='roadmap-goal'){
  const spec=reviewed.result_json.teacher_bridge.request.spec;
  assert.equal(spec.local_roadmap_format,'implement-fields-v1');
  assert.equal(spec.objective,f.job.goal);
 }
 assert.equal(reviewed.result_json.autonomy_queue_pass.passive,false);
 assert.equal(f.dispatches(),2);
 if(stage!=='approved'){
  await completedPlans({...f,control:next},reviewed,stage==='resumed-expiry'?'next-expired':'next');
  if(stage==='mixed-tampered')await f.db.prepare("UPDATE computer_commands SET error_code='ALTERED' WHERE id='planned-1'").run();
  if(stage==='failed-tampered')await f.db.prepare("UPDATE computer_commands SET error_code='ALTERED' WHERE id='failed-plan-1'").run();
  if(stage==='tampered')await f.db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id='planned-0'").run();
 }
 const prior=await read();
 head='9'.repeat(40);
 const now=Math.max(Date.now(),next.owner_control_version+1);
 const control={...next,owner_control_version:now,launch_approved_sha:head,updated_at:now};
 if(stage.startsWith('cpu-delivery')){
  Object.assign(f.env,{MEL_MAX2_LOCAL_PUBLICATION_ENABLED:'OWNER_SIGNED_CANDIDATE',MEL_TEACHER_BRANCH:'candidate/mel-clean-autonomy'});
  control.max_remembered=true;control.source='owner-release-command';control.reason='owner-delivery-17';
  control.max2_continuity={schema:'mel.max2.continuity/v1',ownerVersion:now,decisionAt:now,deliveryRun:17,policy:f.policy};
 }
 control.max2_one_click_intent=makeMax2OneClickIntent(f.policy,control,now);
 if(stage==='stop'){control.paused=true;control.owner_stopped=true;}
 await f.db.prepare("UPDATE dev_bridge_state SET status=?,last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'")
  .bind(stage==='stop'?'PAUSED':'MAX_AUTONOMY',now,JSON.stringify(control)).run();
 Object.assign(f.env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
 if(stage==='stop'||stage==='tampered'||stage==='failed-tampered'||stage==='mixed-tampered'){
  const repo=f.canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:now});
  const result=await retireStaleMax2LocalTeacherApproval({env:f.env,job:prior,repository:repo,runtimeLeaseOwner:f.lease});
  assert.equal(result,null);
  assert.deepEqual(await read(),prior);
  assert.equal(f.dispatches(),2);
  return;
 }
 assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
 const resumed=await read();
 assert.equal(resumed.status,'PLANNING');
 assert.deepEqual(resumed.result_json.autonomy_queue_pass,reviewed.result_json.autonomy_queue_pass);
 const archives=resumed.result_json.max2_local_planning_archive;
 assert.equal(archives.length,stage==='approved'?1:2);
 if(stage==='resumed-expiry')assert.equal(archives[1].proofs[1].expiredBeforeClaim,true);
 assert.deepEqual(archives[0],job.result_json.max2_local_planning_archive[0]);
 if(stage==='mixed-planned')assert.equal(archives[0].schema,'mel.max2.interrupted-pair-archive/v1');
 if(stage==='failed-then-planned')assert.equal(archives[0].schema,'mel.max2.failed-planning-archive/v1');
 if(stage==='planned'||stage==='failed-then-planned')assert.deepEqual(archives[1].workDag,prior.result_json.work_dag);
 assert.deepEqual(resumed.result_json.max2_local_teacher_receipts,prior.result_json.max2_local_teacher_receipts);
 assert.equal(f.dispatches(),2);
 assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
 assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
 const fresh=await read();
 assert.equal(fresh.result_json.teacher_bridge.request.target_sha,head);
 assert.notEqual(fresh.result_json.teacher_bridge.request.request_id,prior.result_json.teacher_bridge.request.request_id);
 const result=await consumeMax2OneClickIntent({env:f.env,job:fresh,runtimeLeaseOwner:f.lease,fetchImpl});
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(f.dispatches(),3);
 assert.equal(fresh.result_json.implementation_proposal,undefined);
 if(stage.startsWith('cpu-delivery-incomplete')){
  const {checkIncomplete}=await import('../helpers/max2-incomplete-code.mjs');
  return checkIncomplete({f,tick,read,stage,move:sha=>{head=sha;}});
 }
 if(stage.startsWith('cpu-delivery'))return checkTestBridge({f,tick,read,heartbeat:stage.endsWith('heartbeat')?
  async()=>{const {runAutonomyRuntimeTick:heartbeat}=await import('../../src/evolution/autonomy-runtime.js');
   return heartbeat(f.env,{repository:f.canonical,epochMs:0,fetchImpl,roadmap});}:null});
 if(cpu)await checkCpuPlanRecovery({f,tick,read,stage});
},{runtimeGenerated:true,correctedPrompt:true,paired:true,pairedId:'MEL-UI-AUDIT-03',planningVersion:6,
 pairedMission:stage==='roadmap-goal'||stage.startsWith('cpu-'),planningCpu:stage.startsWith('cpu-delivery-incomplete')?'incomplete':stage.startsWith('cpu-delivery')?'delivery':stage.startsWith('cpu-expiry')?'expiry':stage.startsWith('cpu-deadline')?'deadline':stage.startsWith('cpu-'),
 claimAudit:stage!=='roadmap-goal'?null:async ({db,matches})=>{
  const {id,goal}=await db.prepare("SELECT id,goal FROM dev_jobs WHERE status='WAITING_TEACHER'").first();
  await db.prepare('UPDATE dev_jobs SET goal=? WHERE id=?').bind(goal+' changed',id).run();
  assert.ok(!await matches(),'a changed goal cannot claim the original command');
  await db.prepare('UPDATE dev_jobs SET goal=? WHERE id=?').bind(goal,id).run();
  assert.ok(await matches());
 }}));

for(const [planningVersion,variant] of [[5,'ok'],[7,'ok'],[7,'missingMode']])
 test('exact proof mission preserves incomplete first plan V'+planningVersion+' '+variant,()=>fixture(async f=>{
  const {out,job}=await rotatedApproval(f,{mutate:async(f,j)=>failedPlan(f,j,variant)});
  if(variant==='ok'){
   assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
   assert.equal(job.status,'QUEUED');
   assert.equal(job.result_json.max2_local_planning_archive[0].proof.errorCode,'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE');
  }else{
   assert.equal(out,null);
   assert.equal(job.status,'TEACHER_APPROVED');
   assert.ok(job.result_json.work_dag);
  }
  assert.equal(f.dispatches(),1);
 },{proofTask:true,runtimeGenerated:true,correctedPrompt:true,planningVersion}));

import {verifyRejectedRepairQuarantine} from '../helpers/max2-rejected-repair.mjs';
for(const [rotate,code,badPlan,throughCode] of [
 [false,'MAX2_LOCAL_TERMINAL_FAILURE','REJECT'],
 [true,'MAX2_LOCAL_TERMINAL_FAILURE','SIGNED_ROTATE'],
 [true,'MAX2_LOCAL_TERMINAL_FAILURE'],[true,'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED'],
 [false,'MAX2_LOCAL_TERMINAL_FAILURE'],[false,'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED'],
 [false,'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','PATH'],[false,'MAX2_LOCAL_TERMINAL_FAILURE','FIRST'],
 [false,'MAX2_LOCAL_TERMINAL_FAILURE','TEXT'],[false,'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','TEXT'],
 [false,'MAX2_LOCAL_TERMINAL_FAILURE','TRANSPORT_BEFORE_REVIEW'],[false,'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','TRANSPORT_BEFORE_GRANT'],
 [false,'MAX2_LOCAL_TERMINAL_FAILURE','MIGRATE'],[false,'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','TAMPER'],
 [false,'MAX2_LOCAL_TERMINAL_FAILURE','ASK'],[false,'MAX2_LOCAL_TERMINAL_FAILURE','REVISE'],[false,'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','REVISE'],
 ...['EXHAUST','EXHAUST_CPU','EXHAUST_CPU_TICKS','EXHAUST_CPU_EARLY','EXHAUST_CPU_RACE','EXHAUST_CPU_STOP','EXHAUST_AGAIN','EXHAUST_DISABLED','EXHAUST_PROOF','EXHAUST_LEDGER','EXHAUST_STOP','EXHAUST_ROTATED','EXHAUST_RACE','EXHAUST_PARALLEL','EXHAUST_DRIFT','EXHAUST_DRIFT_PROOF','EXHAUST_DRIFT_WAIT','EXHAUST_DRIFT_BUSY','EXHAUST_DRIFT_PREVIEW'].map(key=>[false,'MAX2_LOCAL_TERMINAL_FAILURE',key]),
 ...pairCases,
 [false,'MAX2_LOCAL_TERMINAL_FAILURE','CANDIDATE_AHEAD'],[false,'MAX2_LOCAL_TERMINAL_FAILURE','SIGNED_ROADMAP'],
 ...['ROLL','STOP','GAP','COMMAND'].map(m=>[false,'MAX2_LOCAL_TERMINAL_FAILURE','HISTORY_'+m]),
 ...['ROTATE','STOP','RACE','RETURN','OFFLINE'].map(m=>[false,'MAX2_LOCAL_TERMINAL_FAILURE','APPROVED_HEAD_'+m]),
 [false,'MAX2_LOCAL_TERMINAL_FAILURE','TEMPLATE'],[false,'MAX2_LOCAL_TERMINAL_FAILURE','TEMPLATE',true],
 [false,'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','ORDER'],[false,'MAX2_LOCAL_TERMINAL_FAILURE','ALTER']])
test('heartbeat admits a single verified CORE incident '+(badPlan==='REJECT'?'and quarantines a refusal ':badPlan==='SIGNED_ROTATE'?'and queues it after release ':badPlan==='SIGNED_ROADMAP'?'behind the roadmap ':rotate?'and keeps its slot through a release ':'and prepares local code ')+code+(badPlan?' '+badPlan:'')+(throughCode?' through package':''),()=>fixture(async f=>{
 const {admitCoreRepair,verifiedCoreRepair}=await import('../../src/evolution/core-repair.js');
 const {recordAutonomyProgressWatchdog}=await import('../../src/evolution/autonomy-progress-watchdog.js');
 const {AutonomySupervisor}=await import('../../src/evolution/autonomy-supervisor.js');
 const opts={env:f.env,workerSha:f.env.MEL_DEPLOYED_GIT_SHA,owner:f.lease,version:f.control.owner_control_version};
 const {env,db,control}=f;
 env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
 control.source='owner-release-command';control.reason='owner-candidate-package-17';
 control.max2_candidate_authorization={schema:'mel.max2.owner-candidate-package/v1',run:17,workerSha:opts.workerSha,
  ownerControlVersion:control.owner_control_version,launchGateDigest:control.launch_gate_digest};
 await db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(JSON.stringify(control)).run();
 Object.assign(f.env,{MEL_GITHUB_BRANCH:'candidate/mel-clean-autonomy',MEL_TEACHER_BRANCH:'candidate/mel-clean-autonomy'});
 for(let i=0;i<5;i++){
  const report=await recordAutonomyProgressWatchdog(f.db,{max2:{kind:'WAIT',code},
   progress:{job_id:f.job.id,job_status:'TEACHER_APPROVED',waiting_external:true,work_remaining:true,block_reason:code}},
   {maxAutonomy:true});
  if(i===4||code==='MAX2_LOCAL_TERMINAL_FAILURE')assert.equal(report.coordination.repair_recorded,true);
 }
 const ledger=()=>f.db.prepare("SELECT count,status,job_id FROM mel_error_ledger WHERE source='max2/local'").first();
 assert.equal((await ledger()).count,1);
 assert.equal(await admitCoreRepair({...opts,owner:'not-the-owner'}),'NOT_AUTHORIZED');
 assert.equal(await admitCoreRepair({...opts,signal:AbortSignal.abort()}),'NOT_AUTHORIZED');
 assert.equal(await admitCoreRepair({...opts,workerSha:'f'.repeat(40)}),'NOT_AUTHORIZED');
 assert.equal(await admitCoreRepair(opts),'PENDING');
 assert.equal((await ledger()).status,'OPEN');
 await f.canonical.update(f.job.id,{status:'FAILED'},{expected:f.job});
 await Promise.all([admitCoreRepair(opts),admitCoreRepair(opts)]);
 const link=await ledger();
 assert.equal(link.status,'QUEUED');
 const fresh=await f.canonical.get(link.job_id);
 assert.equal(fresh.status,'QUEUED');assert.equal(await verifiedCoreRepair(f.db,fresh),true);
 assert.equal(await verifiedCoreRepair(f.db,{...fresh,goal:'replace'}),false);
 assert.equal(await admitCoreRepair(opts),'NO_PENDING_REPAIR');
 assert.equal((await f.db.prepare("SELECT COUNT(*) n FROM dev_jobs WHERE id LIKE 'error-ledger-%'").first()).n,1);
 if(badPlan==='SIGNED_ROADMAP'){
  delete control.max2_candidate_authorization;
  control.reason='owner-delivery-17';
  control.max2_continuity={schema:'mel.max2.continuity/v1',ownerVersion:opts.version,decisionAt:opts.version,deliveryRun:17,policy:f.policy};
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(JSON.stringify(control)).run();
  const roadmap=[{id:'GEN2-17',title:'Another',status:'PLANNED',priority:'P0',depends_on:[]}];
  const result=await new AutonomySupervisor({repository:f.repository,roadmap}).ensureNextJob();
  assert.equal(result.job?.optional_context?.roadmap_id,'GEN2-17',JSON.stringify(result.external_progress));
  const lower=await f.canonical.get(fresh.id);
  assert.equal(lower.status,'WAITING_DEPENDENCY');
  assert.equal(lower.result_json.dependency_wait.reason,'ROADMAP_PRIORITY_ABSOLUTE');
  assert.equal(f.dispatches(),0);
  return;
 }
 const picked=await new AutonomySupervisor({repository:f.repository,roadmap:[{id:'GEN2-17',title:'Another',status:'PLANNED',priority:'P0',depends_on:[]}]}).ensureNextJob();
 assert.equal(picked.job?.id,fresh.id,JSON.stringify(picked.external_progress));
 assert.equal(f.dispatches(),0);
 const {runAutonomyRuntimeTick}=await import('../../src/evolution/autonomy-runtime-core.js');
 const {readFileSync}=await import('node:fs');
 const inspected=[];let moved=false,headReads=0,onHead=null;
 const fetchImpl=async input=>{
  const url=String(input);
  if(url.includes('/git/ref/heads/')){
   headReads++;
   if(onHead)await onHead();
   if(moved===true)return Response.json({object:{sha:'a'.repeat(40)}});
  }
  if(moved==='offline')return new Response('',{status:503});
  if(url.includes('/git/ref/heads/')||url.includes('/commits/'))return Response.json({object:{sha:opts.workerSha},sha:opts.workerSha});
  const path=fresh.optional_context.inspection_paths.find(p=>url.endsWith('/contents/'+p+'?ref='+opts.workerSha));
  if(!path){
    const p=new URL(url).pathname.split('/contents/')[1];
    if((throughCode||badPlan?.startsWith('PAIR_YIELD_'))&&p&&/^(src|tests)\/[a-zA-Z0-9._\/-]+$/.test(p)&&!p.includes('..')&&url.endsWith('?ref='+opts.workerSha)){
      const content=readFileSync(p);
      return Response.json({type:'file',path:p,sha:'a'.repeat(40),size:content.length,encoding:'base64',content:content.toString('base64')});
    }
    return new Response('',{status:404});
  }
  inspected.push(path);
  return Response.json({type:'file',sha:'f'.repeat(40),content:readFileSync(path).toString('base64')});
 };
 const tick=()=>runAutonomyRuntimeTick(f.env,{repository:f.repository,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,roadmap:[{id:'GEN2-17',status:'PLANNED',title:'Another',priority:'P0'}]});
 if(badPlan==='EXHAUST_DRIFT_PREVIEW'||badPlan==='CANDIDATE_AHEAD')opts.workerSha='9'.repeat(40);
 const step=await tick();
 assert.equal(step.max2?.kind,'TEACHER_REQUEST_QUEUED',JSON.stringify(step.max2||step.progress));
 assert.ok(inspected.includes(code==='MAX2_LOCAL_TERMINAL_FAILURE'?'src/evolution/max2-local-step.js':'src/evolution/max2-local-teacher-review.js'));
 f.expectReceiptFor(fresh.id);
 if(badPlan==='EXHAUST_DRIFT_PREVIEW'){
  // Planning-only reviews can still inspect an ahead-of-Worker revision.
  // Preserve the historical mixed pair for the signed release below.
  const planning={...control,reason:'owner-local-planning-17'};
  delete planning.max2_candidate_authorization;
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id='mel-autonomy-control'")
   .bind(JSON.stringify(planning)).run();
 }
 if(badPlan==='CANDIDATE_AHEAD')return awaitCandidateRelease({f,fresh,tick,control,opts});
 if(badPlan?.startsWith('TRANSPORT_')){
  const read=()=>f.canonical.get(fresh.id);
  const control=async()=>JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
  if(badPlan==='TRANSPORT_BEFORE_GRANT')assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
  const initial=(await read()).result_json,previous=initial.teacher_bridge.request,sent=f.dispatches(),before=await control();
  assert.equal(previous.spec.local_incident_plan,'implement-v1');
  assert.ok(before.max2_one_click_intent);
  await db.prepare("UPDATE computer_devices SET metadata=json_remove(metadata,'$.max2_structured_plan_contract') WHERE id='pc-1'").run();
  const next=await tick();
  assert.equal(next.max2?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(next.max2));
  assert.equal(next.max2.code,'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED');
  const held=await read(),r=held.result_json;
  assert.equal(held.status,'PLANNING');
  assert.equal(r.teacher_bridge,null);
  assert.equal(r.teacher_bridge_history.at(-1).stale_reason,'TEACHER_PLAN_TRANSPORT_CHANGED');
  assert.deepEqual(r.teacher_bridge_history.at(-1).request,previous);
  assert.deepEqual(r.max2_local_teacher_receipts,initial.max2_local_teacher_receipts);
  assert.equal(f.dispatches(),sent);
  assert.deepEqual((await control()).max2_one_click_intent,before.max2_one_click_intent);
  assert.ok(!(await control()).max2_cutover);
  const queued=await tick();
  assert.equal(queued.max2?.kind,'TEACHER_REQUEST_QUEUED',JSON.stringify(queued.max2||queued.progress));
  const updated=(await read()).result_json.teacher_bridge.request;
  assert.notEqual(updated.request_id,previous.request_id);
  assert.equal(updated.spec.local_incident_plan,'bounded-text-v1');
  assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
  assert.equal(f.dispatches(),sent+1);
  assert.equal((await tick()).max2?.kind,'MAX2_DAG_PREPARED');
  assert.equal((await control()).max2_cutover.teacherRequestId,updated.request_id);
  assert.equal((await tick()).max2.kind,'MAX2_DAG_STEP_PERSISTED');
  assert.equal((await tick()).max2.code,'MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED');
  assert.equal((await tick()).max2.kind,'MAX2_IMPLEMENTATION_PREPARED');
  assert.equal((await read()).result_json.max2_implementation_intent.executionPolicy,'LOCAL_ONLY');
  assert.equal(f.dispatches(),sent+3);
  return;
 }
 if(badPlan==='EXHAUST_CPU_TICKS')return reviewAfterCpuStops({f,fresh,tick,pressureMode,sampleCpu});
 if(badPlan?.startsWith('EXHAUST')){
  const read=()=>f.canonical.get(fresh.id);
  for(let i=0;i<2;i++){
   const attempt=await tick();
   assert.equal(attempt.max2?.kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
   assert.equal(attempt.advanced,false);
   assert.equal(attempt.progress.waiting_external,true);
   assert.equal(attempt.progress.block_reason,'MAX2_LOCAL_TEACHER_RETRY_READY');
  }
  const held=await tick();
  assert.equal(held.max2.code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT',JSON.stringify(held.max2));
  assert.equal(f.dispatches(),3);
  if(badPlan==='EXHAUST_CPU_EARLY'){
   const previous=await read(),result=structuredClone(previous.result_json);
   const item=result.max2_local_teacher_retry_archive[0];
   item.proof.errorCode=cpuGuard;
   await db.prepare("UPDATE computer_commands SET error_code=?,result_json=? WHERE id=?")
    .bind(cpuGuard,'{"outputs":[]}',item.receipt.commandId).run();
   await f.canonical.update(fresh.id,{result_json:result},{expected:previous});
  }
  const old=await read(),r=old.result_json,archive=r.max2_local_teacher_retry_archive;
  assert.equal(archive.length,2);
  assert.equal(r.max2_local_teacher_receipts.length,1);
  if(badPlan!=='EXHAUST_DISABLED')env.MEL_MAX2_TEACHER_PARK_EXHAUSTED='PINNED_INCOMPLETE';
  if(badPlan.startsWith('EXHAUST_CPU'))return checkCpuRecovery({f,badPlan,old,read,fetchImpl,pressureMode,sampleCpu,
   whenHead:callback=>{onHead=callback;}});
  if(badPlan==='EXHAUST_PROOF')
   await db.prepare("UPDATE computer_commands SET error_code='OTHER' WHERE id=?").bind(archive[0].receipt.commandId).run();
  if(badPlan==='EXHAUST_LEDGER')
   await db.prepare("UPDATE mel_error_ledger SET repairs=repairs+1 WHERE job_id=?").bind(fresh.id).run();
  if(badPlan==='EXHAUST_STOP')
   await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.paused',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
  const drift=badPlan.startsWith('EXHAUST_DRIFT');
  if(drift){
   opts.workerSha='e'.repeat(40);
   assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
   assert.equal((await read()).result_json.teacher_bridge_history.at(-1).stale_reason,'CANDIDATE_SHA_DRIFT');
   assert.equal(f.dispatches(),3);
   if(badPlan==='EXHAUST_DRIFT_PROOF')
    await db.prepare("UPDATE computer_commands SET error_code='OTHER' WHERE id=?").bind(archive[1].receipt.commandId).run();
  }
  if(badPlan==='EXHAUST_DRIFT_WAIT'){
   const queued=await read();
   assert.equal(queued.status,'QUEUED');
   await f.canonical.update(fresh.id,{status:'WAITING_DEPENDENCY',result_json:{...queued.result_json,
    dependency_wait:{previous_status:'QUEUED',reason:'ROADMAP_PRIORITY_ABSOLUTE',prerequisites:['GEN2-17']}}},{expected:queued});
  }
  if(badPlan==='EXHAUST_ROTATED'||drift){
   const now=Date.now(),head='e'.repeat(40);
   const release={...control,reason:'owner-candidate-package-28',updated_at:now,owner_control_version:now,launch_approved_sha:head,
    max2_candidate_authorization:{...control.max2_candidate_authorization,run:28,workerSha:head,ownerControlVersion:now}};
   release.max2_one_click_intent=makeMax2OneClickIntent(f.policy,release,now);
   await db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(now,JSON.stringify(release)).run();
   Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
   opts.workerSha=head;
  }
  const cycle=()=>runAutonomyRuntimeTick(env,{repository:f.canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,
   roadmap:[{id:'GEN2-17',status:'PLANNED',title:'Another',priority:'P0'}]});
  if(drift){
   const before=await read();
   if(['EXHAUST_DRIFT_BUSY','EXHAUST_DRIFT_PROOF'].includes(badPlan)){
    if(badPlan==='EXHAUST_DRIFT_BUSY')await db.prepare("UPDATE dev_jobs SET status='PLANNING' WHERE id=?").bind(f.job.id).run();
    const {reinspectExhaustedCoreTeacher}=await import('../../src/evolution/max2-resume-parked-teacher.js');
    assert.equal(await reinspectExhaustedCoreTeacher({env,job:before,runtimeLeaseOwner:f.lease,fetchImpl}),null);
    assert.deepEqual(await read(),before);
    return;
   }
   const reopened=await runAutonomyRuntimeTick(env,{maxAutonomy:true,repository:f.canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,
     roadmap:[{id:'GEN2-17',status:'PLANNED',title:'Another',priority:'P0'}]});
   assert.equal(reopened.max2?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(reopened.max2||reopened.progress));
   const resumed=await read();
   assert.equal(resumed.status,'PLANNING');
   assert.equal(resumed.result_json.dependency_wait,undefined);
   assert.equal(resumed.result_json.autonomy_queue_pass.passive,false);
   assert.deepEqual(resumed.result_json.teacher_bridge_history,before.result_json.teacher_bridge_history);
   assert.deepEqual(resumed.result_json.max2_local_teacher_retry_archive,archive);
   const inspectedAgain=await cycle();
   assert.equal(inspectedAgain.max2?.kind,'TEACHER_REQUEST_QUEUED',JSON.stringify(inspectedAgain.max2||inspectedAgain.progress));
   const b=(await read()).result_json.teacher_bridge;
   assert.equal(b.request.target_sha,opts.workerSha);
   assert.equal(b.request.spec.local_teacher_reinspection,'compact-feedback-v1');
   assert.equal(f.dispatches(),3);
   return;
  }
  if(badPlan==='EXHAUST_PARALLEL'){
   const {reinspectExhaustedCoreTeacher}=await import('../../src/evolution/max2-resume-parked-teacher.js');
   const results=await Promise.all(Array.from({length:8},()=>reinspectExhaustedCoreTeacher({env,job:old,runtimeLeaseOwner:f.lease,fetchImpl})));
   assert.equal(results.filter(a=>a?.advanced).length,1);
   const saved=await read();
   assert.equal(saved.status,'PLANNING');
   assert.equal(saved.result_json.teacher_bridge_history.length,(r.teacher_bridge_history?.length||0)+1);
   assert.equal(f.dispatches(),3);
   return;
  }
  if(badPlan==='EXHAUST_RACE'){
   onHead=async()=>{
    onHead=null;
    await db.prepare("UPDATE computer_commands SET error_code='CHANGED' WHERE id=?").bind(archive[1].receipt.commandId).run();
   };
  }
  if(badPlan==='EXHAUST_LEDGER'){
   const {reinspectExhaustedCoreTeacher}=await import('../../src/evolution/max2-resume-parked-teacher.js');
   assert.equal(await reinspectExhaustedCoreTeacher({env,job:old,runtimeLeaseOwner:f.lease,fetchImpl}),null);
   assert.deepEqual(await read(),old);assert.equal(f.dispatches(),3);
   return;
  }
  const result=await cycle();
  if(!['EXHAUST','EXHAUST_ROTATED','EXHAUST_AGAIN'].includes(badPlan)){
   assert.equal(f.dispatches(),3);
   assert.deepEqual(await read(),old);
   return;
  }
  assert.equal(result.max2?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(result.max2||result.progress));
  const next=await read(),j=next.result_json;
  assert.equal(next.status,'PLANNING');
  assert.equal(j.teacher_bridge,null);
  assert.deepEqual(j.teacher_bridge_history.at(-1).request,r.teacher_bridge.request);
  assert.equal(j.teacher_reinspection.strategy,'compact-feedback-v1');
  assert.deepEqual(j.max2_local_teacher_retry_archive,archive);
  assert.deepEqual(j.max2_local_teacher_receipts,r.max2_local_teacher_receipts);
  assert.equal(f.dispatches(),3);
  assert.equal((await cycle()).max2?.kind,'TEACHER_REQUEST_QUEUED');
  const compact=await read();
  assert.equal(compact.result_json.teacher_bridge.request.spec.local_teacher_reinspection,'compact-feedback-v1');
  assert.notEqual(compact.result_json.teacher_bridge.request.request_id,r.teacher_bridge.request.request_id);
  assert.notEqual(buildLocalTeacherMessages(old)[0].content,buildLocalTeacherMessages(compact)[0].content);
  assert.equal(f.dispatches(),3);
  if(badPlan==='EXHAUST_AGAIN'){
   for(let i=0;i<2;i++)assert.equal((await cycle()).max2?.kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
   for(let i=0;i<5;i++)assert.equal((await cycle()).max2?.code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
   assert.equal(f.dispatches(),6);
   return;
  }
  assert.equal((await cycle()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
  assert.equal((await read()).status,'TEACHER_APPROVED');
  assert.equal(f.dispatches(),4);
  assert.equal((await cycle()).max2?.kind,'MAX2_DAG_PREPARED');
  return;
 }
 const review=await tick();
 assert.equal(review.max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(review.max2||review.progress));
 assert.equal(f.dispatches(),1);
 const approved=await f.canonical.get(link.job_id);
 if(badPlan?.startsWith('PAIR_'))return afterPair({f,badPlan,approved,opts,tick,fetchImpl});
 if(badPlan?.startsWith('HISTORY_'))return fullTeacherHistory({scenario:badPlan,f,approved,control,tick,opts});
 if(badPlan?.startsWith('APPROVED_HEAD_'))return changedAfterApproval({scenario:badPlan,f,approved,control,tick,opts,
  move:v=>{moved=v;},interleave:callback=>{onHead=callback;}});
 if(badPlan==='REJECT')return verifyRejectedRepairQuarantine(f,approved);
 if(badPlan==='ASK'){
  assert.equal(review.progress.active_jobs,1);
  assert.equal(review.progress.block_reason,'MAX2_LOCAL_TEACHER_REVISION_REQUIRED');
  assert.equal(review.advanced,false);
  assert.equal(approved.status,'PLANNING');
  assert.equal(approved.result_json.teacher_bridge,null);
  assert.equal(approved.result_json.last_teacher_review.verdict,'NEEDS_CHANGES');
  const stored=approved.result_json.max2_local_teacher_receipts;
  assert.equal(stored.length,1);
  assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
  const revised=await f.canonical.get(link.job_id);
  assert.equal(revised.status,'WAITING_TEACHER');
  assert.equal(revised.result_json.teacher_bridge.request.spec.teacher_revision.feedback,approved.result_json.last_teacher_review.feedback);
  assert.notEqual(revised.result_json.teacher_bridge.request.request_id,stored[0].requestId);
  assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
  const learned=await f.canonical.get(link.job_id);
  assert.equal(learned.status,'TEACHER_APPROVED');
  assert.deepEqual(learned.result_json.max2_local_teacher_receipts.slice(0,1),stored);
  assert.equal(f.dispatches(),2);
  return;
 }
 assert.equal(approved.status,'TEACHER_APPROVED');
 if(rotate){
  if(badPlan==='SIGNED_ROTATE')await checkpointBeforeDispatch(f,approved,'prepared');
  const now=Date.now(),head='7'.repeat(40);
  const next={...control,updated_at:now,owner_control_version:now,launch_approved_sha:head,
   max2_candidate_authorization:{...control.max2_candidate_authorization,run:18,workerSha:head,ownerControlVersion:now}};
  if(badPlan==='SIGNED_ROTATE'){
   next.reason='owner-delivery-17';
   delete next.max2_candidate_authorization;
   next.max2_continuity={schema:'mel.max2.continuity/v1',ownerVersion:now,decisionAt:now,deliveryRun:17,policy:f.policy};
  }
  next.max2_one_click_intent=makeMax2OneClickIntent(f.policy,next,now);
  await db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'")
   .bind(now,JSON.stringify(next)).run();
  Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
  opts.workerSha=head;
  const afterRelease=()=>runAutonomyRuntimeTick(env,{repository:f.canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,
   roadmap:[{id:'GEN2-17',status:'PLANNED',title:'Another',priority:'P0'}]});
  assert.equal((await afterRelease()).max2?.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
  const held=await f.canonical.get(link.job_id);
  assert.equal(held.status,badPlan==='SIGNED_ROTATE'?'QUEUED':'PLANNING');
  assert.equal(held.result_json.teacher_bridge,null);
  assert.deepEqual(held.result_json.max2_local_teacher_receipts,approved.result_json.max2_local_teacher_receipts);
  assert.equal(held.result_json.teacher_bridge_history.at(-1).request.request_id,approved.result_json.teacher_bridge.request.request_id);
  if(badPlan==='SIGNED_ROTATE'){
   assert.equal(held.result_json.work_dag,null);
   assert.equal(f.dispatches(),1);
   return;
  }
  assert.equal((await afterRelease()).max2?.kind,'TEACHER_REQUEST_QUEUED');
  const pending=await f.canonical.get(link.job_id);
  assert.equal(pending.status,'WAITING_TEACHER');
  assert.equal(pending.result_json.teacher_bridge.request.target_sha,head);
  assert.equal(pending.result_json.teacher_bridge.request.spec.local_planning_prompt_version,6);
  assert.notEqual(pending.result_json.teacher_bridge.request.request_id,approved.result_json.teacher_bridge.request.request_id);
  assert.equal(f.dispatches(),1);
  return;
 }
 const {incidentPlanningScope}=await import('../../src/evolution/core-repair.js');
 const {max2PlanningSchemaMode,isBoundedIncidentPlan}=await import('../../src/evolution/max2-local-plan-json.js');
 assert.equal(max2PlanningSchemaMode(approved,6),badPlan==='TEXT'?undefined:'implement-v1');
 assert.equal(approved.result_json.teacher_bridge.request.spec.local_incident_plan,badPlan==='TEXT'?'bounded-text-v1':'implement-v1');
 const old=structuredClone(approved);
 delete old.result_json.teacher_bridge.request.spec.local_incident_plan;
 assert.equal(max2PlanningSchemaMode(old,6),undefined);
 assert.equal(isBoundedIncidentPlan({...approved,optional_context:{...approved.optional_context,source:'owner-chat'}}),false);
 const scope=value=>incidentPlanningScope(f.db,value);
 const original=approved.optional_context;
 assert.deepEqual(await scope(approved),{query:code,paths:original.inspection_paths});
 for(const change of [{request_key:'forged'},{inspection_paths:['src/index.js']},{source:'owner-chat'},
   {zero_added_cost:false},{candidate_branch_only:false},{roadmap_id:'GEN2-22'},{rule:'other'}]){
  assert.equal(await scope({...approved,optional_context:{...original,...change}}),null);
 }
 assert.equal(await scope({...approved,goal:'replace'}),null);
 const unreviewed=structuredClone(approved);
 unreviewed.result_json.teacher_bridge.evidence.inspection_files=['src/index.js'];
 assert.equal(await scope(unreviewed),null);
 await f.db.prepare('UPDATE mel_error_ledger SET repairs=repairs+1 WHERE job_id=?').bind(approved.id).run();
 assert.equal(await scope(approved),null);
 await f.db.prepare('UPDATE mel_error_ledger SET repairs=repairs-1 WHERE job_id=?').bind(approved.id).run();
 const start=inspected.length;
 const next=await tick();
 assert.equal(next.max2?.kind,'MAX2_DAG_PREPARED',JSON.stringify(next.max2||next.progress));
 const spec=approved.result_json.teacher_bridge.request.spec;
 assert.equal(spec.local_planning_prompt_version,6);
 assert.equal(spec.local_coder_prompt_version,2);
 assert.deepEqual(inspected.slice(start),spec.local_focus.ranges.map(r=>r.path));
 const updated=await f.canonical.get(link.job_id);
 assert.ok(updated.result_json.work_dag,'a linked repair reaches local planning without a roadmap id');
 assert.equal(updated.optional_context.roadmap_id,null);
 assert.equal(updated.result_json.work_dag.nodes.length,2);
 assert.ok(updated.result_json.work_dag.nodes.every(n=>n.payload.modelDigest&&n.payload.deviceId));
 assert.equal(f.dispatches(),1);
 assert.equal((await tick()).max2.kind,'MAX2_DAG_STEP_PERSISTED');
 if(['MIGRATE','TAMPER','REVISE','ALTER','ORDER','TEMPLATE'].includes(badPlan)){
  const read=()=>f.canonical.get(link.job_id);
  const cycle=()=>runAutonomyRuntimeTick(env,{repository:f.canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,
   roadmap:[{id:'GEN2-17',status:'PLANNED',title:'Another',priority:'P0'}]});
  const expect=async kind=>{
   const out=await cycle();
   assert.equal(out.max2?.kind,kind,JSON.stringify(out.max2||out.progress));
  };
  const rotateGrant=async(n)=>{
   const now=Date.now(),head=String(n).repeat(40);
   const release={...control,reason:'owner-candidate-package-'+(18+n),updated_at:now,owner_control_version:now,launch_approved_sha:head,
    max2_candidate_authorization:{...control.max2_candidate_authorization,run:18+n,workerSha:head,ownerControlVersion:now}};
   release.max2_one_click_intent=makeMax2OneClickIntent(f.policy,release,now);
   await db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(now,JSON.stringify(release)).run();
   Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
   opts.workerSha=head;
   return now;
  };
  assert.equal((await tick()).max2.code,'MAX2_INCIDENT_PLAN_PATH');
  const pair=(await read()).result_json.max2_local_journal;
  assert.equal(pair.length,2);
  await rotateGrant(7);
  await expect('LOCAL_TEACHER_STALE_ARCHIVED');
  await expect('TEACHER_REQUEST_QUEUED');
  await expect('LOCAL_TEACHER_REVIEW_RECORDED');
  await expect('MAX2_DAG_PREPARED');
  await db.prepare("UPDATE computer_devices SET metadata=json_remove(metadata,'$.max2_structured_plan_contract') WHERE id='pc-1'").run();
  const blocked=await cycle();
  assert.equal(blocked.max2?.code,'MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE',JSON.stringify(blocked.max2));
  const held=await read();
  assert.deepEqual(held.result_json.max2_local_journal,[]);
  assert.equal(held.result_json.work_dag.nodes[0].status,'RUNNING');
  assert.equal(f.dispatches(),4);
  const version=await rotateGrant(8);
  if(badPlan==='TAMPER'){
   await db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(pair[0].commandId).run();
   const repo=f.canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:version});
   assert.equal(await retireStaleMax2LocalTeacherApproval({env,job:held,repository:repo,runtimeLeaseOwner:f.lease}),null);
   assert.deepEqual(await read(),held);
   assert.equal(f.dispatches(),4);
   return;
  }
  await expect('LOCAL_TEACHER_STALE_ARCHIVED');
  const archived=await read();
  assert.equal(archived.status,'PLANNING');
  const history=archived.result_json.max2_local_planning_archive;
  assert.equal(history.length,2);
  assert.deepEqual(history[0].localJournal,pair);
  assert.deepEqual(history[1].workDag,held.result_json.work_dag);
  assert.equal(history[1].schema,'mel.max2.unsubmitted-planning-archive/v1');
  assert.deepEqual(archived.result_json.max2_local_teacher_receipts,held.result_json.max2_local_teacher_receipts);
  await expect('TEACHER_REQUEST_QUEUED');
  assert.equal((await read()).result_json.teacher_bridge.request.spec.local_incident_plan,'bounded-text-v1');
  assert.deepEqual((await read()).result_json.teacher_bridge.request.spec.local_incident_questions,['PATH']);
  assert.equal((await read()).result_json.teacher_bridge.request.spec.local_incident_format,'fields-v3');
  assert.match(buildLocalTeacherMessages(await read())[0].content,/Which inspected source path must be copied exactly/);
  await expect('LOCAL_TEACHER_REVIEW_RECORDED');
  await expect('MAX2_DAG_PREPARED');
  await expect('MAX2_DAG_STEP_PERSISTED');
  if(badPlan!=='MIGRATE'){
   for(let n=0;n<2;n++){
    const refusal=await cycle();
    assert.equal(refusal.max2?.code,badPlan==='TEMPLATE'?(throughCode?'MAX2_INCIDENT_PLAN_DECISION_AND_TEMPLATE':'MAX2_INCIDENT_PLAN_TEMPLATE'):'MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY',JSON.stringify(refusal.max2));
    assert.equal(f.dispatches(),7);
   }
   const original=await read();
   assert.equal(original.result_json.implementation_proposal??null,null);
   const currentVersion=await rotateGrant(9);
   if(!['REVISE','TEMPLATE'].includes(badPlan)){
    if(badPlan==='ALTER'){
     await db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(pair[1].commandId).run();
    }else{
     const changed=structuredClone(original.result_json);
     changed.max2_local_planning_archive.reverse();
     await f.canonical.update(original.id,{result_json:changed},{expected:original});
    }
    const snapshot=await read(),repo=f.canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:currentVersion});
    assert.equal(await retireStaleMax2LocalTeacherApproval({env,job:snapshot,repository:repo,runtimeLeaseOwner:f.lease}),null);
    assert.deepEqual(await read(),snapshot);
    assert.equal(f.dispatches(),7);
    return;
   }
   await expect('LOCAL_TEACHER_STALE_ARCHIVED');
   const next=(await read()).result_json;
   assert.equal(next.max2_local_planning_archive.length,3);
   assert.deepEqual(next.max2_local_planning_archive[2].localJournal,original.result_json.max2_local_journal);
   assert.deepEqual(next.max2_local_teacher_receipts,original.result_json.max2_local_teacher_receipts);
   await expect('TEACHER_REQUEST_QUEUED');
   assert.equal((await read()).result_json.teacher_bridge.request.spec.local_incident_format,'fields-v3');
   if(badPlan==='TEMPLATE'){
    assert.deepEqual((await read()).result_json.teacher_bridge.request.spec.local_incident_questions,throughCode?['DECISION','TEMPLATE']:['TEMPLATE']);
    assert.match(buildLocalTeacherMessages(await read())[0].content,/without copying/i);
   }else{
   assert.deepEqual((await read()).result_json.teacher_bridge.request.spec.local_incident_questions,['LENGTH','EMPTY']);
   assert.match(buildLocalTeacherMessages(await read())[0].content,/48-character field limit/);
   }
   await expect('LOCAL_TEACHER_REVIEW_RECORDED');
   await expect('MAX2_DAG_PREPARED');
   await expect('MAX2_DAG_STEP_PERSISTED');
  }
  assert.equal((await cycle()).max2?.code,'MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED');
  await expect('MAX2_IMPLEMENTATION_PREPARED');
  assert.equal(f.dispatches(),badPlan==='MIGRATE'?7:10);
  const ready=(await read()).result_json;
  if(['REVISE','TEMPLATE'].includes(badPlan))assert.equal(ready.implementation_proposal.selected.model,ready.work_dag.nodes[1].payload.model);
  assert.deepEqual(ready.max2_local_planning_archive.slice(0,2),history);
  if(throughCode){
   const built=await cycle();
   assert.equal(built.max2.kind,'MAX2_BRIDGE_PACKAGE_PREPARED',JSON.stringify(built.max2));
   assert.ok(built.advanced&&built.progress.events.includes('BRIDGE_PACKAGE_PREPARED'));
   const saved=await read(),reads=inspected.length,heads=headReads;
   assert.equal(saved.result_json.bridge_preparation.status,'READY');
   assert.equal(saved.result_json.bridge_preparation.production_deploy_allowed,false);
   const waiting=async code=>{
    const result=await cycle();
    assert.equal(result.progress.block_reason,code,JSON.stringify(result.max2));
    assert.equal(result.max2.code,code);
    if(code==='MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED'){
     assert.equal(result.max2.kind,'MAX2_BRIDGE_PACKAGE_PREPARED');
     assert.equal(result.bridge_preparation.status,'READY');
     assert.equal(result.bridge_preparation.reused,true);
    }else{
     assert.equal(result.max2.kind,'WAIT');
     assert.equal(result.bridge_preparation,null);
    }
    assert.equal(result.max2.releaseAuthorized,false);
    assert.equal(result.max2.cloudFallbackAllowed,false);
    assert.equal(result.advanced,false);
    assert.deepEqual(result.progress.events,[]);
    assert.equal(f.dispatches(),11);
   };
   for(let i=0;i<8;i++)await waiting('MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED');
   assert.equal(inspected.length,reads);
   assert.equal(headReads-heads,8);
   assert.deepEqual(await read(),saved);
   moved=true;
   await waiting('TEACHER_APPROVAL_CANDIDATE_SHA_STALE');
   moved='offline';
   await waiting('MAX2_LOCAL_PACKAGE_HEAD_UNCONFIRMED');
   moved=false;
   const commands=saved.result_json.max2_local_journal;
   assert.equal(commands.length,3);
   for(const command of commands){
    const row=await db.prepare('SELECT claimed_at FROM computer_commands WHERE id=?').bind(command.commandId).first();
    onHead=()=>db.prepare('UPDATE computer_commands SET claimed_at=NULL WHERE id=?').bind(command.commandId).run();
    await waiting('MAX2_LOCAL_PUBLICATION_PROOF_INVALID');
    onHead=null;
    await db.prepare('UPDATE computer_commands SET claimed_at=? WHERE id=?').bind(row.claimed_at,command.commandId).run();
   }
   await waiting('MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED');
   assert.deepEqual(await read(),saved);
   onHead=()=>db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.paused',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
   await waiting('MAX2_RUNTIME_AUTHORITY_REQUIRED');
   assert.deepEqual(await read(),saved);
  }
  return;
 }
 if(badPlan==='PATH'){
  const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
  for(let cycle=0;cycle<3;cycle++){
   const rejected=await tick();
   assert.equal(rejected.max2.code,'MAX2_INCIDENT_PLAN_PATH');
   assert.equal(max2Decision(rejected.max2.code).replay,false);
   assert.equal(f.dispatches(),3);
   assert.equal((await f.canonical.get(link.job_id)).result_json.implementation_proposal??null,null);
  }
  return;
 }
 assert.equal((await tick()).max2.code,'MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED');
 const coding=await tick();
 assert.equal(coding.max2.kind,'MAX2_IMPLEMENTATION_PREPARED',JSON.stringify(coding.max2));
 const proposed=await f.canonical.get(link.job_id);
 assert.equal(proposed.result_json.max2_implementation_intent.executionPolicy,'LOCAL_ONLY');
 assert.equal(proposed.result_json.implementation_proposal.roadmap_id,null);
 assert.equal(proposed.result_json.implementation_proposal.consolidation.reuse_search.query,code);
 assert.equal(f.dispatches(),3);
 assert.equal(proposed.result_json.bridge_preparation??null,null);
 if(badPlan==='FIRST')assert.equal(proposed.result_json.implementation_proposal.selected.model,
   proposed.result_json.work_dag.nodes[1].payload.model);
},{runtimeGenerated:true,planningFixture:!/^(?:EXHAUST|HISTORY_|APPROVED_HEAD_)/.test(badPlan),badPlan,throughCode,
 response:badPlan==='REJECT'?{verdict:'REJECT',feedback:'The plan needs an isolated negative regression test.'}:answer}));

const proofSetup={runtimeGenerated:true,correctedPrompt:true,proofTask:true,planningVersion:7};
import {registerUnsubmittedPlanTests} from '../helpers/max2-unsubmitted-plan.mjs';
registerUnsubmittedPlanTests({fixture,proofSetup,rotatedApproval,checkpointBeforeDispatch});
for(const variant of ['prepared','started'])test('rotate an obsolete V7 '+variant+' checkpoint before local submission, preserving Teacher and never replaying',()=>fixture(async f=>{
 let dag;
 const {out,job,old}=await rotatedApproval(f,{mutate:async(f,j)=>{dag=await checkpointBeforeDispatch(f,j,variant);}});
 assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(job.status,'QUEUED');assert.equal(job.result_json.work_dag,null);
 const [a]=job.result_json.max2_local_planning_archive;
 assert.equal(a.schema,'mel.max2.unsubmitted-planning-archive/v1');
 assert.deepEqual(a.workDag,dag);assert.deepEqual(a.localJournal,[]);
 assert.deepEqual(job.result_json.max2_local_teacher_receipts,old.max2_local_teacher_receipts);
 assert.equal(job.result_json.teacher_bridge,null);assert.equal(f.dispatches(),1);
 assert.equal((await f.db.prepare('SELECT count(*) AS n FROM computer_commands').first()).n,1);
},proofSetup));
test('deny ambiguous pre-dispatch recovery, active grant, non-empty evidence or STOP',async()=>{
 for(const variant of ['history','advanced','wrongGrant','model','journal','malformed','command','intent','patch','tamper','stop','active','sameWorker']){
  await fixture(async f=>{
   const {out,job}=await rotatedApproval(f,{mutate:(f,j)=>checkpointBeforeDispatch(f,j,variant),stop:variant==='stop',
    rotate:variant!=='active',sameWorker:variant==='sameWorker'});
   if(variant==='command')assert.equal(out?.code,'MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED');
   else assert.equal(out,null,variant);
   assert.equal(job.status,'TEACHER_APPROVED');assert.ok(job.result_json.work_dag);
   assert.equal(job.result_json.max2_local_planning_archive,undefined);assert.equal(f.dispatches(),1);
  },proofSetup);
 }
});

import {consumeMax2OneClickIntent as consumeLocalScope} from '../../src/evolution/max2-one-click-consumer.js';
import {readMax2OwnerCutover as readLocalScope, verifyMax2BridgeAuthorization as readBridgeScope} from '../../src/evolution/max2-owner-cutover.js';
import {authorizedPackage,candidateLaunch} from '../../src/evolution/max2-candidate-qualification.js';

import {registerProofTransportCases} from '../helpers/max2-local-teacher-transport.mjs';
registerProofTransportCases({fixture,proofSetup,candidate});

import {registerCandidateRenewal} from '../helpers/max2-candidate-renewal.mjs';
registerCandidateRenewal({fixture,makeMax2OneClickIntent,consumeLocalScope,candidateLaunch,proofSetup,readLocalScope,
 tryAcquireAutonomyRuntimeLease,candidate,sha,authorizedPackage,readBridgeScope});

test('a separate historical non-model command cannot monopolize a signed unsubmitted plan',()=>fixture(async f=>{
 const {out,job,old}=await rotatedApproval(f,{mutate:async(f,j)=>{
  const dag=await checkpointBeforeDispatch(f,j,'started');
  await f.db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)')
    .bind('other',f.policy.modelSpecs[0].deviceId,'unrelated',
      JSON.stringify({steps:[{action:'ui.snapshot'}]}),'RUNNING',dag.created_at-3600000).run();
 }});
 assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(job.status,'QUEUED');
 assert.equal(job.result_json.work_dag,null);
 assert.deepEqual(job.result_json.max2_local_teacher_receipts,old.max2_local_teacher_receipts);
 assert.equal(job.result_json.max2_local_planning_archive[0].schema,'mel.max2.unsubmitted-planning-archive/v1');
 assert.equal((await f.db.prepare("SELECT status FROM computer_commands WHERE id='other'").first()).status,'RUNNING');
 assert.equal(f.dispatches(),1);
},proofSetup));

test('live, ambiguous or model activity still holds the plan without replay or approval transfer',async()=>{
 const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
 for(const reason of ['recent','atStart','unknown','invalid','empty','missing-action','model','second-model','pinned','claim','pending','clock','completed-model']){
  await fixture(async f=>{
   const {out,job}=await rotatedApproval(f,{mutate:async(f,j)=>{
    const dag=await checkpointBeforeDispatch(f,j,'started');
    const steps=[{action:'ui.snapshot'}];
    if(reason==='model')steps[0].action='sovereignty.ai.invoke';
    if(reason==='second-model')steps.push({action:'sovereignty.ai.invoke'});
    if(reason==='pinned'||reason==='completed-model')steps[0].payload={model_digest:'x'};
    if(reason==='missing-action')steps[0]={};
    const plan=reason==='invalid'?'{':reason==='empty'?'{}':JSON.stringify({steps});
    const phase=reason==='claim'?'CLAIMED':reason==='pending'?'PENDING':reason==='completed-model'?'SUCCEEDED':'RUNNING';
    const at=reason==='unknown'?0:reason==='clock'?dag.created_at+1800000:reason==='recent'?dag.created_at-3000:
      ['atStart','completed-model'].includes(reason)?dag.created_at:dag.created_at-3600000;
    await f.db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)')
      .bind('other',f.policy.modelSpecs[0].deviceId,'unrelated',plan,phase,at).run();
   }});
   assert.equal(out?.code,'MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED',reason);
   assert.equal(out.advanced,false);assert.equal(out.releaseAuthorized,false);
   assert.equal(max2Decision(out.code).replay,false);
   assert.equal(job.status,'TEACHER_APPROVED');assert.equal(job.result_json.max2_local_planning_archive,undefined);
   assert.equal(f.dispatches(),1);
  },proofSetup);
 }
});

const sharedSlot='companion-ai-prevalidation:remote-receipt';
const sharedState=async db=>JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?').bind(sharedSlot).first()).state_json);
async function interruptedClose(f,j,variant){
 await checkpointBeforeDispatch(f,j,'started');
 const slot=await sharedState(f.db);
 assert.equal(slot.status,'SETTLED');
 const saved=await f.db.prepare('SELECT * FROM computer_commands WHERE id=?').bind(slot.receipt.command_id).first();
 const now=Date.now(),command=crypto.randomUUID(),session=crypto.randomUUID();
 const failed=!['running','unclaimed','reservation'].includes(variant);
 if(variant!=='reservation')await f.db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,error_code) VALUES(?,?,?,?,?,?,?,?,?)')
  .bind(command,saved.device_id,session,saved.plan_json,failed?'FAILED':variant==='running'?'RUNNING':'PENDING',
   now-130000,variant==='unclaimed'?null:now-127000,failed?now-120000:null,failed?'COMPANION_SOVEREIGNTY_TIMEOUT':null).run();
 Object.assign(slot,{status:'PREPARED',session_id:session});
 delete slot.acquisition;delete slot.diagnosis;delete slot.settled_at;
 Object.assign(slot.receipt,{command_id:command,prepared_at:now-130000,deadline_at:now-20000});
 if(variant==='session')slot.session_id=crypto.randomUUID();
 if(variant==='digest')slot.plan_sha256='1'.repeat(64);
 if(variant==='device')slot.receipt.device_id='another-pc';
 if(variant==='reservation'){
  slot.dispatch_phase='RESERVED';delete slot.session_id;delete slot.plan_sha256;
 }
 await f.db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?').bind(JSON.stringify(slot),sharedSlot).run();
 return slot;
}
test('MAX2 reconciles the exact terminal inference without replay, then checks the old plan on the following tick',()=>fixture(async f=>{
 const {out,job,next}=await rotatedApproval(f,{mutate:(f,j)=>interruptedClose(f,j,'terminal')});
 assert.equal(out?.code,'MAX2_LOCAL_RECEIPT_SLOT_RECONCILED');
 const after=await sharedState(f.db);
 assert.equal(after.status,'SETTLED');assert.equal(after.diagnosis.outcome,'FAILED');
 assert.equal(after.diagnosis.replay_safe,false);
 assert.equal(job.status,'TEACHER_APPROVED');assert.ok(job.result_json.work_dag);
 const repository=f.canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:next.owner_control_version});
 const archived=await retireStaleMax2LocalTeacherApproval({env:f.env,job,repository,runtimeLeaseOwner:f.lease});
 assert.equal(archived?.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
 assert.equal(f.dispatches(),1);
 assert.equal((await f.db.prepare('SELECT count(*) n FROM computer_commands').first()).n,2);
},proofSetup));
test('MAX2 cannot settle a reservation, expire a pending command, accept a different binding or ignore STOP',async()=>{
 for(const variant of ['running','unclaimed','reservation','session','digest','device','stop']){
  await fixture(async f=>{
   let before;
   const {out,job}=await rotatedApproval(f,{stop:variant==='stop',mutate:async(f,j)=>{before=await interruptedClose(f,j,variant);}});
   if(variant==='stop')assert.equal(out,null);
   else assert.equal(out?.code,'MAX2_LOCAL_RECEIPT_SLOT_PENDING',variant);
   assert.deepEqual(await sharedState(f.db),before);
   assert.equal(job.status,'TEACHER_APPROVED');assert.equal(f.dispatches(),1);
   if(variant==='unclaimed')assert.equal((await f.db.prepare("SELECT count(*) n FROM computer_commands WHERE status='PENDING'").first()).n,1);
  },proofSetup);
 }
});
test('terminal observation honors a concurrent slot replacement, fresh owner state and the two notification phases',()=>fixture(async f=>{
 const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
 for(const code of ['MAX2_LOCAL_RECEIPT_SLOT_PENDING','MAX2_LOCAL_RECEIPT_SLOT_RECONCILED']){
  const info=max2Decision(code);assert.equal(info.replay,false);assert.match(info.message,/reçu/);
 }
 const prepare=f.db.prepare.bind(f.db);
 let changed=0,snapshot;
 const {out,job}=await rotatedApproval(f,{mutate:async(f,j)=>{
  snapshot=await interruptedClose(f,j,'terminal');
  f.db.prepare=sql=>{
   const stmt=prepare(sql);
   if(!/UPDATE mel_sovereignty_runtime_state SET state_json=\?,updated_at=\?/i.test(sql))return stmt;
   return {bind(...args){
    const bound=stmt.bind(...args);
    return {run:async()=>{
     ++changed;
     const next={...snapshot,receipt:{...snapshot.receipt,command_id:crypto.randomUUID()}};
     await prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?').bind(JSON.stringify(next),sharedSlot).run();
     return bound.run();
    }};
   }};
  };
 }});
 assert.equal(changed,1);
 assert.equal(out?.code,'MAX2_LOCAL_RECEIPT_SLOT_PENDING');
 const slot=await sharedState(f.db);
 assert.equal(slot.status,'PREPARED');assert.notEqual(slot.receipt.command_id,snapshot.receipt.command_id);
 assert.equal(job.status,'TEACHER_APPROVED');assert.equal(f.dispatches(),1);
},proofSetup));

test('only a live paired local device can select text before Teacher',()=>fixture(async f=>{
 const {localPlanTransport}=await import('../../src/evolution/max2-local-plan-json.js');
 const {env,db}=f;
 const {metadata}=await db.prepare("SELECT metadata FROM computer_devices WHERE id='pc-1'").first();
 const meta=JSON.parse(metadata),now=meta.engine_heartbeat_at;
 assert.equal(await localPlanTransport(env,now),'bounded-text-v1');
 assert.equal(await localPlanTransport(env,now+35000),'implement-v1');
 assert.equal(await localPlanTransport(env,now-1),'implement-v1');
 assert.equal(await localPlanTransport({DB:db},now),'implement-v1');
 for(const patch of [{max2_structured_plan_contract:'v1'},{max2_structured_plan_contract:'unknown'},
   {remote_access_enabled:false},{engine_heartbeat_at:now-35000},{local_only_model_digest_contract:null},
   {max2_observed_cpu_guard_contract:null},{local_only_ollama_contract:null}]){
  await db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'").bind(JSON.stringify({...meta,...patch})).run();
  assert.equal(await localPlanTransport(env,now),'implement-v1');
 }
 await db.prepare("UPDATE computer_devices SET metadata=?,halted=1 WHERE id='pc-1'").bind(metadata).run();
 assert.equal(await localPlanTransport(env,now),'implement-v1');
 await db.prepare("UPDATE computer_devices SET halted=0,metadata='{}' WHERE id='pc-1'").run();
 assert.equal(await localPlanTransport(env,now),'implement-v1');
 assert.equal(f.dispatches(),0);
}));



test('overdue claimed Teacher command remains bound and reports unknown outcome',()=>fixture(async f=>{
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 const j=await f.canonical.get(f.job.id),old=j.result_json.max2_local_teacher_retry_archive[0].receipt;
 const row=await f.db.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(old.commandId).first();
 const plan=JSON.parse(row.plan_json),createdAt=Date.now()-115000,deadlineAt=createdAt+105000;
 plan.steps[0].payload.owner_inference_deadline_ms=deadlineAt;
 const planJson=JSON.stringify(plan),record={...old,deadlineAt,planDigest:await planSha256(planJson)};
 await f.db.prepare("UPDATE computer_commands SET status='RUNNING',plan_json=?,created_at=?,claimed_at=?,finished_at=NULL,result_json=NULL,error_code=NULL WHERE id=?")
  .bind(planJson,createdAt,createdAt+1,record.commandId).run();
 await f.canonical.update(j.id,{result_json:{...j.result_json,max2_local_teacher_receipts:[record],max2_local_teacher_retry_archive:[]}},{expected:j});
 const result=await f.run();
 assert.equal(result.code,'MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN');
 assert.equal(result.advanced,false);
 assert.equal(result.releaseAuthorized,false);
 assert.equal((await f.db.prepare('SELECT status FROM computer_commands WHERE id=?').bind(record.commandId).first()).status,'RUNNING');
 assert.deepEqual((await f.canonical.get(j.id)).result_json.max2_local_teacher_receipts,[record]);
 assert.equal(f.dispatches(),1);
},{terminalStatus:'FAILED'}));


test('opt-in terminal Teacher exhaustion parks roadmap job with receipts intact',()=>fixture(async f=>{
 f.env.MEL_MAX2_TEACHER_PARK_EXHAUSTED='true';
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 const result=await f.run();
 assert.equal(result.kind,'LOCAL_TEACHER_PARKED',JSON.stringify(result));
 assert.equal(result.releaseAuthorized,false);
 assert.equal(result.cloudFallbackAllowed,false);
 const saved=await f.canonical.get(f.job.id);
 assert.equal(saved.status,'WAITING_DEPENDENCY');
 assert.equal(saved.result_json.dependency_wait.reason,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.equal(saved.result_json.max2_local_teacher_retry_archive.length,2);
 assert.equal(saved.result_json.max2_local_teacher_receipts.length,1);
 assert.equal(saved.result_json.dependency_wait.teacher_command_id,saved.result_json.max2_local_teacher_receipts[0].commandId);
 assert.equal(f.dispatches(),3);
 await f.run();
 assert.equal(f.dispatches(),3);
},{terminalStatus:'FAILED'}));

import {resumeParkedTeacher} from '../../src/evolution/max2-resume-parked-teacher.js';
const freshCandidate=async()=>Response.json({object:{sha}});
async function parkIncomplete(f){
 f.env.MEL_MAX2_TEACHER_PARK_EXHAUSTED='PINNED_INCOMPLETE';
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_PARKED');
 return f.canonical.get(f.job.id);
}
const resume=(f,fetchImpl=freshCandidate)=>resumeParkedTeacher({env:f.env,runtimeLeaseOwner:f.lease,fetchImpl,eligible:()=>true});
test('parked V2 review uses one new strategy after fresh candidate verification',()=>fixture(async f=>{
 const before=await parkIncomplete(f);
 const request=before.result_json.teacher_bridge.request;
 assert.equal(await resume(f,async()=>Response.json({object:{sha:candidate}})),null);
 const resumed=await resume(f);
 assert.equal(resumed?.status,'QUEUED');
 assert.equal(resumed.id,before.id);
 assert.equal(resumed.releaseAuthorized,false);
 const after=await f.canonical.get(before.id);
 assert.equal(after.result_json.teacher_bridge,null);
 assert.equal(after.result_json.teacher_reinspection.strategy,'compact-feedback-v1');
 assert.deepEqual(after.result_json.teacher_bridge_history.at(-1).request,request);
 assert.deepEqual(after.result_json.max2_local_teacher_retry_archive,before.result_json.max2_local_teacher_retry_archive);
 assert.deepEqual(after.result_json.max2_local_teacher_receipts,before.result_json.max2_local_teacher_receipts);
 assert.equal(after.plan_json.revision.current_candidate_sha,sha);
 assert.equal(await resume(f),null);
 assert.equal(f.dispatches(),3);
},{pinnedIncomplete:true,correctedPrompt:true}));
test('parked V2 review is requeued by the runtime only after first pass',()=>fixture(async f=>{
 const before=await parkIncomplete(f);
 const {runAutonomyRuntimeTick}=await import('../../src/evolution/autonomy-runtime-core.js');
 const options={maxAutonomy:true,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl:freshCandidate,
  repository:f.repository,roadmap:[{id:before.optional_context.roadmap_id,title:'Review local stage',status:'TODO'}]};
 const out=await runAutonomyRuntimeTick(f.env,options);
 assert.equal(out.status,'MAX2_PARKED_TEACHER_REINSPECTION_QUEUED',JSON.stringify(out).slice(0,800));
 assert.equal(out.advanced,false);
 assert.equal(out.max2.releaseAuthorized,false);
 const after=await f.canonical.get(before.id);
 assert.equal(after.status,'QUEUED');
 assert.equal(after.result_json.autonomy_queue_pass.round,2);
 const content=Buffer.from('export const sentinelForReinspection = 1;').toString('base64');
 const follow=await runAutonomyRuntimeTick(f.env,{...options,fetchImpl:async url=>{
   if(String(url).includes('/contents/'))return Response.json({content,encoding:'base64',type:'file',sha});
   return freshCandidate();
 }});
 assert.equal(follow.max2?.kind,'TEACHER_REQUEST_QUEUED',JSON.stringify(follow).slice(0,800));
 const inspected=await f.canonical.get(before.id);
 const request=inspected.result_json.teacher_bridge.request;
 assert.equal(inspected.status,'WAITING_TEACHER');
 assert.equal(request.target_sha,sha);
 assert.notEqual(request.request_id,before.result_json.teacher_bridge.request.request_id);
 assert.equal(request.spec.local_teacher_reinspection,'compact-feedback-v1');
 assert.match(buildLocalTeacherMessages(inspected)[0].content,/20-60 characters/);
 assert.equal(f.dispatches(),3);
},{pinnedIncomplete:true,correctedPrompt:true}));
test('parked V2 review rejects opt-out, stale/changed proofs, competing work and lost authority',async()=>{
 for(const scenario of ['stop','history','last','result','opt-out','aborted','epoch','concurrent','lease','objective','disabled','authority','unknown']){
  await fixture(async f=>{
   const before=await parkIncomplete(f);
   const archive=before.result_json.max2_local_teacher_retry_archive;
   const record=before.result_json.max2_local_teacher_receipts[0];
   let fetches=0;
   const controller=new AbortController();
   if(scenario==='disabled')delete f.env.MEL_MAX2_TEACHER_PARK_EXHAUSTED;
   if(scenario==='unknown')await f.db.prepare("UPDATE computer_commands SET status='RUNNING' WHERE id=?").bind(record.commandId).run();
   const request=async()=>{
    fetches++;
    if(scenario==='stop')await f.db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=json_set(metadata_json,'$.owner_stopped',1) WHERE bridge_id='mel-autonomy-control'").run();
    if(scenario==='history'||scenario==='last')await f.db.prepare("UPDATE computer_commands SET error_code='OTHER' WHERE id=?")
     .bind(scenario==='history'?archive[0].receipt.commandId:record.commandId).run();
    if(scenario==='result')await f.db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(record.commandId).run();
    if(scenario==='opt-out')await f.db.prepare("UPDATE computer_devices SET halted=1").run();
    if(scenario==='aborted')controller.abort();
    if(scenario==='authority')await f.db.prepare("UPDATE dev_bridge_state SET metadata_json=json_remove(metadata_json,'$.max2_one_click_intent') WHERE bridge_id='mel-autonomy-control'").run();
    if(scenario==='concurrent'){
     const j=await f.canonical.create({id:'sibling',requested_by:'mel-autonomy',goal:'Independent urgent job',optional_context:{roadmap_id:'SIBLING'}});
     await f.canonical.update(j.id,{status:'PLANNING'},{expected:j});
    }
    return freshCandidate();
   };
   const value=await resumeParkedTeacher({env:f.env,signal:controller.signal,fetchImpl:request,
    runtimeLeaseOwner:scenario==='lease'?'wrong-owner':f.lease,epochMs:scenario==='epoch'?Date.now()+10000:0,
    eligible:()=>scenario!=='objective'});
   assert.equal(value,null,scenario);
   assert.equal(fetches,['lease','epoch','disabled','objective','unknown'].includes(scenario)?0:1,scenario);
   assert.deepEqual(await f.canonical.get(before.id),before,scenario);
   assert.equal(f.dispatches(),3);
  },{pinnedIncomplete:true,correctedPrompt:true});
 }
});
test('parked V2 review simultaneous recoveries archive once and preserve all three receipts',()=>fixture(async f=>{
 const before=await parkIncomplete(f);
 const results=await Promise.all(Array.from({length:16},()=>resume(f)));
 assert.equal(results.filter(Boolean).length,1);
 const after=await f.canonical.get(before.id);
 assert.equal(after.result_json.teacher_bridge_history.length,1);
 assert.deepEqual(after.result_json.max2_local_teacher_retry_archive,before.result_json.max2_local_teacher_retry_archive);
 assert.equal(f.dispatches(),3);
},{pinnedIncomplete:true,correctedPrompt:true}));
test('production parking refuses unrelated failures and never invents a local verdict',()=>fixture(async f=>{
 f.env.MEL_MAX2_TEACHER_PARK_EXHAUSTED='PINNED_INCOMPLETE';
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 const after=await f.canonical.get(f.job.id);
 assert.equal(after.status,'WAITING_TEACHER');
 assert.equal(after.result_json.teacher_bridge.review??null,null);
 assert.equal(f.dispatches(),3);
},{terminalStatus:'FAILED',runtimeGenerated:true,correctedPrompt:true}));
test('a different SHA cannot replenish the retry budget or revive a rejected strategy',async()=>{
 for(const patch of [{autonomy_queue_pass:{round:2,passive:false}},{autonomy_queue_pass:{round:'1'}},
    {teacher_bridge_history:[{request:{request_id:'previous-compact',spec:{local_teacher_reinspection:'compact-feedback-v1'}}}]}]){
  await fixture(async f=>{
   const job=await parkIncomplete(f);
   const frozen=await f.canonical.update(job.id,{result_json:{...job.result_json,...patch}},{expected:job});
   let calls=0;
   assert.equal(await resume(f,async()=>{calls++;return freshCandidate();}),null);
   assert.equal(calls,0);
   assert.deepEqual(await f.canonical.get(job.id),frozen);
   assert.equal(f.dispatches(),3);
  },{pinnedIncomplete:true,correctedPrompt:true});
 }
});
test('CORE describes parked reinspection without announcing delivery or replay',async()=>{
 const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
 const row=max2Decision('MAX2_PARKED_TEACHER_REINSPECTION_QUEUED');
 assert.equal(row.blocked,false);
 assert.equal(row.replay,false);
 assert.match(row.message,/relire le code/);
 assert.match(row.message,/Aucun plan/);
});

test('two archived V7 results teach the next Teacher without replay or lending approval',()=>fixture(async f=>{
 const {collectProofLearningQuestions}=await import('../../src/evolution/max2-incident-learning.js');
 const {out,job}=await rotatedApproval(f,{mutate:async(f,j)=>{await completedPlans(f,j);}});
 assert.equal(out.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
 const ids=await collectProofLearningQuestions(f.db,job);
 assert.deepEqual(ids,['FORMAT']);
 const review=waiting(),spec=review.result_json.teacher_bridge.request.spec;
 review.optional_context=job.optional_context;
 Object.assign(spec,{roadmap_id:job.optional_context.roadmap_id,local_teacher_prompt_version:2,local_planning_prompt_version:7});
 const plain=buildLocalTeacherMessages(review);
 spec.local_proof_result='ok-v1';
 const reviewed=buildLocalTeacherMessages(review);
 assert.equal(JSON.parse(reviewed[1].content).proofResult,'ok-v1');
 spec.local_proof_result='unknown';
 assert.equal(buildLocalTeacherMessages(review),null);
 delete spec.local_proof_result;
 assert.deepEqual(buildLocalTeacherMessages(review),plain);
 spec.local_proof_questions=ids;
 const newer=buildLocalTeacherMessages(review);
 assert.ok(newer);assert.notDeepEqual(newer,plain);
 assert.match(newer[0].content,/nine JSON/);
 assert.doesNotMatch(JSON.stringify(newer),/synthetic local response/);
 const prior=structuredClone(spec);
 Object.assign(spec,{local_proof_format:'short-en-v1',local_proof_transport:'bounded-text-v1',local_proof_questions:['LENGTH','EMPTY']});
 const short=buildLocalTeacherMessages(review);
 assert.equal(JSON.parse(short[1].content).proofFormat,'short-en-v1');
 for(const patch of [{local_proof_format:'unknown'},{local_proof_transport:undefined},{local_proof_questions:['PATH']}]) {
  const other=structuredClone(review);
  Object.assign(other.result_json.teacher_bridge.request.spec,patch);
  assert.equal(buildLocalTeacherMessages(other),null);
 }
 delete spec.local_proof_format;
 delete spec.local_proof_transport;
 Object.assign(spec,prior);
 assert.deepEqual(buildLocalTeacherMessages(review),newer);
 for(const invalid of [[],['FORMAT','FORMAT'],['CONTEXT'],['PATH','UNTRUSTED'],['FORMAT','PATH','EMPTY']]){
  spec.local_proof_questions=invalid;
  assert.equal(buildLocalTeacherMessages(review),null);
 }
 spec.local_proof_questions=ids;spec.local_planning_prompt_version=6;
 assert.equal(buildLocalTeacherMessages(review),null);
 for(const mutate of [
  (p,j)=>j.teacher_bridge_history[0].request.inspection.evidence=[],
  (p,j)=>j.teacher_bridge_history[0].request.inspection.candidate_remote_verified=false,
  (p,j)=>j.teacher_bridge_history[0].request.inspection.evidence.forEach(e=>{e.branch='wrong';}),
  p=>p.jobId='another',p=>p.localJournal.reverse(),p=>p.proofs[1].resultDigest='1'.repeat(64),
  p=>p.localJournal[1].commandId=p.localJournal[0].commandId,p=>p.workDag.status='RUNNING',
  p=>p.proofs[1].status='FAILED',p=>p.workDag.nodes[1].result.resultDigest='2'.repeat(64),
  p=>p.localJournal[1].sessionId='different'
 ]){
  const copy=structuredClone(job),j=copy.result_json;
  mutate(j.max2_local_planning_archive[0],j);
  assert.equal(await collectProofLearningQuestions(f.db,copy),null);
 }
 await f.db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id='planned-1'").run();
 assert.equal(await collectProofLearningQuestions(f.db,job),null);
 assert.equal(f.dispatches(),1);
},{runtimeGenerated:true,correctedPrompt:true,proofTask:true,planningVersion:7}));

for(const [tool,failure,expected,testPath] of [
 ['work.status','WORK_DAG_INTEGRITY_MISMATCH','TOOL_WORK_INTEGRITY_FAILED','tests/work-capabilities-truth.test.mjs'],
 ['code.read','CODE_CONTENT_UNVERIFIED','TOOL_CODE_CONTENT_FAILED','tests/code-access-recovery.test.mjs'],
 ['github.repository.read','GITHUB_REPOSITORY_READ_INVALID_RESPONSE','TOOL_GITHUB_REPOSITORY_RESPONSE_FAILED','tests/gen2/platform-read-capabilities.test.mjs'],
 ['github.actions.runs.read','GITHUB_ACTIONS_READ_INVALID_RESPONSE','TOOL_GITHUB_ACTIONS_RESPONSE_FAILED','tests/gen2/platform-read-capabilities.test.mjs'],
])test('CORE reader repair follows a real audit cursor, lease and queue into MAX2: '+tool,()=>fixture(async f=>{
 const {admitCoreRepair,verifiedCoreRepair,verifiedIncidentContract}=await import('../../src/evolution/core-repair.js');
 const {createCoreObserver}=await import('../../src/diagnostics/core-supervision.js');
 const {readToolsInRepair}=await import('../../src/diagnostics/core-tool-incidents.js');
 const {AutonomySupervisor}=await import('../../src/evolution/autonomy-supervisor.js');
 const {db,env}=f;
 const at=Date.now()-4000;
 await db.prepare('CREATE TABLE IF NOT EXISTS audit_logs(id INTEGER PRIMARY KEY,action TEXT,timestamp INTEGER,details_json TEXT,created_at INTEGER)').run();
 const heartbeat=time=>createCoreObserver(env,{cron:'* * * * *',scheduledTime:time},()=>time).persist();
 const audit=(capability,status,error_code)=>db.prepare("INSERT INTO audit_logs(action,timestamp,details_json,created_at) VALUES('capability_bus',?,?,?)")
   .bind(at,JSON.stringify({capability,status,error_code,path:'PRIVATE',reason:'PRIVATE'}),at).run();
 await heartbeat(at-1);
 await audit(tool,'DENIED',failure);
 await audit(tool,'FAILED',failure);
 if(tool==='work.status')await audit('work.artifacts','FAILED',failure);
 const saves=await Promise.all([heartbeat(at),heartbeat(at)]);
 assert.equal(saves.filter(Boolean).length,1);
 const ledger=()=>db.prepare("SELECT code,count,detail,status,job_id FROM mel_error_ledger WHERE source='core/tool'").first();
 const issue=await ledger();
 assert.equal(issue.code,expected);
 assert.equal(issue.count,tool==='work.status'?2:1);
 assert.doesNotMatch(issue.detail,/PRIVATE/);
 const opts={env,owner:f.lease,workerSha:env.MEL_DEPLOYED_GIT_SHA,version:f.control.owner_control_version};
 assert.equal(await admitCoreRepair({...opts,owner:'not-the-owner'}),'NOT_AUTHORIZED');
 assert.equal(await admitCoreRepair(opts),'PENDING');
 await f.canonical.update(f.job.id,{status:'FAILED'},{expected:f.job});
 await Promise.all([admitCoreRepair(opts),admitCoreRepair(opts)]);
 const link=await ledger();
 assert.equal(link.status,'QUEUED');
 const fresh=await f.canonical.get(link.job_id);
 assert.equal(await verifiedCoreRepair(db,fresh),true);
 assert.equal(await verifiedCoreRepair(db,{...fresh,optional_context:{...fresh.optional_context,inspection_paths:['src/router.js',testPath]}}),false);
 assert.deepEqual((await verifiedIncidentContract(db,fresh)).test_paths,[testPath]);
 assert.doesNotMatch(fresh.goal,/PRIVATE/);
 const selected=await new AutonomySupervisor({repository:f.repository,roadmap:[{id:'GEN2-17',title:'Another',status:'PLANNED',priority:'P0',depends_on:[]}]}).ensureNextJob();
 assert.equal(selected.job?.id,fresh.id);
 const notices=await readToolsInRepair(db,Date.now()+1000);
 assert.equal(notices.length,1);
 assert.equal(notices[0].stage,'QUEUED');
 assert.doesNotMatch(JSON.stringify(notices),/PRIVATE/);
 const choose=options=>new AutonomySupervisor({repository:f.repository,singleFlight:true,...options,
   roadmap:[{id:'GEN2-17',title:'Another',status:'PLANNED',priority:'P0',depends_on:[]}]}).ensureNextJob();
 const focus=()=>choose({onlyJobId:fresh.id});
 assert.equal((await focus()).external_progress?.status,'AUTONOMY_FOCUS_NOT_SLOT_OWNER');
 const holder=await f.repository.claimQueuedAutonomy(fresh.id,{expected:fresh});
 assert.equal(holder.status,'PLANNING');
 assert.equal((await focus()).job?.id,fresh.id);
 const approved=await f.canonical.update(holder.id,{status:'TEACHER_APPROVED'},{expected:holder});
 assert.equal((await focus()).job?.id,approved.id);
 assert.equal((await choose({onlyJobId:fresh.id,singleFlight:false})).external_progress?.status,'ROADMAP_PRIORITY_ABSOLUTE');
 const first=await choose({});
 assert.equal(first.job?.id,approved.id);
 const {advanceMoreOnPc}=await import('../../src/evolution/autonomy-runtime.js');
 const continued=await advanceMoreOnPc({resumeSameJob:true,limit:4,ready:async()=>({ok:true}),
  seed:{...first,progress:{work_remaining:true,waiting_external:false}},run:choose});
 assert.deepEqual(continued.job_ids,[approved.id]);
 assert.equal(continued.ran,2);
 await db.prepare("UPDATE mel_error_ledger SET repairs=repairs+1 WHERE job_id=?").bind(fresh.id).run();
 assert.equal((await focus()).external_progress?.status,'ROADMAP_PRIORITY_ABSOLUTE');
 assert.equal((await f.canonical.get(fresh.id)).updated_at,approved.updated_at);
 assert.equal(f.dispatches(),0);
 assert.equal((await db.prepare("SELECT COUNT(*) n FROM dev_jobs WHERE id LIKE 'error-ledger-%'").first()).n,1);
}));

// Exercise the real reservation and binding. A failed atomic batch leaves
// the command absent. Move only that fixture's deadline into the past and
// let the normal SQLite CAS produce the durable NOT_SUBMITTED proof.
async function expiredReservation(f){
 const {settleExpiredReservation}=await import('../../src/portability/atomic-dispatch.mjs');
 const db=f.db,slot='companion-ai-prevalidation:remote-receipt';
 const batch=db.batch,controller=new AbortController();
 db.batch=async()=>{controller.abort();throw Error('ATOMIC_BATCH_ABORTED');};
 try{
  await runMax2LocalTeacherReview({env:f.env,job:await f.canonical.get(f.job.id),repository:f.repository,
    runtimeLeaseOwner:f.lease,signal:controller.signal,fetchImpl:async()=>Response.json({object:{sha:candidate}})});
 }finally{db.batch=batch;}
 assert.equal(controller.signal.aborted,true);
 const read=async()=>JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?').bind(slot).first()).state_json);
 const write=s=>db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?').bind(JSON.stringify(s),slot).run();
 const state=await read(),job=await f.canonical.get(f.job.id);
 assert.equal(state.status,'PREPARED');
 assert.equal(state.dispatch_phase,'RESERVED');
 const record=job.result_json.max2_local_teacher_receipts[0];
 assert.equal(state.receipt.command_id,record.commandId);
 assert.equal(await db.prepare('SELECT id FROM computer_commands WHERE id=?').bind(record.commandId).first(),null);
 state.receipt.prepared_at=Date.now()-4000;
 state.receipt.deadline_at=record.deadlineAt=Date.now()-1000;
 await write(state);
 await f.canonical.update(job.id,{result_json:job.result_json},{expected:await f.canonical.get(job.id)});
 assert.equal(await settleExpiredReservation(db,{slot,raw:JSON.stringify(state)}),true);
 const saved=await read();
 assert.equal(saved.diagnosis.outcome,'NOT_SUBMITTED');
 return {record,saved,write};
}

test('Teacher reservation failures keep all real review attempts available and never resend the old command',()=>fixture(async f=>{
 const ids=new Set();
 for(let i=0;i<4;i++){
  const {record}=await expiredReservation(f);
  assert.equal(ids.has(record.commandId),false);ids.add(record.commandId);
  const a=await f.run();
  assert.equal(a.kind,'LOCAL_TEACHER_RETRY_ARCHIVED',JSON.stringify(a));
  assert.equal(f.dispatches(),0);
 }
 const history=(await f.canonical.get(f.job.id)).result_json.max2_local_teacher_retry_archive;
 assert.equal(history.length,4);
 assert.ok(history.every(a=>a.reason==='NOT_SUBMITTED'));
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_REVIEW_RECORDED');
 assert.equal(f.dispatches(),1);
 const ready=await f.canonical.get(f.job.id);
 assert.equal(ready.status,'TEACHER_APPROVED');
 assert.equal(ids.has(ready.result_json.max2_local_teacher_receipts[0].commandId),false);
}));

test('Teacher reservation pre-execution budget is finite across restarts',()=>fixture(async f=>{
 for(let i=0;i<4;i++){
  await expiredReservation(f);
  assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 }
 await expiredReservation(f);
 const before=await f.canonical.get(f.job.id);
 for(let i=0;i<6;i++)assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.deepEqual(await f.canonical.get(f.job.id),before);
 assert.equal(f.dispatches(),0);
}));

test('Teacher reservation cannot consume the final real attempt after two model failures',()=>fixture(async f=>{
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 await expiredReservation(f);
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 assert.equal(f.dispatches(),2);
 for(let i=0;i<4;i++)assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.equal(f.dispatches(),3);
},{terminalStatus:'FAILED'}));

test('Teacher reservation needs a correlated terminal proof, no conflicting command and live control',()=>fixture(async f=>{
 const {saved,write,record}=await expiredReservation(f);
 const before=await f.canonical.get(f.job.id);
 for(const changed of [{dispatch_phase:'DISPATCHING'},{status:'PREPARED'},{source_sha:'f'.repeat(40)},
  {settled_at:Date.now()+60000},{settled_at:record.deadlineAt-1},{session_id:'unexpected'},
  {diagnosis:{...saved.diagnosis,status:'FAILED'}},{diagnosis:{...saved.diagnosis,replay_safe:true}},
  {receipt:{...saved.receipt,prepared_at:record.deadlineAt+1}},{acquisition:{...saved.acquisition,logical_operation_id:'bad'}}]){
   await write({...saved,...changed});
   assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN',JSON.stringify(changed));
   assert.deepEqual(await f.canonical.get(f.job.id),before);
 }
 await write(saved);
 await f.db.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,'other','other','{}','RUNNING',?)").bind(record.commandId,Date.now()).run();
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN');
 assert.deepEqual(await f.canonical.get(f.job.id),before);
 assert.equal(f.dispatches(),0);
}));

test('Teacher reservation settles an obsolete grant after explicit reauthorization without transferring approval',()=>fixture(async f=>{
 const {record}=await expiredReservation(f);
 const at=f.control.owner_control_version+1,head='f'.repeat(40);
 const next={...f.control,updated_at:at,owner_control_version:at,launch_approved_sha:head};
 next.max2_one_click_intent=makeMax2OneClickIntent(f.policy,next);
 await f.db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(at,JSON.stringify(next)).run();
 f.env.MEL_DEPLOYED_GIT_SHA=head;
 const repository=f.canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:at});
 const run=async()=>runMax2LocalTeacherReview({env:f.env,job:await f.canonical.get(f.job.id),repository,
  runtimeLeaseOwner:f.lease,fetchImpl:async()=>Response.json({object:{sha:head}})});
 const outcome=await run();
 assert.equal(outcome.kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 assert.equal(outcome.advanced,false,'bookkeeping is not an inference');
 assert.equal(outcome.releaseAuthorized,false);
 const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
 assert.equal(max2Decision(outcome.code).replay,false);
 assert.match(max2Decision(outcome.code).message,/avant l’envoi/);
 const j=await f.canonical.get(f.job.id);
 assert.equal(j.status,'WAITING_TEACHER');
 assert.deepEqual(j.result_json.max2_local_teacher_retry_archive.at(-1).receipt,record);
 assert.equal((await run()).kind,'LOCAL_TEACHER_STALE_ARCHIVED');
 assert.equal(f.dispatches(),0);
}));

for(const fault of ['slot','command','stop','lease']){
 test('Teacher reservation CAS rejects a concurrent change to '+fault,()=>fixture(async f=>{
  const {record,saved,write}=await expiredReservation(f);
  const before=await f.canonical.get(f.job.id);
  const db=f.db,prepare=db.prepare.bind(db);
  let interrupted=false;
  db.prepare=sql=>{
   const statement=prepare(sql);
   if(!sql.includes('UPDATE dev_jobs SET result_json=?,updated_at=?')||!sql.includes('mel_sovereignty_runtime_state'))return statement;
   const run=statement.run.bind(statement);
   statement.run=async()=>{
    interrupted=true;
    if(fault==='slot')await write({...saved,settled_at:saved.settled_at+1});
    if(fault==='command')await prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,'other','other','{}','RUNNING',?)").bind(record.commandId,Date.now()).run();
    if(fault==='stop')await prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.paused',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
    if(fault==='lease')await prepare("UPDATE dev_bridge_state SET status='RELEASED' WHERE status=?").bind('LEASED:'+f.lease).run();
    return run();
   };
   return statement;
  };
  assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_ARCHIVE_UNVERIFIED');
  assert.equal(interrupted,true);
  assert.deepEqual(await f.canonical.get(f.job.id),before);
  assert.equal(f.dispatches(),0);
 }));
}

test('Teacher reservation archive cannot replenish attempts with a stale or altered proof',()=>fixture(async f=>{
 for(let i=0;i<2;i++){
  await expiredReservation(f);
  assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 }
 const prior=await f.canonical.get(f.job.id),result=structuredClone(prior.result_json);
 result.max2_local_teacher_retry_archive[0].proof.receiptDigest='7'.repeat(64);
 result.max2_local_teacher_retry_archive[1].proof.reservation.settled_at++;
 await f.canonical.update(f.job.id,{result_json:result},{expected:prior});
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.equal(f.dispatches(),1);
},{terminalStatus:'FAILED'}));

import {max2TeacherRetryBudget} from '../../src/evolution/max2-local-teacher-review.js';
const cpuGuard='SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED';
const pressureMode={MEL_MAX2_TEACHER_CPU_RECOVERY:'COOLDOWN_AND_ROTATE',MEL_MAX2_TEACHER_PARK_EXHAUSTED:'PINNED_INCOMPLETE'};
async function sampleCpu(f,observedAt,cpu){
 await f.db.prepare("UPDATE computer_devices SET last_seen_at=?,metadata=json_set(metadata,'$.engine_heartbeat_at',?,'$.local_compute_telemetry.observed_at',?,'$.local_compute_telemetry.cpu_percent',?) WHERE id='pc-1'")
  .bind(observedAt,observedAt,observedAt,cpu).run();
}
test('Teacher CPU overload is charged once, backs off and waits for a new idle observation before another command',()=>fixture(async f=>{
 Object.assign(f.env,pressureMode);
 const first=await f.run();
 assert.equal(first.code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
 assert.equal(first.advanced,false);
 const archive=(await f.canonical.get(f.job.id)).result_json.max2_local_teacher_retry_archive;
 assert.equal(archive[0].proof.errorCode,cpuGuard);
 assert.ok(archive[0].proof.claimedAt);
 assert.equal(max2TeacherRetryBudget(archive,archive[0].receipt.requestId,'TERMINAL_FAILURE',{}).executionRetries,1);
 for(let i=0;i<5;i++)assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
 assert.equal(f.dispatches(),1);
 const clock=Date.now,after=archive[0].proof.finishedAt+61000;
 try{
  Date.now=()=>after;
  for(const [sample,value] of [[after-2000,11],[after,55],[after,69]]){
   await sampleCpu(f,sample,value);
   assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
   assert.equal(f.dispatches(),1);
  }
  await sampleCpu(f,after,31);
  const next=await f.run();
  assert.equal(next.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(next));
  assert.equal(f.dispatches(),2);
  const refreshed=await f.canonical.get(f.job.id);
  assert.notEqual(refreshed.result_json.max2_local_teacher_receipts[0].commandId,archive[0].receipt.commandId);
  assert.deepEqual(refreshed.result_json.max2_local_teacher_retry_archive,archive);
 }finally{Date.now=clock;}
},{cpuFailureAt:1,correctedPrompt:true,runtimeGenerated:true}));

test('Teacher CPU exhaustion can rotate after a verified abort, never on a mutated receipt or a lost mandate',async()=>{
 for(const mode of ['changed','stop','off','new']){
  await fixture(async f=>{
   Object.assign(f.env,pressureMode);
   if(mode==='off')delete f.env.MEL_MAX2_TEACHER_CPU_RECOVERY;
   for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
   const last=await f.run();
   if(mode==='off'){
    assert.equal(last.code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');return;
   }
   assert.equal(last.kind,'LOCAL_TEACHER_PARKED',JSON.stringify(last));
   assert.equal(last.code,'MAX2_LOCAL_TEACHER_CPU_PARKED');
   assert.equal(last.advanced,false);
   const parked=await f.canonical.get(f.job.id),j=parked.result_json;
   assert.equal(parked.status,'WAITING_DEPENDENCY');
   assert.equal(j.dependency_wait.cpu_guard,true);
   assert.equal(j.max2_local_teacher_retry_archive.length,2);
   assert.equal(await resume(f),null);
   const clock=Date.now,time=clock()+121000;
   try{
    Date.now=()=>time;
    await sampleCpu(f,time,12);
    assert.equal(await resume(f),null,'prior runtime lease is expired');
    f.lease='next-cpu-recovery-tick';
    assert.equal((await tryAcquireAutonomyRuntimeLease({db:f.db,owner:f.lease,now:time})).acquired,true);
    const out=await resume(f,async()=>{
     if(mode==='changed')await f.db.prepare("UPDATE computer_commands SET error_code='UNKNOWN' WHERE id=?")
      .bind(j.dependency_wait.teacher_command_id).run();
     if(mode==='stop')await f.db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.paused',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
     return freshCandidate();
    });
    const after=await f.canonical.get(f.job.id);
    assert.deepEqual(after.result_json.max2_local_teacher_receipts,j.max2_local_teacher_receipts);
    assert.deepEqual(after.result_json.max2_local_teacher_retry_archive,j.max2_local_teacher_retry_archive);
    if(mode==='new'){
     assert.equal(out?.status,'QUEUED');
     assert.equal(out?.cpuRecovery,true);
     assert.equal(after.result_json.teacher_reinspection.reason,'CPU_GUARD');
     assert.equal(after.result_json.teacher_reinspection.strategy,'compact-feedback-v1');
     assert.equal(await resume(f),null);
    }else{
     assert.equal(out,null);
     assert.equal(after.status,'WAITING_DEPENDENCY');
    }
    assert.equal(f.dispatches(),3);
   }finally{Date.now=clock;}
  },{cpuFailureAt:3,pinnedIncomplete:true,correctedPrompt:true});
 }
});

test('Teacher CPU event before the last incomplete response stays attributable on rotation',()=>fixture(async f=>{
 Object.assign(f.env,pressureMode);
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
 const clock=Date.now,t=clock()+61000;
 try{
  Date.now=()=>t;await sampleCpu(f,t,14);
  assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
  assert.equal((await f.run()).kind,'LOCAL_TEACHER_PARKED');
  assert.equal(await resume(f),null);
  Date.now=()=>t+121000;await sampleCpu(f,t+121000,14);
  f.lease='next-recovery';
  assert.equal((await tryAcquireAutonomyRuntimeLease({db:f.db,owner:f.lease})).acquired,true);
  const resumed=await resume(f);
  assert.equal(resumed?.cpuRecovery,true);
  assert.equal(resumed.status,'QUEUED');
  assert.equal(f.dispatches(),3);
 }finally{Date.now=clock;}
},{cpuFailureAt:1,pinnedIncomplete:true,correctedPrompt:true}));

import {expectedDrainProbe,localDrainKey,isolateDrainedInference} from '../../src/evolution/max2-inference-drain.js';
import {assertPermissionGrant} from '../../src/security/permission-broker.js';
import {aiIsolationKey} from '../../src/portability/ai-isolation-key.js';

async function oldIsolatedReview(f){
 const {db,env}=f;
 const now=Date.now(),deadline=now-3600000,grant=crypto.randomUUID();
 Object.assign(env,{MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'fixture'});
 const spec=f.policy.modelSpecs[0],pc=spec.deviceId;
 const run=(q,...args)=>db.prepare(q).bind(...args).run();
 const r={command_id:'historic',device_id:pc,prepared_at:deadline-110000,deadline_at:deadline,action:'sovereignty.ai.invoke'};
 const messages=[{role:'user',content:'PRIVATE_OLD_INPUT'}];
 const payload={messages,max_tokens:spec.outputLimit,temperature:0,model:spec.model,model_digest:spec.modelDigest,
   local_only:true,required_compute_profile:'light',owner_inference_deadline_ms:deadline};
 const raw=JSON.stringify({schema:'mel.sovereignty.local-command/v1',internal_executor:true,owner_authorized:true,steps:[{action:r.action,payload}]});
 const original={schema:'mel.ai.remote-receipt/v1',status:'PREPARED',dispatch_phase:'DISPATCHING',
  source_sha:'0'.repeat(40),dispatch_attempt_id:'first',session_id:'session',receipt:r,plan_sha256:await planSha256(raw)};
 const probe={schema:'mel.devices.pc-control.v1',owner_authorized:true,permission_owner_id:'owner',permission_grant_id:grant,
  steps:[{action:'system.exec',payload:{command:expectedDrainProbe(deadline),timeout_ms:20000,require_local_powershell_permission:true,require_success_exit:true}}]};
 const output={action:'system.exec',exit_code:0,stdout:'MEL_DRAIN_V1 NO_PRIOR_OLLAMA '+(now-19000)};
 await assertPermissionGrant(env,{owner:'owner',scope:'companion:powershell',resource:pc,deviceId:pc});
 await run("INSERT INTO permission_grants VALUES(?,'owner','companion:powershell',?,?,'ACTIVE','owner',?,?,NULL,'k','h')",grant,pc,pc,now-90000,now+60000);
 await run('CREATE TABLE IF NOT EXISTS computer_powershell_requests(owner_id TEXT,request_key TEXT,device_id TEXT,command_id TEXT)');
 await run("INSERT INTO computer_powershell_requests VALUES('owner',?,?,'observation')",await localDrainKey(r),pc);
 await run("UPDATE computer_devices SET allowed_apps=?,metadata=json_set(metadata,'$.command_queue_diag',json(?)) WHERE id=?",
   '["powershell"]',JSON.stringify({state:'idle',received_at:now-1000}),pc);
 await run("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at) VALUES('historic',?,'session',?,'RUNNING',?,?)",pc,raw,r.prepared_at,r.prepared_at+2000);
 await run("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json) VALUES('observation',?,'other',?,'SUCCEEDED',?,?,?,?)",pc,JSON.stringify(probe),now-24000,now-21000,now-18000,JSON.stringify({outputs:[output]}));
 await run('CREATE TABLE IF NOT EXISTS mel_sovereignty_runtime_state(id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)');
 await run('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)',sharedSlot,JSON.stringify(original),r.prepared_at);
 assert.equal(await isolateDrainedInference({env,leaseOwner:f.lease}),true);
 return {key:await aiIsolationKey(messages),messages,run};
}

test('isolated earlier inference cannot block an independently proved empty V7 plan after rotation',()=>fixture(async f=>{
 const {key,messages}=await oldIsolatedReview(f);
 const {out,job,old}=await rotatedApproval(f,{mutate:async (f,j)=>checkpointBeforeDispatch(f,j,'prepared')});
 assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(job.status,'QUEUED');
 assert.equal(job.result_json.autonomy_queue_pass.round,2);
 assert.equal(job.result_json.max2_local_planning_archive[0].schema,'mel.max2.unsubmitted-planning-archive/v1');
 assert.equal(JSON.stringify(job).includes('PRIVATE_OLD_INPUT'),false);
 assert.deepEqual(job.result_json.max2_local_teacher_receipts,old.max2_local_teacher_receipts);
 assert.equal(out.releaseAuthorized,false);assert.equal(f.dispatches(),1);
 assert.equal(await f.db.prepare("SELECT status FROM computer_commands WHERE id='historic'").first('status'),'RUNNING');
 const proof=await f.db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?').bind(key).first();
 assert.equal(JSON.parse(proof.state_json).replay_safe,false);
 const {createPeriodicCompanionReceiptStore}=await import('../../src/portability/periodic-companion-receipt-store.js');
 assert.equal(await createPeriodicCompanionReceiptStore(f.db,'ai').checkMax2Slot(messages),'MAX2_LOCAL_INFERENCE_REPLAY_BLOCKED');
},proofSetup));

for(const variant of ['replayed','observed','plan','coincident','identity','misbound','revoked','time',
 'late','slot','stop','lease','grant','new-work','halt','changed-proof','archive','plan-at-commit']){
 test('isolated earlier inference remains blocking on '+variant,()=>fixture(async f=>{
  const {key,run}=await oldIsolatedReview(f);
  let interrupted=false;
  const {job,out}=await rotatedApproval(f,{mutate:async (f,j)=>{
   const d=await checkpointBeforeDispatch(f,j,'prepared');
   if(variant==='replayed')await run("UPDATE mel_sovereignty_runtime_state SET state_json=json_set(state_json,'$.replay_safe',json('true')) WHERE id=?",key);
   else if(variant==='observed')await run("UPDATE mel_sovereignty_runtime_state SET state_json=json_set(state_json,'$.observed','NO_LOADED_MODELS') WHERE id=?",key);
   else if(variant==='plan')await run("UPDATE computer_commands SET plan_json=plan_json||' ' WHERE id='historic'");
   else if(variant==='identity')await run("UPDATE computer_commands SET session_id='other' WHERE id='historic'");
   else if(variant==='revoked')await run("UPDATE permission_grants SET status='REVOKED'");
   else if(variant==='misbound')await run("UPDATE mel_sovereignty_runtime_state SET id=id||'-wrong' WHERE id=?",key);
   else if(variant==='time')await run("UPDATE mel_sovereignty_runtime_state SET updated_at=? WHERE id=?",d.created_at,key);
   else if(variant==='coincident')await run("INSERT INTO computer_commands(id,device_id,session_id,status,created_at,plan_json) VALUES('competitor','pc-1','other-session','PENDING',?,'{}')",d.created_at);
   else{
    const before=f.db.prepare.bind(f.db);
    const race={
     late:"UPDATE computer_commands SET status='SUCCEEDED',result_json='{}' WHERE id='historic'",
     slot:"UPDATE mel_sovereignty_runtime_state SET state_json='{}' WHERE id='companion-ai-prevalidation:remote-receipt'",
     stop:"UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_stopped',json('true')) WHERE bridge_id='mel-autonomy-control'",
     lease:"UPDATE dev_bridge_state SET last_seen=0 WHERE bridge_id='runtime-lease:autonomy-heartbeat'",
     grant:"UPDATE permission_grants SET status='REVOKED'",
     'new-work':"INSERT INTO computer_commands(id,device_id,session_id,status,created_at,plan_json) VALUES('other','pc-1','other-session','PENDING',1,'{}')",
     halt:"UPDATE computer_devices SET halted=1",
     'changed-proof':"UPDATE computer_commands SET result_json='null' WHERE id='observation'",
     archive:"UPDATE mel_sovereignty_runtime_state SET state_json='{}' WHERE id GLOB 'max2:inference-isolated:*'",
     'plan-at-commit':"UPDATE dev_jobs SET updated_at=updated_at+1",
    };
    f.db.prepare=sql=>{
     if(!interrupted&&sql.startsWith('UPDATE dev_jobs SET')&&sql.includes('computer_powershell_requests')){
      interrupted=before(race[variant]).runSync().meta.changes===1;
     }
     return before(sql);
    };
   }
  }});
  if(['late','slot','stop','lease','grant','new-work','halt','changed-proof','archive','plan-at-commit'].includes(variant))
   assert.equal(interrupted,true);
  assert.notEqual(out?.advanced,true);
  assert.equal(job.status,'TEACHER_APPROVED');
  assert.equal(job.result_json.max2_local_planning_archive,undefined);
  assert.equal(f.dispatches(),1);
 },proofSetup));
}

test('isolated earlier inference permits one plan archive under eight simultaneous observers',()=>fixture(async f=>{
 await oldIsolatedReview(f);
 const {job,next}=await rotatedApproval(f,{mutate:async (f,j)=>{
  await checkpointBeforeDispatch(f,j,'prepared');
  await f.db.prepare("UPDATE computer_devices SET halted=1").run();
 }});
 assert.equal(job.status,'TEACHER_APPROVED');
 const repository=f.canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:next.owner_control_version});
 await f.db.prepare("UPDATE computer_devices SET halted=0").run();
 const results=await Promise.all(Array.from({length:8},()=>retireStaleMax2LocalTeacherApproval({env:f.env,job,repository,runtimeLeaseOwner:f.lease})));
 assert.equal(results.filter(r=>r?.advanced===true).length,1);
 const saved=await f.canonical.get(job.id);
 assert.equal(saved.result_json.max2_local_planning_archive.length,1);
 assert.equal(saved.status,'QUEUED');
 assert.equal(f.dispatches(),1);
},proofSetup));

registerTeacherDecisionTests(fixture,candidate);

import {assertRunningHeartbeat} from '../helpers/max2-running-heartbeat.mjs';
test('Teacher heartbeat during the running command check uses the device read time',async()=>{
 let checked=false, failure;
 await fixture(async f=>{
  await f.run();
  assert.equal(f.dispatches(),1);
 },{claimAudit:async input=>{
  try{await assertRunningHeartbeat(input);checked=true;}catch(error){failure=error;}
  finally{
   await input.db.prepare("UPDATE computer_commands SET status='FAILED',error_code=?,finished_at=? WHERE id=? AND status='RUNNING'")
    .bind('SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED',Date.now(),input.row.id).run();
  }
 }});
 if(failure) throw failure;
 assert.equal(checked,true);
});

import {registerExpiredPlanTests} from '../helpers/max2-expired-plan.mjs';
registerExpiredPlanTests({fixture,rotatedApproval,failedPlan});


test('impossible terminal Teacher timestamps cannot archive or authorize a replacement',async()=>{
 for(const fault of ['future-finish','zero-created']){
  await fixture(async f=>{
   assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
   const j=await f.canonical.get(f.job.id);
   const record=j.result_json.max2_local_teacher_retry_archive[0].receipt;
   if(fault==='future-finish'){
    await f.db.prepare('UPDATE computer_commands SET finished_at=? WHERE id=?').bind(Date.now()+60000,record.commandId).run();
   }else{
    await f.db.prepare('UPDATE computer_commands SET created_at=0 WHERE id=?').bind(record.commandId).run();
   }
   await f.canonical.update(j.id,{result_json:{...j.result_json,max2_local_teacher_receipts:[record],max2_local_teacher_retry_archive:[]}},{expected:j});
   for(let i=0;i<2;i++){
    const result=await f.run();
    assert.equal(result.code,'MAX2_LOCAL_TEACHER_RESULT_UNVERIFIED');
    assert.equal(result.advanced,false);
    assert.equal(result.releaseAuthorized,false);
   }
   const saved=await f.canonical.get(j.id);
   assert.equal(saved.status,'WAITING_TEACHER');
   assert.deepEqual(saved.result_json.max2_local_teacher_receipts,[record]);
   assert.deepEqual(saved.result_json.max2_local_teacher_retry_archive,[]);
   assert.equal(f.dispatches(),1);
  },{terminalStatus:'FAILED'});
 }
});


test('Teacher accepts only complete bounded segmented inspection evidence',()=>{
 const j=waiting(),i=j.result_json.teacher_bridge.request.inspection;
 const e=i.evidence[0];
 Object.assign(e,{read_mode:'segmented',start_line:1,end_line:401,total_lines:401,bytes:200900});
 assert.equal(hasUsableMax2TeacherInspection(i,'owner/repo',candidate,'src/test.js'),true);
 assert.ok(buildLocalTeacherMessages(j));
 for(const patch of [
  {start_line:2},{end_line:400},{total_lines:402},{total_lines:4001,end_line:4001},
  {total_lines:0,end_line:0},{bytes:1000001},{read_mode:'unknown'},
  {total_lines:'401'},{branch:sha},{repository:'other/repo'}
 ]){
  const bad=structuredClone(j),inspection=bad.result_json.teacher_bridge.request.inspection;
  Object.assign(inspection.evidence[0],patch);
  assert.equal(hasUsableMax2TeacherInspection(inspection,'owner/repo',candidate,'src/test.js'),false);
  assert.equal(buildLocalTeacherMessages(bad),null);
 }
});


test('shared inspection coverage preserves legacy evidence and exact segment bounds',()=>{
 const valid={read_mode:'segmented',start_line:1,end_line:4000,total_lines:4000,bytes:1000000};
 assert.equal(hasValidMax2InspectionCoverage(valid),true);
 assert.equal(hasValidMax2InspectionCoverage({...valid,partial:false}),true);
 assert.equal(hasValidMax2InspectionCoverage({bytes:1}),true);
 for(const invalid of [null,undefined,{}, {bytes:0},{bytes:-1},{bytes:1.5},{bytes:'1'},
  {...valid,bytes:1000001},{...valid,total_lines:4001,end_line:4001},
  {...valid,start_line:2},{...valid,end_line:3999},{...valid,read_mode:null},
  {...valid,partial:true},{...valid,partial:null},{...valid,partial:0},{...valid,partial:'false'},{...valid,read_mode:undefined},{bytes:100,partial:true},
  {bytes:100,start_line:1},{bytes:100,end_line:1},{bytes:100,total_lines:1}]){
  assert.equal(hasValidMax2InspectionCoverage(invalid),false);
 }
});
