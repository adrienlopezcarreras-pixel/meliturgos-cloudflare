import test from 'node:test';
import assert from 'node:assert/strict';
import {finalizePausedReleaseRollback} from '../scripts/finalize-paused-release-rollback.mjs';

const restoredSha='a'.repeat(40),failedSha='b'.repeat(40),restoredVersion='00000000-0000-0000-0000-000000000001';
const base={accountId:'c'.repeat(32),databaseId:'00000000-0000-0000-0000-000000000002',d1Token:'d1-test',readOnlyToken:'read-test',restoredSha,failedSha,restoredVersion,previousMax:false,requiresReauth:false,now:()=>200};
const marker={source:'release-rollback-restore',reason:'restore-predeploy-autonomy-state',paused:true,max_autonomy:false,owner_override:false,max_remembered:false,updated_at:100,owner_control_version:80,owner_stopped:true,max2_release_reauthorization_required:true,repair:{preserve:'opaque'}};
function fixture({overrides={},driftAt=0,casLost=false,readbackLost=false}={}){
 let state={status:'PAUSED',last_seen:100,metadata_json:JSON.stringify({...marker,...overrides})};
 let identities=0,writes=0,reads=0;
 const observe=async opts=>{
  assert.equal(opts.apiToken,base.readOnlyToken);
  identities++;
  return {proof_source:'live-worker-and-cloudflare-deployment',deployed_sha:identities===driftAt?failedSha:restoredSha,cloudflare_version_id:restoredVersion,launch_approval_granted:false};
 };
 const fetchImpl=async(url,init)=>{
  assert.ok(url.endsWith('/d1/database/'+base.databaseId+'/query'));
  assert.equal(init.redirect,'error');assert.equal(init.method,'POST');
  assert.equal(init.headers.authorization,'Bearer '+base.d1Token);
  const {sql,params}=JSON.parse(init.body);
  if(sql.startsWith('SELECT')){
    reads++;
    return Response.json({success:true,result:[{success:true,meta:{rows_written:0},results:[state]}]});
  }
  assert.ok(sql.startsWith('UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE'));
  writes++;
  assert.equal(params[2],'mel-autonomy-control');
  assert.equal(params[3],state.last_seen);assert.equal(params[4],state.metadata_json);
  if(casLost)return Response.json({success:true,result:[{success:true,meta:{changes:0}}]});
  state={...state,last_seen:params[0],metadata_json:params[1]};
  if(readbackLost)state={...state,metadata_json:JSON.stringify({...JSON.parse(state.metadata_json),owner_stopped:false})};
  return Response.json({success:true,result:[{success:true,meta:{changes:1}}]});
 };
 return {args:{...base,observe,fetchImpl},counts:()=>({identities,writes,reads}),state:()=>JSON.parse(state.metadata_json)};
}
test('exact rollback completion updates only the technical marker and preserves all owner/repair/MAX2 fields',async()=>{
 const f=fixture();const p=await finalizePausedReleaseRollback(f.args);
 assert.equal(p.status,'PAUSED_ROLLBACK_FINALIZED');assert.equal(p.launch_approval_granted,false);
 assert.equal(p.paused,true);assert.equal(p.max_autonomy,false);
 assert.deepEqual(f.state(),{...marker,source:'release-rollback-finalized',reason:'ROLLBACK_COMPLETED_MAX_DISABLED',updated_at:200});
 assert.deepEqual(f.counts(),{identities:3,writes:1,reads:2});
 const again=await finalizePausedReleaseRollback(f.args);
 assert.equal(again.status,'PAUSED_ROLLBACK_ALREADY_FINALIZED');assert.equal(f.counts().writes,1);
});
test('a protected owner stop is preserved without a write',async()=>{
 const f=fixture({overrides:{source:'owner-ui',reason:'owner-stop'}});
 assert.equal((await finalizePausedReleaseRollback(f.args)).status,'PAUSED_ROLLBACK_PROTECTED_STOP_PRESERVED');
 assert.equal(f.counts().writes,0);assert.equal(f.state().reason,'owner-stop');
});
test('previous enabled MAX without reauthorization or mismatched identities cannot write',async()=>{
 for(const extra of [{previousMax:true},{failedSha:restoredSha},{readOnlyToken:base.d1Token}]){
  const f=fixture();await assert.rejects(()=>finalizePausedReleaseRollback({...f.args,...extra}),/PAUSED_ROLLBACK_/);assert.equal(f.counts().writes,0);
 }
 for(const driftAt of [1,2]){
  const f=fixture({driftAt});await assert.rejects(()=>finalizePausedReleaseRollback(f.args),/IDENTITY_MISMATCH/);assert.equal(f.counts().writes,0);
 }
});
test('unsafe raw state or nonrollback source cannot be normalized into a grant',async()=>{
 for(const overrides of [{max_remembered:true},{owner_override:true},{max_autonomy:true},{launch_approved_sha:restoredSha},{max2_cutover:{}},{repair_invalid:true},{source:'unknown',owner_stopped:false}]){
  const f=fixture({overrides});await assert.rejects(()=>finalizePausedReleaseRollback(f.args),/CONTROL_UNSAFE|MARKER_UNVERIFIED/);assert.equal(f.counts().writes,0);
 }
});
test('CAS conflict, readback conflict, or post-write identity drift never returns a completion receipt',async()=>{
 for(const opts of [{casLost:true},{readbackLost:true},{driftAt:3}]){
  const f=fixture(opts);await assert.rejects(()=>finalizePausedReleaseRollback(f.args),/CAS_REFUSED|READBACK_CHANGED|IDENTITY_MISMATCH/);assert.equal(f.counts().writes,1);
 }
});

function propagation(responseAt){
 const f=fixture();
 let versions=0,identities=0;
 const waits=[],access=[];
 const args={...base,wait:async ms=>{waits.push(ms);access.push('wait');},fetchImpl:async(url,init)=>{
   if(init.method==='POST'){
     access.push(JSON.parse(init.body).sql.split(' ')[0]);
     return f.args.fetchImpl(url,init);
   }
   assert.equal(init.method,'GET');
   assert.equal(init.redirect,'error');
   if(url.endsWith('/deployments')){
     access.push('version');
     assert.equal(init.headers.authorization,'Bearer '+base.readOnlyToken);
     const override=responseAt('version',++versions);
     return override instanceof Response?override:Response.json({success:true,result:{deployments:[{versions:[
       {version_id:override??restoredVersion,percentage:100}
     ]}]}});
   }
   access.push('sha');
   assert.ok(url.endsWith('/api/teacher/launch-readiness'));
   assert.equal(init.headers.authorization,undefined);
   const answer=responseAt('sha',++identities);
   return answer instanceof Response?answer:Response.json({proof_source:'internal-exact-sha-cache',ok:true,
     status:'NO_GO',candidate_sha:answer??restoredSha});
 }};
 return {...f,args,access,waits};
}
test('first live observation can settle before any D1 read without relaxing the three independent proofs',async()=>{
 const f=propagation((type,i)=>type==='sha'&&i<=2?failedSha:undefined);
 const result=await finalizePausedReleaseRollback(f.args);
 assert.equal(result.status,'PAUSED_ROLLBACK_FINALIZED');
 const proof=['version','sha','sha','version'];
 assert.deepEqual(f.access,[...proof,'wait',...proof,'SELECT',...proof,'UPDATE','SELECT',...proof]);
 assert.deepEqual(f.waits,[2000]);
 assert.equal(f.state().owner_stopped,true);
 assert.equal(f.state().max_autonomy,false);
 assert.equal(f.state().max2_release_reauthorization_required,true);
});
test('unavailable cache and changing observations recover only before a confirmed identity',async()=>{
 const unavailable=propagation((type,i)=>type==='sha'&&i===1?Response.json({ok:false},{status:503}):undefined);
 const changing=propagation((type,i)=>type==='sha'&&i===1?failedSha:undefined);
 for(const f of [unavailable,changing]){
  assert.equal((await finalizePausedReleaseRollback(f.args)).ok,true);
  assert.deepEqual(f.waits,[2000]);
  assert.equal(f.counts().writes,1);
 }
});
test('a stale Worker cannot exhaust more than the propagation window or touch D1',async()=>{
 const stale=propagation(type=>type==='sha'?failedSha:undefined);
 await assert.rejects(finalizePausedReleaseRollback(stale.args),/PAUSED_ROLLBACK_IDENTITY_MISMATCH/);
 assert.deepEqual(stale.waits,[2000,4000,8000]);
 assert.equal(stale.counts().reads,0);assert.equal(stale.counts().writes,0);
 const missing=propagation(type=>type==='sha'?Response.json({ok:false},{status:503}):undefined);
 await assert.rejects(finalizePausedReleaseRollback(missing.args),/PAUSED_ROLLBACK_IDENTITY_UNAVAILABLE/);
 assert.deepEqual(missing.waits,stale.waits);
 assert.equal(missing.counts().reads,0);
});
test('reject unrecognized releases, versions and access failures immediately, without exposing a response body',async()=>{
 for(const [type,answer,code] of [
  ['sha','d'.repeat(40),'IDENTITY_MISMATCH'],
  ['version',base.databaseId,'IDENTITY_MISMATCH'],
  ['version',new Response('private failure',{status:403}),'CLOUDFLARE_ACCESS_DENIED'],
  ['sha',new Response('private failure',{status:429}),'IDENTITY_RATE_LIMITED'],
  ['version',Response.json({result:[]}), 'VERSION_NOT_STABLE'],
 ]){
  const f=propagation(t=>t===type?answer:undefined);
  await assert.rejects(finalizePausedReleaseRollback(f.args),error=>{
    assert.equal(error.message,'PAUSED_ROLLBACK_'+code);
    return true;
  });
  assert.deepEqual(f.waits,[]);
  assert.equal(f.counts().reads,0);assert.equal(f.counts().writes,0);
 }
});
test('no retry after the first stable proof, including after a write',async()=>{
 for(const driftAt of [3,5]){
  const f=propagation((t,i)=>t==='sha'&&i>=driftAt?failedSha:undefined);
  await assert.rejects(finalizePausedReleaseRollback(f.args),/PAUSED_ROLLBACK_IDENTITY_MISMATCH/);
  assert.deepEqual(f.waits,[]);
  assert.equal(f.counts().writes,driftAt===3?0:1);
 }
});

test('mixed edge identity after the first three waits must converge before any database access',async()=>{
 const f=propagation((type,i)=>type==='sha'&&i<9&&i%2===1?failedSha:undefined);
 const result=await finalizePausedReleaseRollback(f.args);
 assert.equal(result.status,'PAUSED_ROLLBACK_FINALIZED');
 assert.deepEqual(f.waits,[2000,4000,8000,16000]);
 assert.equal(f.access.slice(0,f.access.indexOf('SELECT')).filter(x=>x==='wait').length,4);
 assert.equal(f.counts().writes,1);
 assert.equal(f.state().max_autonomy,false);
});
