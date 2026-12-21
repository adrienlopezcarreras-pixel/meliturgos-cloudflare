import test from 'node:test';
import assert from 'node:assert/strict';

export function registerCandidateRenewal({fixture,makeMax2OneClickIntent,consumeLocalScope,candidateLaunch,proofSetup,readLocalScope,
  tryAcquireAutonomyRuntimeLease,candidate,sha,authorizedPackage,readBridgeScope}){
async function approveOneLocalPackage(f){
 const {env,db,control,policy}=f;
 env.MEL_DEPLOYED_GIT_SHA=candidate;
 env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
 control.launch_approved_sha=candidate;
 control.max2_one_click_intent=makeMax2OneClickIntent(policy,control);
 control.source='owner-release-command';control.reason='owner-candidate-package-17';
 assert.equal(candidateLaunch(env,control),null);
 control.max2_candidate_authorization={schema:'mel.max2.owner-candidate-package/v1',run:17,workerSha:candidate,
  ownerControlVersion:control.owner_control_version,launchGateDigest:control.launch_gate_digest};
 assert.equal(candidateLaunch(env,control).run,17);
 const {max2Access}=await import('../../src/evolution/max2-coordination.js');
 assert.equal(max2Access(env,control).scope,'CANDIDATE_PENDING');
 const save=c=>db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(JSON.stringify(c)).run();
 await save(control);
 const {buildAutonomyActivity}=await import('../../src/evolution/autonomy-activity.js');
 const pending=await buildAutonomyActivity(env,{repository:f.canonical});
 assert.equal(pending.control.max2_scope,'CANDIDATE_PENDING');
 assert.doesNotMatch(JSON.stringify(pending.control),/max2_candidate_authorization|max2_one_click_intent|launchGateDigest/);
 const result=await f.run();
 assert.equal(result.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(result));
 const job=await f.canonical.get(f.job.id);
 const run=()=>consumeLocalScope({env,job,runtimeLeaseOwner:f.lease,fetchImpl:async url=>{
  assert.match(String(url),/git\/ref\/heads\/candidate\/mel-clean-autonomy$/);
  return Response.json({object:{sha:candidate}});
 }});
 const approved=await run();
 assert.equal(approved.ok,true,JSON.stringify(approved));
 return {job,run,max2Access};
}

test('independent owner scope binds one local package after verified Teacher only, without a bridge or release grant',()=>fixture(async f=>{
 const {env,db}=f;
 const {job,run,max2Access}=await approveOneLocalPackage(f);
 const selected=await readLocalScope(db,job);
 assert.equal(selected.allowed,true);assert.equal(selected.grant.localPublication,true);
 assert.equal(await authorizedPackage(env,selected,job),true);
 assert.equal((await run()).ok,false,'cannot select another mission');
 const bridge=await readBridgeScope(db,job,{requireLocal:true});
 assert.equal(bridge.allowed,false);
 const raw=JSON.parse(selected.controlRow.metadata_json);
 assert.equal(max2Access(env,raw).scope,'CANDIDATE');
 for(const patch of [{paused:true},{owner_stopped:true},{repair_invalid:true},{reason:'owner-local-launch-17'},
  {source:'owner-ui'},{max2_candidate_authorization:null},{launch_approved_sha:sha},
  {max2_one_click_review:{...raw.max2_one_click_review,teacherReviewDigest:'e'.repeat(64)}}]){
  const altered={...selected,controlRow:{...selected.controlRow,metadata_json:JSON.stringify({...raw,...patch})}};
  assert.equal(await authorizedPackage(env,altered,job),false,JSON.stringify(patch));
 }
 assert.equal(await authorizedPackage(env,selected,job,selected.grant.expiresAt),false);
 const changed=structuredClone(job);changed.result_json.teacher_bridge.review.feedback='stale';
 assert.equal(await authorizedPackage(env,selected,changed),false);
 env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='false';assert.equal(await authorizedPackage(env,selected,job),false);
 assert.equal(f.dispatches(),1);
},proofSetup));

test('signed candidate renewal continues the same Teacher mission once across simultaneous heartbeats',()=>fixture(async f=>{
 const {env,db,policy}=f;
 const {job}=await approveOneLocalPackage(f);
 const {refreshExpiredMax2OwnerCutover}=await import('../../src/evolution/max2-owner-cutover.js');
 const old=await readLocalScope(db,job);
 const grant=old.grant,now=grant.expiresAt;
 const prior=JSON.parse(old.controlRow.metadata_json);
 const snapshot=async()=>JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
 assert.equal((await readLocalScope(db,job,{now})).expiredOnly,true);
 assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:f.lease,now})).acquired,true);
 const renew=(target=job,opts={})=>refreshExpiredMax2OwnerCutover(db,target,{
   now,env,workerSha:candidate,leaseOwner:f.lease,policy,deviceId:policy.implementationSpec.deviceId,...opts});
 const changed=structuredClone(job);
 changed.result_json.teacher_bridge.review.feedback='different review';
 for(const request of [()=>renew(changed),()=>renew({...job,id:'other'}),()=>renew(job,{workerSha:sha}),
   ()=>renew(job,{deviceId:'different-pc'}),()=>renew(job,{env:{...env,MEL_MAX2_LOCAL_PUBLICATION_ENABLED:'false'}}),
   ()=>renew(job,{env:{...env,MEL_DEPLOYED_GIT_SHA:sha}}),()=>renew(job,{leaseOwner:'other'})]){
   assert.equal((await request()).ok,false);
   assert.deepEqual(await snapshot(),prior);
 }
 const refreshed=await Promise.all(Array.from({length:8},()=>renew()));
 assert.equal(refreshed.filter(r=>r.ok).length,1,JSON.stringify(refreshed));
 const next=await readLocalScope(db,job,{now});
 assert.equal(next.allowed,true);
 assert.deepEqual(next.grant,{...grant,approvedAt:now,expiresAt:now+policy.ttlMinutes*60000});
 assert.deepEqual((await snapshot()).max2_one_click_review,prior.max2_one_click_review);
 assert.equal(await authorizedPackage(env,next,job,now),true);
 assert.equal((await readBridgeScope(db,job,{now,requireLocal:true})).allowed,false);
 assert.equal((await renew()).ok,false);
 assert.equal(f.dispatches(),1,'only the original Teacher request was sent');
},proofSetup));
}
