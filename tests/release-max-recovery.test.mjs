import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { getAutonomyControl, setAutonomyControl, rememberedReleaseMax, shouldResumeAfterRollback, shouldRestoreOwnerMax } from '../src/evolution/autonomy-control.js';
import { maybeHandleAutonomyApi } from '../src/evolution/autonomy-api.js';
import { maybeHandleReleaseLaunchBootstrap } from '../src/evolution/release-launch-bootstrap.js';
import { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease } from '../src/evolution/autonomy-runtime-lease.js';
import { preparePredeployRelease } from '../release-tools/predeploy-backup-binder/worker.js';
import { releaseOutcomeComment } from '../scripts/release-outcome-ledger.mjs';
import { validateReleaseMaxProofGates } from '../scripts/release-max-proof-gates.mjs';

const SHA='a'.repeat(40), OLD='b'.repeat(40), TOKEN='c'.repeat(64);
const env=(db,deployedSha=SHA)=>({DB:db,MEL_DEPLOYED_GIT_SHA:deployedSha,MEL_LAUNCH_BOOTSTRAP_TOKEN:TOKEN});
const request=versions=>new Request('https://mel.test/api/internal/release-launch-bootstrap?'+new URLSearchParams({
 release_restore:'true',...versions
}),{
 method:'POST',headers:{'x-mel-launch-bootstrap':TOKEN,'content-type':'application/json'},body:JSON.stringify({phase:'gen2-42-owner-max'})
});
async function owner(db,max=true){return setAutonomyControl(db,{paused:false,max_autonomy:max,source:'owner-ui',reason:'owner-max-autonomy',launch_approved_sha:OLD});}
async function pause(db,afterDeploy=false){return setAutonomyControl(db,{paused:true,max_autonomy:false,
 source:afterDeploy?'release-launch-bootstrap':'release-predeploy-binder',
 reason:afterDeploy?'NEW_RELEASE_AWAITING_OWNER_LAUNCH':'predeploy-release-safety',
 ...(afterDeploy?{launch_approved_sha:null,launch_gate_digest:null}:{}),
});}
const ready=sha=>({ok:true,readiness:{launch_ready:true,candidate_sha:sha,evaluated_at:new Date().toISOString()}});
async function restore(db,{sha=SHA,deployedSha=SHA,prepare=async()=>ready(sha),tick=async()=>({ok:true,status:'ACTIVE'}),versions}={}){
 if(versions===undefined){
  const control=await getAutonomyControl(db);
  versions={verified_control_version:String(control.updated_at),release_owner_control_version:String(control.owner_control_version)};
 }
 return maybeHandleReleaseLaunchBootstrap(request(versions),env(db,deployedSha),{prepare,runAutonomyTick:tick});
}
async function usingDb(fn){const db=sqliteD1();try{await fn(db);}finally{db.close();}}

test('retirement release requires the owner manual approval, including for push and autonomous dispatch',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 const step=workflow.split('      - name: Require owner approval for retirement release\n')[1]?.split('\n      - name:')[0];
 assert.ok(step);
 const script=step.split('        run: |\n')[1].split('\n').map(line=>line.slice(10)).join('\n');
 const run=values=>spawnSync('bash',['-c',script],{env:{...process.env,
   GITHUB_EVENT_NAME:'workflow_dispatch',AUTONOMOUS_DISPATCH:'false',
   APPROVAL:'DEPLOY_APPROVED',GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',
   GITHUB_REPOSITORY_OWNER:'owner',...values}});
 assert.equal(run({}).status,0);
 for(const values of [
   {GITHUB_EVENT_NAME:'push'},
   {AUTONOMOUS_DISPATCH:'true'},
   {APPROVAL:'AUTONOMOUS_POLICY'},
   {GITHUB_ACTOR:'other'},
   {GITHUB_TRIGGERING_ACTOR:'other'},
 ]) assert.notEqual(run(values).status,0,JSON.stringify(values));
});

test('legacy early MAX restore is rejected before checkout and production mutation',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 const step=workflow.split('      - name: Require explicit production approval\n')[1]?.split('\n      - name:')[0];
 const script=step.split('        run: |\n')[1].split('\n').map(line=>line.slice(10)).join('\n');
 const run=legacy=>spawnSync('bash',['-c',script],{encoding:'utf8',env:{...process.env,
  GITHUB_EVENT_NAME:'workflow_dispatch',AUTONOMOUS_DISPATCH:'false',APPROVAL:'DEPLOY_APPROVED',
  FULL_RELEASE_CERTIFICATION:'false',COMPANION_DESKTOP_RELEASE:'false',
  OWNER_MAX_AUTORELEASE:legacy,RELEASE_BRANCH:'release/test',EXPECTED_SHA:SHA}});
 assert.equal(run('false').status,0);
 const rejected=run('true');
 assert.notEqual(rejected.status,0);
 assert.match(rejected.stdout,/owner_max_autorelease cannot prove post-release health/);
});

test('native start requires an explicit owner command for the exact release and current predeploy version',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 const preflight=workflow.split('      - name: Require explicit production approval\n')[1].split('\n      - name:')[0];
 const preflightScript=preflight.split('        run: |\n')[1].split('\n').map(line=>line.slice(10)).join('\n');
 const base={GITHUB_EVENT_NAME:'workflow_dispatch',AUTONOMOUS_DISPATCH:'false',APPROVAL:'DEPLOY_APPROVED',
  FULL_RELEASE_CERTIFICATION:'false',COMPANION_DESKTOP_RELEASE:'false',OWNER_MAX_AUTORELEASE:'false',
  OWNER_START:'true',GITHUB_ACTOR:'owner',GITHUB_REPOSITORY_OWNER:'owner',GITHUB_REF:'refs/heads/main',
  EXPECTED_SHA:SHA,GITHUB_SHA:SHA,EXPECTED_OWNER_CONTROL_VERSION:'123',RELEASE_BRANCH:'release/test'};
 const pre=values=>spawnSync('bash',['-c',preflightScript],{env:{...process.env,...base,...values}});
 assert.equal(pre({}).status,0);
 for(const values of [{GITHUB_ACTOR:'other'},{GITHUB_REF:'refs/heads/other'},{GITHUB_SHA:OLD},
  {EXPECTED_OWNER_CONTROL_VERSION:'0'},{EXPECTED_OWNER_CONTROL_VERSION:'00123'},{AUTONOMOUS_DISPATCH:'true'}])
  assert.notEqual(pre(values).status,0,JSON.stringify(values));

 const step=workflow.split('      - name: Confirm native owner grant version ')[1].split('\n      - name:')[0];
 assert.match(step,/if: github\.event_name == 'workflow_dispatch' && inputs\.owner_start_after_verified_release && !inputs\.full_certification/);
 const script=step.split('        run: |\n')[1].split('\n').map(line=>line.slice(10)).join('\n');
 const dir=mkdtempSync(join(tmpdir(),'mel-owner-grant-'));
 try{
  for(const [ownerVersion,expected,accepted] of [[123,'123',true],[124,'123',false],[null,'123',false],
    ['123','123',false],[123,'9007199254740992',false]]){
   writeFileSync(join(dir,'predeploy-autonomy-control.json'),JSON.stringify({owner_control_version:ownerVersion}));
   const result=spawnSync('bash',['-c',script],{cwd:dir,env:{...process.env,EXPECTED_OWNER_CONTROL_VERSION:expected}});
   assert.equal(result.status===0,accepted,JSON.stringify({ownerVersion,expected}));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('retirement blocks automatic Worker rollback before D1 or Cloudflare mutation',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 const rollback=workflow.split('      - name: Automatic rollback on failed production verification')[1];
 const guard=rollback.indexOf('if [ -f src/evolution/max2-retirement.js ]; then');
 const stopped=rollback.indexOf('exit 57',guard);
 assert.ok(guard>=0 && stopped>guard);
 for(const mutation of ['release-rollback-restore','npx wrangler rollback']) {
   assert.ok(rollback.indexOf(mutation)>stopped, mutation);
 }
 const prefix=rollback.split('        run: |\n')[1].split('          test -n "${PREVIOUS_CLOUDFLARE_VERSION_ID:-}"')[0]
   .split('\n').map(line=>line.slice(10)).join('\n');
 const dir=mkdtempSync(join(tmpdir(),'mel-retirement-rollback-'));
 try {
   mkdirSync(join(dir,'src/evolution'),{recursive:true});
   writeFileSync(join(dir,'src/evolution/max2-retirement.js'),'');
   writeFileSync(join(dir,'production-deploy-started.marker'),'');
   const result=spawnSync('bash',['-c',prefix],{cwd:dir,encoding:'utf8'});
   assert.equal(result.status,57,result.stderr);
   assert.match(result.stdout,/Automatic rollback blocked/);
 } finally { rmSync(dir,{recursive:true}); }
});

test('release workflow retains predeploy MAX intent only through a technical pause',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 assert.match(workflow,/const predeployChoice=process\.env\.PREVIOUS_MAX_AUTONOMY==='true'/);
 assert.match(workflow,/rememberedReleaseMax\(control\) \|\| \(predeployChoice && isReleaseAutonomyPause\(control\)\)/);
 assert.equal(rememberedReleaseMax({paused:true,source:'release-launch-bootstrap',reason:'NEW_RELEASE_AWAITING_OWNER_LAUNCH',max_remembered:true}),true);
 assert.equal(rememberedReleaseMax({paused:true,source:'owner-ui',reason:'owner-emergency-stop',max_remembered:true}),false);
});

test('MAX2 rollback resumes only after stable version proof and then requests a runtime tick',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 const rollback=workflow.slice(workflow.indexOf('      - name: Automatic rollback on failed production verification'));
 assert.match(workflow,/name: Detect MAX2 retirement release/);
 assert.match(workflow,/process\.env\.MAX2_RETIREMENT_RELEASE==='true'/);
 assert.match(workflow,/config\?\.vars\?\.MEL_AUTONOMY_ENGINE!=='MAX3_ONLY'/);
 assert.match(workflow,/RELEASE_SHA_PREDATES_MAX2_RETIREMENT/);
 const positions=[
  'npx wrangler rollback "${PREVIOUS_CLOUDFLARE_VERSION_ID}"',
  'node scripts/read-production-provenance.mjs > rollback-production-provenance.json',
  "d.cloudflare_version_id!==process.env.PREVIOUS_CLOUDFLARE_VERSION_ID",
  "'{\"phase\":\"max2-rollback-resume\"}'",
  'owner_control_version=${PREDEPLOY_OWNER_CONTROL_VERSION}',
  'actions/workflows/gen2-42-runtime-tick.yml/dispatches',
 ].map(marker=>rollback.indexOf(marker));
 assert.ok(positions.every((position,index)=>position>=0 && (!index || position>positions[index-1])));
 assert.match(rollback,/PREDEPLOY_MAX2_CONTINUITY:-false/);
 assert.match(rollback,/MAX2_ROLLBACK_ALREADY_RESUMED/);
 assert.match(rollback,/MAX2 continuity could not be verified or resumed/);
});

test('successful verified release restores previously active MAX on the gated deployed SHA',()=>usingDb(async db=>{
 await owner(db);await pause(db);await pause(db,true);
 const stopped=await getAutonomyControl(db);
 assert.equal(stopped.max_autonomy,false);assert.equal(stopped.max_remembered,true);assert.equal(stopped.launch_approved_sha,null);
 let ticks=0;const r=await restore(db,{tick:async()=>{ticks++;return {ok:true};}});
 assert.equal(r.status,200);assert.equal(ticks,1);
 const c=await getAutonomyControl(db);assert.equal(c.max_autonomy,true);assert.equal(c.launch_approved_sha,SHA);
}));

test('successful release with MAX deliberately off does not remember an automatic restore',()=>usingDb(async db=>{
 await owner(db,false);await pause(db);await pause(db,true);
 assert.equal(rememberedReleaseMax(await getAutonomyControl(db)),false);
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 assert.match(workflow,/const maxAutonomy=rememberedReleaseMax\(d\) \|\| d\.max_remembered===true/);
 assert.doesNotMatch(workflow.split('\n  post-release-health:\n')[0],/release_restore=true/);
}));

test('mocked release bootstrap repeats across SHAs and respects a later STOP',()=>usingDb(async db=>{
 await owner(db);
 for (const sha of ['d'.repeat(40),'e'.repeat(40),'f'.repeat(40)]) {
   await pause(db);
   await pause(db,true);
   let ticks=0;
   const r=await restore(db,{sha,deployedSha:sha,prepare:async()=>ready(sha),tick:async()=>{ticks++;return {ok:true};}});
   assert.equal(r.status,200);
   assert.equal(ticks,1);
   const c=await getAutonomyControl(db);
   assert.equal(c.paused,false);
   assert.equal(c.max_autonomy,true);
   assert.equal(c.launch_approved_sha,sha);
   assert.equal(c.source,'verified-release-restore');
 }
 await setAutonomyControl(db,{paused:true,source:'owner-ui',reason:'owner-stop'});
 const stopped=await getAutonomyControl(db);
 assert.equal(stopped.owner_stopped,true);
 assert.equal(stopped.max_autonomy,false);
 const r=await restore(db,{sha:'1'.repeat(40),tick:async()=>{throw Error('STOP must prevent a release tick');}});
 assert.equal(r.status,200);
 assert.equal((await r.json()).restore_skipped,true);
 assert.equal((await getAutonomyControl(db)).max_autonomy,false);
}));

test('cancellation before deployment keeps execution paused and retains MAX for a subsequent verified release',()=>usingDb(async db=>{
 await owner(db);await pause(db); // execution stops here, no restore on cancellation
 const c=await getAutonomyControl(db);assert.equal(c.paused,true);assert.equal(c.max_autonomy,false);
 assert.equal(c.launch_approved_sha,OLD);assert.equal(rememberedReleaseMax(c),true);
 await pause(db,true);assert.equal((await restore(db)).status,200);
}));

test('cancellation after deployment cannot authorize the new SHA; subsequent release retains the owner choice',()=>usingDb(async db=>{
 await owner(db);await pause(db);await pause(db,true);
 let c=await getAutonomyControl(db);assert.equal(c.paused,true);assert.equal(c.launch_approved_sha,null);
 assert.equal(rememberedReleaseMax(c),true);
 // A retry/new official release sees the persisted intent, not the effective paused MAX=false.
 await pause(db);await pause(db,true);c=await getAutonomyControl(db);
 assert.equal(c.max_remembered,true);assert.equal(c.launch_approved_sha,null);
 let ticks=0;const blocked=await restore(db,{prepare:async()=>({ok:false,readiness:{launch_ready:false}}),tick:async()=>{ticks++;}});
 assert.equal(blocked.status,409);assert.equal(ticks,0);assert.equal((await getAutonomyControl(db)).paused,true);
 assert.equal((await restore(db)).status,200);
}));

test('MAX already running without a SHA is authorized on the deployed commit', () => usingDb(async db => {
  await setAutonomyControl(db, { paused: false, max_autonomy: true, source: 'owner-ui', reason: 'owner-max-autonomy', launch_approved_sha: null });
  let ticks = 0;
  const response = await restore(db, { tick: async () => { ticks += 1; return { ok: true }; } });
  assert.equal(response.status, 200);
  assert.equal(ticks, 1);
  assert.equal((await response.json()).restore_skipped, undefined);
  assert.equal((await getAutonomyControl(db)).launch_approved_sha, SHA);
}));

test('stale SHA authorization or stale green readiness cannot restore MAX',()=>usingDb(async db=>{
 await owner(db);await pause(db);
 let ticks=0;const r=await restore(db,{sha:OLD,tick:async()=>{ticks++;}});
 assert.equal(r.status,409);assert.equal(ticks,0);assert.equal((await getAutonomyControl(db)).launch_approved_sha,OLD);
}));

test('technical release pause cannot bypass missing or stale control versions',()=>usingDb(async db=>{
 await owner(db);await pause(db,true);
 const control=await getAutonomyControl(db);
 const current={verified_control_version:String(control.updated_at),release_owner_control_version:String(control.owner_control_version)};
 for(const versions of [
  {},
  {...current,verified_control_version:'1'},
  {...current,release_owner_control_version:'1'},
 ]){
  let prepared=false;
  const response=await restore(db,{versions,prepare:async()=>{prepared=true;return ready(SHA);}});
  assert.equal((await response.json()).restore_skipped,true);
  assert.equal(prepared,false);
  assert.equal((await getAutonomyControl(db)).paused,true);
 }
}));

test('owner STOP after the predeploy snapshot prevents restoration',()=>usingDb(async db=>{
 await owner(db);
 const predeploy=await getAutonomyControl(db);
 await pause(db,true);
 await setAutonomyControl(db,{paused:true,source:'owner-ui',reason:'owner-stop'});
 const current=await getAutonomyControl(db);
 const response=await restore(db,{
  versions:{verified_control_version:String(current.updated_at),release_owner_control_version:String(predeploy.owner_control_version)},
  prepare:async()=>{throw Error('must not prepare after STOP');}
 });
 assert.equal((await response.json()).restore_skipped,true);
 assert.equal((await getAutonomyControl(db)).max_autonomy,false);
}));

test('a technical pause carrying an owner STOP never begins readiness',async()=>{
 const versions={verified_control_version:'200',release_owner_control_version:'100'};
 const response=await maybeHandleReleaseLaunchBootstrap(request(versions),env({},SHA),{
  readControl:async()=>({paused:true,max_autonomy:false,owner_stopped:true,updated_at:200,owner_control_version:100,
   source:'release-launch-bootstrap',reason:'NEW_RELEASE_AWAITING_OWNER_LAUNCH'}),
  prepare:async()=>{throw Error('must not prepare after STOP');}
 });
 assert.equal((await response.json()).restore_skipped,true);
});

test('active runtime lease stays owned and blocks overlap; recovery does not delete it',()=>usingDb(async db=>{
 await owner(db);await pause(db,true);
 const store=new Map();const held=await tryAcquireAutonomyRuntimeLease({owner:'active',now:1000,memoryStore:store});
 const blocked=await tryAcquireAutonomyRuntimeLease({owner:'recovery',now:2000,memoryStore:store});
 assert.equal(blocked.acquired,false);assert.equal(blocked.expires_at,held.expires_at);
 assert.equal(await releaseAutonomyRuntimeLease({owner:'recovery',memoryStore:store}),false);
 assert.equal((await getAutonomyControl(db)).paused,true);
}));

test('expired runtime lease can be acquired normally but never lifts a release pause',()=>usingDb(async db=>{
 await owner(db);await pause(db,true);
 const store=new Map();const first=await tryAcquireAutonomyRuntimeLease({owner:'old',now:1000,memoryStore:store});
 const next=await tryAcquireAutonomyRuntimeLease({owner:'new',now:first.expires_at+1,memoryStore:store});
 assert.equal(next.acquired,true);assert.equal(await releaseAutonomyRuntimeLease({owner:'old',memoryStore:store}),false);
 assert.equal((await getAutonomyControl(db)).paused,true);
}));

test('two concurrent restore attempts cannot both write control or execute the first tick',()=>usingDb(async db=>{
 await owner(db);await pause(db,true);
 let prepared=0,ticks=0,release;
 const barrier=new Promise(resolve=>{release=resolve;});
 const prepare=async()=>{if(++prepared===2)release();await barrier;return ready(SHA);};
 const tick=async()=>{ticks++;return {ok:true};};
 const results=await Promise.allSettled([restore(db,{prepare,tick}),restore(db,{prepare,tick})]);
 assert.equal(ticks,1);assert.equal(results.filter(x=>x.status==='fulfilled'&&x.value.status===200).length,1);
 assert.equal(results.filter(x=>x.status==='rejected'&&x.reason.code==='AUTONOMY_CONTROL_CHANGED').length,1);
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 assert.match(workflow,/group: mel-launch-bootstrap-token\s+cancel-in-progress: false/);
 assert.doesNotMatch(workflow.split('\n  post-release-health:\n')[0],/steps\.restore_max\.outputs/);
}));

test('release proof contract rejects early restore and missing post-health dependency',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 assert.doesNotThrow(()=>validateReleaseMaxProofGates(workflow));
 assert.throws(()=>validateReleaseMaxProofGates(workflow.replace('      - name: Report MAX pending post-release health',
  '      - name: Unsafe\n        run: echo release_restore=true\n      - name: Report MAX pending post-release health')),/RELEASE_EARLY_MAX_RESTORE_FORBIDDEN/);
 assert.throws(()=>validateReleaseMaxProofGates(workflow.replace(
  'needs: [deploy, post-release-health, full-autonomy-certification]',
  'needs: [deploy, full-autonomy-certification]')),/RELEASE_MAX_POST_HEALTH_GATE_MISSING/);
 assert.throws(()=>validateReleaseMaxProofGates(workflow.replace(
  "needs.full-autonomy-certification.result == 'skipped'",
  "needs.full-autonomy-certification.result != 'success'")),/RELEASE_NATIVE_OWNER_GATE_MISSING/);
});

test('replayed restore never runs the initial tick twice',()=>usingDb(async db=>{
 await owner(db);await pause(db,true);let ticks=0;const tick=async()=>{ticks++;return {ok:true};};
 await restore(db,{tick});const replay=await restore(db,{tick});
 assert.equal(ticks,1);assert.equal((await replay.json()).restore_skipped,true);
}));

test('missing D1 or unavailable Cloudflare readiness fails closed without a tick',()=>usingDb(async db=>{
 let ticks=0;
 await owner(db);await pause(db,true);
 const r=await restore(db,{prepare:async()=>({ok:false,readiness:{launch_ready:false,blockers:['CLOUDFLARE_UNAVAILABLE']}}),tick:async()=>{ticks++;}});
 assert.equal(r.status,409);assert.equal(ticks,0);
 const badDb={prepare(){throw new Error('D1_UNAVAILABLE');}};
 await assert.rejects(restore(badDb),/D1_UNAVAILABLE/);
 assert.equal((await getAutonomyControl(db)).paused,true);
}));

test('owner and safety pauses before or during readiness dominate every automatic restore',()=>usingDb(async db=>{
 await owner(db);await setAutonomyControl(db,{paused:true,source:'owner-ui',reason:'owner-emergency-stop'});
 await pause(db);await pause(db,true);
 let c=await getAutonomyControl(db);assert.equal(c.source,'owner-ui');assert.equal(c.max_remembered,false);
 assert.equal((await (await restore(db)).json()).restore_skipped,true);
 await owner(db);await pause(db,true);
 await assert.rejects(restore(db,{prepare:async()=>{
  await setAutonomyControl(db,{paused:true,source:'owner-ui',reason:'owner-emergency-stop'});return ready(SHA);
 }}),error=>error.code==='AUTONOMY_CONTROL_CHANGED');
 c=await getAutonomyControl(db);assert.equal(c.reason,'owner-emergency-stop');assert.equal(c.max_autonomy,false);
 // Un retour arrière automatique ne peut pas écraser un arrêt d'urgence du
 // propriétaire : le coupe-circuit domine, et MAX ne redémarre jamais tant que
 // c'est le propriétaire qui l'a arrêté (02/11 : la reprise auto après retour
 // arrière ne s'applique qu'au retour arrière lui-même, pas à un arrêt humain).
 await setAutonomyControl(db,{paused:true,source:'release-rollback-restore',reason:'restore-predeploy-autonomy-state'});
 c=await getAutonomyControl(db);
 assert.equal(c.reason,'owner-emergency-stop','l\'arrêt propriétaire domine le retour arrière');
 assert.equal(c.max_remembered,false);
 assert.equal(shouldResumeAfterRollback(c),false,'un arrêt propriétaire ne repart jamais via un retour arrière');
}));

test('cancelled outcome is explicitly recoverable, never a grant to start MAX',()=>{
 const repo='adrienlopezcarreras-pixel/meliturgos-cloudflare';
 const comment=releaseOutcomeComment({action:'completed',workflow_run:{name:'deploy-cloudflare-release',path:'.github/workflows/deploy-cloudflare-release.yml',id:123,head_sha:SHA,
  conclusion:'cancelled',event:'workflow_dispatch',head_branch:'main',repository:{full_name:repo},head_repository:{full_name:repo}}});
 assert.match(comment,/RECOVERY_REQUIRED/);assert.match(comment,/Conserver la pause/);assert.match(comment,/nouvelle release officielle entièrement vérifiée/);
});


test('the actual predeploy binder preserves remembered MAX across retries without reporting effective MAX',()=>usingDb(async db=>{
 await owner(db);await pause(db,true);
 await preparePredeployRelease({DB:db,MEDIA_BUCKET:{head:async()=>null}});
 const c=await getAutonomyControl(db);assert.equal(c.paused,true);assert.equal(c.max_autonomy,false);assert.equal(c.max_remembered,true);
}));

test('remembered preference never becomes effective MAX merely because a stored row is not paused',()=>usingDb(async db=>{
 await owner(db,false);
 await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.max_remembered',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
 assert.equal((await getAutonomyControl(db)).max_autonomy,false);
 assert.equal(rememberedReleaseMax({paused:true,max_autonomy:true,source:'owner-ui'}),false);
}));


test('public capture exposes only fixed release provenance, never an owner pause message',()=>usingDb(async db=>{
 await owner(db);await pause(db,true);
 const read=async()=>{const r=await maybeHandleAutonomyApi(new Request('https://mel.test/api/gen2/autonomy/control'),{DB:db});return r.json();};
 let c=await read();assert.equal(c.max_remembered,true);assert.equal(c.source,'release-launch-bootstrap');assert.equal(c.owner_stopped,false);
 await setAutonomyControl(db,{paused:true,source:'owner-ui',reason:'Private owner explanation'});
 c=await read();assert.equal(c.source,null);assert.equal(c.reason,null);assert.equal(c.max_remembered,false);assert.equal(c.owner_stopped,true);
}));

test('public capture shows a rollback pause, still hides an owner message',()=>usingDb(async db=>{
 await owner(db);
 await setAutonomyControl(db,{paused:true,source:'release-rollback-restore',reason:'restore-predeploy-autonomy-state'});
 const body=await (await maybeHandleAutonomyApi(new Request('https://mel.test/api/gen2/autonomy/control'),{DB:db})).json();
 assert.equal(body.source,'release-rollback-restore');
 assert.equal(body.reason,'restore-predeploy-autonomy-state');
 assert.equal(body.max_remembered,true);
 assert.equal(body.paused,true);
}));


test('MAX2 predeploy pause survives release and rollback without generic MAX restart',()=>usingDb(async db=>{
 await owner(db);
 // Simulate an existing opaque MAX2 grant in the older Worker row. Even a
 // damaged grant must not be interpreted as clean legacy release intent.
 await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.max2_cutover',json(?)) WHERE bridge_id='mel-autonomy-control'").bind(JSON.stringify({schema:'mel.max2.owner-cutover/v1',private:'do-not-publish'})).run();
 await preparePredeployRelease({DB:db,MEDIA_BUCKET:{head:async()=>null}});
 let c=await getAutonomyControl(db);
 assert.equal(c.paused,true);assert.equal(c.max_autonomy,false);assert.equal(c.max_remembered,false);assert.equal(c.owner_stopped,true);assert.equal(c.max2_release_reauthorization_required,true);
 await pause(db,true);
 c=await getAutonomyControl(db);assert.equal(c.max2_release_reauthorization_required,true);assert.equal(shouldRestoreOwnerMax(c),false);
 let prepares=0,ticks=0;
 const result=await restore(db,{prepare:async()=>{prepares++;return ready(SHA);},tick:async()=>{ticks++;return {ok:true};}});
 assert.equal(result.status,200);assert.deepEqual((await result.json()).restore_skip_reasons,['MAX2_RELEASE_REAUTHORIZATION_REQUIRED']);assert.equal(prepares,0);assert.equal(ticks,0);
 const publicResult=await (await maybeHandleAutonomyApi(new Request('https://mel.test/api/gen2/autonomy/control'),{DB:db})).json();
 assert.equal(publicResult.max2_release_reauthorization_required,true);assert.equal(Object.hasOwn(publicResult,'max2_cutover'),false);
 await setAutonomyControl(db,{paused:true,max_autonomy:false,source:'release-rollback-restore',reason:'restore-predeploy-autonomy-state'});
 c=await getAutonomyControl(db);assert.equal(c.max2_release_reauthorization_required,true);assert.equal(shouldResumeAfterRollback(c),false);assert.equal(shouldRestoreOwnerMax(c),false);
 const rejectedResume=await setAutonomyControl(db,{paused:false,max_autonomy:true,source:'release-rollback-restore'});
 assert.equal(rejectedResume.paused,true);assert.equal(rejectedResume.max_autonomy,false);assert.equal(rejectedResume.max2_release_reauthorization_required,true);
 // Explicit owner action is still allowed, never automatic restoration.
 await owner(db);c=await getAutonomyControl(db);assert.equal(c.max_autonomy,true);assert.notEqual(c.max2_release_reauthorization_required,true);
}));


test('MAX2 migration release gates suppress both generic restart and rollback restart',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
 assert.match(workflow,/PREDEPLOY_MAX2_REAUTH_REQUIRED=.*required/);
 assert.match(workflow,/if: success\(\).*env\.PREDEPLOY_MAX2_REAUTH_REQUIRED == 'true'/);
 assert.doesNotMatch(workflow.split('\n  post-release-health:\n')[0],/release_restore=true/);
 assert.ok(workflow.includes('${PREDEPLOY_MAX2_REAUTH_REQUIRED:-false}'));
});

test('MAX2_ONLY rejects the generic release restart even without a prior MAX2 grant',()=>usingDb(async db=>{
 await owner(db);await pause(db,true);
 const before=await getAutonomyControl(db);
 let calls=0;
 const forbidden=async()=>{calls++;throw Error('UNEXPECTED_LEGACY_RELEASE_LAUNCH');};
 for(const flags of [{},{MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'}]){
   const localEnv={...env(db),MEL_AUTONOMY_ENGINE:'MAX2_ONLY',...flags};
   const options={prepare:forbidden,runAutonomyTick:forbidden};
   const result=await maybeHandleReleaseLaunchBootstrap(request(),localEnv,options);
   assert.equal(result.status,200);
   const payload=await result.json();
   assert.deepEqual(payload.restore_skip_reasons,['MAX2_RELEASE_REAUTHORIZATION_REQUIRED']);
   assert.equal(payload.autonomy_started,false);assert.equal(payload.restore_skipped,true);
   const generic=new Request('https://mel.test/api/internal/release-launch-bootstrap',{
      method:'POST',headers:{'x-mel-launch-bootstrap':TOKEN,'content-type':'application/json'},
      body:JSON.stringify({phase:'gen2-42-owner-max'})});
   const refused=await maybeHandleReleaseLaunchBootstrap(generic,localEnv,options);
   assert.equal(refused.status,409);assert.equal((await refused.json()).code,'MAX2_RELEASE_REAUTHORIZATION_REQUIRED');
   const publicState=await (await maybeHandleAutonomyApi(new Request('https://mel.test/api/gen2/autonomy/control'),localEnv)).json();
   assert.equal(publicState.max2_release_reauthorization_required,true);
   assert.deepEqual(await getAutonomyControl(db),before);
 }
 assert.equal(calls,0);
}));
