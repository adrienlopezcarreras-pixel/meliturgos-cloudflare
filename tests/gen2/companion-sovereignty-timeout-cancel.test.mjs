import test from 'node:test';
import assert from 'node:assert/strict';
import {createCompanionSovereigntyExecutor} from '../../src/portability/companion-sovereignty-executor.js';
function fakeDb({claimed=false,pollOutages=0,successAfterOutage=false,resultJson=JSON.stringify({outputs:[{proof:'recovered'}]}),enqueueAckLost=false,enqueueNeverCommitted=false}={}){
 const commands=new Map(),updates=[],polls=[];
 let inserts=0;
 const db={
  prepare(sql){
   return{
    bind(...args){
     return{
      async first(){
       if(sql.includes('FROM computer_commands')){
        if(enqueueNeverCommitted)return null;
        if(sql.includes('result_json')){
         polls.push(args);
         if(pollOutages>0){pollOutages--;throw Error('temporary D1 read failure');}
         if(successAfterOutage)return {status:'SUCCEEDED',result_json:resultJson};
        }
        return {status:claimed?'RUNNING':'PENDING'};
       }
       if(sql.includes('FROM computer_devices'))return null;
       return null;
      },
      async all(){
       if(sql.includes('FROM computer_devices'))return{results:[{
         id:'my-win-pc',platform:'windows',halted:0,last_seen_at:Date.now()-1000,
         metadata:JSON.stringify({engine_heartbeat_at:Date.now()-1000,engine_version:'1.4.1'})
       }]};
       return{results:[]};
      },
      async run(){
       if(sql.includes('INSERT INTO computer_commands')){
        inserts++;
        if(enqueueNeverCommitted)throw Error('enqueue unavailable');
        commands.set(args[0],{status:'PENDING'});
        if(enqueueAckLost)throw Error('acknowledgement lost after commit');
        return{meta:{changes:1}};
       }
       if(sql.includes('UPDATE computer_commands')){
         updates.push({sql,args});
         return{meta:{changes:claimed||enqueueNeverCommitted?0:1}};
       }
       return{meta:{changes:0}};
      }
     };
    },
    async run(){return {meta:{changes:0}};}
   };
  }
 };
 return{db,commands,updates,polls,get inserts(){return inserts;}};
}
test('pending sovereignty commands are removed from executable queue on timeout',async()=>{
 const {db,updates}=fakeDb();
 const execute=createCompanionSovereigntyExecutor({DB:db},{timeoutMs:1000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.code,'COMPANION_SOVEREIGNTY_TIMEOUT');
 assert.equal(result.pending_cancelled,true);
 assert.equal(result.work_may_still_run,false);
 assert.equal(updates.length,1);
 assert.match(updates[0].sql,/status='PENDING'/);
});
test('claimed work is not falsely reported as cancelled',async()=>{
 const {db}=fakeDb({claimed:true});
 const execute=createCompanionSovereigntyExecutor({DB:db},{timeoutMs:1000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.pending_cancelled,false);
 assert.equal(result.work_may_still_run,true);
 assert.equal(result.last_known_status,'RUNNING');
});

test('transient D1 read failure resumes the exact remote command without resubmitting',async()=>{
 const fixture=fakeDb({pollOutages:2,successAfterOutage:true});
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:2000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.ok,true);
 assert.equal(result.proof,'recovered');
 assert.equal(fixture.inserts,1);
 assert.equal(fixture.polls.length,3);
 for(const args of fixture.polls)assert.deepEqual(args,[result.command_id,result.device_id]);
 assert.equal(fixture.updates.length,0);
});
test('persistent D1 polling outage still attempts pending-only timeout cleanup',async()=>{
 const fixture=fakeDb({pollOutages:100});
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:1000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.code,'COMPANION_SOVEREIGNTY_TIMEOUT');
 assert.equal(result.pending_cancelled,true);
 assert.equal(result.work_may_still_run,false);
 assert.equal(fixture.inserts,1);
 assert.ok(result.poll_failures>0);
 assert.equal(fixture.updates.length,1);
 assert.match(fixture.updates[0].sql,/status='PENDING'/);
});

test('terminal remote status without result evidence is not success and cannot trigger replay',async()=>{
 for(const resultJson of [null,'{invalid','{}','{"outputs":[]}','{"outputs":[null]}','{"outputs":[[]]}','{"outputs":[{}]}']){
  const fixture=fakeDb({successAfterOutage:true,resultJson});
  const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:1000,pollIntervalMs:100});
  const result=await execute({capability:'sovereignty.source_control',action:'health'});
  assert.equal(result.ok,false);
  assert.equal(result.code,'COMPANION_SOVEREIGNTY_RESULT_UNVERIFIED');
  assert.equal(result.execution_outcome,'UNKNOWN');
  assert.equal(result.last_known_status,'SUCCEEDED');
  assert.equal(fixture.inserts,1);
  assert.deepEqual(fixture.polls[0],[result.command_id,result.device_id]);
  assert.equal(fixture.updates.length,0);
 }
});
test('remote output cannot replace authoritative command correlation',async()=>{
 const fixture=fakeDb({successAfterOutage:true,resultJson:JSON.stringify({outputs:[{ok:false,code:'LOCAL_FAILURE',command_id:'wrong-command',device_id:'wrong-device'}]})});
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:1000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.ok,false);
 assert.equal(result.code,'LOCAL_FAILURE');
 assert.equal(result.device_id,'my-win-pc');
 assert.equal(fixture.commands.has(result.command_id),true);
 assert.deepEqual(fixture.polls[0],[result.command_id,result.device_id]);
 assert.equal(fixture.inserts,1);
});

test('lost enqueue acknowledgement reconciles original command without a second insert',async()=>{
 const fixture=fakeDb({enqueueAckLost:true,successAfterOutage:true});
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:1000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.ok,true);
 assert.equal(result.proof,'recovered');
 assert.equal(fixture.inserts,1);
 assert.equal(fixture.commands.has(result.command_id),true);
 assert.deepEqual(fixture.polls[0],[result.command_id,result.device_id]);
 assert.equal(fixture.updates.length,0);
});
test('unverified enqueue without a visible command remains unknown, never resubmitted',async()=>{
 const fixture=fakeDb({enqueueNeverCommitted:true});
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:1000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.ok,false);
 assert.equal(result.code,'COMPANION_SOVEREIGNTY_ENQUEUE_UNVERIFIED');
 assert.equal(result.enqueue_unverified,true);
 assert.equal(result.last_known_status,'UNKNOWN');
 assert.equal(result.pending_cancelled,false);
 assert.equal(result.work_may_still_run,true);
 assert.equal(fixture.inserts,1);
 assert.equal(fixture.commands.size,0);
 assert.equal(fixture.updates.length,1);
});
