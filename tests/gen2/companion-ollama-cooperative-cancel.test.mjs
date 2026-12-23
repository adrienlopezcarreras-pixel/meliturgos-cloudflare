import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createCompanionSovereigntyExecutor} from '../../src/portability/companion-sovereignty-executor.js';
const src=await readFile(new URL('../../assets/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
const distributed=await readFile(new URL('../../dist/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
test('both engine copies implement cooperative HTTP cancellation and never claim GPU stop proof',()=>{
 assert.equal(src,distributed);
 assert.match(src,/Add-Type -AssemblyName System.Net.Http/);
 assert.match(src,/function Invoke-OllamaWithCooperativeCancel/);
 assert.match(src,/\$client.PostAsync\(\$uri,\$content,\$cts.Token\)/);
 assert.match(src,/\$cts.Cancel\(\)/);
 assert.match(src,/Get-LocalComputeProfile/);
 assert.match(src,/Get-LocalGpuConsent/);
 assert.match(src,/SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED/);
 assert.match(src,/SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED/);
 assert.doesNotMatch(src,/Invoke-RestMethod -Uri \(\$state.endpoint \+ "\/api\/chat"\)/);
});
function store(){
 const at=Date.now();
 const device={id:'paired-pc',last_seen_at:at,halted:0,platform:'windows',
 metadata:JSON.stringify({engine_heartbeat_at:at,engine_version:'1.4.1',local_compute_enabled:true,
 local_compute_profile:'light',local_compute_telemetry:{observed_at:at,cpu_percent:5,free_ram_mb:12000,
 on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}})};
 let plan;
 return {
  get plan(){return plan;},
  DB:{
   prepare(sql){return {
     async run(){return {meta:{changes:0}};},
     bind(...args){return {
       async all(){return {results:[device]};},
       async first(){if(sql.includes('FROM computer_commands'))return {status:'SUCCEEDED',
           result_json:JSON.stringify({outputs:[{text:'local answer'}]})};
         if(sql.includes('FROM computer_devices'))return device;
         return null;},
       async run(){if(sql.includes('INSERT INTO computer_commands'))plan=JSON.parse(args[3]);
         return {meta:{changes:1}};}
     };}
   };}
  }
 };
}
test('server stamps an unspoofable per-inference deadline into the queued plan',async()=>{
 const fake=store(),before=Date.now();
 const execute=createCompanionSovereigntyExecutor(fake,{timeoutMs:6000,pollIntervalMs:100});
 const result=await execute({capability:'sovereignty.ai',action:'invoke',
 payload:{messages:[{role:'user',content:'test'}],owner_inference_deadline_ms:9999999999999}});
 assert.equal(result.ok,true);
 const step=fake.plan.steps[0];
 assert.equal(step.action,'sovereignty.ai.invoke');
 assert.ok(step.payload.owner_inference_deadline_ms>=before+6000);
 assert.ok(step.payload.owner_inference_deadline_ms<=Date.now()+6000);
});

test('post-completion HTTP path revalidates deadline and owner consent before answer',()=>{
 const open=src.indexOf('function Invoke-OllamaWithCooperativeCancel(');
 const end=src.indexOf('function Assert-SovereigntyAiPreflight(',open);
 const piece=src.slice(open,end);
 const completed=piece.indexOf('$responseText = $httpResponse.Content.ReadAsStringAsync()');
 const returned=piece.indexOf('return ConvertFrom-Json -InputObject $responseText',completed);
 assert.ok(completed>=0&&returned>completed);
 const guard=piece.slice(completed,returned);
 assert.match(guard,/SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED/);
 assert.match(guard,/SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED/);
 assert.match(guard,/Get-LocalGpuConsent/);
 const send=piece.indexOf('$pending = $client.PostAsync');
 assert.ok(piece.indexOf('Get-LocalComputeProfile')<send);
});

test('MAX2 light requests guard observed CPU before POST, during I/O and before accepting response',()=>{
 const start=src.indexOf('function Invoke-OllamaWithCooperativeCancel(');
 const end=src.indexOf('function Assert-SovereigntyAiPreflight(',start);
 const piece=src.slice(start,end);
 const post=piece.indexOf('$pending = $client.PostAsync');
 assert.ok(post>0);
 assert.match(piece.slice(0,post),/Assert-Max2LightCpuSample/);
 assert.match(piece.slice(post),/\$guardLightCpu -and \$nowMs -ge \$nextCpuCheck/);
 assert.match(piece.slice(post),/Assert-Max2LightCpuSample \$cpuBaseline \(Read-Max2CpuCounters\)/);
 assert.match(piece,/\$cts\.Cancel\(\); throw/);
 assert.match(piece,/-ge 70\.0/);
 assert.match(src,/guardLightCpu:\(\$null -ne \$payload\.PSObject\.Properties\['required_compute_profile'\]\)/);
 assert.match(src,/SOVEREIGNTY_AI_LOCAL_CPU_SAMPLE_UNAVAILABLE/);
 assert.match(src,/SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED/);
});

test('the CPU preflight interval cannot extend owner authority across the POST boundary',()=>{
 const start=src.indexOf('function Invoke-OllamaWithCooperativeCancel(');
 const end=src.indexOf('$pending = $client.PostAsync',start);
 const pre=src.slice(start,end);
 const sample=pre.lastIndexOf('Assert-Max2LightCpuSample $cpuBaseline $current');
 assert.ok(sample>0);
 const after=pre.slice(sample);
 assert.match(after,/Assert-OllamaCloudDisabled/);
 assert.match(after,/Assert-ActiveRemoteCommand \$commandId/);
 assert.match(after,/SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED/);
 assert.match(after,/SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED/);
 assert.match(after,/SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED/);
});

 test('unavailable authority checks remain fail-closed and retain their diagnostic',()=>{
 const start=src.indexOf('function Invoke-OllamaWithCooperativeCancel(');
 const end=src.indexOf('function Read-Max2CpuCounters',start);
 const piece=src.slice(start,end);
 const guards=[...piece.matchAll(/catch \{\s*\$cts\.Cancel\(\)\s*if \(\$_\.Exception\.Message -eq "COMPUTER_CONTROL_CHECK_UNAVAILABLE"\) \{ throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE" \}\s*throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED"/g)];
 assert.equal(guards.length,4);
 const control=src.slice(src.indexOf('function Assert-ActiveRemoteCommand('),src.indexOf('function Assert-LocalRemoteAccess {'));
 assert.match(control,/MAX2_LOCAL_COMMAND_AUTHORITY_CHECK_UNAVAILABLE/);
 assert.match(control,/COMPUTER_CONTROL_CHECK_UNAVAILABLE/);
 const call=src.indexOf('$response = Invoke-OllamaWithCooperativeCancel');
 const fallback=src.indexOf('throw "SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED"',call);
 assert.ok(call>=0&&fallback>call);
 assert.match(src.slice(call,fallback),/\$code -eq "SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE"/);
 });
