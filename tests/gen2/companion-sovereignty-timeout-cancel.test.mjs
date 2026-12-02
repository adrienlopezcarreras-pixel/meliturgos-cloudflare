import test from 'node:test';
import assert from 'node:assert/strict';
import {createCompanionSovereigntyExecutor,inspectCompanionSovereigntyReceipt} from '../../src/portability/companion-sovereignty-executor.js';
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
        if(sql.includes('plan_json')){
         const saved=commands.get(args[0]);
         return saved&&args[1]==='my-win-pc'?{status:claimed?'RUNNING':'PENDING',plan_json:saved.plan_json}:null;
        }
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
        commands.set(args[0],{status:'PENDING',plan_json:args[3]});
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
 for(const resultJson of [null,'{invalid','{}','{"outputs":[]}','{"outputs":[null]}','{"outputs":[[]]}','{"outputs":[{}]}','{"outputs":[{"proof":"first"},{"ok":false}]}','{"outputs":[{"ok":"false"}]}','{"outputs":[{"ok":null}]}']){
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

test('receipt inspection survives executor recreation and never queues or updates commands',async()=>{
 const fixture=fakeDb({claimed:true});
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:1000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.receipt_diagnosis.reason,'COMMAND_NOT_TERMINAL');
 const before=fixture.updates.length;
 const inspected=await inspectCompanionSovereigntyReceipt(fixture.db,{commandId:result.command_id,deviceId:result.device_id});
 assert.equal(inspected.status,'RUNNING');
 assert.equal(inspected.replay_safe,false);
 const wrong=await inspectCompanionSovereigntyReceipt(fixture.db,{commandId:result.command_id,deviceId:'different-device'});
 assert.equal(wrong.reason,'RECEIPT_NOT_FOUND');
 assert.equal(wrong.outcome,'UNKNOWN');
 assert.equal(fixture.inserts,1);
 assert.equal(fixture.updates.length,before);
});
test('receipt diagnosis distinguishes evidence from bare status without returning private payloads',async()=>{
 const plan={schema:'mel.sovereignty.local-command/v1',internal_executor:true,owner_authorized:true,steps:[{action:'sovereignty.source_control.health'}]};
 const inspect=async row=>inspectCompanionSovereigntyReceipt({prepare(sql){
  assert.match(sql,/^SELECT /);
  return{bind(...ids){assert.deepEqual(ids,['command-1','device-1']);return{first:async()=>row};}};
 }},{commandId:'command-1',deviceId:'device-1'});
 const base={status:'SUCCEEDED',plan_json:JSON.stringify(plan)};
 const success=await inspect({...base,result_json:JSON.stringify({outputs:[{proof:'private-value'}]})});
 assert.equal(success.outcome,'SUCCEEDED');
 assert.equal(success.replay_safe,false);
 assert.equal(JSON.stringify(success).includes('private-value'),false);
 assert.equal((await inspect(base)).reason,'RESULT_UNVERIFIED');
 assert.equal((await inspect({...base,result_json:JSON.stringify({outputs:{0:{proof:'invalid container'}}})})).reason,'RESULT_UNVERIFIED');
 assert.equal((await inspect({...base,result_json:JSON.stringify({outputs:[{ok:false}]})})).outcome,'FAILED');
 for(const outputs of [[{proof:'first'},{ok:false}],[{ok:'false'}],[{ok:null}]]){
  const malformed=await inspect({...base,result_json:JSON.stringify({outputs})});
  assert.equal(malformed.reason,'RESULT_UNVERIFIED');
  assert.equal(malformed.outcome,'UNKNOWN');
  assert.equal(malformed.replay_safe,false);
 }
 assert.equal((await inspect({...base,plan_json:'{}'})).reason,'RECEIPT_PROVENANCE_INVALID');
 assert.equal((await inspect({...base,status:'FAILED'})).outcome,'FAILED');
 assert.equal((await inspect(null)).reason,'RECEIPT_NOT_FOUND');
 await assert.rejects(inspectCompanionSovereigntyReceipt({prepare(){}},{commandId:'',deviceId:'device-1'}),{code:'COMPANION_RECEIPT_IDENTITY_REQUIRED'});
});

test('qualified remote action must belong to the admitted capability namespace',async()=>{
 let touches=0;
 const execute=createCompanionSovereigntyExecutor({DB:{prepare(){
  touches++;throw Error('mismatched capability must not reach D1');
 }}},{deviceId:'pinned-device'});
 for(const [capability,action] of [
  ['sovereignty.source_control','sovereignty.ai.invoke'],
  ['sovereignty.source_control','sovereignty.ai.health'],
  ['sovereignty.ai','sovereignty.source_control.write_file'],
  ['sovereignty.runtime','sovereignty.database.execute'],
  ['sovereignty.storage','sovereignty.scheduler.trigger_now'],
  ['sovereignty.source_control','sovereignty.source_control.unknown'],
 ]){
  assert.deepEqual(await execute({capability,action}),{ok:false,code:'SOVEREIGNTY_ACTION_NOT_ALLOWED'});
 }
 assert.equal(touches,0);
});
test('fully qualified action within its admitted capability remains usable',async()=>{
 const fixture=fakeDb({successAfterOutage:true});
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:1000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'sovereignty.source_control.health'});
 assert.equal(result.ok,true);
 assert.equal(result.proof,'recovered');
 assert.equal(fixture.inserts,1);
});

test('durable caller records exact remote receipt before queue admission',async()=>{
 const fixture=fakeDb({successAfterOutage:true});
 let prepared;
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{
  persistReceipt:async receipt=>{
   assert.equal(fixture.inserts,0);
   assert.equal(Object.isFrozen(receipt),true);
   assert.equal(receipt.action,'sovereignty.source_control.health');
   assert.equal(receipt.deadline_at-receipt.prepared_at,1000);
   assert.equal(Object.keys(receipt).length,5);
   prepared=receipt;
   return true;
  },
  timeoutMs:1000,pollIntervalMs:100,
 });
 const result=await execute({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.ok,true);
 assert.equal(fixture.inserts,1);
 assert.equal(result.command_id,prepared.command_id);
 assert.equal(result.device_id,prepared.device_id);
});
test('durable receipt failure or expiry prevents all queue writes',async()=>{
 for(const persistReceipt of [async()=>false,async()=>undefined,async()=>{throw Error('storage unavailable')} ]){
  const fixture=fakeDb({successAfterOutage:true});
  const result=await createCompanionSovereigntyExecutor({DB:fixture.db},{persistReceipt,timeoutMs:1000})({
   capability:'sovereignty.source_control',action:'health'
  });
  assert.equal(result.code,'COMPANION_RECEIPT_PERSISTENCE_UNVERIFIED');
  assert.equal(result.execution_outcome,'NOT_SUBMITTED');
  assert.equal(fixture.inserts,0);
  assert.equal(fixture.updates.length,0);
 }
 const fixture=fakeDb({successAfterOutage:true});
 const result=await createCompanionSovereigntyExecutor({DB:fixture.db},{
  persistReceipt:async()=>{await new Promise(resolve=>setTimeout(resolve,1010));return true;},timeoutMs:1000
 })({capability:'sovereignty.source_control',action:'health'});
 assert.equal(result.code,'COMPANION_RECEIPT_PREPARATION_EXPIRED');
 assert.equal(result.execution_outcome,'NOT_SUBMITTED');
 assert.equal(fixture.inserts,0);
 assert.equal(fixture.updates.length,0);
});

test('cancelled owner signal never enqueues a new Companion command',async()=>{
 const fixture=fakeDb(),controller=new AbortController();
 controller.abort(new Error('COUNCIL_CYCLE_EXPIRED'));
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:1000,pollIntervalMs:100});
 await assert.rejects(execute({capability:'sovereignty.source_control',action:'health',signal:controller.signal}),/COUNCIL_CYCLE_EXPIRED/);
 assert.equal(fixture.inserts,0);
 assert.equal(fixture.updates.length,0);
});

for(const claimed of [false,true])test('owner cancellation cleans pending commands without inventing running stop proof: '+claimed,async()=>{
 const fixture=fakeDb({claimed}),controller=new AbortController();
 const original=fixture.db.prepare.bind(fixture.db);
 fixture.db.prepare=sql=>{
   const statement=original(sql);
   if(!sql.includes('INSERT INTO computer_commands'))return statement;
   const bind=statement.bind.bind(statement);
   statement.bind=(...args)=>{
     const bound=bind(...args),run=bound.run.bind(bound);
     bound.run=async()=>{const result=await run();controller.abort();return result;};
     return bound;
   };
   return statement;
 };
 const execute=createCompanionSovereigntyExecutor({DB:fixture.db},{timeoutMs:60000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.source_control',action:'health',signal:controller.signal});
 assert.equal(result.code,'COMPANION_SOVEREIGNTY_CANCELLED');
 assert.equal(result.pending_cancelled,!claimed);
 assert.equal(result.work_may_still_run,claimed);
 assert.equal(fixture.inserts,1);
 assert.equal(fixture.polls.length,0);
 assert.equal(fixture.updates.length,1);
 assert.match(fixture.updates[0].sql,/status='PENDING'/);
});
