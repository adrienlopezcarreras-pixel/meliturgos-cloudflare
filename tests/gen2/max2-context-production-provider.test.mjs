import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {createMax2ProductionContextPreflight} from '../../src/evolution/max2-context-production-provider.js';

test('production context provider queues and correlates an authenticated Companion preflight',async()=>{
 const db=sqliteD1();
 const now=Date.now();
 const provider=createMax2ProductionContextPreflight({env:{DB:db},now:()=>now});
 const operation={operationId:'local-'+'a'.repeat(64),requestDigest:'b'.repeat(64),
  deviceId:'pc-1',model:'qwen2.5-coder:7b',modelDigest:'c'.repeat(64)};
 const inputs={messages:[{role:'user',content:'Implement the exact regression'}],max_tokens:64};
 const pending=await provider({operation,inputs,profile:'light'});
 assert.equal(pending.kind,'WAIT');
 assert.equal(pending.code,'MAX2_CONTEXT_PREFLIGHT_PENDING');
 assert.match(pending.commandId,/^max2ctx-[a-f0-9]{64}$/);
 const row=await db.prepare('SELECT plan_json,status FROM computer_commands WHERE id=?').bind(pending.commandId).first();
 const plan=JSON.parse(row.plan_json);
 assert.equal(plan.steps[0].action,'sovereignty.ai.context-preflight');
 assert.equal(plan.steps[0].payload.model,'qwen2.5-coder:7b');
 assert.equal(plan.steps[0].payload.model_digest,'c'.repeat(64));
 const observedAt=new Date(now).toISOString();
 const allocation={status:'OBSERVED',source:'ollama-localhost/api/ps',
  model:operation.model,model_digest:operation.modelDigest,
  requested_context_tokens:1024,observed_context_tokens:1024,observed_at:observedAt};
 const result={outputs:[{action:'sovereignty.ai.context-preflight',
  backend:'ollama-localhost',network_scope:'localhost-only',ollama_cloud_disabled:true,
  preflight_id:operation.operationId,request_digest:operation.requestDigest,
  device_id:operation.deviceId,model:operation.model,model_digest:operation.modelDigest,
  profile:'light',template_digest:'d'.repeat(64),options_digest:'e'.repeat(64),
  prompt_digest:'f'.repeat(64),prompt_bytes:64,prompt_tokens:100,observed_at:observedAt,
  pre_inference_context_evidence:allocation}]};
 await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',session_id='session-1',claimed_at=?,finished_at=?,result_json=? WHERE id=?")
  .bind(now,now,JSON.stringify(result),pending.commandId).run();
 const fits=await provider({operation,inputs,profile:'light'});
 assert.equal(fits.kind,'FITS',JSON.stringify(fits));
 assert.equal(fits.operationId,operation.operationId);
 assert.equal(fits.requestDigest,operation.requestDigest);
 db.close();
});

test('production provider rejects stale allocation and overflow decompose',async()=>{
 const db=sqliteD1();
 const now=Date.now();
 const provider=createMax2ProductionContextPreflight({env:{DB:db},now:()=>now});
 const operation={operationId:'local-'+'1'.repeat(64),requestDigest:'2'.repeat(64),
  deviceId:'pc-1',model:'qwen2.5-coder:7b',modelDigest:'3'.repeat(64)};
 const inputs={messages:[{role:'user',content:'x'.repeat(2000)}],max_tokens:64};
 const pending=await provider({operation,inputs,profile:'light'});
 const stale=new Date(now-16001).toISOString();
 const result={outputs:[{action:'sovereignty.ai.context-preflight',
  backend:'ollama-localhost',network_scope:'localhost-only',ollama_cloud_disabled:true,
  preflight_id:operation.operationId,request_digest:operation.requestDigest,
  device_id:operation.deviceId,model:operation.model,model_digest:operation.modelDigest,
  profile:'light',template_digest:'4'.repeat(64),options_digest:'5'.repeat(64),
  prompt_digest:'6'.repeat(64),prompt_bytes:2000,prompt_tokens:900,observed_at:stale,
  pre_inference_context_evidence:{status:'OBSERVED',source:'ollama-localhost/api/ps',
   model:operation.model,model_digest:operation.modelDigest,requested_context_tokens:1024,
   observed_context_tokens:1024,observed_at:stale}}]};
 await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',session_id='session-2',claimed_at=?,finished_at=?,result_json=? WHERE id=?")
  .bind(now,now,JSON.stringify(result),pending.commandId).run();
 assert.equal((await provider({operation,inputs,profile:'light'})).code,'MAX2_CONTEXT_DISPATCH_PROOF_STALE');
 const overflowDb=sqliteD1();
 const overflowProvider=createMax2ProductionContextPreflight({env:{DB:overflowDb},now:()=>now});
 const overflowOperation={operationId:'local-'+'7'.repeat(64),requestDigest:'8'.repeat(64),
  deviceId:'pc-1',model:'qwen2.5-coder:7b',modelDigest:'9'.repeat(64)};
 const overflowPending=await overflowProvider({operation:overflowOperation,
  inputs:{messages:[{role:'user',content:'x'.repeat(4000)}],max_tokens:64},profile:'light'});
 const fresh=new Date(now).toISOString();
 const overflowResult={outputs:[{action:'sovereignty.ai.context-preflight',
  backend:'ollama-localhost',network_scope:'localhost-only',ollama_cloud_disabled:true,
  preflight_id:overflowOperation.operationId,request_digest:overflowOperation.requestDigest,
  device_id:overflowOperation.deviceId,model:overflowOperation.model,model_digest:overflowOperation.modelDigest,
  profile:'light',template_digest:'a'.repeat(64),options_digest:'b'.repeat(64),
  prompt_digest:'c'.repeat(64),prompt_bytes:4000,prompt_tokens:900,observed_at:fresh,
  pre_inference_context_evidence:{status:'OBSERVED',source:'ollama-localhost/api/ps',
   model:overflowOperation.model,model_digest:overflowOperation.modelDigest,requested_context_tokens:1024,
   observed_context_tokens:1024,observed_at:fresh}}]};
 await overflowDb.prepare("UPDATE computer_commands SET status='SUCCEEDED',session_id='session-3',claimed_at=?,finished_at=?,result_json=? WHERE id=?")
  .bind(now,now,JSON.stringify(overflowResult),overflowPending.commandId).run();
 const overflow=await overflowProvider({operation:overflowOperation,
  inputs:{messages:[{role:'user',content:'x'.repeat(4000)}],max_tokens:64},profile:'light'});
 assert.equal(overflow.kind,'DECOMPOSE');
 assert.equal(overflow.code,'MAX2_ROADMAP_PLAN_CONTEXT');
 overflowDb.close();
 db.close();
});

test('allocation must come from the same model, profile and observation as the preflight',async()=>{
 const db=sqliteD1();
 const now=Date.now();
 const provider=createMax2ProductionContextPreflight({env:{DB:db},now:()=>now});
 const operation={operationId:'local-'+'f'.repeat(64),requestDigest:'1'.repeat(64),
  deviceId:'pc-1',model:'qwen2.5-coder:7b',modelDigest:'2'.repeat(64)};
 const inputs={messages:[{role:'user',content:'x'}],max_tokens:64};
 const request={operation,inputs,profile:'light'};
 const pending=await provider(request);
 const observedAt=new Date(now).toISOString();
 const allocation={status:'OBSERVED',source:'ollama-localhost/api/ps',model:operation.model,
  model_digest:operation.modelDigest,requested_context_tokens:1024,observed_context_tokens:1024,observed_at:observedAt};
 const output={action:'sovereignty.ai.context-preflight',backend:'ollama-localhost',
  network_scope:'localhost-only',ollama_cloud_disabled:true,preflight_id:operation.operationId,
  request_digest:operation.requestDigest,device_id:operation.deviceId,model:operation.model,
  model_digest:operation.modelDigest,profile:'light',template_digest:'3'.repeat(64),
  options_digest:'4'.repeat(64),prompt_digest:'5'.repeat(64),prompt_bytes:1,prompt_tokens:1,
  observed_at:observedAt,pre_inference_context_evidence:allocation};
 for(const change of [
  {status:'DECLARED'}, {source:'model-metadata'}, {model:'other'}, {model_digest:'6'.repeat(64)},
  {requested_context_tokens:2048}, {observed_context_tokens:'1024'}, {observed_at:new Date(now-1).toISOString()},
 ]) {
  const result={outputs:[{...output,pre_inference_context_evidence:{...allocation,...change}}]};
  await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',session_id='session',claimed_at=?,finished_at=?,result_json=? WHERE id=?")
   .bind(now,now,JSON.stringify(result),pending.commandId).run();
  assert.equal((await provider(request)).code,'MAX2_CONTEXT_PREFLIGHT_ALLOCATION_UNVERIFIED');
 }
 db.close();
});

test('preflight retries keep the original deadline and fail closed on changed plans',async()=>{
 const db=sqliteD1();
 let now=Date.now();
 const provider=createMax2ProductionContextPreflight({env:{DB:db},now:()=>now});
 const operation={operationId:'local-'+'a'.repeat(64),requestDigest:'b'.repeat(64),
  deviceId:'pc-1',model:'qwen2.5-coder:7b',modelDigest:'c'.repeat(64)};
 const inputs={messages:[{role:'user',content:'x'}],max_tokens:64};
 const request={operation,inputs,profile:'light'};
 const first=await provider(request);
 const row=await db.prepare('SELECT plan_json,created_at FROM computer_commands WHERE id=?').bind(first.commandId).first();
 assert.equal(JSON.parse(row.plan_json).steps[0].payload.owner_inference_deadline_ms,now+110000);
 now+=5000;
 const retry=await provider(request);
 assert.equal(retry.code,'MAX2_CONTEXT_PREFLIGHT_PENDING');
 assert.equal(retry.commandId,first.commandId);
 const other=await provider({...request,operation:{...operation,operationId:'local-'+'d'.repeat(64)}});
 assert.notEqual(other.commandId,first.commandId);
 const changedModel=await provider({...request,operation:{...operation,modelDigest:'e'.repeat(64)}});
 assert.equal(changedModel.code,'MAX2_CONTEXT_PREFLIGHT_CORRELATED');
 const altered=JSON.parse(row.plan_json);
 altered.steps[0].payload.owner_inference_deadline_ms+=1;
 await db.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?').bind(JSON.stringify(altered),first.commandId).run();
 assert.equal((await provider(request)).code,'MAX2_CONTEXT_PREFLIGHT_CORRELATED');
 await db.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?').bind(row.plan_json,first.commandId).run();
 now=row.created_at+110000;
 assert.equal((await provider(request)).code,'MAX2_CONTEXT_PREFLIGHT_EXPIRED');
 db.close();
});

test('concurrent retries converge on one preflight command with one deadline',async()=>{
 const db=sqliteD1();
 let clock=Date.now();
 const provider=createMax2ProductionContextPreflight({env:{DB:db},now:()=>clock++});
 const request={operation:{operationId:'local-'+'1'.repeat(64),requestDigest:'2'.repeat(64),
  deviceId:'pc-1',model:'qwen2.5-coder:7b',modelDigest:'3'.repeat(64)},
  inputs:{messages:[{role:'user',content:'same'}],max_tokens:64},profile:'light'};
 const results=await Promise.all([provider(request),provider(request),provider(request)]);
 assert.ok(results.every(result=>result.code==='MAX2_CONTEXT_PREFLIGHT_PENDING'));
 assert.equal(new Set(results.map(result=>result.commandId)).size,1);
 const count=await db.prepare('SELECT COUNT(*) AS count FROM computer_commands').first();
 assert.equal(count.count,1);
 db.close();
});

test('Companion rejects unqualified context preflight before model bootstrap or inference',async()=>{
 for(const path of ['assets/MEL-Computer-Companion.ps1','dist/MEL-Computer-Companion.ps1']){
  const source=await readFile(new URL('../../'+path,import.meta.url),'utf8');
  const body=source.split('function Perform-SovereigntyAi(')[1].split('function ')[0];
  const guard=body.indexOf('if ($operation -ceq "context-preflight") { throw "MAX2_CONTEXT_TOKENIZER_UNQUALIFIED" }');
  assert.ok(guard>=0);
  assert.ok(guard<body.indexOf('Get-SovereigntyLocalAiState'));
  assert.doesNotMatch(body,/num_predict\s*=\s*0|preflightResponse/);
 }
});
