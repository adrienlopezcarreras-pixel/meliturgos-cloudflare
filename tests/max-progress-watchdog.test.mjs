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

test('pause and disable retain the last observed delivery while clearing session counters', async()=>{
  const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
  const db=sqliteD1();
  try {
    await db.prepare('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,last_seen INTEGER,status TEXT,metadata_json TEXT)').run();
    const tick={advanced:true,progress:{advanced:true,events:['JOB_COMPLETED'],job_id:'delivered-job'}};
    await recordAutonomyProgressWatchdog(db,tick,{maxAutonomy:true,now:1000});
    for (const [status,now] of [['PAUSED',2000],['DISABLED',3000]]) {
      const state=await resetAutonomyProgressWatchdog(db,{status,now});
      assert.equal(state.status,status);
      assert.equal(state.last_delivered_at,new Date(1000).toISOString());
      assert.equal(state.last_delivery_id,'delivered-job');
      assert.equal(state.counters.jobs_completed,0);
    }
    const stale=await resetAutonomyProgressWatchdog(db,{status:'PAUSED',now:500});
    assert.equal(stale.status,'DISABLED');
    assert.equal(stale.last_delivered_at,new Date(1000).toISOString());
  } finally { db.close(); }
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

import {coreMessages} from '../src/evolution/max2-coordination.js';
const liveControl={max_autonomy:true,paused:false,owner_control_version:500,updated_at:500};
function heldClaim(code='MAX2_LOCAL_CLAIM_OVERDUE',job='hidden-job'){
 return {max2:{kind:'WAIT',code},progress:{job_id:job,job_status:'WAITING_TEACHER',
  waiting_external:true,work_remaining:true,block_reason:code}};
}
test('CORE groups repeated receipt checks and reports one escalation without replay or duplicate alerts',async()=>{
 const db=new MemoryD1(),keys=new Set();
 const active={id:'hidden-job',requested_by:'mel-autonomy',status:'WAITING_TEACHER'};
 for(let i=0;i<120;i++){
  const now=1000+i*60000;
  const watchdog=await recordAutonomyProgressWatchdog(db,heldClaim(),{maxAutonomy:true,now});
  active.updated_at=now-20;
  const [notice]=coreMessages({control:liveControl,active,watchdog,now});
  keys.add(notice.key);
  assert.doesNotMatch(JSON.stringify(notice),/hidden-job/);
  assert.equal(watchdog.incident.since,1000);
  assert.equal(watchdog.incident.observations,i+1);
  assert.equal(watchdog.counters.max2_incidents,1);
  assert.equal(watchdog.counters.blocked_ticks,i+1);
  assert.equal(watchdog.counters.advanced_ticks,0);
  assert.equal(watchdog.tripped,false);
  assert.equal(watchdog.coordination.replay,false);
  if(i>=2)assert.match(notice.text,/preuve.*arrêt/i);
 }
 assert.equal(keys.size,2);
 const change=await recordAutonomyProgressWatchdog(db,heldClaim('MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED'),{maxAutonomy:true,now:8000000});
 assert.equal(change.incident.observations,1);
 assert.equal(change.counters.max2_incidents,2);
 const next=await recordAutonomyProgressWatchdog(db,heldClaim('MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED','different'),{maxAutonomy:true,now:8001000});
 assert.equal(next.counters.max2_incidents,3);
});

test('lease contention cannot turn one ongoing incident into multiple failures',async()=>{
 const db=new MemoryD1();
 const save=(tick,now)=>recordAutonomyProgressWatchdog(db,tick,{maxAutonomy:true,now});
 await save(heldClaim(),1000);
 const skipped=await save({status:'SKIPPED_LEASE_BUSY',progress:{work_remaining:true}},1050);
 assert.equal(skipped.status,'LEASE_BUSY');
 const next=await save(heldClaim(),2000);
 assert.equal(next.counters.max2_incidents,1);
 assert.equal(next.incident.since,1000);
 assert.equal(next.incident.observations,2);
 assert.equal(next.counters.lease_busy_skips,1);
});

test('isolation is visible across ticks without inventing a job, progress or successful result',async()=>{
 const db=new MemoryD1(),code='MAX2_LOCAL_INFERENCE_ISOLATED';
 const save=(tick,now)=>recordAutonomyProgressWatchdog(db,tick,{maxAutonomy:true,now});
 const w=await save({status:code,max2:{kind:'WAIT',code,replayAllowed:false},progress:{
  events:[],advanced:false,work_remaining:true,waiting_external:true,block_reason:code}},1000);
 const read=(watchdog,now,control=liveControl)=>coreMessages({watchdog,now,control}).find(m=>m.key.startsWith('isolation-'));
 const notice=read(w,1001);
 assert.match(notice.text,/sans valider le résultat/);
 assert.equal(w.last_delivered_at,null);assert.equal(w.last_advanced_at,null);
 const next=await save(heldClaim(),2000);
 assert.equal(read(next,2001).key,notice.key);
 assert.equal(read(next,2001,{...liveControl,paused:true}),undefined);
 assert.equal(read(next,2001,{...liveControl,updated_at:1500}),undefined);
 assert.equal(read(next,901000),undefined);
});

test('heartbeat, queue creation and mirrors cannot claim progress even with contradictory flags',async()=>{
 const db=new MemoryD1();
 for(let i=1;i<=120;i++){
  const events=[['HEARTBEAT'],['TEACHER_REQUEST_MIRRORED'],['JOB_CREATED'],[]][i%4];
  const row=await recordAutonomyProgressWatchdog(db,{advanced:true,progress:{advanced:true,events,work_remaining:true}},{maxAutonomy:true,now:1000+i});
  assert.equal(row.last_advanced_at,null);
  assert.equal(row.last_delivered_at,null);
  assert.equal(row.counters.advanced_ticks,0);
  assert.equal(row.tripped,i>=3);
 }
});
test('a skipped lease or contradictory tick cannot report inherited completion events',async()=>{
 for(const bad of [{status:'SKIPPED_LEASE_BUSY',advanced:true},{advanced:false}]){
  const row=await recordAutonomyProgressWatchdog(new MemoryD1(),{...bad,progress:{advanced:bad.advanced,events:['JOB_CREATED','JOB_COMPLETED'],work_remaining:true}},{maxAutonomy:true,now:2000});
  assert.notEqual(row.status,'ADVANCING');
  assert.equal(row.last_delivered_at,null);
  assert.equal(row.counters.jobs_completed,0);
 }
});
test('a stale observation cannot overwrite a newer STOP or count an identical delivery twice',async t=>{
 const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
 const db=sqliteD1();t.after(()=>db.close());
 await db.prepare('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,last_seen INTEGER,status TEXT,metadata_json TEXT)').run();
 const completed={advanced:true,progress:{advanced:true,events:['JOB_COMPLETED'],job_id:'j',work_remaining:true}};
 const post=now=>recordAutonomyProgressWatchdog(db,completed,{maxAutonomy:true,now});
 await Promise.all(Array.from({length:16},()=>post(1000)));
 assert.equal((await post(1000)).counters.jobs_completed,1);
 await resetAutonomyProgressWatchdog(db,{status:'PAUSED',now:5000});
 assert.equal((await post(4999)).status,'PAUSED');
 assert.equal((await readAutonomyProgressWatchdog(db)).status,'PAUSED');
});
test('two distinct missions in the same millisecond remain observable',async t=>{
 const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
 const db=sqliteD1();t.after(()=>db.close());
 await db.prepare('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,last_seen INTEGER,status TEXT,metadata_json TEXT)').run();
 for(const id of ['one','two']){
  const row=await recordAutonomyProgressWatchdog(db,{advanced:true,progress:{events:['JOB_COMPLETED'],job_id:id}},{maxAutonomy:true,now:1000});
  assert.equal(row.last_job_id,id);
 }
 assert.equal((await readAutonomyProgressWatchdog(db)).counters.jobs_completed,2);
});
test('CORE reports a parked mission when it has rejoined the queue but holds no slot',async()=>{
 const code='MAX2_PARKED_TEACHER_REINSPECTION_QUEUED';
 const row={id:'private-id',requested_by:'mel-autonomy',status:'QUEUED',updated_at:900,
  optional_context:{roadmap_id:'MEL-FOUNDER-03'},result_json:{
   teacher_reinspection:{schema:'mel.max2.teacher-reinspection/v1',strategy:'compact-feedback-v1'},
   autonomy_queue_pass:{passive:true,round:2}}};
 const watchdog=await recordAutonomyProgressWatchdog(null,{status:code,max2:{kind:'WAIT',code},progress:{
  job_id:row.id,job_status:row.status,events:[],work_remaining:true,waiting_external:true,block_reason:code}},{maxAutonomy:true,now:1000});
 const read=overrides=>coreMessages({watchdog,jobs:[row],access:{scope:'PLAN',message:'local'},active:null,control:liveControl,now:1001,...overrides});
 const messages=read({});
 assert.equal(messages.length,1);
 assert.match(messages[0].text,/remis la mission en file/);
 assert.doesNotMatch(JSON.stringify(messages),/private-id|MAX2 activé/);
 for(const opts of [{now:901002},{control:{...liveControl,paused:true}},{jobs:[{...row,updated_at:1002}]},{jobs:[]},{jobs:[{...row,status:'CANCELLED'}]},
  {jobs:[{...row,result_json:{}}]},{active:{...row,id:'other',status:'PLANNING'}}])
  assert.equal(read(opts).some(m=>m.text.includes('remis la mission en file')),false);
});

test('archiving a failed Teacher attempt never refreshes progress even when a cached flag says advancing',async()=>{
 const db=new MemoryD1(),at=Date.now();
 const update=(now,events,code)=>recordAutonomyProgressWatchdog(db,{advanced:true,max2:{code},progress:{
  job_id:'teacher-1',job_status:'WAITING_TEACHER',advanced:true,events,work_remaining:true,
  waiting_external:!!code,block_reason:code}},{now,maxAutonomy:true});
 const started=await update(at,['MAX2_TEACHER_REQUEST_QUEUED'],null);
 assert.equal(started.last_advanced_at,new Date(at).toISOString());
 for(let i=1;i<=120;i++){
  const row=await update(at+i*60000,['MAX2_LOCAL_TEACHER_RETRY_ARCHIVED'],'MAX2_LOCAL_TEACHER_RETRY_READY');
  assert.equal(row.last_advanced_at,started.last_advanced_at);
  assert.notEqual(row.status,'ADVANCING');
 }
 const reviewed=await update(at+121*60000,['MAX2_LOCAL_TEACHER_RETRY_ARCHIVED','MAX2_LOCAL_TEACHER_REVIEW_RECORDED'],null);
 assert.equal(reviewed.last_advanced_at,new Date(at+121*60000).toISOString());
});
