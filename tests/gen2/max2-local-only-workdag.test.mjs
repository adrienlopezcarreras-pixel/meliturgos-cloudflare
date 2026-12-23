import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkDag, signWorkDagCheckpoint } from '../../src/work/work-dag.js';
import { runMax2BoundedWorkDag } from '../../src/evolution/max2-bounded-workdag-executor.js';
import { bindLocalPcWorkersAi } from '../../src/models/local-pc-model.js';
import { AUTONOMY_RUNTIME_LEASE_KEY } from '../../src/evolution/autonomy-runtime-lease.js';
import { MAINTENANCE_FENCE_ID } from '../../src/maintenance/maintenance-gate.js';
import {max2ContextualTeacherReply} from '../helpers/max2-context-evidence.mjs';
const sha='a'.repeat(40),model='qwen2.5:1.5b';
async function fixture({missingClaim=false,enabled=true,backend='ollama-localhost',owner=true,kind='AUGMENTIO',maintenance='CLEAR',loseLeaseAfterDispatch=false,cloudModel=false,strict=true,engineVersion='1.5.45',cpuGuard=true,profile='light',cpu=10,outputFields={}}={}){
 let cloud=0,commands=0,neuronAccess=0,plan,cmd,session,planJson,finishedAt;
 // Keep the synthetic Companion observation recent but strictly before every
 // asynchronous readiness read. Date.now()-1 inside device() can be in the
 // future relative to diagnoseAgentDevice's earlier captured clock.
 const heartbeatAt=Date.now()-5000;
 let dag=await signWorkDagCheckpoint(createWorkDag({id:'dag',jobId:'job',goal:'local only',
  candidateSha:sha,candidateBranch:'candidate/mel-clean-autonomy',nodes:[{id:'one',kind,idempotent:true,payload:{input:'Bonjour'}}]}));
 const store={atomicCompareAndSwap:true,load:async()=>structuredClone(dag),saveIfUnchanged:async(next,expected)=>{
  assert.equal(dag.integrity_sha256,expected.integrity_sha256);
  dag=await signWorkDagCheckpoint(next);return structuredClone(dag);
 }};
 const device=()=>({id:'pc',platform:'windows',halted:0,last_seen_at:heartbeatAt,
   metadata:JSON.stringify({remote_access_enabled:true,engine_heartbeat_at:heartbeatAt,engine_version:engineVersion,max2_observed_cpu_guard_contract:cpuGuard?'v1':null,local_only_ollama_contract:strict?'v1':null,local_compute_enabled:enabled,
    local_compute_profile:profile,local_compute_telemetry:{observed_at:heartbeatAt,cpu_percent:cpu,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:true,active_jobs:0}})});
 const db={prepare(sql){
  if(/mel_ai_neuron/.test(sql))neuronAccess++;
  return {async run(){return {success:true,meta:{changes:0}};},
   async all(){return {results:sql.includes('FROM computer_devices')?[device()]:[]};},
   bind(...args){return{
  async all(){return {results:sql.includes('FROM computer_devices')?[device()]:[]};},
  async first(){
   if(args[0]===AUTONOMY_RUNTIME_LEASE_KEY)return {status:'LEASED:owner',last_seen:Date.now()+60000,metadata_json:JSON.stringify({kind:'AUTONOMY_RUNTIME_LEASE',expires_at:Date.now()+59000})};
   if(args[0]===MAINTENANCE_FENCE_ID)return {status:maintenance};
   if(sql.includes('FROM computer_devices'))return device();
   if(sql.includes('FROM computer_commands')&&args[0]===cmd)return {status:'SUCCEEDED',session_id:session,plan_json:planJson,error_code:null,created_at:finishedAt,claimed_at:missingClaim?null:finishedAt,finished_at:finishedAt,result_json:JSON.stringify({outputs:[max2ContextualTeacherReply({model:cloudModel?'qwen:cloud':model,model_digest:'a'.repeat(64),required_compute_profile:profile,messages:[{role:'user',content:'fixture'}]},'Réponse locale',{ok:true,backend,...outputFields})]})};
   return null;
  },
  async run(){
   if(sql.includes('INSERT INTO computer_commands')){commands++;cmd=args[0];session=args[2];planJson=args[3];plan=JSON.parse(planJson);finishedAt=Date.now();assert.equal(dag.nodes[0].local_receipt.command_id,cmd);return {success:true,meta:{changes:1}};}
   return {success:true,meta:{changes:0}};
  }
 };}};}};
 const ai={run:async()=>{cloud++;throw Error('cloud forbidden');}};
 const env={DB:db,AI:ai};
 bindLocalPcWorkersAi(env,async()=>{throw Error('fallback wrapper must not run');});
 const opts={env,store,leaseDb:db,leaseOwner:'owner',jobId:'job',candidateSha:sha,verifyFence:async()=>owner&&!(loseLeaseAfterDispatch&&commands>0),
  executors:{AUGMENTIO:async()=>{cloud++;throw Error('custom executor forbidden');}}};
 return {opts,get dag(){return dag;},get cloud(){return cloud;},get commands(){return commands;},get neuronAccess(){return neuronAccess;},get plan(){return plan;}};
}
test('existing green PC route executes through Companion with durable receipt, zero cloud and no quota access',async()=>{
 const f=await fixture();const result=await runMax2BoundedWorkDag(f.opts);
 assert.equal(result.status,'COMPLETED');assert.equal(result.nodes[0].result.backend,'ollama-localhost');assert.equal(result.nodes[0].result.added_cost,0);
 assert.equal(f.plan.steps[0].payload.model,undefined);assert.equal(f.plan.steps[0].payload.local_only,true);assert.equal(f.plan.steps[0].payload.required_compute_profile,'light');assert.equal(result.nodes[0].result.model,model);assert.equal(f.commands,1);assert.equal(f.cloud,0);assert.equal(f.neuronAccess,0);
 await runMax2BoundedWorkDag(f.opts);assert.equal(f.commands,1);
});
test('revoked PC consent and wrong backend never trigger cloud fallback',async()=>{
 for(const config of [{enabled:false},{backend:'cloud'},{cloudModel:true}]){
  const f=await fixture(config);
  if(config.enabled===false) await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'MAX2_LOCAL_PC_NOT_READY'});
  else assert.equal((await runMax2BoundedWorkDag(f.opts)).status,'BLOCKED');assert.equal(f.cloud,0);assert.equal(f.neuronAccess,0);
  assert.equal(f.commands,config.enabled===false?0:1);
 }
});
test('owner fence, maintenance and arbitrary task stay blocked in existing PC mode',async()=>{
 for(const config of [{owner:false},{maintenance:'PAUSED'}]){
  const f=await fixture(config);await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'WORK_DAG_LEASE_LOST'});assert.equal(f.commands,0);
 }
 const t=await fixture({kind:'TASK'});await assert.rejects(runMax2BoundedWorkDag(t.opts),{code:'MAX2_LOCAL_ONLY_NODE_UNSUPPORTED'});assert.equal(t.commands,0);
});

test('local policy persists before dispatch and survives loss of the green marker',async()=>{
 const f=await fixture({enabled:false});
 await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'MAX2_LOCAL_PC_NOT_READY'});
 assert.equal(f.dag.max2_execution_policy,'LOCAL_ONLY');
 assert.equal(f.dag.nodes[0].status,'PENDING');
 delete f.opts.env.MEL_INFERENCE; delete f.opts.env.AI;
 await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'MAX2_LOCAL_PC_NOT_READY'});
 assert.equal(f.cloud,0); assert.equal(f.commands,0);assert.equal(f.neuronAccess,0);
});

test('restart after lease loss recovers exact local command without a second inference',async()=>{
 const f=await fixture({loseLeaseAfterDispatch:true});
 await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'WORK_DAG_LEASE_LOST'});
 assert.equal(f.commands,1);assert.equal(f.dag.nodes[0].status,'RUNNING');
 assert.match(f.dag.nodes[0].local_receipt.plan_sha256,/^[a-f0-9]{64}$/);
 f.opts.verifyFence=async()=>true;
 delete f.opts.env.MEL_INFERENCE; delete f.opts.env.AI;
 const result=await runMax2BoundedWorkDag(f.opts);
 assert.equal(result.status,'COMPLETED'); assert.equal(result.nodes[0].result.text,'Réponse locale');
 assert.equal(f.commands,1);assert.equal(f.cloud,0);assert.equal(f.neuronAccess,0);
});

test('old green PC engine receives no strict inference command',async()=>{
 const f=await fixture({strict:false});
 await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'MAX2_LOCAL_PC_NOT_READY'});
 assert.equal(f.commands,0); assert.equal(f.cloud,0); assert.equal(f.dag.nodes[0].status,'PENDING');
});


test('green MAX2 never queues a local command above CPU target or with higher owner profile',async()=>{
 for(const config of [{cpu:15},{cpu:25},{profile:'balanced'}]){
  const f=await fixture(config);
  await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'MAX2_LOCAL_PC_NOT_READY'});
  assert.equal(f.commands,0);assert.equal(f.cloud,0);assert.equal(f.neuronAccess,0);
 }
});

test('unprotected engines never queue or block a new MAX2 node permanently',async()=>{
 for(const config of [{engineVersion:'1.5.44'},{cpuGuard:false},{engineVersion:'1.5.45-beta'}]){
  const f=await fixture(config);
  await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'MAX2_LOCAL_PC_NOT_READY'});
  assert.equal(f.commands,0);assert.equal(f.cloud,0);assert.equal(f.neuronAccess,0);
  assert.equal(f.dag.nodes[0].status,'PENDING');
 }
});

test('local MAX2 never completes the DAG with a partial generation, including after lease loss',async()=>{
 for(const outputFields of [{truncated:true},{done:false},{done_reason:'length'},{finish_reason:'max_tokens'},{eval_count:512}]){
  const active=await fixture({outputFields});
  const result=await runMax2BoundedWorkDag(active.opts);
  assert.equal(result.status,'BLOCKED');
  assert.notEqual(result.nodes[0].status,'COMPLETED');
  assert.equal(active.commands,1);assert.equal(active.cloud,0);
  const interrupted=await fixture({loseLeaseAfterDispatch:true,outputFields});
  await assert.rejects(runMax2BoundedWorkDag(interrupted.opts),{code:'WORK_DAG_LEASE_LOST'});
  interrupted.opts.verifyFence=async()=>true;
  await assert.rejects(runMax2BoundedWorkDag(interrupted.opts),{code:'MAX2_LOCAL_RESULT_UNVERIFIED'});
  assert.equal(interrupted.dag.nodes[0].status,'RUNNING');
  assert.equal(interrupted.commands,1);assert.equal(interrupted.cloud,0);
 }
});

test('interrupted local recovery cannot promote a result with no recorded claim',async()=>{
 const f=await fixture({loseLeaseAfterDispatch:true,missingClaim:true});
 await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'WORK_DAG_LEASE_LOST'});
 f.opts.verifyFence=async()=>true;
 await assert.rejects(runMax2BoundedWorkDag(f.opts),{code:'MAX2_LOCAL_RECEIPT_UNVERIFIED'});
 assert.equal(f.commands,1);
 assert.equal(f.dag.nodes[0].status,'RUNNING');
 assert.equal(f.cloud,0);
});
