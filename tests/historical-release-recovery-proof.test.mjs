import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readHistoricalReleaseRecovery} from '../scripts/read-historical-release-recovery.mjs';
const previous='00000000-0000-0000-0000-000000000001',current='00000000-0000-0000-0000-000000000002',sha='a'.repeat(40);
const live={proof_source:'live-worker-and-cloudflare-deployment',cloudflare_version_id:current,deployed_sha:sha,launch_approval_granted:false,observed_at:'2026-12-10T00:00:00Z'};
const base={accountId:'b'.repeat(32),apiToken:'synthetic-read-only',previousVersion:previous,expectedCurrentVersion:current,expectedDeployedSha:sha};
function fixture({proofs=[live,live],continuity={ok:true,active:false}}={}){
 let count=0,checks=0;
 return {args:{...base,observe:async()=>proofs[count++],inspect:async opts=>{
  checks++;assert.equal(opts.phase,'verify');assert.equal(opts.previousVersion,previous);
  return continuity;
 }},counts:()=>[count,checks]};
}
test('recovery requires two exact live observations surrounding continuity and grants nothing',async()=>{
 for(const active of [false,true]){
  const f=fixture({continuity:{ok:true,active}});
  const proof=await readHistoricalReleaseRecovery(f.args);
  assert.deepEqual(f.counts(),[2,1]);
  assert.equal(proof.historical_continuity_verified,true);
  assert.equal(proof.registry_active,active);
  assert.equal(proof.launch_approval_granted,false);
  assert.equal(proof.rollback_authorized,false);
  assert.equal(proof.release_certified,false);
  assert.ok(!JSON.stringify(proof).includes(base.apiToken));
 }
});
test('refuses missing or malformed read-only credentials before any observation',async()=>{
 for(const token of ['', 'bad token','bad\nsecret']){
  const f=fixture();
  await assert.rejects(()=>readHistoricalReleaseRecovery({...f.args,apiToken:token}),/RECOVERY_READONLY_CREDENTIAL/);
  assert.deepEqual(f.counts(),[0,0]);
 }
});
test('wrong live identity, wrong proof source and unexpected launch approval fail closed',async()=>{
 for(const proof of [{...live,deployed_sha:'c'.repeat(40)},{...live,cloudflare_version_id:previous},{...live,proof_source:'cache'},{...live,launch_approval_granted:true}]){
  const f=fixture({proofs:[proof,live]});
  await assert.rejects(()=>readHistoricalReleaseRecovery(f.args),/RECOVERY_LIVE_IDENTITY_MISMATCH/);
  assert.deepEqual(f.counts(),[1,0]);
 }
});
test('continuity rejection and malformed verdict cannot produce a receipt',async()=>{
 for(const continuity of [{ok:false,code:'HISTORICAL_RELEASE_CONTINUITY_REQUIRED'},{ok:true},{ok:false,code:'private token value'}]){
  const f=fixture({continuity});
  await assert.rejects(()=>readHistoricalReleaseRecovery(f.args),/HISTORICAL_RELEASE_CONTINUITY_REQUIRED|RECOVERY_CONTINUITY_UNVERIFIED/);
  assert.deepEqual(f.counts(),[1,1]);
 }
});
test('changed final live identity cannot produce a receipt',async()=>{
 const f=fixture({proofs:[live,{...live,cloudflare_version_id:previous}]});
 await assert.rejects(()=>readHistoricalReleaseRecovery(f.args),/RECOVERY_LIVE_IDENTITY_MISMATCH/);
 assert.deepEqual(f.counts(),[2,1]);
});

test('a different deployment seen inside the guard is a permanent veto even if the outer identity is restored',async()=>{
 const f=fixture();
 const url='https://api.cloudflare.com/client/v4/accounts/'+base.accountId+'/workers/scripts/meliturgos/deployments';
 let reads=0;
 const fetchImpl=async()=>Response.json({success:true,result:[{versions:[{version_id:++reads===1?previous:current,percentage:100}]}]});
 await assert.rejects(()=>readHistoricalReleaseRecovery({...f.args,fetchImpl,inspect:async opts=>{
  await opts.fetchImpl(url,{method:'GET'});await opts.fetchImpl(url,{method:'GET'});
  return {ok:true,active:false};
 }}),/RECOVERY_DEPLOYMENT_PIN_LOST/);
 assert.equal(reads,2);
});

test('recovery forwards only closed-set sanitized guard failure details',async()=>{
 for(const [detail,expected] of [['CURRENT_HTTP_403','CURRENT_HTTP_403'],['PREVIOUS_HTTP_404','PREVIOUS_HTTP_404'],['CURRENT_BINDINGS_NOT_ARRAY','CURRENT_BINDINGS_NOT_ARRAY'],['PREVIOUS_BINDING_ENTRY_INVALID','PREVIOUS_BINDING_ENTRY_INVALID'],['SECRET_ABC123',undefined],['CURRENT_HTTP_403 secret value',undefined]]){
  const f=fixture({continuity:{ok:false,code:'HISTORICAL_RELEASE_VERSION_UNVERIFIED',detail}});
  await assert.rejects(()=>readHistoricalReleaseRecovery(f.args),err=>err.code==='HISTORICAL_RELEASE_VERSION_UNVERIFIED'&&err.detail===expected);
  assert.deepEqual(f.counts(),[1,1]);
 }
});

test('recovery requests the modern read adapter and records only verified inventory source',async()=>{
 const f=fixture();
 const proof=await readHistoricalReleaseRecovery({...f.args,inspect:async opts=>{
  assert.equal(opts.allowModernVersionRead,true);
  return {ok:true,active:false,version_inventory_source:'modern-exact-version'};
 }});
 assert.equal(proof.version_inventory_source,'modern-exact-version');
 assert.equal(proof.rollback_authorized,false);
 assert.equal(proof.release_certified,false);
});


test('only superseded historical recovery PR contracts may be cancelled; live owner proofs stay independent',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/historical-release-recovery-proof.yml',import.meta.url),'utf8');
 assert.ok(workflow.includes("group: historical-recovery-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.run_id }}"));
 assert.ok(workflow.includes("cancel-in-progress: ${{ github.event_name == 'pull_request' }}"));
 assert.match(workflow,/^  workflow_dispatch:/m);
 assert.ok(workflow.includes("if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'"));
 assert.match(workflow,/needs: contracts/);
 assert.ok(workflow.includes('test "$GITHUB_ACTOR" = "$OWNER"'));
 assert.ok(workflow.includes('test "$TRIGGERING_ACTOR" = "$OWNER"'));
 assert.ok(workflow.includes('test "$EXPECTED_MAIN_SHA" = "$GITHUB_SHA"'));
});
