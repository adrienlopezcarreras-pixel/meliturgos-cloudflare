import assert from 'node:assert/strict';

export async function finishPlanAttempt({env,db,row,plan,dispatches,readMax2LocalCommandClaimFence}){
 const p=plan.steps[0].payload;
 const fence=await readMax2LocalCommandClaimFence({env,row,plan,now:Date.now()});
 assert.ok(fence.ok&&fence.required);
 const claim=await db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='PENDING'"+fence.sql)
  .bind(row.id,row.device_id,...fence.bindings).first();
 assert.equal(claim?.id,row.id);
 assert.equal(p.local_only,true);
 assert.match(p.messages[0].content,/seven string keys/);
 if(dispatches===5){
  await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED',result_json=?,claimed_at=created_at,finished_at=? WHERE id=?")
   .bind('{"outputs":[]}',Date.now(),row.id).run();
  return;
 }
 const answer={decision:'IMPLEMENT',fix:'preserve panel events',reuse:'existing list',test:'reopen keeps two',
  risk:'duplicate rows',rollback:'revert diff',acceptance:'two distinct events'};
 const text=JSON.stringify(dispatches===4?{decision:'IMPLEMENT'}:answer);
 const result={outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',network_scope:'localhost-only',
  ollama_cloud_disabled:true,model:p.model,model_digest:p.model_digest,text}]};
 await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=?,claimed_at=created_at,finished_at=? WHERE id=?")
  .bind(JSON.stringify(result),Date.now(),row.id).run();
}

export async function checkCpuPlanRecovery({f,tick,read,stage}){
 let last;
 for(let i=0;i<5&&f.dispatches()<5;i++)last=await tick();
 assert.equal(last.max2.code,'MAX2_LOCAL_PLAN_CPU_COOLDOWN',JSON.stringify(last.max2));
 assert.equal(f.dispatches(),5);
 const before=(await read()).result_json.max2_local_journal;
 const [first,failed]=before;
 const refused=await tick();
 assert.equal(refused.max2.code,'MAX2_LOCAL_PLAN_CPU_COOLDOWN',JSON.stringify(refused.max2));
 assert.equal(f.dispatches(),5);
 const real=Date.now;
 try{
  Date.now=()=>real()+62000;
  const sample=async cpu=>{
   const m=JSON.parse((await f.db.prepare("SELECT metadata FROM computer_devices WHERE id='pc-1'").first()).metadata);
   m.engine_heartbeat_at=Date.now();
   Object.assign(m.local_compute_telemetry,{cpu_percent:cpu,observed_at:Date.now()});
   await f.db.prepare("UPDATE computer_devices SET metadata=?,last_seen_at=? WHERE id='pc-1'").bind(JSON.stringify(m),Date.now()).run();
  };
  await sample(64);
  assert.equal((await tick()).max2.code,'MAX2_LOCAL_PLAN_CPU_COOLDOWN');
  assert.equal(f.dispatches(),5);
  await sample(12);
  if(stage==='cpu-stop'){
   const raw=await f.db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first();
   await f.db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({...JSON.parse(raw.metadata_json),paused:true,owner_stopped:true,max_autonomy:false})).run();
  }
  if(stage==='cpu-race'){
   const prepare=f.db.prepare.bind(f.db);
   let raced=false;
   f.db.prepare=sql=>{
    if(!raced&&sql.startsWith('UPDATE dev_jobs SET')&&sql.includes('computer_commands')){
     raced=true;
     prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(failed.commandId).runSync();
    }
    // Advance only the polling deadline after a failed compare-and-swap.
    // The transport must still observe the absent, never-dispatched ID.
    if(raced&&sql.startsWith('SELECT status,result_json,error_code')&&sql.includes('computer_commands'))
     Date.now=()=>real()+200000;
    return prepare(sql);
   };
   await tick();
   assert.equal(raced,true);
  }else await tick();
  const after=(await read()).result_json;
  if(stage!=='cpu-plan'){
   assert.deepEqual(after.max2_local_journal,before);
   assert.equal(f.dispatches(),5);
   return;
  }
  assert.equal(f.dispatches(),6);
  assert.deepEqual(after.max2_local_journal[0],first);
  assert.notEqual(after.max2_local_journal[1].commandId,failed.commandId);
  assert.deepEqual(after.max2_plan_cpu_archive[0].receipt,failed);
  assert.equal(after.max2_plan_cpu_archive[0].replaySafe,false);
  assert.equal((await f.db.prepare("SELECT status FROM computer_commands WHERE id=?").bind(failed.commandId).first()).status,'FAILED');
  await tick();
  assert.equal(f.dispatches(),6);
  assert.equal((await read()).result_json.work_dag.status,'COMPLETED');
 }finally{Date.now=real;}
}
