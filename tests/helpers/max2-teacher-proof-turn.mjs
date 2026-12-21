import test from 'node:test';
import assert from 'node:assert/strict';
import {runAutonomyRuntimeTick} from '../../src/evolution/autonomy-runtime-core.js';
import {currentRoadmap} from '../../src/evolution/autonomy-supervisor.js';
import {computeRoadmapTruth} from '../../src/roadmap/roadmap-truth.js';
import {withRuntimeRecertification} from '../../src/roadmap/runtime-recertification.js';
import {max2Decision} from '../../src/evolution/max2-coordination.js';
import {max2DiagnosticQuestion} from '../../src/evolution/max2-chat-diagnostic.js';

export function registerTeacherProofTurnTests({fixture,sha,candidate}){
 const id='MEL-EVOL-03', item=currentRoadmap().find(row=>row.id===id);
 const setup=async f=>{
  const {db}=f;
  await db.prepare('CREATE TABLE IF NOT EXISTS audit_logs(id INTEGER PRIMARY KEY,timestamp INTEGER,action TEXT,path TEXT,details_json TEXT,client_ip TEXT,user_agent TEXT,request_method TEXT,response_status INTEGER,error_message TEXT,duration_ms INTEGER,created_at INTEGER)').run();
  await db.prepare('CREATE TABLE IF NOT EXISTS mel_sovereignty_runtime_state(id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)').run();
  const profile=value=>db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.local_compute_profile',?) WHERE id='pc-1'").bind(value).run();
  await profile('balanced');
  const truth=async()=>computeRoadmapTruth(db,[{items:[item]}],{deployedSha:sha});
  const mission={id:f.job.optional_context.roadmap_id,title:'Teacher',status:'IN_PROGRESS',depends_on:[]};
  const roadmap=[mission,...withRuntimeRecertification([item],await truth())];
  const fetchImpl=async url=>{
   assert.match(String(url),/\/git\/ref\/heads\//);
   return Response.json({object:{sha:candidate}});
  };
  const tick=options=>runAutonomyRuntimeTick(f.env,{repository:f.canonical,epochMs:0,runtimeLeaseOwner:f.lease,
    maxAutonomy:true,fetchImpl,roadmap,...options});
  return {profile,truth,tick,roadmap,read:()=>f.canonical.get(f.job.id)};
 };
 test('an unavailable PC yields exactly one software check then restores the same Teacher request',()=>fixture(async f=>{
  const {profile,truth,tick,read}=await setup(f);
  const before=await read();
  const out=await tick();
  assert.equal(out.max2?.code,'MAX2_TEACHER_PROOF_TURN_RESERVED',JSON.stringify(out.progress));
  assert.equal(out.advanced,false);
  assert.equal((await read()).status,'WAITING_DEPENDENCY');
  const proof=await tick();
  assert.equal(proof.runtime_recertification?.status,'VERIFIED',JSON.stringify(proof.progress));
  assert.equal(proof.job.optional_context.roadmap_id,id);
  assert.equal((await truth()).items[id].truth,'VERIFIED_LIVE');
  const resume=await tick();
  assert.equal(resume.max2?.code,'MAX2_TEACHER_PROOF_TURN_RETURNED');
  assert.equal(resume.advanced,false);
  const after=await read();
  assert.equal(after.status,'WAITING_TEACHER');
  assert.deepEqual(after.plan_json,before.plan_json);
  assert.deepEqual(after.result_json.teacher_bridge,before.result_json.teacher_bridge);
  assert.equal(after.result_json.dependency_wait,undefined);
  assert.equal((await tick()).max2?.code,'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE');
  assert.equal(f.dispatches(),0);
  await profile('light');
  assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
  assert.equal(f.dispatches(),1);
  assert.equal((await read()).status,'TEACHER_APPROVED');
 }));
 test('proof turn explains both transitions without an approval or a claimed fix',()=>{
  for(const suffix of ['RESERVED','RETURNED']){
   const code='MAX2_TEACHER_PROOF_TURN_'+suffix;
   assert.match(max2Decision(code).message,/Teacher/);
   assert.equal(max2Decision(code).replay,false);
   assert.match(max2DiagnosticQuestion('que signifie '+code+' ?').meaning,/test/);
  }
 });
 test('proof turn honors an owner stop between ticks and keeps the original mission waiting',()=>fixture(async f=>{
  const {tick,read}=await setup(f);
  assert.equal((await tick()).max2?.code,'MAX2_TEACHER_PROOF_TURN_RESERVED');
  const before=await read();
  await f.db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=json_set(metadata_json,'$.owner_stopped',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
  assert.equal((await tick()).advanced,false);
  assert.deepEqual(await read(),before);
  assert.equal((await f.canonical.list()).length,1);
  assert.equal(f.dispatches(),0);
 }));
 test('proof turn has a single winner under simultaneous local ticks and explicit restoration',()=>fixture(async f=>{
  const {tick,read,roadmap}=await setup(f);
  const deferred=[];
  for(let i=0;i<6;i++){
   const key='TEST-QUEUE-'+i;
   roadmap.push({id:key,title:key,status:'IN_PROGRESS',depends_on:[]});
   // These are pre-existing, passive second-pass rows. Production admission
   // cannot create new internal jobs while Teacher owns the slot.
   const at=f.job.created_at-100+i;
   await f.db.prepare(`INSERT INTO dev_jobs(id,created_at,updated_at,status,requested_by,goal,optional_context,files_json,tests_json,result_json,approval_status)
    VALUES(?,?,?,'QUEUED','mel-autonomy',?,?,'[]','[]',?,'PENDING')`)
    .bind(key,at,at,key,JSON.stringify({roadmap_id:key}),JSON.stringify({
      autonomy_queue_pass:{round:2,passive:true,previous_status:'WAITING_TEACHER',deferred_at:at}})).run();
   deferred.push(await f.canonical.get(key));
  }
  const runs=await Promise.all(Array.from({length:12},()=>tick()));
  assert.equal(runs.filter(r=>r.max2?.code==='MAX2_TEACHER_PROOF_TURN_RESERVED').length,1);
  const parked=await read();
  assert.equal(parked.status,'WAITING_DEPENDENCY');
  assert.equal(await f.canonical.resumeWaitingDependency(parked.id,{expected:parked}),null);
  const check=await tick();
  assert.equal(check.runtime_recertification?.status,'VERIFIED');
  const results=await Promise.all(Array.from({length:12},()=>tick()));
  assert.equal(results.filter(r=>r.max2?.code==='MAX2_TEACHER_PROOF_TURN_RETURNED').length,1);
  const restored=await read();
  assert.equal(restored.status,'WAITING_TEACHER');
  assert.deepEqual(restored.result_json.teacher_bridge,f.job.result_json.teacher_bridge);
  assert.equal(f.dispatches(),0);
  assert.equal((await f.canonical.list()).filter(j=>j.optional_context.roadmap_id===id).length,1);
  for(const entry of deferred)assert.deepEqual(await f.canonical.get(entry.id),entry);
 },{runtimeGenerated:true,correctedPrompt:true,proofTask:true,planningVersion:7}));
 test('proof turn is not repeated on a missing audit or a five-minute interruption',async()=>{
  for(const mode of ['audit','restart']){
   await fixture(async f=>{
    const {tick,read,truth}=await setup(f);
    assert.equal((await tick()).max2?.code,'MAX2_TEACHER_PROOF_TURN_RESERVED');
    if(mode==='restart'){
     await f.db.prepare('UPDATE dev_jobs SET updated_at=updated_at-301000 WHERE id=?').bind(f.job.id).run();
    }else{
     await f.db.prepare('CREATE TRIGGER lose_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(IGNORE); END').run();
     const failed=await tick();
     assert.equal(failed.runtime_recertification?.status,'FAILED');
     assert.equal(failed.advanced,false);
    }
    assert.equal((await tick()).max2?.code,'MAX2_TEACHER_PROOF_TURN_RETURNED');
    for(let i=0;i<8;i++)assert.equal((await tick()).max2?.code,'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE');
    assert.equal((await truth()).items[id].truth,'UNPROVEN');
    assert.equal((await read()).status,'WAITING_TEACHER');
    assert.equal(f.dispatches(),0);
   });
  }
 });
 test('proof turn does not replace a focused request, uncertain journal, owner stop or unreviewed task',async()=>{
  for(const mode of ['focus','intent','legacy','archive','receipt','owner','recipe','prerequisite','busy','slot']){
   await fixture(async f=>{
    const {tick,read,roadmap}=await setup(f);
    if(mode==='recipe')roadmap[1].verification_capability='other.diagnostic';
    if(mode==='prerequisite')roadmap[0].depends_on=['GEN2-10'];
    if(mode==='archive'||mode==='receipt'){
     const key=mode==='archive'?'max2_local_teacher_retry_archive':'max2_local_teacher_receipts';
     await f.canonical.update(f.job.id,{result_json:{...f.job.result_json,[key]:[{requestId:'another'}]}},{expected:f.job});
    }
    if(mode==='slot')await f.db.prepare("INSERT INTO mel_sovereignty_runtime_state VALUES('companion-ai-prevalidation:remote-receipt','{}',1)").run();
    const out=await tick(mode==='focus'?{onlyJobId:f.job.id}:mode==='legacy'?{maxAutonomy:false}:{});
    assert.notEqual(out.max2?.code,'MAX2_TEACHER_PROOF_TURN_RESERVED',mode);
    assert.equal((await read()).status,'WAITING_TEACHER',mode);
    assert.equal((await read()).result_json.max2_proof_turn_sha,undefined,mode);
    assert.equal(f.dispatches(),0,mode);
   },{withIntent:mode!=='intent',stop:mode==='owner',receiptSlotBusy:mode==='busy'});
  }
 });
 test('proof turn rechecks the owner, lease, live job and device at write time',async()=>{
  const races=[
   "UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id='mel-autonomy-control'",
   "UPDATE dev_bridge_state SET last_seen=0 WHERE bridge_id='runtime-lease:autonomy-heartbeat'",
   "UPDATE dev_jobs SET status='CANCELLED' WHERE status='WAITING_TEACHER'",
   "UPDATE dev_jobs SET result_json=json_set(result_json,'$.max2_local_teacher_receipts',json('[{}]'))",
   "INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES('uncertain','pc-1','s','{}','RUNNING',1)",
   "INSERT INTO mel_sovereignty_runtime_state VALUES('companion-ai-prevalidation:remote-receipt','{}',1)"
  ];
  for(const race of races)await fixture(async f=>{
   const {tick,read}=await setup(f);
   const original=f.db.prepare.bind(f.db);
   let hit=false;
   f.db.prepare=sql=>{
    if(!hit&&sql.startsWith('UPDATE dev_jobs SET status=?,result_json=?,updated_at=?')&&sql.includes('computer_commands'))
     hit=original(race).runSync().meta.changes===1;
    return original(sql);
   };
   const out=await tick();
   assert.ok(hit);
   assert.equal(out.advanced,false);
   assert.equal(out.max2.code,'MAX2_LOCAL_TEACHER_PARK_UNVERIFIED');
   assert.equal((await read()).result_json.max2_proof_turn_sha,undefined);
   assert.notEqual((await read()).status,'WAITING_DEPENDENCY');
   assert.equal(f.dispatches(),0);
  });
 });
}
