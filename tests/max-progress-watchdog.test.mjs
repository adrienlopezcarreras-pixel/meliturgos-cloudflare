import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recordAutonomyProgressWatchdog,
  readAutonomyProgressWatchdog,
  resetAutonomyProgressWatchdog,
} from '../src/evolution/autonomy-progress-watchdog.js';

class MemoryD1 {
  constructor(){ this.rows=new Map(); }
  prepare(sql){
    const db=this;
    return {
      bind(...args){
        return {
          async first(){
            if (/SELECT status,metadata_json,last_seen FROM dev_bridge_state/i.test(sql)) {
              const row=db.rows.get(args[0]);
              return row ? { ...row } : null;
            }
            return null;
          },
          async run(){
            if (/INSERT INTO dev_bridge_state/i.test(sql)) {
              const [bridge_id,last_seen,status,metadata_json]=args;
              db.rows.set(bridge_id,{last_seen,status,metadata_json});
              return {meta:{changes:1}};
            }
            return {meta:{changes:0}};
          },
        };
      },
    };
  }
}

function stalledTick(reason='NO_PROGRESS'){
  return {
    advanced:false,
    status:'NO_PROGRESS',
    progress:{
      advanced:false,
      events:[],
      work_remaining:true,
      waiting_external:false,
      block_reason:reason,
      active_jobs:1,
      job_id:'job-1',
      job_status:'QUEUED',
    },
  };
}

test('MAX watchdog trips only after repeated measurable no-progress cycles', async()=>{
  const db=new MemoryD1();
  const one=await recordAutonomyProgressWatchdog(db,stalledTick(),{maxAutonomy:true,now:1000});
  const two=await recordAutonomyProgressWatchdog(db,stalledTick(),{maxAutonomy:true,now:2000});
  const three=await recordAutonomyProgressWatchdog(db,stalledTick(),{maxAutonomy:true,now:3000});
  assert.equal(one.tripped,false);
  assert.equal(two.tripped,false);
  assert.equal(three.tripped,true);
  assert.equal(three.status,'STALLED');
  assert.equal(three.consecutive_stalls,3);
  assert.equal(three.counters.blocked_ticks,3);
});

test('real progress resets the stall streak and increments useful counters', async()=>{
  const db=new MemoryD1();
  await recordAutonomyProgressWatchdog(db,stalledTick(),{maxAutonomy:true,now:1000});
  const progress=await recordAutonomyProgressWatchdog(db,{
    advanced:true,
    progress:{
      advanced:true,
      events:['JOB_CREATED','JOB_COMPLETED'],
      work_remaining:true,
      waiting_external:false,
      job_id:'job-2',
      job_status:'COMPLETED',
    },
  },{maxAutonomy:true,now:2000});
  assert.equal(progress.status,'ADVANCING');
  assert.equal(progress.tripped,false);
  assert.equal(progress.consecutive_stalls,0);
  assert.equal(progress.counters.jobs_created,1);
  assert.equal(progress.counters.jobs_completed,1);
  assert.equal(progress.counters.advanced_ticks,1);
});

test('lease contention is visible but is not misclassified as a MAX stall', async()=>{
  const db=new MemoryD1();
  for(let i=0;i<5;i++){
    const row=await recordAutonomyProgressWatchdog(db,{
      status:'SKIPPED_LEASE_BUSY',
      advanced:false,
      reason:'AUTONOMY_RUNTIME_LEASE_BUSY',
      progress:{
        advanced:false,
        events:[],
        work_remaining:true,
        waiting_external:false,
        block_reason:'AUTONOMY_RUNTIME_LEASE_BUSY',
      },
    },{maxAutonomy:true,now:1000+i});
    assert.equal(row.tripped,false);
    assert.equal(row.status,'LEASE_BUSY');
  }
  const final=await readAutonomyProgressWatchdog(db);
  assert.equal(final.counters.lease_busy_skips,5);
  assert.equal(final.consecutive_stalls,0);
});

test('waiting external execution remains explicit and MAX disable resets the watchdog', async()=>{
  const db=new MemoryD1();
  const waiting=await recordAutonomyProgressWatchdog(db,{
    advanced:false,
    progress:{
      advanced:false,
      events:[],
      work_remaining:true,
      waiting_external:true,
      block_reason:'BRIDGE_EXECUTION_IN_PROGRESS',
    },
  },{maxAutonomy:true,now:1000});
  assert.equal(waiting.status,'WAITING_EXTERNAL');
  assert.equal(waiting.tripped,false);
  const disabled=await resetAutonomyProgressWatchdog(db,{status:'DISABLED',now:2000});
  assert.equal(disabled.status,'DISABLED');
  assert.equal(disabled.tripped,false);
  assert.equal(disabled.consecutive_stalls,0);
});

test('a plan or package step advances MAX but only a completion counts as a delivery', async()=>{
  const db=new MemoryD1();
  const step=await recordAutonomyProgressWatchdog(db,{advanced:true,progress:{advanced:true,events:['TEACHER_REQUEST_CREATED','BRIDGE_PACKAGE_PREPARED'],work_remaining:true}},{maxAutonomy:true,now:1000});
  assert.equal(step.status,'ADVANCING');
  assert.equal(step.last_delivered_at,null);
  const done=await recordAutonomyProgressWatchdog(db,{advanced:true,progress:{advanced:true,events:['JOB_COMPLETED'],work_remaining:true}},{maxAutonomy:true,now:2000});
  assert.equal(done.last_delivered_at,new Date(2000).toISOString());
  const later=await recordAutonomyProgressWatchdog(db,{advanced:true,progress:{advanced:true,events:['JOB_CREATED'],work_remaining:true}},{maxAutonomy:true,now:3000});
  assert.equal(later.last_delivered_at,new Date(2000).toISOString());
});


test('reasonless stalled ticks record an explicit diagnostic without inventing progress', async()=>{
  const db=new MemoryD1();
  const tick={advanced:false,progress:{advanced:false,events:[],work_remaining:true,waiting_external:false}};
  for(let i=0;i<3;i++) await recordAutonomyProgressWatchdog(db,tick,{maxAutonomy:true,now:1000+i});
  const state=await readAutonomyProgressWatchdog(db);
  assert.equal(state.status,'STALLED');
  assert.equal(state.last_block_reason,'MAX_STALL_REASON_UNREPORTED');
  assert.equal(state.last_job_id,null);
  assert.equal(state.counters.advanced_ticks,0);
  assert.equal(state.counters.jobs_created,0);
});

test('CORE separates a terminal receipt from a live wait, without arming generic retries',async()=>{
 const db=new MemoryD1();
 const step=code=>recordAutonomyProgressWatchdog(db,{max2:{kind:'WAIT',code},
  progress:{waiting_external:true,work_remaining:true,block_reason:code,job_id:'a',job_status:'TEACHER_APPROVED'}},
  {maxAutonomy:true});
 for(let i=1;i<=5;i++){
  const w=await step('MAX2_LOCAL_TERMINAL_FAILURE');
  assert.equal(w.status,'BLOCKED');assert.equal(w.waiting_external,false);
  assert.equal(w.counters.blocked_ticks,i);assert.equal(w.tripped,false);
  assert.equal(w.coordination.decision,'KEEP_RECEIPT');assert.equal(w.coordination.replay,false);
 }
 assert.equal((await readAutonomyProgressWatchdog(db)).coordination.decision,'KEEP_RECEIPT');
 const live=await step('MAX2_LOCAL_PENDING_CLAIM');
 assert.equal(live.status,'WAITING_EXTERNAL');assert.equal(live.counters.blocked_ticks,5);
 assert.equal(live.coordination.decision,'FOLLOW_COMMAND');
 assert.equal((await step('MAX2_LOCAL_PLANNING_ONLY_COMPLETE')).coordination.decision,'PLAN_ONLY');
 assert.equal((await step('MAX2_LOCAL_OUTCOME_UNKNOWN')).coordination.decision,'RECONCILE');
 assert.equal((await step('MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED')).coordination.decision,'CHECK_TEACHER');
 assert.equal((await step('MAX2_LOCAL_COMMAND_COMPUTE_WAIT')).coordination.decision,'WAIT_FOR_PC');
 assert.equal((await step('unsafe')).coordination,undefined);
});

test('CORE tracks contention until the same Teacher mission advances, without tripping a replay',async()=>{
 const db=new MemoryD1(),code='MAX2_CONTENTION_RETRY_EXHAUSTED';
 const progress={job_id:'held',job_status:'WAITING_TEACHER',waiting_external:true,work_remaining:true,block_reason:code};
 for(let i=0;i<5;i++){
  const w=await recordAutonomyProgressWatchdog(db,{max2:{kind:'WAIT',code},progress},{maxAutonomy:true,now:1000+i});
  assert.equal(w.coordination?.decision,'WAIT_FOR_SLOT');
  assert.equal(w.coordination.replay,false);
  assert.equal(w.tripped,false);
  assert.equal(w.incident.state,'BLOCKED');
 }
 const resumed=await recordAutonomyProgressWatchdog(db,{advanced:true,progress:{...progress,advanced:true,
  job_status:'TEACHER_APPROVED',waiting_external:false,block_reason:null,events:['MAX2_LOCAL_TEACHER_REVIEW_RECORDED']}},{maxAutonomy:true,now:2000});
 assert.equal(resumed.incident.state,'REVIEWED');
 assert.equal(resumed.last_block_reason,null);
});
