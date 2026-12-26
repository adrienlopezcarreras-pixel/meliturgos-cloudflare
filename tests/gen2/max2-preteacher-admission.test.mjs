import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMax2PreTeacherAdmission } from '../../src/evolution/max2-preteacher-admission.js';
import { AUTONOMY_RUNTIME_LEASE_KEY } from '../../src/evolution/autonomy-runtime-lease.js';
import { MAINTENANCE_FENCE_ID } from '../../src/maintenance/maintenance-gate.js';

const sha = 'a'.repeat(40);
const now = 100000;
function fixture() {
  const job = {id:'job-1',requested_by:'mel-autonomy',status:'PLANNING',updated_at:123};
  const raw = {paused:false,max_autonomy:true,owner_control_version:42,
    launch_approved_sha:sha,launch_gate_digest:'b'.repeat(64)};
  const state = {job:structuredClone(job), leaseOwner:'lease-1', leaseExpires:now+1000, maintenance:null,
    controlStatus:'MAX_AUTONOMY',controlReads:0,leaseReads:0,reads:0};
  const DB = {prepare(sql) {
    assert.match(sql,/^SELECT /);
    return {bind(id) { return {async first() {
      state.reads++;
      if(id==='mel-autonomy-control') {
        state.controlReads++;
        return {status:state.controlStatus,last_seen:42,metadata_json:JSON.stringify(raw)};
      }
      if(id===AUTONOMY_RUNTIME_LEASE_KEY) {
        state.leaseReads++;
        return {status:'LEASED:'+state.leaseOwner,last_seen:state.leaseExpires,
          metadata_json:JSON.stringify({kind:'AUTONOMY_RUNTIME_LEASE',expires_at:state.leaseExpires})};
      }
      assert.equal(id,MAINTENANCE_FENCE_ID);
      return state.maintenance;
    }}; }};
  }};
  const env = {DB,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',
    MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:sha};
  Object.defineProperties(env,{AI:{get(){throw Error('NO_AI');}},MEL_CLOUD_AI:{get(){throw Error('NO_CLOUD');}}});
  const args = {env,repository:{get:async()=>structuredClone(state.job)},job,
    runtimeLeaseOwner:'lease-1',now:()=>now};
  return {args,state,raw};
}

test('pre-Teacher admission is read-only and requires no implementation grant',async()=>{
  const {args,state}=fixture();
  const before=structuredClone(state.job);
  const r=await inspectMax2PreTeacherAdmission(args);
  assert.deepEqual(r,{allowed:true,code:'MAX2_PRETEACHER_PREPARATION_ONLY',
    executionPolicy:'LOCAL_ONLY',jobId:'job-1',jobRevision:123,workerSha:sha,
    ownerControlVersion:42,inferenceAllowed:false,developmentAllowed:false,releaseAuthorized:false});
  assert.equal(state.controlReads,2);assert.equal(state.leaseReads,2);
  assert.deepEqual(state.job,before);
});

test('flags, owner STOP, missing or wrong launch, lease and maintenance fail closed',async()=>{
  for(const change of [
    f=>delete f.args.env.MEL_MAX2_RUNTIME_ENABLED,
    f=>delete f.args.env.MEL_MAX2_LOCAL_RUNTIME_ENABLED,
    f=>delete f.args.env.MEL_AUTONOMY_ENGINE,
    f=>f.raw.paused=true,
    f=>f.raw.owner_stopped=true,
    f=>f.raw.max_autonomy=false,
    f=>f.raw.max2_release_reauthorization_required=true,
    f=>f.raw.max2_cutover={jobId:'another'},
    f=>f.raw.launch_approved_sha='c'.repeat(40),
    f=>delete f.raw.launch_gate_digest,
    f=>f.state.leaseOwner='different',
    f=>f.state.leaseExpires=now,
    f=>f.state.maintenance={status:'PAUSED'},
    f=>f.state.job.updated_at++,
    f=>f.state.job.status='TEACHER_APPROVED',
    f=>f.state.job.result_json={teacher_bridge:{status:'WAITING_TEACHER'}},
    f=>f.state.job.result_json={teacher_bridge:{status:'ANSWERED'}},
    f=>f.state.job.result_json={max2_local_journal:[{}]},
    f=>{f.args.job.status='QUEUED';f.state.job.status='QUEUED';},
    f=>{const c=new AbortController();c.abort();f.args.signal=c.signal;}
  ]) {
    const f=fixture();change(f);
    const r=await inspectMax2PreTeacherAdmission(f.args);
    assert.equal(r.allowed,false);
    assert.equal(r.inferenceAllowed,false);
    assert.equal(r.developmentAllowed,false);
    assert.equal(r.releaseAuthorized,false);
  }
});

test('STOP or lease loss during canonical job read cannot return admission',async()=>{
  for(const change of [f=>f.raw.owner_stopped=true,f=>f.state.leaseOwner='lost',
    f=>f.raw.owner_control_version++,f=>f.args.env.MEL_MAX2_LOCAL_RUNTIME_ENABLED='false']){
    const f=fixture();
    f.args.repository.get=async()=>{change(f);return structuredClone(f.state.job);};
    const r=await inspectMax2PreTeacherAdmission(f.args);
    assert.equal(r.allowed,false);
  }
});

test('explicit queue admission is distinct from preparation and never admits an old pending review',async()=>{
  const f=fixture();f.args.job.status='QUEUED';f.state.job.status='QUEUED';
  assert.equal((await inspectMax2PreTeacherAdmission(f.args)).allowed,false);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'claim'})).allowed,true);
  f.args.job.status='WAITING_TEACHER';f.args.job.result_json={teacher_bridge:{status:'WAITING_TEACHER',request:{request_id:'old'}}};
  f.state.job=structuredClone(f.args.job);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'mirror'})).allowed,false);
});
test('public direct production Teacher entry rejects even an existing preflight or pending review',async()=>{
  const {prepareAutonomyTeacherRequest}=await import('../../src/evolution/autonomy-runtime-core.js');
  const f=fixture();
  for(const bridge of [null,{status:'WAITING_TEACHER'},{status:'ANSWERED'}]){
    const job={...f.args.job,plan_json:{preflight:{execution_policy:'LOCAL_ONLY'}},result_json:{teacher_bridge:bridge}};
    await assert.rejects(prepareAutonomyTeacherRequest({env:f.args.env,job,repository:{
      get:async()=>job,update:()=>{throw Error('UNEXPECTED_WRITE');}
    }}),{code:'MAX2_LOCAL_PRETEACHER_REQUIRED'});
  }
});

test('only a persisted local degraded Teacher request can be mirrored; queuing is useful progress',async()=>{
  const {autonomyTickAdvanced}=await import('../../src/evolution/autonomy-runtime-core.js');
  const f=fixture(),j=f.args.job;
  j.status='WAITING_TEACHER';
  j.plan_json={max2_execution_policy:'LOCAL_ONLY',preflight:{
    execution_policy:'LOCAL_ONLY',provider_invocation_attempted:false,cloud_fallback_allowed:false,
    council:{degraded:true,development_allowed:false}}};
  j.result_json={teacher_bridge:{status:'WAITING_TEACHER',request:{
    type:'MEL_TEACHER_REVIEW_REQUEST',request_id:'review-1',target_sha:sha,candidate:{sha},
    provenance:{job_id:j.id},spec:{execution_policy:'LOCAL_ONLY',code_generation_allowed:false},
    council:{status:'DEGRADED',development_allowed:false}
  },evidence:{execution_policy:'LOCAL_ONLY',candidate_sha:sha}}};
  f.state.job=structuredClone(j);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'mirror'})).allowed,true);
  f.state.job.result_json.teacher_bridge.request.target_sha='c'.repeat(40);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'mirror'})).allowed,false);
  assert.equal(autonomyTickAdvanced(['MAX2_TEACHER_REQUEST_QUEUED']),true);
  assert.equal(autonomyTickAdvanced(['MAX2_WAITING_TEACHER']),false);
});

for(const proof of [false,true])test('canonical scheduler with real disposable SQLite queues exactly one local Teacher request and never calls AI, proof='+proof,async t=>{
  const {sqliteD1}=await import('../helpers/sqlite-d1.mjs');
  const {D1DevJobRepository}=await import('../../src/dev/d1-dev-job-repository.js');
  const {runAutonomyRuntimeTick}=await import('../../src/evolution/autonomy-runtime-core.js');
  const DB=sqliteD1();t.after(()=>DB.close());
  const repository=new D1DevJobRepository(DB);
  const {proofRecipeRoadmapItem}=await import('../../src/roadmap/proof-recipe-contracts.js');
  const {roadmapCodeMissionContext,roadmapCodeMissionGoal}=await import('../../src/evolution/roadmap-code-missions.js');
  const item=proof?proofRecipeRoadmapItem({id:'GEN2-16',title:'Module Lab',priority:'P0'}):
    {id:'TEST-MAX2-LOCAL',title:'Local review',status:'IN_PROGRESS',priority:'P0',next:'Inspect'};
  const created=await repository.create({id:'local-scheduler-integration',requested_by:'mel-autonomy',
    goal:proof?roadmapCodeMissionGoal(item):'Inspect the candidate without inference',
    optional_context:{roadmap_id:item.id,...(proof?{...roadmapCodeMissionContext(item),
      work_mode:item.mode,required_proof:item.required_proof}:{})}});
  const job=await repository.update(created.id,{status:'PLANNING'},{expected:created});
  const at=Date.now(),expiry=at+120000,owner='local-scheduler-lease';
  const control={paused:false,max_autonomy:true,owner_control_version:at,
    launch_approved_sha:sha,launch_gate_digest:'b'.repeat(64),source:'owner-ui',updated_at:at};
  await DB.prepare('INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',at,'MAX_AUTONOMY',JSON.stringify(control)).run();
  await DB.prepare('INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind(AUTONOMY_RUNTIME_LEASE_KEY,expiry,'LEASED:'+owner,
      JSON.stringify({kind:'AUTONOMY_RUNTIME_LEASE',expires_at:expiry})).run();
  const env={DB,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',
    MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:sha,MEL_GITHUB_REPOSITORY:'owner/repo',
    MEL_GITHUB_BRANCH:'candidate/mel-clean-autonomy',MEL_CANONICAL_CANDIDATE_SHA:sha};
  Object.defineProperties(env,{AI:{get(){throw Error('UNEXPECTED_AI');}},
    MEL_CLOUD_AI:{get(){throw Error('UNEXPECTED_CLOUD');}}});
  let reads=0,reply=null,missingHead=true;
  const fetchImpl=async url=>{
    const target=String(url);
    if(target.endsWith('/teacher-bridge/replies.jsonl'))return new Response(reply?JSON.stringify(reply):'',{status:200});
    if(missingHead)return new Response('missing candidate',{status:404});
    if(target.includes('/commits/'))return Response.json({sha});
    if(target.includes('/git/ref/heads/'))return Response.json({object:{sha}});
    if(target.startsWith('https://raw.githubusercontent.com/')){
      reads++;return new Response('export const fixture = true;',{status:200});
    }
    return new Response('fixture fallback',{status:403});
  };
  const options={repository,epochMs:0,onlyJobId:job.id,runtimeLeaseOwner:owner,fetchImpl,
    roadmap:[item]};
  const blocked=await runAutonomyRuntimeTick(env,options);
  assert.equal(blocked.max2?.code,'MAX2_CANDIDATE_HEAD_UNAVAILABLE');
  assert.equal(blocked.advanced,false);
  assert.equal(blocked.max2?.releaseAuthorized,false);
  assert.equal(blocked.max2?.cloudFallbackAllowed,false);
  const waiting=await repository.get(job.id);
  assert.equal(waiting.status,'COUNCIL_COMPLETE');
  assert.ok(!waiting.result_json?.teacher_bridge);
  assert.equal(reads,0);
  missingHead=false;
  const first=await runAutonomyRuntimeTick(env,options);
  assert.equal(first.max2?.kind,'TEACHER_REQUEST_QUEUED');
  assert.equal(first.advanced,true);
  const stored=await repository.get(job.id);
  assert.equal(stored.status,'WAITING_TEACHER');
  assert.equal(stored.plan_json.max2_execution_policy,'LOCAL_ONLY');
  assert.equal(stored.result_json.teacher_bridge.request.target_sha,sha);
  assert.equal(stored.result_json.teacher_bridge.request.spec.code_generation_allowed,false);
  assert.equal(stored.result_json.teacher_bridge.request.spec.local_planning_prompt_version,proof?7:5);
  assert.equal(stored.result_json.implementation_proposal,undefined);
  assert.ok(reads>0);
  const previousReads=reads;
  const second=await runAutonomyRuntimeTick(env,options);
  assert.equal(second.max2?.code,'MAX2_TEACHER_TRANSPORT_TOKEN_REQUIRED');
  assert.equal(second.advanced,false);
  assert.deepEqual(await repository.get(job.id),stored);
  assert.equal(reads,previousReads);
  reply={request_id:stored.result_json.teacher_bridge.request.request_id,target_sha:sha,verdict:'APPROVE_PLAN',feedback:'Fixture review of exact candidate.'};
  const third=await runAutonomyRuntimeTick(env,options);
  assert.equal((await repository.get(job.id)).status,'TEACHER_APPROVED');
  assert.equal(third.reconciliation?.applied?.[0]?.request_id,reply.request_id);
  assert.ok(third.progress?.events?.includes('MAX2_TEACHER_REPLY_RECONCILED'));
  assert.equal((await repository.list()).filter(j=>j.requested_by==='mel-autonomy').length,1);
});

test('old Teacher reviews cannot be reconciled in local mode and only untouched ones are eligible for archival',async()=>{
  const {isRetirableMax1TeacherReview}=await import('../../src/evolution/max2-preteacher-admission.js');
  const {reconcileRuntimeTeacherReplies}=await import('../../src/teachers/github-reply-reconciler.js');
  const {applyRuntimeTeacherReply}=await import('../../src/teachers/runtime-teacher-bridge.js');
  const f=fixture(),job=f.args.job;
  job.status='WAITING_TEACHER';job.files_json=[];job.tests_json=[];
  job.result_json={teacher_bridge:{status:'WAITING_TEACHER',request:{request_id:'legacy',target_sha:sha}}};
  f.state.job=structuredClone(job);
  assert.equal(isRetirableMax1TeacherReview(job),true);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'retire'})).allowed,true);
  assert.equal(isRetirableMax1TeacherReview({...job,files_json:[{path:'src/old.js'}]}),false);
  assert.equal(isRetirableMax1TeacherReview({...job,result_json:{...job.result_json,dev_bridge:{status:'CLAIMED'}}}),false);
  const repo={list:async()=>[job],update:()=>{throw Error('UNEXPECTED_WRITE');}};
  const out=await reconcileRuntimeTeacherReplies({repository:repo,localOnly:true,
    fetchImpl:()=>{throw Error('UNEXPECTED_FETCH');}});
  assert.equal(out.pending,0);
  await assert.rejects(applyRuntimeTeacherReply(repo,{request_id:'legacy',target_sha:sha,verdict:'APPROVE_PLAN'},{localOnly:true}),
    {code:'MAX2_LOCAL_TEACHER_REVIEW_REQUIRED'});
});

test('production initial grant must bind the exact approved local request rather than an old Teacher answer',async()=>{
  const {isMax2LocalTeacherApproval}=await import('../../src/evolution/max2-preteacher-admission.js');
  const job={id:'local-grant',requested_by:'mel-autonomy',status:'TEACHER_APPROVED',
    plan_json:{max2_execution_policy:'LOCAL_ONLY',preflight:{execution_policy:'LOCAL_ONLY',
      provider_invocation_attempted:false,cloud_fallback_allowed:false,council:{degraded:true,development_allowed:false}}},
    result_json:{teacher_bridge:{status:'ANSWERED',request:{type:'MEL_TEACHER_REVIEW_REQUEST',
      request_id:'new',target_sha:sha,candidate:{sha},provenance:{job_id:'local-grant'},
      spec:{execution_policy:'LOCAL_ONLY',code_generation_allowed:false},council:{status:'DEGRADED',development_allowed:false}},
      evidence:{execution_policy:'LOCAL_ONLY',candidate_sha:sha},
      review:{request_id:'new',target_sha:sha,verdict:'APPROVE_PLAN',development_allowed:true}}}};
  assert.equal(isMax2LocalTeacherApproval(job),true);
  for(const change of [
    j=>j.result_json.teacher_bridge.review.target_sha='c'.repeat(40),
    j=>j.result_json.teacher_bridge.review.request_id='old',
    j=>j.result_json.teacher_bridge.review.development_allowed=false,
    j=>delete j.plan_json,
    j=>delete j.result_json.teacher_bridge.evidence,
    j=>j.result_json.teacher_bridge.request.spec.execution_policy='METERED_CLOUD'
  ]){const changed=structuredClone(job);change(changed);assert.equal(isMax2LocalTeacherApproval(changed),false);}
});


test('deployed autonomy rejects explicit retired MAX1 and unknown engine selection',async()=>{
 const {max2OnlyRuntime,max2OnlyDisabledReason}=await import('../../src/evolution/max2-runtime-handoff.js');
 for(const mode of ['MAX1','LEGACY','']){
  const env={MEL_AUTONOMY_ENGINE:mode,MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
  assert.equal(max2OnlyRuntime(env),true);
  assert.equal(max2OnlyDisabledReason(env),'MAX1_RETIRED_MAX2_CONFIGURATION_REQUIRED');
 }
 assert.equal(max2OnlyDisabledReason({MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'}),null);
});

test('canonical input failures identify the missing input without touching authority or granting work',async()=>{
  for(const [change,code] of [
    [f=>{f.args.env.MEL_DEPLOYED_GIT_SHA='invalid'},'MAX2_PRETEACHER_WORKER_SHA_REQUIRED'],
    [f=>{f.args.repository=null},'MAX2_PRETEACHER_CANONICAL_REPOSITORY_REQUIRED'],
    [f=>{f.args.job.optional_context={work_mode:'VERIFY_RUNTIME'}},'MAX2_PRETEACHER_RUNTIME_VERIFICATION_REQUIRED'],
    [f=>{f.args.job.result_json={max2_local_journal:[{}]}},'MAX2_PRETEACHER_RECEIPT_RECOVERY_REQUIRED'],
    [f=>{f.args.job.requested_by='owner-chat'},'MAX2_PRETEACHER_INTERNAL_MISSION_REQUIRED'],
    [f=>{f.args.job.status='QUEUED'},'MAX2_PRETEACHER_MISSION_STATE_REQUIRED'],
    [f=>{delete f.args.job.updated_at},'MAX2_PRETEACHER_JOB_REVISION_REQUIRED'],
    [f=>{f.args.runtimeLeaseOwner='  '},'MAX2_PRETEACHER_LEASE_OWNER_REQUIRED']
  ]){
    const f=fixture();change(f);
    const out=await inspectMax2PreTeacherAdmission(f.args);
    assert.deepEqual(out,{allowed:false,code,executionPolicy:'LOCAL_ONLY',
      inferenceAllowed:false,developmentAllowed:false,releaseAuthorized:false});
    assert.equal(f.state.reads,0);
  }
});

test('MAX2 reviewed runtime verification has its own admission, never Teacher or inference authority',async()=>{
  const f=fixture();
  f.args.job.optional_context={work_mode:'VERIFY_RUNTIME',roadmap_id:'GEN2-03'};
  f.state.job=structuredClone(f.args.job);
  assert.equal((await inspectMax2PreTeacherAdmission(f.args)).allowed,false);
  const a=await inspectMax2PreTeacherAdmission({...f.args,purpose:'verify'});
  assert.equal(a.allowed,true);
  assert.equal(a.code,'MAX2_RUNTIME_VERIFICATION_ONLY');
  assert.equal(a.inferenceAllowed,false);
  assert.equal(a.developmentAllowed,false);
  assert.equal(a.releaseAuthorized,false);
  f.state.job.optional_context.roadmap_id='GEN2-04';
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'verify'})).allowed,false);
  f.state.job=structuredClone(f.args.job);
  f.raw.owner_stopped=true;
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'verify'})).allowed,false);
  f.raw.owner_stopped=false;
  f.args.job.optional_context.roadmap_id='not-allowlisted';
  f.state.job=structuredClone(f.args.job);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'verify'})).allowed,false);
});
for(const scenario of [
  {name:'already PLANNING',planning:true},
  {name:'first-pass QUEUED'},
  {name:'QUEUED with owner STOP',ownerStopped:true,expected:'MAX2_PRETEACHER_OWNER_AUTHORITY_REQUIRED'},
  {name:'QUEUED with foreign lease',foreignLease:true,expected:'MAX2_PRETEACHER_LEASE_REQUIRED'},
  {name:'QUEUED with receipt history',receipt:true,expected:'MAX2_PRETEACHER_RUNTIME_VERIFICATION_REQUIRED'}
]){
test('MAX2 reviewed software diagnostic: '+scenario.name,async t=>{
  const {sqliteD1}=await import('../helpers/sqlite-d1.mjs');
  const {D1DevJobRepository}=await import('../../src/dev/d1-dev-job-repository.js');
  const {runAutonomyRuntimeTick}=await import('../../src/evolution/autonomy-runtime-core.js');
  const DB=sqliteD1({maintenanceFence:true});t.after(()=>DB.close());
  await DB.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY, timestamp INTEGER, action TEXT, path TEXT, details_json TEXT, client_ip TEXT, user_agent TEXT, request_method TEXT, response_status INTEGER, error_message TEXT, duration_ms INTEGER, created_at INTEGER)').run();
  const repository=new D1DevJobRepository(DB);
  const created=await repository.create({id:'max2-recert',requested_by:'mel-autonomy',goal:'Verify model registry software',
    optional_context:{roadmap_id:'GEN2-03',work_mode:'VERIFY_RUNTIME'}});
  const job=scenario.planning?await repository.update(created.id,{status:'PLANNING'},{expected:created}):scenario.receipt?await repository.update(created.id,{result_json:{max2_local_journal:[{fixture:true}]}},{expected:created}):created;
  const at=Date.now(),expiry=at+120000,owner='recert-lease';
  await DB.prepare('INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',at,'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,owner_stopped:scenario.ownerStopped===true,owner_control_version:at,
      launch_approved_sha:sha,launch_gate_digest:'b'.repeat(64),source:'owner-ui',updated_at:at})).run();
  await DB.prepare('INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind(AUTONOMY_RUNTIME_LEASE_KEY,expiry,'LEASED:'+(scenario.foreignLease?'foreign-owner':owner),JSON.stringify({kind:'AUTONOMY_RUNTIME_LEASE',expires_at:expiry})).run();
  const env={DB,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
    MEL_DEPLOYED_GIT_SHA:sha};
  Object.defineProperties(env,{AI:{get(){throw Error('UNEXPECTED_AI');}},MEL_CLOUD_AI:{get(){throw Error('UNEXPECTED_CLOUD');}}});
  // Focused ticks require an already-claimed slot. Initial QUEUED missions
  // must be selected by the normal scheduler, never by bypassing that guard.
  const before=await repository.get(job.id);
  const r=await runAutonomyRuntimeTick(env,{repository,epochMs:0,
    ...(scenario.planning?{onlyJobId:job.id}:{}),runtimeLeaseOwner:owner,
    roadmap:[{id:'GEN2-03',title:'Registry',status:'RECERTIFICATION_REQUIRED',mode:'VERIFY_RUNTIME',priority:'P0'}],
    fetchImpl:async()=>{throw Error('UNEXPECTED_NETWORK');}});
  if(scenario.expected){
    assert.equal(r.runtime_recertification?.status,'BLOCKED');
    assert.equal(r.runtime_recertification.code,scenario.expected);
    assert.equal(r.advanced,false);
    assert.equal(r.max2.releaseAuthorized,false);
    assert.equal(r.max2.cloudFallbackAllowed,false);
    // Compare canonical persisted rows, including their SQLite representation.
    assert.deepEqual(await repository.get(job.id),before);
    const audit=await DB.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='capability_bus'").first();
    assert.equal(Number(audit.n),0);
    return;
  }
  assert.equal(r.runtime_recertification?.status,'VERIFIED');
  assert.equal(r.job.status,'COMPLETED');
  assert.equal(r.job.result_json.runtime_recertification.deployed_sha,sha);
  assert.equal(r.job.result_json.runtime_recertification.external_acceptance_verified,false);
  assert.equal(r.job.result_json.teacher_bridge,undefined);
  assert.equal(r.max2.releaseAuthorized,false);
  assert.ok(r.progress.events.includes('ROADMAP_RUNTIME_RECERTIFIED'));
});
}

test('retired local review receipt is recognized without granting development or release', async () => {
  const {prepareLocalDevelopmentRequest, authorizeDevelopmentPlan}=await import('../../src/evolution/development-preflight.js');
  const {createTeacherReviewRequest}=await import('../../src/teachers/teacher-request.js');
  const {isMax2LocalTeacherRequest,isMax2LocalTeacherApproval,pendingOwnerPreflight}=await import('../../src/evolution/max2-preteacher-admission.js');
  const preflight=prepareLocalDevelopmentRequest({goal:'inspect exact candidate'});
  const request=createTeacherReviewRequest({
    goal:preflight.goal, council:preflight.council,
    inspection:{status:'COMPLETE',evidence:[{kind:'CODE_READ',path:'src/example.js'}]},
    candidate:{sha}, provenance:{job_id:'job-1'},
    spec:{execution_policy:'LOCAL_ONLY',code_generation_allowed:false}
  });
  const job={id:'job-1',plan_json:{max2_execution_policy:'LOCAL_ONLY',preflight},
    result_json:{teacher_bridge:{status:'WAITING_TEACHER',request,
      evidence:{execution_policy:'LOCAL_ONLY',candidate_sha:sha}}}};
  assert.equal(isMax2LocalTeacherRequest(job),true);
  assert.equal(isMax2LocalTeacherApproval(job),false);
  assert.throws(()=>authorizeDevelopmentPlan(preflight,request.inspection),{code:'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED'});
  for(const mutate of [
    x=>x.plan_json.preflight.code_generation_allowed=true,
    x=>x.plan_json.preflight.provider_invocation_attempted=true,
    x=>x.plan_json.preflight.cloud_fallback_allowed=true,
    x=>x.plan_json.preflight.council.ok=true,
    x=>x.plan_json.preflight.council.approved=true,
    x=>x.result_json.teacher_bridge.request.council.development_allowed=true,
    x=>x.result_json.teacher_bridge.request.spec.code_generation_allowed=true,
    x=>x.result_json.teacher_bridge.request.candidate.sha='b'.repeat(40),
    x=>x.result_json.teacher_bridge.request.provenance.job_id='other'
  ]) {
    const invalid=structuredClone(job);mutate(invalid);
    assert.equal(isMax2LocalTeacherRequest(invalid),false);
    assert.equal(isMax2LocalTeacherApproval(invalid),false);
  }
  const owner={...job,id:'owner-chat-'+'a'.repeat(32),requested_by:'owner-chat',status:'QUEUED',
    approval_status:'PENDING',goal:preflight.goal,optional_context:{source:'owner-chat',
      candidate_branch_only:true,zero_added_cost:true,rule:'AI_COUNCIL_BEFORE_CODE'},
    files_json:[],tests_json:[],patch_json:null,result_json:{}};
  assert.equal(pendingOwnerPreflight(owner),true);
  owner.plan_json.preflight.code_generation_allowed=true;
  assert.equal(pendingOwnerPreflight(owner),false);
});
