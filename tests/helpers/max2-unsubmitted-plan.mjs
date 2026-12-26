import test from 'node:test';
import assert from 'node:assert/strict';

export function registerUnsubmittedPlanTests({fixture,proofSetup,rotatedApproval,checkpointBeforeDispatch}){
 for(const variant of ['command','settled','reservation','receipt','stop','lease']){
  test('unsubmitted plan cannot be archived on late '+variant,()=>fixture(async f=>{
   let raced=false;
   const {out,job,old}=await rotatedApproval(f,{mutate:async (f,j)=>{
    const dag=await checkpointBeforeDispatch(f,j,'started');
    const before=f.db.prepare.bind(f.db);
    const race={
     command:"INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES('late','pc-1','new','{}','CLAIMED',"+dag.created_at+")",
     settled:"INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES('late','pc-1','new','{}','SUCCEEDED',"+dag.created_at+")",
     receipt:"UPDATE computer_commands SET result_json='null' WHERE status='SUCCEEDED'",
     reservation:"UPDATE mel_sovereignty_runtime_state SET state_json=json_set(state_json,'$.status','PREPARED') WHERE id='companion-ai-prevalidation:remote-receipt'",
     stop:"UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_stopped',json('true')) WHERE bridge_id='mel-autonomy-control'",
     lease:"UPDATE dev_bridge_state SET last_seen=0 WHERE bridge_id='runtime-lease:autonomy-heartbeat'",
    };
    f.db.prepare=sql=>{
     if(!raced&&sql.startsWith('UPDATE dev_jobs SET'))raced=before(race[variant]).runSync().meta.changes===1;
     return before(sql);
    };
   }});
   assert.equal(raced,true);
   assert.notEqual(out?.advanced,true);
   assert.equal(job.status,'TEACHER_APPROVED');
   assert.ok(job.result_json.work_dag);
   assert.equal(job.result_json.max2_local_planning_archive,undefined);
   assert.deepEqual(job.result_json.max2_local_teacher_receipts,old.max2_local_teacher_receipts);
   assert.equal(f.dispatches(),1);
  },proofSetup));
 }

 test('unsubmitted plan has one archive and one new review under concurrent recovery',()=>fixture(async f=>{
  const {runAutonomyRuntimeTick}=await import('../../src/evolution/autonomy-runtime-core.js');
  const {prepareLocalDevelopmentRequest}=await import('../../src/evolution/development-preflight.js');
  const {proofRecipeRoadmapItem}=await import('../../src/roadmap/proof-recipe-contracts.js');
  const {readFileSync}=await import('node:fs');
  const preflight=prepareLocalDevelopmentRequest({goal:f.job.goal,context:{job_id:f.job.id}});
  // A newly retired preflight must carry its matching negative review receipt.
  const bridge=f.job.result_json.teacher_bridge;
  const retiredRequest={...bridge.request,council:{status:'REMOVED',removed:true,code:'COUNCIL_REMOVED',development_allowed:false}};
  await f.canonical.update(f.job.id,{plan_json:{...f.job.plan_json,preflight},
   result_json:{...f.job.result_json,teacher_bridge:{...bridge,request:retiredRequest}}},{expected:f.job});
  const {job,old,next,results}=await rotatedApproval(f,{observers:16,mutate:(f,j)=>checkpointBeforeDispatch(f,j,'prepared')});
  assert.equal(results.filter(r=>r?.advanced===true).length,1);
  assert.equal(job.status,'QUEUED');
  assert.equal(job.result_json.max2_local_planning_archive.length,1);
  assert.deepEqual(job.result_json.max2_local_planning_archive[0].localJournal,[]);
  assert.equal(job.result_json.teacher_bridge,null);
  assert.deepEqual(job.result_json.max2_local_teacher_receipts,old.max2_local_teacher_receipts);
  assert.equal(f.dispatches(),1);

  const item=proofRecipeRoadmapItem({id:'GEN2-16',title:'Module Lab',priority:'P0'});
  const head=next.launch_approved_sha;
  const paths=[...item.code_paths,...item.test_paths,'src/evaluation/capability-watch-runtime.js','src/roadmap/master-roadmap.js'];
  const fetchImpl=async input=>{
   const url=String(input);
   if(url.includes('/git/ref/heads/'))return Response.json({object:{sha:head}});
   if(url.includes('/commits/'))return Response.json({sha:head});
   const path=paths.find(p=>url.endsWith('/contents/'+p+'?ref='+head));
   if(path)return Response.json({type:'file',sha:'f'.repeat(40),content:readFileSync(path).toString('base64')});
   return new Response('',{status:404});
  };
  Object.assign(f.env,{MEL_CANONICAL_CANDIDATE_SHA:head,MEL_GITHUB_BRANCH:'candidate/mel-clean-autonomy'});
  const roadmap=[item,...(item.depends_on||[]).map(id=>({id,title:id,status:'DONE_VERIFIED',depends_on:[]}))];
  const tick=()=>runAutonomyRuntimeTick(f.env,{repository:f.canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,roadmap});
  const queued=await tick();
  assert.equal(queued.max2?.kind,'TEACHER_REQUEST_QUEUED',JSON.stringify(queued.max2));
  assert.equal(f.dispatches(),1);
  assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
  const fresh=await f.canonical.get(job.id);
  assert.equal(fresh.result_json.teacher_bridge.request.target_sha,head);
  assert.notEqual(fresh.result_json.teacher_bridge.request.request_id,old.teacher_bridge.request.request_id);
  assert.equal(fresh.result_json.max2_local_planning_archive.length,1);
  assert.equal(f.dispatches(),2);
  assert.equal((await f.db.prepare('SELECT count(*) AS n FROM computer_commands').first()).n,2);
 },proofSetup));
}
