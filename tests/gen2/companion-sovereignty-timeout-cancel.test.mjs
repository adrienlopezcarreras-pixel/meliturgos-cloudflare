import test from 'node:test';
import assert from 'node:assert/strict';
import {createCompanionSovereigntyExecutor} from '../../src/portability/companion-sovereignty-executor.js';
function fakeDb({claimed=false,pollOutages=0,successAfterOutage=false}={}){
 const commands=new Map(),updates=[],polls=[];
 let inserts=0;
 const db={
  prepare(sql){
   return{
    bind(...args){
     return{
      async first(){
       if(sql.includes('FROM computer_commands')){
        if(sql.includes('result_json')){
         polls.push(args);
         if(pollOutages>0){pollOutages--;throw Error('temporary D1 read failure');}
         if(successAfterOutage)return {status:'SUCCEEDED',result_json:JSON.stringify({outputs:[{proof:'recovered'}]})};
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
       if(sql.includes('INSERT INTO computer_commands')){inserts++;commands.set(args[0],{status:'PENDING'});return{meta:{changes:1}};}
       if(sql.includes('UPDATE computer_commands')){
         updates.push({sql,args});
         return{meta:{changes:claimed?0:1}};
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
