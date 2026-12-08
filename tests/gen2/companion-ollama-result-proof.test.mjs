import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateOptionalAiResultProof as check,evaluateQueuedOptionalComputeClaim} from '../../src/devices/companion-compute-admission.js';
const plan={schema:'mel.sovereignty.local-command/v1',steps:[{action:'sovereignty.ai.invoke',payload:{}}]};
const output={action:'sovereignty.ai.invoke',backend:'ollama-localhost',text:'Bonjour, comment puis-je aider ?',model:'qwen2.5:1.5b'};
test('Ollama success requires a real usable answer and model evidence',()=>{
 assert.deepEqual(check({plan,result:{outputs:[output]}}),{ok:true,reason:'LOCAL_AI_RESULT_VALID'});
 for(const invalid of [null,{}, {outputs:[]},{outputs:[{}]},
 {outputs:[{...output,text:''}]},{outputs:[{...output,text:'    '}]},
 {outputs:[{...output,model:''}]},{outputs:[{...output,text:'x'.repeat(32001)}]},
 {outputs:[{...output,action:'clipboard.read'}]},
 {outputs:[{...output,backend:'remote-provider'}]},
 {outputs:[output,output]}])
   assert.equal(check({plan,result:invalid}).ok,false);
});
test('explicit requested model must match the model used by local engine',()=>{
 const restricted={...plan,steps:[{...plan.steps[0],payload:{model:'qwen2.5:1.5b'}}]};
 assert.equal(check({plan:restricted,result:{outputs:[output]}}).ok,true);
 assert.equal(check({plan:restricted,result:{outputs:[{...output,model:'other-model'}]}}).code,'LOCAL_AI_RESULT_MODEL_MISMATCH');
});
test('non Ollama command retains separate validation',()=>{
 assert.equal(check({plan:{steps:[{action:'clipboard.read'}]},result:null}).ok,true);
});

test('strict LOCAL_ONLY requires actual daemon cloud-disabled evidence',()=>{
 const strict={...plan,steps:[{...plan.steps[0],payload:{local_only:true}}]};
 const verified={...output,network_scope:'localhost-only',ollama_cloud_disabled:true};
 assert.equal(check({plan:strict,result:{outputs:[verified]}}).ok,true);
 for(const patch of [{ollama_cloud_disabled:false},{ollama_cloud_disabled:undefined},{ollama_cloud_disabled:'true'},{network_scope:'unknown'},{model:'alias-cloud'},{remote_host:'remote'},{remote_model:'remote'}]){
  assert.equal(check({plan:strict,result:{outputs:[{...verified,...patch}]}}).ok,false);
 }
});

test('claim-time strict inference refuses an older engine capability',()=>{
 const now=Date.now();
 const plan={schema:'mel.sovereignty.local-command/v1',steps:[{action:'sovereignty.ai.invoke',payload:{local_only:true,owner_inference_deadline_ms:now+10000}}]};
 const metadata={engine_heartbeat_at:now,local_compute_enabled:true,local_compute_profile:'light',
 local_compute_telemetry:{observed_at:now,cpu_percent:10,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
 assert.equal(evaluateQueuedOptionalComputeClaim({plan,device:{halted:0,metadata},now}).code,'LOCAL_AI_STRICT_ENGINE_REQUIRED');
 metadata.local_only_ollama_contract='v1';
 assert.equal(evaluateQueuedOptionalComputeClaim({plan,device:{halted:0,metadata},now}).ok,true);
});
