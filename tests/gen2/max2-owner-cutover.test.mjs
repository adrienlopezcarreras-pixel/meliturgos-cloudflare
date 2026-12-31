import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMax2CutoverRequest, sealMax2OwnerCutover, readMax2OwnerCutover, canAuthorizeMax2Pilot, verifyMax2BridgeAuthorization, max2CutoverClockExpiredOnly, refreshExpiredMax2OwnerCutover } from '../../src/evolution/max2-owner-cutover.js';
import { runMax2RuntimeHandoff } from '../../src/evolution/max2-runtime-handoff.js';

const workerSha='a'.repeat(40), candidateSha='b'.repeat(40), digest='c'.repeat(64);
function fixture(){
 const now=Date.now();
 const model=(name,reservedNeurons=100)=>({model:'@cf/test/'+name,outputLimit:512,reservedNeurons});
 const request={schema:'mel.max2.cutover-request/v1',confirm:true,jobId:'job-1',workerSha,candidateSha,
  teacherRequestId:'teacher-1',safetyReviewDigest:digest,executionPolicy:'METERED_CLOUD',
  modelSpecs:[model('one'),model('two')],implementationSpec:model('coder'),ttlMinutes:15};
 const control={paused:false,max_autonomy:true,owner_stopped:false,repair:null,repair_invalid:false,
  owner_control_version:7,launch_approved_sha:workerSha,launch_gate_digest:digest,updated_at:now-1000};
 control.max2_cutover=sealMax2OwnerCutover(normalizeMax2CutoverRequest(request),control);
 const job={id:'job-1',requested_by:'mel-autonomy',status:'TEACHER_APPROVED',result_json:{
  teacher_bridge:{status:'ANSWERED',request:{request_id:'teacher-1',candidate:{branch:'candidate/mel-clean-autonomy',sha:candidateSha}},
   review:{request_id:'teacher-1',verdict:'APPROVE_PLAN',development_allowed:true}}}};
 const db={prepare(sql){assert.match(sql,/SELECT status,last_seen,metadata_json FROM dev_bridge_state/);
   return {bind(id){assert.equal(id,'mel-autonomy-control');return {first:async()=>({status:'RUNNING',last_seen:now,metadata_json:JSON.stringify(control)})}}}}};
 return {now,request,control,job,db};
}
test('owner grant rejects missing confirmation, duplicate models, overspend and unsupported local grant',()=>{
 const {request}=fixture();
 assert.ok(normalizeMax2CutoverRequest(request));
 for(const patch of [{confirm:false},{ttlMinutes:121},{modelSpecs:[request.modelSpecs[0],request.modelSpecs[0]]},
   {implementationSpec:{...request.implementationSpec,reservedNeurons:5400}},{executionPolicy:'LOCAL_ONLY'}]){
   assert.equal(normalizeMax2CutoverRequest({...request,...patch}),null);
 }
});
test('clean canonical Teacher approval is required before selecting a pilot',()=>{
 const {request,job}=fixture();
 assert.equal(canAuthorizeMax2Pilot(job,request),true);
 assert.equal(canAuthorizeMax2Pilot({...job,status:'CLAIMED'},request),false);
 assert.equal(canAuthorizeMax2Pilot({...job,result_json:{...job.result_json,work_dag:{id:'old'}}},request),false);
 job.result_json.teacher_bridge.review.development_allowed=false;
 assert.equal(canAuthorizeMax2Pilot(job,request),false);
});
test('owner stop, pause, control version change and expiration deny the existing grant',async()=>{
 for(const patch of [{owner_stopped:true},{paused:true},{owner_control_version:8},{repair_invalid:true}]){
  const {job,db,control,now}=fixture();
  assert.equal((await readMax2OwnerCutover(db,job,{now})).allowed,true);
  Object.assign(control,patch);
  const result=await readMax2OwnerCutover(db,job,{now});
  assert.equal(result.selected,true);
  assert.equal(result.allowed,false);
 }
 const {job,db,control}=fixture();
 assert.equal((await readMax2OwnerCutover(db,job,{now:control.max2_cutover.expiresAt})).allowed,false);
});
test('MAX2 grant wall-clock lifetime is independent of the monotonic CAS revision',async()=>{
 const {job,db,control,request,now}=fixture();
 control.updated_at=now+5;
 control.owner_control_version=control.updated_at;
 control.max2_cutover=sealMax2OwnerCutover(normalizeMax2CutoverRequest(request),control,{approvedAt:now});
 const grant=control.max2_cutover;
 assert.equal(grant.ownerControlVersion,now+5);
 assert.equal(grant.approvedAt,now);
 assert.equal(grant.expiresAt,now+request.ttlMinutes*60_000);
 assert.equal((await readMax2OwnerCutover(db,job,{now:now-1})).allowed,false);
 assert.equal((await readMax2OwnerCutover(db,job,{now})).allowed,true);
 assert.equal((await readMax2OwnerCutover(db,job,{now:grant.expiresAt})).allowed,false);
 control.owner_stopped=true;
 assert.equal((await readMax2OwnerCutover(db,job,{now})).allowed,false);
});
test('runtime selected pilot cannot invoke cloud when PC mode is explicit, even if cloud binding is present',async()=>{
 const {job,db}=fixture();
 let calls=0;
 const cloud={run(){calls++;throw Error('UNEXPECTED_CLOUD_CALL')}};
 const result=await runMax2RuntimeHandoff({env:{DB:db,MEL_MAX2_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:workerSha,
   MEL_INFERENCE:'local-pc',AI:cloud,MEL_CLOUD_AI:cloud},job,runtimeLeaseOwner:'lease-1'});
 assert.equal(result.handled,true);
 assert.equal(result.kind,'WAIT');
 assert.equal(result.code,'MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
 assert.equal(result.cloudFallbackAllowed,false);
 assert.equal(calls,0);
});
test('runtime selection remains stopped when feature disabled or owner revokes the grant',async()=>{
 const {job,db,control}=fixture();
 const env={DB:db,MEL_DEPLOYED_GIT_SHA:workerSha};
 assert.equal((await runMax2RuntimeHandoff({env,job})).code,'MAX2_RUNTIME_DISABLED');
 control.owner_stopped=true;
 const stopped=await runMax2RuntimeHandoff({env:{...env,MEL_MAX2_RUNTIME_ENABLED:'true'},job,runtimeLeaseOwner:'lease-1'});
 assert.equal(stopped.handled,true);
 assert.equal(stopped.kind,'WAIT');
 assert.equal(stopped.cloudFallbackAllowed,false);
});
test('marked receipt mission without a verifiable grant or complete package cannot reach Bridge',async()=>{
 const {job,db,control}=fixture();
 job.result_json.max2_implementation_intent={schema:'mel.max2.implementation-intent/v1'};
 assert.equal((await verifyMax2BridgeAuthorization(db,job)).allowed,false);
 delete control.max2_cutover;
 const result=await verifyMax2BridgeAuthorization(db,job);
 assert.equal(result.selected,true);
 assert.equal(result.allowed,false);
});

test('local grant requires distinct pinned manifests on one exact device and no neuron reservations',()=>{
 const {request,control}=fixture();
 const a={model:'local-a:1b',outputLimit:256,deviceId:'pc-1',modelDigest:'d'.repeat(64)};
 const b={model:'local-b:1b',outputLimit:256,deviceId:'pc-1',modelDigest:'e'.repeat(64)};
 const local={...request,executionPolicy:'LOCAL_ONLY',modelSpecs:[a,b],implementationSpec:a};
 const normalized=normalizeMax2CutoverRequest(local);
 assert.ok(normalized);
 assert.equal(sealMax2OwnerCutover(normalized,control).modelSpecs[0].deviceId,'pc-1');
 for(const patch of [{modelSpecs:[a,{...b,deviceId:'pc-2'}]},{modelSpecs:[a,{...b,modelDigest:a.modelDigest}]},
   {modelSpecs:[a,{...b,model:a.model.toUpperCase()}]},{implementationSpec:{...a,reservedNeurons:0}},
   {implementationSpec:{...a,model:'example-cloud:latest'}},{implementationSpec:{...a,outputLimit:513}},
   {implementationSpec:{...a,deviceId:'pc-2'}}])
  assert.equal(normalizeMax2CutoverRequest({...local,...patch}),null);
});
test('local owner grant cannot dispatch until separate gate is enabled or publish Bridge in evidence-only phase',async()=>{
 const {request,control,job,db}=fixture();
 const a={model:'local-a:1b',outputLimit:256,deviceId:'pc-1',modelDigest:'d'.repeat(64)};
 const b={...a,model:'local-b:1b',modelDigest:'e'.repeat(64)};
 control.max2_cutover=sealMax2OwnerCutover(normalizeMax2CutoverRequest({...request,executionPolicy:'LOCAL_ONLY',
   modelSpecs:[a,b],implementationSpec:a}),control);
 let cloudCalls=0;
 const cloud={run(){cloudCalls++;throw Error('UNEXPECTED_CLOUD_CALL');}};
 const out=await runMax2RuntimeHandoff({env:{DB:db,AI:cloud,MEL_MAX2_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:workerSha},job,runtimeLeaseOwner:'lease-1'});
 assert.equal(out.code,'MAX2_LOCAL_RUNTIME_DISABLED');
 assert.equal(out.handled,true);
 assert.equal(out.cloudFallbackAllowed,false);
 assert.equal(cloudCalls,0);
 job.result_json.max2_local_journal=[{nodeId:'plan-1'}];
 assert.equal((await verifyMax2BridgeAuthorization(db,job)).code,'MAX2_LOCAL_BRIDGE_PUBLICATION_NOT_QUALIFIED');
});

test('local candidate publication is a separate explicit owner grant, never implicit or metered',()=>{
 const {request,control}=fixture();
 const a={model:'local-a:1b',outputLimit:256,deviceId:'pc-1',modelDigest:'d'.repeat(64)};
 const b={...a,model:'local-b:1b',modelDigest:'e'.repeat(64)};
 const local={...request,executionPolicy:'LOCAL_ONLY',modelSpecs:[a,b],implementationSpec:a};
 assert.equal(sealMax2OwnerCutover(normalizeMax2CutoverRequest(local),control).localPublication,false);
 assert.equal(sealMax2OwnerCutover(normalizeMax2CutoverRequest({...local,localPublication:true}),control).localPublication,true);
 assert.equal(normalizeMax2CutoverRequest({...local,localPublication:'true'}),null);
 assert.equal(normalizeMax2CutoverRequest({...request,localPublication:true}),null);
});

test('receipt-backed MAX2 repairs cannot enter the legacy lane or erase exhausted evidence',async()=>{
 const {job,db,control}=fixture();
 const {beginAutomaticRepair}=await import('../../src/evolution/autonomy-repair.js');
 const {unansweredExhaustedRepair}=await import('../../src/evolution/autonomy-runtime-core.js');
 const marked={...job,status:'FAILED',error:'MAX_REPAIR_ATTEMPTS_EXHAUSTED',result_json:{...job.result_json,
   max2_local_journal:[{nodeId:'max2-plan-1',operationId:'local-proof'}],
   repair_cycle:{attempts:1,failed_tests:[{passed:false,error:'SyntaxError'}]}}};
 const before=structuredClone(marked);
 assert.equal(unansweredExhaustedRepair(marked),null);
 await assert.rejects(beginAutomaticRepair(db,marked,control),{code:'MAX2_REPAIR_REAUTHORIZATION_REQUIRED'});
 assert.deepEqual(marked,before);
 const result=await runMax2RuntimeHandoff({env:{DB:db,MEL_MAX2_RUNTIME_ENABLED:'true'},job:{...marked,status:'REPAIR_REQUIRED'},runtimeLeaseOwner:'lease-1'});
 assert.equal(result.code,'MAX2_REPAIR_REAUTHORIZATION_REQUIRED');
 assert.equal(result.advanced,false);assert.equal(result.cloudFallbackAllowed,false);
});

test('runtime refuses metered handoff for sticky local evidence even without PC mode or DAG',async()=>{
 for(const evidence of [
  {max2_local_journal:[{operationId:'prior-local'}]},
  {max2_local_journal:{invalid:true}},
  {max2_implementation_intent:{executionPolicy:'LOCAL_ONLY'}},
 ]){
  const {job,db}=fixture();
  Object.assign(job.result_json,evidence);
  let calls=0;
  const cloud={run(){calls++;throw Error('UNEXPECTED_CLOUD_CALL')}};
  const result=await runMax2RuntimeHandoff({env:{DB:db,MEL_MAX2_RUNTIME_ENABLED:'true',
    MEL_DEPLOYED_GIT_SHA:workerSha,AI:cloud,MEL_CLOUD_AI:cloud},job,runtimeLeaseOwner:'lease-1'});
  assert.equal(result.handled,true);
  assert.equal(result.kind,'WAIT');
  assert.equal(result.code,'MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
  assert.equal(result.cloudFallbackAllowed,false);
  assert.equal(calls,0);
 }
});

test('damaged or partial MAX2 receipt identity cannot fall through to legacy without a grant',async()=>{
 for(const evidence of [
  {max2_local_journal:{invalid:true}},
  {max2_provider_journal:{}},
  {max2_repair_archive:{}},
  {max2_repair_revision:false},
  {max2_repair_revision:0},
  {max2_repair_revision:''},
  {work_dag:{max2_execution_policy:'LOCAL_ONLY'}},
  {work_dag:{max2_execution_policy:'METERED_CLOUD',nodes:{some:'invalid'}}},
  {work_dag:{nodes:[{local_receipt:{id:'prior'}}]}},
 ]){
  const {job,db,control,request}=fixture();
  delete control.max2_cutover;
  Object.assign(job.result_json,evidence);
  const before=structuredClone(job);
  assert.equal(canAuthorizeMax2Pilot(job,request),false);
  assert.equal((await readMax2OwnerCutover(db,job)).selected,true);
  assert.equal((await verifyMax2BridgeAuthorization(db,job)).allowed,false);
  for(const enabled of ['true','false']){
   const result=await runMax2RuntimeHandoff({env:{DB:db,MEL_MAX2_RUNTIME_ENABLED:enabled},job});
   assert.equal(result.handled,true);
   assert.equal(result.kind,'WAIT');
   assert.equal(result.cloudFallbackAllowed,false);
  }
  assert.deepEqual(job,before);
 }
});
test('clean legacy mission with empty journals is not retroactively claimed by MAX2',async()=>{
 const {job,db,control,request}=fixture();
 delete control.max2_cutover;
 Object.assign(job.result_json,{max2_local_journal:[],max2_provider_journal:[],max2_repair_archive:[]});
 assert.equal(canAuthorizeMax2Pilot(job,request),true);
 assert.equal((await readMax2OwnerCutover(db,job)).selected,false);
});

test('unreadable DAG nodes deny metered handoff with an explicit WAIT rather than throwing',async()=>{
 for(const dag of [{nodes:{}},{nodes:null},{nodes:[null]},{nodes:[42]},'invalid']){
  const {job,db}=fixture();
  job.result_json.work_dag=dag;
  let calls=0;
  const cloud={run(){calls++;throw Error('UNEXPECTED_CLOUD_CALL')}};
  const result=await runMax2RuntimeHandoff({env:{DB:db,MEL_MAX2_RUNTIME_ENABLED:'true',
    MEL_DEPLOYED_GIT_SHA:workerSha,AI:cloud,MEL_CLOUD_AI:cloud},job,runtimeLeaseOwner:'lease-1'});
  assert.equal(result.handled,true);
  assert.equal(result.kind,'WAIT');
  assert.equal(result.code,'MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
  assert.equal(result.cloudFallbackAllowed,false);
  assert.equal(calls,0);
 }
 const {isMax2LocalOnly}=await import('../../src/evolution/max2-local-only-policy.js');
 assert.equal(isMax2LocalOnly({},null),false);
 assert.equal(isMax2LocalOnly({},{max2_execution_policy:'METERED_CLOUD',nodes:[{payload:{policy:'METERED_CLOUD'}}]}),false);
});

test('retired MAX2 runtime rejects a clean mission without falling back',async()=>{
 for(const mode of ['absent','other-job']){
  const {job,db,control}=fixture();
  if(mode==='absent') delete control.max2_cutover;
  else control.max2_cutover={...control.max2_cutover,jobId:'another-job'};
  const before=structuredClone(job);
  assert.equal((await readMax2OwnerCutover(db,job)).selected,false);
  const auth=await readMax2OwnerCutover(db,job,{required:true});
  assert.equal(auth.selected,true);
  assert.equal(auth.allowed,false);
  assert.equal(auth.code,'MAX2_OWNER_CUTOVER_REQUIRED');
  let calls=0;
  const cloud={run(){calls++;throw Error('UNEXPECTED_CLOUD_CALL')}};
  const result=await runMax2RuntimeHandoff({env:{DB:db,MEL_MAX2_RETIRED:'true',MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
    MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
    MEL_DEPLOYED_GIT_SHA:workerSha,AI:cloud,MEL_CLOUD_AI:cloud},job,runtimeLeaseOwner:'lease-1'});
  assert.equal(result.handled,true);
  assert.equal(result.kind,'WAIT');
  assert.equal(result.code,'MAX2_RETIRED');
  assert.equal(result.cloudFallbackAllowed,false);
  assert.equal(calls,0);
  assert.deepEqual(job,before);
 }
});

test('valid existing grant cannot treat malformed repair archives or markers as a clean initial grant',async()=>{
 for(const evidence of [
  {max2_repair_archive:{}},{max2_repair_archive:{length:0}},
  {max2_repair_archive:0},{max2_repair_archive:''},{max2_repair_archive:false},
  {max2_repair_revision:false},{max2_repair_revision:0},{max2_repair_revision:''}
 ]){
  const {job,db,now}=fixture();
  assert.equal((await readMax2OwnerCutover(db,job,{now})).allowed,true);
  Object.assign(job.result_json,evidence);
  const before=structuredClone(job);
  const auth=await readMax2OwnerCutover(db,job,{now,required:true});
  assert.equal(auth.selected,true);
  assert.equal(auth.allowed,false);
  assert.equal(auth.code,'MAX2_OWNER_CUTOVER_REQUIRED');
  let calls=0;
  const cloud={run(){calls++;throw Error('UNEXPECTED_CLOUD_CALL')}};
  const result=await runMax2RuntimeHandoff({env:{DB:db,MEL_MAX2_RUNTIME_ENABLED:'true',
    MEL_DEPLOYED_GIT_SHA:workerSha,AI:cloud,MEL_CLOUD_AI:cloud},job,runtimeLeaseOwner:'lease-1'});
  assert.equal(result.kind,'WAIT');
  assert.equal(result.code,'MAX2_OWNER_CUTOVER_REQUIRED');
  assert.equal(result.cloudFallbackAllowed,false);
  assert.equal(calls,0);
  assert.deepEqual(job,before);
 }
 for(const archive of [undefined,null,[]]){
  const {job,db,now}=fixture();
  job.result_json.max2_repair_archive=archive;
  assert.equal((await readMax2OwnerCutover(db,job,{now})).allowed,true);
 }
});

test('green PC without a pilot grant cannot fall through to the legacy cloud Council when feature flags are missing',async()=>{
 for(const marker of [{MEL_INFERENCE:'local-pc'},{AI:{__melLocalPc:true,run(){throw Error('UNEXPECTED_INFERENCE')}}}]){
  for(const flags of [{},{MEL_MAX2_RUNTIME_ENABLED:'false'},{MEL_MAX2_RUNTIME_ENABLED:'true'},
    {MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'}]){
   const {job,db,control}=fixture();
   delete control.max2_cutover;
   job.status='PLANNING';
   const before=structuredClone(job);
   let calls=0;
   const cloud={run(){calls++;throw Error('UNEXPECTED_CLOUD_CALL')}};
   const result=await runMax2RuntimeHandoff({env:{DB:db,AI:cloud,MEL_CLOUD_AI:cloud,...marker,...flags},job});
   assert.equal(result.handled,true);
   assert.equal(result.kind,'WAIT');
   assert.equal(result.code,flags.MEL_MAX2_RUNTIME_ENABLED!=='true'?'MAX2_RUNTIME_DISABLED':
      flags.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true'?'MAX2_LOCAL_RUNTIME_DISABLED':'MAX2_OWNER_CUTOVER_REQUIRED');
   assert.equal(result.cloudFallbackAllowed,false);
   assert.equal(result.advanced,false);
   assert.equal(calls,0);
   assert.deepEqual(job,before);
  }
 }
});

test('production MAX2_ONLY disables legacy regardless of PC availability, including missing flags',async()=>{
 for(const flags of [{},{MEL_MAX2_RUNTIME_ENABLED:'true'},{MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'}]){
  const {job,db,control}=fixture();
  delete control.max2_cutover;
  job.status='PLANNING';
  const before=structuredClone(job);
  let calls=0;
  const cloud={run(){calls++;throw Error('UNEXPECTED_CLOUD_CALL')}};
  const result=await runMax2RuntimeHandoff({env:{DB:db,AI:cloud,MEL_CLOUD_AI:cloud,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',...flags},job});
  assert.equal(result.handled,true);
  assert.equal(result.kind,'WAIT');
  assert.equal(result.code,flags.MEL_MAX2_RUNTIME_ENABLED!=='true'?'MAX2_RUNTIME_DISABLED':
    flags.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true'?'MAX2_LOCAL_RUNTIME_DISABLED':'MAX2_OWNER_CUTOVER_REQUIRED');
  assert.equal(result.cloudFallbackAllowed,false);
  assert.equal(calls,0);assert.deepEqual(job,before);
 }
});
test('MAX2_ONLY never admits a metered grant even if the PC is offline',async()=>{
 const {job,db}=fixture();
 let calls=0;
 const cloud={run(){calls++;throw Error('UNEXPECTED_CLOUD_CALL')}};
 const result=await runMax2RuntimeHandoff({env:{DB:db,AI:cloud,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
  MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:workerSha},job,runtimeLeaseOwner:'lease-1'});
 assert.equal(result.code,'MAX2_LOCAL_ONLY_REQUIRED');
 assert.equal(result.handled,true);assert.equal(calls,0);
});
test('direct autonomous core tick with production mode and disabled engine performs no legacy operations',async()=>{
 const {runAutonomyRuntimeTick}=await import('../../src/evolution/autonomy-runtime-core.js');
 let calls=0;
 const forbidden=()=>{calls++;throw Error('UNEXPECTED_LEGACY_OPERATION')};
 for(const flags of [{},{MEL_MAX2_RUNTIME_ENABLED:'true'}]){
  const r=await runAutonomyRuntimeTick({MEL_AUTONOMY_ENGINE:'MAX2_ONLY',...flags,AI:{run:forbidden},DB:{prepare:forbidden}},
    {repository:{get:forbidden,list:forbidden,update:forbidden},fetchImpl:forbidden});
  assert.equal(r.status,flags.MEL_MAX2_RUNTIME_ENABLED?'MAX2_LOCAL_RUNTIME_DISABLED':'MAX2_RUNTIME_DISABLED');
  assert.equal(r.advanced,false);assert.equal(r.max2.cloudFallbackAllowed,false);
 }
 assert.equal(calls,0);
});
test('direct legacy Teacher entry cannot start an autonomous cloud council in MAX2_ONLY',async()=>{
 const {prepareAutonomyTeacherRequest}=await import('../../src/evolution/autonomy-runtime-core.js');
 const {job}=fixture();
 job.status='PLANNING';delete job.result_json.teacher_bridge;
 const before=structuredClone(job);let calls=0;
 const forbidden=()=>{calls++;throw Error('UNEXPECTED_LEGACY_OPERATION')};
 await assert.rejects(prepareAutonomyTeacherRequest({env:{MEL_AUTONOMY_ENGINE:'MAX2_ONLY',AI:{run:forbidden}},
  job,repository:{get:async()=>job,update:forbidden},fetchImpl:forbidden}),{code:'MAX2_LOCAL_PRETEACHER_REQUIRED'});
 assert.equal(calls,0);assert.deepEqual(job,before);
});

test('canonical production configuration keeps MAX2 retired and preserves legacy receipts without authorizing execution',async()=>{
 const {readFile}=await import('node:fs/promises');
 const config=JSON.parse(await readFile(new URL('../../wrangler.jsonc',import.meta.url),'utf8'));
 assert.equal(config.vars.MEL_AUTONOMY_ENGINE,'MAX3_ONLY');
 assert.equal(config.vars.MAX3_ASSIGNMENT_ENABLED,'false');
 for(const vars of [config.vars, {...config.vars,MEL_AUTONOMY_ENGINE:'MAX2_ONLY'}]){
 assert.equal(vars.MEL_MAX2_RETIRED,'true');
 assert.equal(vars.MEL_MAX2_RUNTIME_ENABLED,'true');
 assert.equal(vars.MEL_MAX2_LOCAL_RUNTIME_ENABLED,'true');
 assert.notEqual(vars.MEL_MAX2_LOCAL_PUBLICATION_ENABLED,'true');
 assert.equal(vars.MEL_MAX2_LOCAL_PUBLICATION_ENABLED,'OWNER_SIGNED_CANDIDATE');
 const {candidateLaunch,authorizedPackage}=await import('../../src/evolution/max2-candidate-qualification.js');
 assert.equal(candidateLaunch(vars,{paused:false,max_autonomy:true}),null);
 assert.equal(await authorizedPackage(vars,{allowed:true,grant:{localPublication:true,executionPolicy:'LOCAL_ONLY'}},{}),false);
 assert.notEqual(vars.MEL_MAX2_REPAIR_RUNTIME_ENABLED,'true');
 const preview=config.env.preview.vars;
 assert.equal(preview.MEL_RUNTIME_ENV,'preview');
 assert.equal(preview.MEL_PREVIEW_ISOLATED,'true');
 assert.equal(preview.MEL_AUTONOMY_ENGINE,'MAX2_ONLY');
 assert.equal(preview.MEL_MAX2_RETIRED,'true');
 assert.equal(preview.MEL_MAX2_RUNTIME_ENABLED,'true');
 assert.equal(preview.MEL_MAX2_LOCAL_RUNTIME_ENABLED,'true');
 assert.notEqual(preview.MEL_MAX2_LOCAL_PUBLICATION_ENABLED,'true');
 assert.notEqual(preview.MEL_MAX2_REPAIR_RUNTIME_ENABLED,'true');
 const {max2OnlyDisabledReason}=await import('../../src/evolution/max2-runtime-handoff.js');
 const {isMax2LocalOnly,readMax2LocalReleasePreflight}=await import('../../src/evolution/max2-local-only-policy.js');
 const {evaluateMax2RuntimeCandidateAdmission}=await import('../../src/evolution/max2-runtime-candidate-admission.js');
 assert.equal(max2OnlyDisabledReason(vars),'MAX2_RETIRED');
 assert.equal(isMax2LocalOnly(vars),true);
 assert.equal((await readMax2LocalReleasePreflight(vars)).mode_selected,false);
 assert.equal((await readMax2LocalReleasePreflight(vars)).activation_authorized,false);
 const {job,db,control}=fixture();
 delete control.max2_cutover;
 job.status='PLANNING';
 const before=structuredClone(job);
 let calls=0;
 const env={...vars,DB:db};
 Object.defineProperties(env,{AI:{get(){calls++;throw Error('UNEXPECTED_AI');}},
  MEL_CLOUD_AI:{get(){calls++;throw Error('UNEXPECTED_CLOUD');}}});
 assert.equal(evaluateMax2RuntimeCandidateAdmission(env,{}).code,'MAX2_LOCAL_READINESS_REQUIRED');
 const result=await runMax2RuntimeHandoff({env,job});
 assert.equal(result.kind,'WAIT');
 assert.equal(result.code,'MAX2_RETIRED');
 assert.equal(result.cloudFallbackAllowed,false);
 assert.deepEqual(job,before);
 assert.equal(calls,0);
 }
});

test('an unchanged local grant refreshes after its clock expires and a stopped grant does not', async () => {
  const device = 'pc-1';
  const spec = (model, digest) => ({ model, modelDigest: digest, deviceId: device, outputLimit: 256 });
  const request = normalizeMax2CutoverRequest({
    schema: 'mel.max2.cutover-request/v1', confirm: true, jobId: 'job-1', workerSha, candidateSha,
    teacherRequestId: 'teacher-1', safetyReviewDigest: digest, executionPolicy: 'LOCAL_ONLY', localPublication: false,
    modelSpecs: [spec('qwen3:8b', 'd'.repeat(64)), spec('qwen2.5-coder:7b', 'e'.repeat(64))],
    implementationSpec: spec('qwen2.5-coder:7b', 'e'.repeat(64)), ttlMinutes: 15,
  });
  assert.ok(request);
  const approvedAt = Date.now() - 20 * 60_000;
  const control = {
    paused: false, max_autonomy: true, owner_stopped: false, repair: null, repair_invalid: false,
    owner_control_version: 7, launch_approved_sha: workerSha, launch_gate_digest: digest, updated_at: approvedAt,
    status: 'MAX_AUTONOMY',
  };
  control.max2_cutover = sealMax2OwnerCutover(request, control, { approvedAt });
  const job = { id: 'job-1', requested_by: 'mel-autonomy', status: 'TEACHER_APPROVED', result_json: {
    teacher_bridge: { status: 'ANSWERED', request: { request_id: 'teacher-1', candidate: { branch: 'candidate/mel-clean-autonomy', sha: candidateSha } },
      review: { request_id: 'teacher-1', verdict: 'APPROVE_PLAN', development_allowed: true } } } };
  job.updated_at = approvedAt;
  const policy = { modelSpecs: request.modelSpecs, implementationSpec: request.implementationSpec };
  const review = { schema: 'mel.max2.one-click-review/v1', policy, workerSha, launchGateDigest: digest,
    ownerControlVersion: 7, jobId: job.id, candidateSha, teacherRequestId: request.teacherRequestId };
  control.max2_one_click_review = review;
  control.max2_cutover.safetyReviewDigest = (await import('node:crypto')).createHash('sha256').update(JSON.stringify(review)).digest('hex');
  const now = control.max2_cutover.expiresAt;
  assert.equal(max2CutoverClockExpiredOnly(control, control.status, now), true);
  const seen = await readMax2OwnerCutover({ prepare(){ return { bind(){ return { first: async () => ({ status: 'MAX_AUTONOMY', last_seen: now, metadata_json: JSON.stringify(control) }) }; } }; } }, job, { now });
  assert.equal(seen.allowed, false);
  assert.equal(seen.expiredOnly, true);
  control.owner_stopped = true;
  assert.equal(max2CutoverClockExpiredOnly(control, control.status, now), false);
  control.owner_stopped = false;
  const leaseSeen = now + 10_000;
  let stored = JSON.stringify(control);
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          if (sql.startsWith('UPDATE')) {
            assert.equal(args[4], 'MAX_AUTONOMY');
            stored = args[1];
            return { run: async () => ({ meta: { changes: 1 } }) };
          }
          return {
            first: async () => {
              if (args[0] === 'runtime-lease:autonomy-heartbeat') return { status: 'LEASED:lease-1', last_seen: leaseSeen, metadata_json: JSON.stringify({ kind: 'AUTONOMY_RUNTIME_LEASE', expires_at: leaseSeen }) };
              if (args[0] === 'mel-global-maintenance-fence') return { status: 'CLEAR' };
              return { status: 'MAX_AUTONOMY', last_seen: now, metadata_json: stored };
            },
          };
        },
      };
    },
  };
  const options = { now, leaseOwner: 'lease-1', deviceId: device, workerSha, policy };
  for (const patch of [{workerSha:candidateSha}, {deviceId:'other-pc'}, {signal:{aborted:true}}, {policy:null}, {leaseOwner:'other'}]) {
    assert.equal((await refreshExpiredMax2OwnerCutover(db, job, {...options, ...patch})).ok, false);
    assert.deepEqual(JSON.parse(stored), control);
  }
  for (const patch of [{owner_stopped:true}, {paused:true}, {repair:{}}, {max2_release_reauthorization_required:true},
    {max2_one_click_review:null}, {max2_cutover:{...control.max2_cutover,localPublication:true}}]) {
    const before = stored = JSON.stringify({...control, ...patch});
    assert.equal((await refreshExpiredMax2OwnerCutover(db, job, options)).ok, false);
    assert.equal(stored, before);
  }
  stored = JSON.stringify(control);
  const refreshed = await refreshExpiredMax2OwnerCutover(db, job, options);
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.grant.approvedAt, now);
  assert.equal(refreshed.grant.expiresAt, now + 15 * 60_000);
  assert.equal(refreshed.grant.jobId, 'job-1');
  assert.equal(refreshed.grant.workerSha, workerSha);
  const again = await refreshExpiredMax2OwnerCutover(db, job, options);
  assert.equal(again.ok, false);
});

test('MAX2 hands a terminal planning-only review to the watchdog without publishing the chosen text',async()=>{
 const {max2RuntimeWaitCode}=await import('../../src/evolution/max2-runtime-handoff.js');
 const grant={jobId:'local',candidateSha:'a'.repeat(40),executionPolicy:'LOCAL_ONLY',localPublication:false};
 const plan={kind:'MAX2_LOCAL_PLANNING_QUALITY_VALIDATED',jobId:grant.jobId,candidateSha:grant.candidateSha,
  selected:{provider:'ollama-localhost',text:'private source'},proposalPersisted:false,activationAuthorized:false,
  releaseAuthorized:false,cloudFallbackAllowed:false};
 assert.equal(max2RuntimeWaitCode(plan,grant),'MAX2_LOCAL_PLANNING_ONLY_COMPLETE');
 for(const delta of [{jobId:'other'},{candidateSha:'b'.repeat(40)},{localPublication:true},{executionPolicy:'METERED_CLOUD'}]){
  assert.equal(max2RuntimeWaitCode(plan,{...grant,...delta}),null);
 }
 for(const delta of [{kind:'WAIT'},{proposalPersisted:true},{activationAuthorized:true},{releaseAuthorized:true},{cloudFallbackAllowed:true}]){
  assert.equal(max2RuntimeWaitCode({...plan,...delta},grant),null);
 }
 assert.equal(max2RuntimeWaitCode({kind:'WAIT',code:'MAX2_LOCAL_TERMINAL_FAILURE'},grant),'MAX2_LOCAL_TERMINAL_FAILURE');
});
