import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';

const script=await readFile(new URL('../scripts/release-autonomy-deep-proof.sh',import.meta.url),'utf8');
const start=script.indexOf('  # Never expose D1/job/Mentor/bootstrap payloads.');
const end=script.indexOf("\n  echo 'Production autonomy proof response withheld",start);
assert.ok(start>0&&end>start,'sanitized GEN2-42 diagnostic block must exist');
const block=script.slice(start,end);
const js=block.slice(block.indexOf("node - <<'NODE'")+"node - <<'NODE'".length,block.lastIndexOf("\nNODE"));
function diagnostic(payload){
  const src=js.replace("fs.readFileSync('production-capability-watch-proof.json','utf8')",JSON.stringify(payload));
  return execFileSync(process.execPath,['--input-type=commonjs','-e',src],{encoding:'utf8'}).trim();
}
test('409 diagnostic reports only bounded reason code',()=>{
  assert.equal(diagnostic(JSON.stringify({error:'GEN2_42_HANDOFF_CONFLICT',job_id:'private-id',message:'secret'})),'GEN2-42 sanitized reason: GEN2_42_HANDOFF_CONFLICT');
});
test('409 diagnostic never prints secrets, arbitrary strings, or raw JSON',()=>{
  const output=diagnostic(JSON.stringify({error:'secret: leaked',reason:'BAD REASON',status:'CONFLICT',token:'secret'}));
  assert.equal(output,'GEN2-42 sanitized reason: CONFLICT');
  assert.doesNotMatch(output,/secret|BAD REASON|token/);
});
test('non-JSON proof remains fail-closed and sanitized',()=>{
  assert.equal(diagnostic('<html>secret</html>'),'GEN2-42 sanitized reason: NON_JSON_RESPONSE');
});
test('release verification still fails when handoff evidence is not 200',()=>{
  assert.match(script,/test "\$\{CAPABILITY_WATCH_READY\}" = "1"/);
  assert.match(script,/GEN2-42 handoff proof attempt/);
});

test('uppercase-looking secret is not accepted as a diagnostic reason',()=>{
  const output=diagnostic(JSON.stringify({error:'TOPSECRETAPIKEY123',reason:'PRIVATE_TOKEN_ABC123',status:'CONFLICT'}));
  assert.equal(output,'GEN2-42 sanitized reason: CONFLICT');
  assert.doesNotMatch(output,/TOPSECRETAPIKEY123|PRIVATE_TOKEN_ABC123/);
});
test('unknown all-uppercase codes fail closed',()=>{
  assert.equal(diagnostic(JSON.stringify({error:'UNREVIEWED_REASON_123'})),'GEN2-42 sanitized reason: UNCLASSIFIED_RESPONSE');
});

test('the actual NOT_READY release status is reported without exposing its handoff payload',()=>{
  assert.equal(diagnostic(JSON.stringify({status:'GEN2_42_TEACHER_HANDOFF_NOT_READY',open_handoffs:[{job_id:'private'}]})),'GEN2-42 sanitized reason: GEN2_42_TEACHER_HANDOFF_NOT_READY');
});

test('409 diagnostic exposes only bounded aggregate handoff counts, never identifiers',()=>{
  const out=diagnostic(JSON.stringify({status:'GEN2_42_TEACHER_HANDOFF_NOT_READY',open_handoff_count:3,teacher_proven_handoff_count:0,blocked_open_handoff_count:3,released_stale_teacher_requeue_count:1,open_handoffs:[{job_id:'private-id',teacher_request_id:'secret'}],token:'DO_NOT_LOG'}));
  assert.match(out,/GEN2-42 sanitized reason: GEN2_42_TEACHER_HANDOFF_NOT_READY/);
  assert.match(out,/GEN2-42 sanitized counts: open=3 teacher_proven=0 blocked=3 stale_requeued=1/);
  assert.doesNotMatch(out,/private-id|DO_NOT_LOG|secret/);
});
test('409 diagnostic rejects malformed or excessive count values',()=>{
  const out=diagnostic(JSON.stringify({status:'GEN2_42_TEACHER_HANDOFF_NOT_READY',open_handoff_count:'3',teacher_proven_handoff_count:-1,blocked_open_handoff_count:100001,released_stale_teacher_requeue_count:2}));
  assert.match(out,/GEN2-42 sanitized counts: stale_requeued=2/);
  assert.doesNotMatch(out,/open=|teacher_proven=|blocked=/);
});

test('409 diagnostic classifies blocked backlog without leaking statuses or ids',()=>{
 const out=diagnostic(JSON.stringify({status:'GEN2_42_TEACHER_HANDOFF_NOT_READY',blocked_queued_handoff_count:2,blocked_council_complete_handoff_count:1,blocked_other_handoff_count:4,open_handoffs:[{job_id:'PRIVATE'}]}));
 assert.match(out,/blocked_queued=2 blocked_council_complete=1 blocked_other=4/);
 assert.doesNotMatch(out,/PRIVATE|job_id/);
});

test('GEN2-42 redacted log counts jobs, not private job identifiers',()=>{
 const out=diagnostic(JSON.stringify({status:'GEN2_42_TEACHER_HANDOFF_NOT_READY',blocked_distinct_job_count:2,open_handoffs:[{job_id:'PRIVATE_INTERNAL_JOB'}]}));
 assert.match(out,/GEN2-42 sanitized counts: distinct_jobs=2/);
 assert.doesNotMatch(out,/PRIVATE_INTERNAL_JOB|open_handoffs/);
});

test('409 diagnostic splits blocked durable job groups without leaking identities',()=>{
 const out=diagnostic(JSON.stringify({status:'GEN2_42_TEACHER_HANDOFF_NOT_READY',blocked_other_handoff_count:3,blocked_failed_handoff_count:1,blocked_repair_required_handoff_count:1,blocked_waiting_dependency_handoff_count:1,open_handoffs:[{job_id:'SECRET_JOB',status:'REPAIR_REQUIRED'}],token:'PRIVATE'}));
 assert.match(out,/blocked_other=3 blocked_failed=1 blocked_repair_required=1 blocked_waiting_dependency=1/);
 assert.doesNotMatch(out,/SECRET_JOB|PRIVATE|job_id|open_handoffs|"status"/);
});
test('409 diagnostic rejects untrusted subgroup values',()=>{
 const out=diagnostic(JSON.stringify({status:'GEN2_42_TEACHER_HANDOFF_NOT_READY',blocked_failed_handoff_count:'1',blocked_repair_required_handoff_count:-1,blocked_waiting_dependency_handoff_count:100001}));
 assert.doesNotMatch(out,/blocked_failed=|blocked_repair_required=|blocked_waiting_dependency=/);
});


// Exercise the exact inline JS used by the release shell, not a copied implementation.
test('MAX2 release preflight log reports allowlisted WAIT reasons without private values or mode authority',()=>{
 const script=readFileSync(new URL('../scripts/release-autonomy-deep-proof.sh',import.meta.url),'utf8');
 const js=script.split("const d=require('./production-max2-local-preflight.json');")[1]?.split('\nNODE')[0];
 assert.ok(js);
 const sha='a'.repeat(40);
 const base={ok:true,schema:'mel.max2.local-release-preflight/v1',deployed_sha:sha,local_readiness:'WAIT',cpu_target_percent:15,cloud_invocation_allowed:false,provider_invocation_attempted:false,activation_authorized:false,production_readiness:false,autonomy_started:false,mode_selected:false,runtime_enabled:false,local_runtime_enabled:false};
 const execute=d=>{const out=[];runInNewContext('const d=require("fixture");'+js,{require:()=>d,process:{env:{EXPECTED_SHA:sha}},console:{log:v=>out.push(v)}});assert.equal(out.length,1);return JSON.parse(out[0]);};
 for(const reason of ['LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE','COMPUTE_TELEMETRY_STALE','LOCAL_COMPUTE_DISABLED','LOCAL_AI_STRICT_ENGINE_REQUIRED','LOCAL_AI_MODEL_DIGEST_ENGINE_REQUIRED','LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED','MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED','MAX2_REVIEW_DEVICE_CHANGED','MAX2_ONE_CLICK_POLICY_UNAVAILABLE']){
  const r=execute({...base,reason});assert.equal(r.reason,reason);assert.equal(r.mode_marker_scope,'REQUEST_ENV_ONLY');assert.equal(r.production_readiness,false);
 }
 for(const detail of ['OWNER_PROFILE_NOT_LIGHT','EFFECTIVE_PROFILE_NOT_LIGHT','CPU_SAMPLE_INVALID','CPU_AT_OR_ABOVE_TARGET','IDLE_SLOT_NOT_CONFIRMED']){
  assert.equal(execute({...base,reason:'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',reason_detail:detail}).reason_detail,detail);
 }
 const unknown=execute({...base,reason:'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',reason_detail:'PRIVATE_CPU_VALUE'});
 assert.equal(unknown.reason_detail,'UNCLASSIFIED_LIGHT_DETAIL');assert.doesNotMatch(JSON.stringify(unknown),/PRIVATE_CPU_VALUE/);
 const cpu=execute({...base,reason:'PC_CPU_BUSY',reason_detail:{
  cpu_percent:72.4,threshold_percent:70,device_id:'PRIVATE_DEVICE',raw:'PRIVATE_TELEMETRY'}});
 assert.deepEqual(cpu.reason_detail,{cpu_percent:72.4,threshold_percent:70});
 const high={cpu_percent:80,threshold_percent:80};
 assert.deepEqual(execute({...base,reason:'PC_CPU_BUSY',reason_detail:high}).reason_detail,high);
 for(const [profile,cpu_target_percent] of [['light',15],['balanced',35],['performance',60]]){
  const ready={...base,local_readiness:'READY',reason:'LOCAL_ADMISSION_METADATA_READY',profile,cpu_target_percent};
  assert.equal(execute(ready).state,'READY');
  assert.throws(()=>execute({...ready,cpu_target_percent:cpu_target_percent+1}),/PREFLIGHT_INVALID/);
 }
 assert.doesNotMatch(JSON.stringify(cpu),/PRIVATE_DEVICE|PRIVATE_TELEMETRY/);
 for(const detail of [
  {cpu_percent:-1,threshold_percent:70},
  {cpu_percent:101,threshold_percent:70},
  {cpu_percent:'72.4',threshold_percent:70},
  {cpu_percent:72.4,threshold_percent:15},
  {cpu_percent:72.4,threshold_percent:80}
 ]) assert.equal(execute({...base,reason:'PC_CPU_BUSY',reason_detail:detail}).reason_detail,null);
 assert.equal(execute({...base,reason:'COMPUTE_BUSY',reason_detail:{cpu_percent:72.4,threshold_percent:70}}).reason_detail,null);
 const ram=execute({...base,reason:'INSUFFICIENT_FREE_RAM',reason_detail:{
  free_ram_mb:1536,required_ram_mb:2048,device_id:'PRIVATE_DEVICE',raw:'PRIVATE_TELEMETRY'}});
 assert.deepEqual(ram.reason_detail,{free_ram_mb:1536,required_ram_mb:2048});
 assert.doesNotMatch(JSON.stringify(ram),/PRIVATE_DEVICE|PRIVATE_TELEMETRY/);
 for(const detail of [
  {free_ram_mb:-1,required_ram_mb:2048},
  {free_ram_mb:1536.5,required_ram_mb:2048},
  {free_ram_mb:1536,required_ram_mb:999},
  {free_ram_mb:'1536',required_ram_mb:2048},
  {free_ram_mb:1536,required_ram_mb:70000}
 ]) assert.equal(execute({...base,reason:'INSUFFICIENT_FREE_RAM',reason_detail:detail}).reason_detail,null);
 assert.equal(execute({...base,reason:'COMPUTE_BUSY',reason_detail:{free_ram_mb:1536,required_ram_mb:2048}}).reason_detail,null);

 assert.equal(execute({...base,reason:'COMPUTE_BUSY',reason_detail:'OWNER_PROFILE_NOT_LIGHT'}).reason_detail,null);
 for(const reason of ['private-token-abc','LOCAL_ADMISSION_METADATA_READY',undefined]){
  const r=execute({...base,reason});assert.equal(r.reason,'UNCLASSIFIED_WAIT_REASON');assert.doesNotMatch(JSON.stringify(r),/private-token-abc/);
 }
 assert.equal(execute({...base,profile:'light',local_readiness:'READY',reason:'LOCAL_ADMISSION_METADATA_READY'}).reason,'LOCAL_ADMISSION_METADATA_READY');
 assert.equal(execute({...base,profile:'light',local_readiness:'READY',reason:'private-token-abc'}).reason,'UNCLASSIFIED_READY_REASON');
 assert.throws(()=>execute({...base,reason:'LOCAL_COMPUTE_DISABLED',deployed_sha:'b'.repeat(40)}),/MAX2_LOCAL_RELEASE_PREFLIGHT_INVALID/);
 assert.throws(()=>execute({...base,reason:'LOCAL_COMPUTE_DISABLED',provider_invocation_attempted:true}),/MAX2_LOCAL_RELEASE_PREFLIGHT_INVALID/);
});
