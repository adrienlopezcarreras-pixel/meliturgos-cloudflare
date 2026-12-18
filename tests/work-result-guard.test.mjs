import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1WorkDagStore } from '../src/work/d1-work-dag-store.js';
import { createWorkDag, WorkDagRunner, workMissionReceipt, verifyWorkDag, signWorkDagCheckpoint } from '../src/work/work-dag.js';
import { summarizeWorkDag } from '../src/work/work-dag-state.js';

async function setup(db, id) {
  const store = new D1WorkDagStore(db, id);
  const dag = createWorkDag({ id, jobId: id, nodes: [
    { id: 'prepare', idempotent: true },
    { id: 'submit', depends_on: ['prepare'] },
    { id: 'publish', depends_on: ['submit'] },
  ]});
  await store.createNew(dag);
  return store;
}
const product = { ok:true, artifacts:[{name:'completed.txt'}] };

test('WORK never promotes a queue receipt or a failed action to completed, even on restart', async t=>{
  const db=sqliteD1({maintenanceFence:true});t.after(()=>db.close());
  const cases=[
    ...['QUEUED','ACCEPTED','PENDING','RUNNING','PROCESSING','IN_PROGRESS','WAITING','PENDING_APPROVAL']
      .map(status=>[{ok:true,status,command_id:'request-1',artifacts:[{name:'pending'}]},'WORK_EXECUTION_UNCONFIRMED']),
    ...['failed','blocked','canceled','cancelled','rejected','expired','ERROR','TIMEOUT']
      .map(status=>[{ok:true,status,artifacts:[{name:'unfinished'}]},'WORK_EXECUTOR_FAILED']),
    [{ok:true,queued:true},'WORK_EXECUTION_UNCONFIRMED'],
    [{completed:false},'WORK_EXECUTION_UNCONFIRMED'],
    [{success:false},'WORK_EXECUTOR_FAILED'],
    [{approval_required:{scope:'fixture'}},'WORK_EXECUTION_UNCONFIRMED'],
    ...[false,null,undefined,' ',{}].map(value=>[value,'WORK_EXECUTION_UNCONFIRMED']),
  ];
  for(const [i,[receipt,code]] of cases.entries()){
    const id='work-outcome-'+i;
    const store=await setup(db,id);
    const calls=[];
    const executors={TASK:async node=>{calls.push(node.id);return node.id==='submit'?receipt:product;}};
    const first=await new WorkDagRunner({store,executors}).run(null,{maxSteps:1});
    assert.equal(first.status,'RUNNING');
    const after=await new WorkDagRunner({store:new D1WorkDagStore(db,id),executors}).run();
    assert.equal(after.status,'BLOCKED',String(i));
    assert.equal(after.nodes[1].error,code);
    assert.equal(after.nodes[2].status,'PENDING');
    assert.equal(after.artifacts.length,1);
    assert.equal((await workMissionReceipt(after)).status,'NOT_COMPLETED');
    assert.deepEqual(summarizeWorkDag(after).runnable_node_ids,[]);
    assert.equal(summarizeWorkDag(after).block_code,code);
    assert.equal(await verifyWorkDag(after),true);
    const again=await new WorkDagRunner({store:new D1WorkDagStore(db,id),executors}).run();
    assert.equal(again.integrity_sha256,after.integrity_sha256);
    assert.deepEqual(calls,['prepare','submit']);
  }
});

test('WORK refuses to resume behind a queued checkpoint from an earlier runtime and leaves it intact',async t=>{
  const db=sqliteD1({maintenanceFence:true});t.after(()=>db.close());
  for(const terminal of [true,false]){
    const id='old-'+terminal;
    const store=await setup(db,id);
    const saved=await new WorkDagRunner({store,executors:{TASK:async()=>product}}).run(null,{maxSteps:terminal?3:2});
    saved.nodes[1].result={ok:true,status:'QUEUED',command_id:'old-in-flight'};
    const old=await store.save(saved);
    assert.equal(await verifyWorkDag(old),true);
    const receipt=await workMissionReceipt(old);
    assert.equal(receipt.status,'NOT_COMPLETED');
    const state=summarizeWorkDag(old);
    assert.equal(state.completed,false);
    assert.equal(state.blocked,true);
    assert.equal(state.status,'BLOCKED');
    assert.deepEqual(state.runnable_node_ids,[]);
    assert.equal(JSON.stringify(state).includes('old-in-flight'),false);
    let ran=false;
    await assert.rejects(new WorkDagRunner({store,executors:{TASK:async()=>{ran=true;return product;}}}).run(),{code:'WORK_CHECKPOINT_RESULT_UNCONFIRMED'});
    assert.equal(ran,false);
    assert.deepEqual(await store.load(),old);
  }
});

test('WORK checks the original result before any field trimming, including a late failure',async t=>{
  const db=sqliteD1({maintenanceFence:true});t.after(()=>db.close());
  const store=await setup(db,'verbose');
  const payload=Object.fromEntries(Array.from({length:140},(_,i)=>['key'+i,i]));
  const dag=await new WorkDagRunner({store,executors:{TASK:async()=>({...payload,ok:false})}}).run();
  assert.equal(dag.nodes[0].error,'WORK_EXECUTOR_FAILED');
  assert.equal(dag.status,'BLOCKED');
});

test('a completed read may describe a different process in progress and still produce a verified report',async t=>{
  const db=sqliteD1({maintenanceFence:true});t.after(()=>db.close());
  const store=await setup(db,'complete');
  const first=await new WorkDagRunner({store,executors:{TASK:async()=>({ok:true,status:'SUCCEEDED',snapshot:{status:'RUNNING'}})}}).run(null,{maxSteps:2});
  const runner=new WorkDagRunner({store:new D1WorkDagStore(db,'complete'),executors:{TASK:async()=>product}});
  const done=await runner.run();
  assert.equal(done.nodes[0].attempts,1);
  assert.equal(first.status,'RUNNING');
  assert.equal((await workMissionReceipt(done)).status,'COMPLETED');
  for (const result of [{status:'QUEUED'},{status:'BLOCKED'},{queued:true},null]){
    const altered=structuredClone(done);
    altered.nodes[1].result=result;
    assert.equal((await workMissionReceipt(await signWorkDagCheckpoint(altered))).status,'NOT_COMPLETED');
  }
  assert.deepEqual(await runner.run(),done);
});

test('MAX2 refuses a signed acknowledgement as completion and accepts an intact result only for the same mission',async t=>{
  const {readMax2WorkDagReceiptContractLab:read}=await import('../src/evolution/max2-workdag-receipt-contract-lab.js');
  const db=sqliteD1({maintenanceFence:true});t.after(()=>db.close());
  const id='max2-receipt',store=await setup(db,id);
  const options={missionJobId:id,candidateBranch:'candidate/isolated',candidateSha:'a'.repeat(40)};
  const done=await new WorkDagRunner({store,executors:{TASK:async()=>product}}).run();
  done.candidate_branch=options.candidateBranch;
  done.candidate_sha=options.candidateSha;
  const signed=await signWorkDagCheckpoint(done);
  const valid=await read(signed,options);
  assert.equal(valid.kind,'MAX2_WORK_DAG_RECEIPT_VALIDATED');
  assert.equal(valid.releaseAuthorized,false);
  assert.equal((await read(signed,{...options,candidateSha:'b'.repeat(40)})).code,'MAX2_WORK_DAG_CANDIDATE_MISMATCH');
  for(const status of ['ACCEPTED','PENDING','QUEUED','FAILED']){
    const altered=structuredClone(signed);
    altered.nodes[1].result.status=status;
    const old=await signWorkDagCheckpoint(altered);
    assert.equal(await verifyWorkDag(old),true);
    assert.deepEqual(await read(old,options),{kind:'WAIT',code:'MAX2_WORK_DAG_NOT_COMPLETED'});
  }
});

const localOutput = {
  command_id:'local',text:'computed',provider:'local-companion-ai',backend:'ollama-localhost',
  model:'local-code',added_cost:0,artifacts:[{type:'ollama-result',command_id:'local',model:'local-code'}],
};
const ambiguous = [
  {completed:'prepare'},{completed:'true'},{completed:'submit',queued:true},
  {...localOutput,command_id:'other'},{...localOutput,model:'other'},{...localOutput,model:'local-cloud'},
  {...localOutput,status:'ACK'},{...localOutput,backend:'different'},{...localOutput,truncated:true},
  {...localOutput,text:'  '},{...localOutput,added_cost:2},{...localOutput,provider:'other'},
  {...product,command_id:'',completed:true},{...product,command_id:32,status:'DONE'},
  ...['ENQUEUED',' waiting_teacher ','PENDING_ALL_BATCH_REVIEWS','AWAITING_INPUT',
    'NOT_STARTED','not completed','in-progress','INCOMPLETE','PARTIAL','UNCONFIRMED',
    'ACKNOWLEDGED','202','',null,202,{},false].map(status=>({...product,status})),
  ...[{ok:'false'},{ok:1},{success:0},{success:null},{queued:'true'},{queued:0},
    {completed:'false'},{execution_started:0},{execution_completed:false},
    {command_id:'dispatch-only'},{command_id:'dispatch-only',status:'ACCEPTED',completed:true}]
    .map(fields=>({...product,...fields})),
  [],
];

test('an ambiguous action cannot release the next task, even with a partial artifact',async t=>{
  const db=sqliteD1({maintenanceFence:true});t.after(()=>db.close());
  const results=[...ambiguous,...['TIMED OUT',408,'503','interrupted'].map(status=>({...product,status}))];
  for(const [index,result] of results.entries()){
    const id='unproven-'+index,store=await setup(db,id),calls=[];
    const executors={TASK:async node=>{calls.push(node.id);return node.id==='submit'?result:product;}};
    const first=await new WorkDagRunner({store,executors}).run();
    const resumed=await new WorkDagRunner({store:new D1WorkDagStore(db,id),executors}).run();
    assert.deepEqual(calls,['prepare','submit'],JSON.stringify(result));
    assert.equal(first.status,'BLOCKED');
    assert.equal(first.nodes[1].error,index<ambiguous.length?'WORK_EXECUTION_UNCONFIRMED':'WORK_EXECUTOR_FAILED');
    assert.equal(first.artifacts.length,1);
    assert.equal(resumed.integrity_sha256,first.integrity_sha256);
    assert.equal((await workMissionReceipt(resumed)).status,'NOT_COMPLETED');
  }
});

test('a signed old checkpoint cannot upgrade malformed flags to a MAX2 completion',async t=>{
  const {readMax2WorkDagReceiptContractLab:read}=await import('../src/evolution/max2-workdag-receipt-contract-lab.js');
  const db=sqliteD1({maintenanceFence:true});t.after(()=>db.close());
  const id='recheck-typed',store=await setup(db,id);
  const saved=await new WorkDagRunner({store,executors:{TASK:async()=>product}}).run();
  const options={missionJobId:id,candidateBranch:'candidate/isolated',candidateSha:'b'.repeat(40)};
  saved.candidate_branch=options.candidateBranch;
  saved.candidate_sha=options.candidateSha;
  for(const result of ambiguous){
    const prior=structuredClone(saved);
    prior.nodes[1].result=result;
    const old=await signWorkDagCheckpoint(prior);
    assert.equal(await verifyWorkDag(old),true);
    assert.equal(summarizeWorkDag(old).status,'BLOCKED',JSON.stringify(result));
    assert.deepEqual(await read(old,options),{kind:'WAIT',code:'MAX2_WORK_DAG_NOT_COMPLETED'});
    let calls=0;
    const runner=new WorkDagRunner({store:{load:async()=>old,save:async()=>{calls++;}},
      executors:{TASK:async()=>{calls++;return product;}}});
    await assert.rejects(runner.run(),{code:'WORK_CHECKPOINT_RESULT_UNCONFIRMED'});
    assert.equal(calls,0);
  }
});

test('WORK preserves typed completions, bounded reads and verified local results',async t=>{
  const db=sqliteD1({maintenanceFence:true});t.after(()=>db.close());
  for(const [i,output] of [
    {ok:true,success:true,queued:false,completed:true,execution_started:true,execution_completed:true},
    {command_id:'done',status:' succeeded '},{command_id:'done',completed:true},
    localOutput,
    {status:200,snapshot:{status:'WAITING_TEACHER',queued:true}},
    {tables:['a'],truncated:true},{completed:'submit'},[1],0,
  ].entries()){
    const store=await setup(db,'typed-done-'+i);
    const done=await new WorkDagRunner({store,executors:{TASK:async node=>node.id==='submit'?output:product}}).run();
    assert.equal((await workMissionReceipt(done)).status,'COMPLETED',JSON.stringify(output));
  }
});

test('WORK distinguishes an incomplete generation from a bounded data read',async t=>{
  const db=sqliteD1({maintenanceFence:true});t.after(()=>db.close());
  for(const [i,truncated] of [true,'false',false].entries()){
    const id='generated-'+i,store=new D1WorkDagStore(db,id);
    await store.createNew(createWorkDag({id,jobId:id,nodes:[{id:'generate',kind:'AUGMENTIO'}]}));
    const dag=await new WorkDagRunner({store,executors:{
      AUGMENTIO:async()=>({...product,text:'draft',truncated}),
    }}).run();
    assert.equal(dag.status,truncated===false?'COMPLETED':'BLOCKED');
    assert.equal((await workMissionReceipt(dag)).status,truncated===false?'COMPLETED':'NOT_COMPLETED');
  }
});
