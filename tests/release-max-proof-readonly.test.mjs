import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { releaseAutonomyPatch } from '../src/legacy/survival-mode.js';

test('post-release proof requests never reapply the owner MAX pause', () => {
  const source = readFileSync(new URL('../src/evolution/release-launch-bootstrap.js', import.meta.url), 'utf8');
  assert.match(source, /const releaseControl = \(phase === 'pause' \|\| phase === 'all'\)\s*\? await setControl\(env\?\.DB, releaseAutonomyPatch\(survival\.active === true\)\)/);
  assert.match(source, /if \(phase === 'pause'\)/);
  assert.doesNotMatch(source, /const releaseControl = await setControl\(env\?\.DB,/);
  assert.equal(releaseAutonomyPatch(false).reason, 'NEW_RELEASE_AWAITING_OWNER_LAUNCH');
  assert.equal(releaseAutonomyPatch(false).paused, true);
});

// Exercise the exact inline JS used by the release shell, not a copied implementation.
test('MAX2 release preflight log reports allowlisted WAIT reasons without private values or mode authority',()=>{
 const script=readFileSync(new URL('../scripts/release-autonomy-deep-proof.sh',import.meta.url),'utf8');
 const js=script.split("const d=require('./production-max2-local-preflight.json');")[1]?.split('\nNODE')[0];
 assert.ok(js);
 const sha='a'.repeat(40);
 const base={ok:true,schema:'mel.max2.local-release-preflight/v1',deployed_sha:sha,local_readiness:'WAIT',cpu_target_percent:15,cloud_invocation_allowed:false,provider_invocation_attempted:false,activation_authorized:false,production_readiness:false,autonomy_started:false,mode_selected:false,runtime_enabled:false,local_runtime_enabled:false};
 const execute=d=>{const out=[];runInNewContext('const d=require("fixture");'+js,{require:()=>d,process:{env:{EXPECTED_SHA:sha}},console:{log:v=>out.push(v)}});assert.equal(out.length,1);return JSON.parse(out[0]);};
 for(const reason of ['LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE','COMPUTE_TELEMETRY_STALE','LOCAL_COMPUTE_DISABLED','LOCAL_AI_STRICT_ENGINE_REQUIRED']){
  const r=execute({...base,reason});assert.equal(r.reason,reason);assert.equal(r.mode_marker_scope,'REQUEST_ENV_ONLY');assert.equal(r.production_readiness,false);
 }
 for(const reason of ['private-token-abc','LOCAL_ADMISSION_METADATA_READY',undefined]){
  const r=execute({...base,reason});assert.equal(r.reason,'UNCLASSIFIED_WAIT_REASON');assert.doesNotMatch(JSON.stringify(r),/private-token-abc/);
 }
 assert.equal(execute({...base,local_readiness:'READY',reason:'LOCAL_ADMISSION_METADATA_READY'}).reason,'LOCAL_ADMISSION_METADATA_READY');
 assert.equal(execute({...base,local_readiness:'READY',reason:'private-token-abc'}).reason,'UNCLASSIFIED_READY_REASON');
 assert.throws(()=>execute({...base,reason:'LOCAL_COMPUTE_DISABLED',deployed_sha:'b'.repeat(40)}),/MAX2_LOCAL_RELEASE_PREFLIGHT_INVALID/);
 assert.throws(()=>execute({...base,reason:'LOCAL_COMPUTE_DISABLED',provider_invocation_attempted:true}),/MAX2_LOCAL_RELEASE_PREFLIGHT_INVALID/);
});
