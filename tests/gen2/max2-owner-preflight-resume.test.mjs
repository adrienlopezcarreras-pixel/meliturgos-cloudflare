import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../../src/dev/d1-dev-job-repository.js';
import { enqueueOwnerDevelopmentRequest } from '../../src/evolution/owner-development-queue.js';
import { runAutonomyRuntimeTick } from '../../src/evolution/autonomy-runtime-core.js';
import { inspectMax2PreTeacherAdmission } from '../../src/evolution/max2-preteacher-admission.js';

const sha = 'a'.repeat(40);
async function fixture(t) {
  const DB = sqliteD1({maintenanceFence:true});
  t.after(() => DB.close());
  const repository = new D1DevJobRepository(DB);
  await repository.init();
  const env = { DB, MEL_AUTONOMY_ENGINE:'MAX2_ONLY', MEL_MAX2_RUNTIME_ENABLED:'true',
    MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true', MEL_MAX2_LOCAL_TEACHER_ENABLED:'true',
    MEL_DEPLOYED_GIT_SHA:sha,MEL_GITHUB_REPOSITORY:'owner/repo',
    MEL_GITHUB_BRANCH:'candidate/mel-clean-autonomy' };
  const ai = [];
  for (const key of ['AI','MEL_CLOUD_AI']) Object.defineProperty(env,key,{get(){ai.push(key);throw Error('UNEXPECTED_AI');}});
  const at = Date.now(), expiry = at+120000, owner = 'owner-resume-lease';
  const save = (id, when, status, value) => DB.prepare(
    'INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)'
  ).bind(id,when,status,JSON.stringify(value)).run();
  const control = (change={}) => save('mel-autonomy-control',at,'MAX_AUTONOMY',
    {paused:false,max_autonomy:true,owner_stopped:false,owner_control_version:at,
      launch_approved_sha:sha,launch_gate_digest:'b'.repeat(64),source:'owner-ui',updated_at:at,...change});
  await control();
  await save('runtime-lease:autonomy-heartbeat',expiry,'LEASED:'+owner,{kind:'AUTONOMY_RUNTIME_LEASE',expires_at:expiry});
  const run = {offline:true,requests:[],writes:[],raw:0,heads:0};
  const fetchImpl = async (url,init={}) => {
    const target=String(url);
    if((init.method||'GET')!=='GET'||init.body)run.writes.push(target);
    run.requests.push(target);
    if(run.offline)return new Response('offline',{status:503});
    if(target.includes('/commits/') || target.includes('/git/ref/heads/')){
      const ref=run.drift&&run.heads>0?'c'.repeat(40):sha;
      run.heads++;
      return Response.json({sha:ref,object:{sha:ref}});
    }
    if(target.startsWith('https://raw.githubusercontent.com/')&&target.includes('/'+sha+'/')){
      run.raw++;
      if(run.onRead)await run.onRead();
      return new Response(run.empty?'':'export const fixture = true;');
    }
    return new Response('unavailable',{status:403});
  };
  const schedule = async (key, interrupt=false) => {
    const input={env,repository,fetchImpl,conversationId:'conv',requestKey:key,
      goal:'Spectrométrie stellaire tomographique '+key,capabilities:[{id:'code.read',enabled:true}]};
    if(interrupt){
      await assert.rejects(enqueueOwnerDevelopmentRequest(input),{code:'CODE_HEAD_READ_FAILED'});
      return (await repository.list()).find(row=>row.optional_context.request_key===key);
    }
    // A replay of this stable identity does not resubmit a lost waitUntil.
    const {deriveDevelopmentJobId}=await import('../../src/evolution/development-request-identity.js');
    const id=await deriveDevelopmentJobId({...input,requestedBy:'owner-chat',source:'owner-chat'});
    return repository.create({id,requested_by:'owner-chat',goal:input.goal,optional_context:{
      source:'owner-chat',conversation_id:'conv',request_key:key,priority:'P0',candidate_branch_only:true,
      zero_added_cost:true,rule:'AI_COUNCIL_BEFORE_CODE',extension_kind:'module'}});
  };
  const tick = (extra={}) => runAutonomyRuntimeTick(env,{epochMs:0,repository,fetchImpl,
    runtimeLeaseOwner:owner,roadmap:[],maxAutonomy:true,...extra});
  t.after(()=>{assert.deepEqual(ai,[]);assert.deepEqual(run.writes,[]);});
  return {env,repository,run,schedule,tick,control,owner,fetchImpl};
}

test('restart resumes only the interrupted owner preflight, one durable review per tick',async t=>{
  const {env,repository,run,tick,schedule,owner}=await fixture(t);
  const a=await schedule('a',true),b=await schedule('b',true),c=await schedule('c');
  assert.equal(a.status,'COUNCIL_COMPLETE');
  const direct=await inspectMax2PreTeacherAdmission({env,job:a,repository,runtimeLeaseOwner:owner});
  assert.equal(direct.code,'MAX2_PRETEACHER_INTERNAL_MISSION_REQUIRED');
  run.offline=false;
  const seen=new Set();
  for(let i=0;i<3;i++){
    const r=await tick();
    assert.equal(r.max2?.code,'MAX2_OWNER_CHAT_WAITING_TEACHER');
    assert.equal(r.advanced,true);
    assert.equal(r.max2.releaseAuthorized,false);
    seen.add(r.job.id);
    assert.equal((await repository.list()).filter(j=>j.status==='WAITING_TEACHER').length,i+1);
  }
  assert.deepEqual(seen,new Set([a.id,b.id,c.id]));
  const before=await repository.list(),reads=run.raw;
  for(const row of before){
    assert.equal(row.requested_by,'owner-chat');
    assert.equal(row.approval_status,'PENDING');
    assert.equal(row.plan_json.preflight.execution_policy,'LOCAL_ONLY');
    assert.equal(row.result_json.teacher_bridge.request.target_sha,sha);
    assert.equal(row.result_json.teacher_bridge.request.spec.code_generation_allowed,false);
    assert.equal(row.result_json.teacher_bridge.review,null);
    if(row.id!==c.id)assert.equal(row.plan_json.module_lab?.stage,'need');
  }
  const idle=await tick();
  assert.equal(idle.advanced,false);
  assert.equal(run.raw,reads);
  assert.deepEqual(await repository.list(),before);
});

for(const fault of ['offline','empty','drift']){
  test('unusable candidate waits without starving another chat request — '+fault,async t=>{
    const {repository,run,tick,schedule}=await fixture(t);
    const first=await schedule('first',true);
    run.offline=false;
    run[fault]=true;
    const r=await tick();
    assert.equal(r.advanced,false);
    assert.ok(['MAX2_CANDIDATE_HEAD_UNAVAILABLE','MAX2_CANDIDATE_HEAD_CHANGED',
      'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE','AUTONOMY_CODE_INSPECTION_FAILED'].includes(r.max2.code));
    const failed=await repository.get(first.id);
    assert.equal(failed.status,'COUNCIL_COMPLETE');
    assert.ok(!failed.result_json?.teacher_bridge);
    assert.ok(failed.plan_json.chat_preflight_retry.after>Date.now());
    run[fault]=false;
    const other=await schedule('second');
    assert.equal((await tick()).job.id,other.id);
    assert.deepEqual(await repository.get(first.id),failed);
    await repository.update(first.id,{plan_json:{...failed.plan_json,chat_preflight_retry:{
      ...failed.plan_json.chat_preflight_retry,after:Date.now()-1}}},{expected:failed});
    const recovered=await tick();
    assert.equal(recovered.job.id,first.id);
    assert.equal(recovered.max2.code,'MAX2_OWNER_CHAT_WAITING_TEACHER');
    assert.equal((await repository.list()).length,2);
  });
}

for(const fault of ['stop','lease','cutover','sha','repair','identity','revision','claim','receipt']){
  test('owner preparation refuses conflicting authority or work — '+fault,async t=>{
    const {repository,run,tick,schedule,control}=await fixture(t);
    const job=await schedule('first',true);
    run.offline=false;
    const flags={stop:{owner_stopped:true},cutover:{max2_cutover:{jobId:'other'}},
      sha:{launch_approved_sha:'d'.repeat(40)},repair:{repair:{jobId:'other'}}};
    if(flags[fault])await control(flags[fault]);
    const patch={identity:{goal:'changed'},revision:{approval_status:'APPROVED'},
      claim:{status:'CLAIMED'},receipt:{result_json:{max2_local_journal:[{}]}}}[fault];
    if(patch)await repository.update(job.id,patch,{expected:job});
    const before=await repository.get(job.id);
    const r=await tick(fault==='lease'?{runtimeLeaseOwner:'stale'}:{});
    assert.equal(r.advanced,false);
    assert.equal(run.raw,0);
    assert.deepEqual(await repository.get(job.id),before);
  });
}

for (const fault of ['stop','change','cancel','lease']) {
  test('owner preparation rechecks before writing a Teacher request — '+fault,async t=>{
    const {env,repository,run,tick,schedule,control}=await fixture(t);
    const job=await schedule('first',true);
    run.offline=false;
    run.onRead=async()=>{
      run.onRead=null;
      if(fault==='stop')await control({owner_stopped:true});
      if(fault==='change')await control({owner_control_version:Date.now()+1000});
      if(fault==='lease')await env.DB.prepare("UPDATE dev_bridge_state SET status='LEASED:lost' WHERE bridge_id='runtime-lease:autonomy-heartbeat'").run();
      if(fault==='cancel')await repository.update(job.id,{status:'CANCELLED'});
    };
    const r=await tick();
    assert.equal(r.advanced,false);
    assert.equal(r.max2.code,'MAX2_OWNER_CHAT_CHANGED');
    assert.ok(run.raw>0);
    const after=await repository.get(job.id);
    assert.equal(after.status,fault==='cancel'?'CANCELLED':'COUNCIL_COMPLETE');
    assert.ok(!after.result_json?.teacher_bridge);
  });
}

test('the first local chat inspection also requires a stable head and queues review only',async t=>{
  const {env,repository,run,fetchImpl}=await fixture(t);
  run.offline=false;
  const input={env,repository,fetchImpl,conversationId:'conv',requestKey:'fresh',
    goal:'Spectrométrie stellaire tomographique',capabilities:[{id:'code.read',enabled:true}]};
  run.drift=true;
  await assert.rejects(enqueueOwnerDevelopmentRequest(input),{code:'MAX2_CANDIDATE_HEAD_CHANGED'});
  assert.equal((await repository.list())[0].status,'COUNCIL_COMPLETE');
  run.drift=false;
  const receipt=await enqueueOwnerDevelopmentRequest(input);
  assert.equal(receipt.created,false);
  const state=(await repository.get(receipt.job_id)).result_json.teacher_bridge;
  assert.equal(state.request.spec.code_generation_allowed,false);
  assert.equal(state.request.spec.execution_policy,'LOCAL_ONLY');
  assert.equal(state.request.council.development_allowed,false);
});

for (const fault of ['stop','cutover','claim','purpose','identity','maintenance']){
  test('last D1 write refuses a concurrent change — '+fault,async t=>{
    const {env,repository,run,tick,schedule}=await fixture(t);
    const job=await schedule('first',true);
    const {MAINTENANCE_FENCE_ID}=await import('../../src/maintenance/maintenance-gate.js');
    const prepare=env.DB.prepare.bind(env.DB);
    let injected=false;
    env.DB.prepare=sql=>{
      const stmt=prepare(sql);
      if(!sql.startsWith('UPDATE dev_jobs SET goal='))return stmt;
      const bind=stmt.bind.bind(stmt);
      stmt.bind=(...values)=>{
        bind(...values);
        if(values[3]!=='WAITING_TEACHER')return stmt;
        stmt.run=async()=>{
          injected=true;
          if(fault==='maintenance')
            await prepare("INSERT OR REPLACE INTO dev_bridge_state (bridge_id,status) VALUES(?,'PAUSED')").bind(MAINTENANCE_FENCE_ID).run();
          if(fault==='stop'||fault==='cutover'){
            const path=fault==='stop'?'$.owner_stopped':'$.max2_cutover';
            await prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,?,1) WHERE bridge_id='mel-autonomy-control'").bind(path).run();
          }
          if(fault==='claim')await prepare("UPDATE dev_jobs SET approval_status='APPROVED' WHERE id=?").bind(job.id).run();
          if(fault==='purpose')await prepare("UPDATE dev_jobs SET goal='other' WHERE id=?").bind(job.id).run();
          if(fault==='identity')await prepare("UPDATE dev_jobs SET requested_by='mel-autonomy' WHERE id=?").bind(job.id).run();
          return stmt.runSync();
        };
        return stmt;
      };
      return stmt;
    };
    run.offline=false;
    const r=await tick();
    assert.equal(injected,true);
    assert.equal(r.advanced,false);
    assert.equal(r.max2.code,'MAX2_OWNER_CHAT_CHANGED');
    assert.ok(!(await repository.get(job.id)).result_json?.teacher_bridge);
  });
}

test('tampered identity cannot starve the next chat request or jump ahead of the roadmap',async t=>{
  const {repository,run,tick,schedule}=await fixture(t);
  const wrong=await schedule('first',true);
  await repository.update(wrong.id,{goal:'unrelated'});
  const next=await schedule('second',true);
  run.offline=false;
  const first=await tick();
  assert.equal(first.job.id,next.id);
  const roadmap=[{id:'MEL-WORK-01',title:'Work',status:'PLANNED',priority:'P0'}];
  const third=await schedule('third');
  const internal=await tick({roadmap});
  assert.equal(internal.job.roadmap_id,'MEL-WORK-01');
  assert.equal((await repository.get(third.id)).status,'QUEUED');
  assert.equal((await repository.get(wrong.id)).status,'COUNCIL_COMPLETE');
});

test('parallel ticks produce a single review, CORE follows only the matching recent request',async t=>{
  const {repository,run,tick,schedule}=await fixture(t);
  const {coreMessages}=await import('../../src/evolution/max2-coordination.js');
  const job=await schedule('first',true);
  run.offline=false;
  const responses=await Promise.all(Array.from({length:8},()=>tick()));
  assert.equal(responses.filter(r=>r.advanced).length,1);
  const row=await repository.get(job.id);
  const now=Date.now()+2000;
  const control={paused:false,max_autonomy:true,owner_control_version:now-6000};
  const watchdog={last_job_id:job.id,last_job_status:row.status,last_tick_at:new Date(now).toISOString(),
    last_block_reason:'MAX2_OWNER_CHAT_WAITING_TEACHER'};
  const messages=(extra={})=>coreMessages({control,watchdog,jobs:[row],now,...extra})
    .filter(x=>x.key.startsWith('chat-preflight-'));
  assert.equal(messages().length,1);
  assert.match(messages()[0].text,/revue Teacher/);
  assert.ok(!JSON.stringify(messages()).includes(job.id));
  assert.ok(!JSON.stringify(messages()).includes(job.goal));
  assert.equal(messages({now:now+901000}).length,0);
  assert.equal(messages({control:{...control,owner_stopped:true}}).length,0);
  assert.equal(messages({watchdog:{...watchdog,last_job_id:'other'}}).length,0);
});
