import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {collectProofLearningQuestions} from '../../src/evolution/max2-incident-learning.js';
import {runAutonomyRuntimeTick} from '../../src/evolution/autonomy-runtime-core.js';
import {prepareLocalDevelopmentRequest} from '../../src/evolution/development-preflight.js';
import {proofRecipeRoadmapItem} from '../../src/roadmap/proof-recipe-contracts.js';
import {buildLocalTeacherMessages,retireStaleMax2LocalTeacherApproval} from '../../src/evolution/max2-local-teacher-review.js';
import {makeMax2OneClickIntent} from '../../src/evolution/max2-one-click-policy.js';

const item=proofRecipeRoadmapItem({id:'GEN2-16',title:'Module Lab',priority:'P0'});
const config={runtimeGenerated:true,correctedPrompt:true,proofTask:'text',planningVersion:7};
const complete={DECISION:'IMPLEMENT',FICHIERS:item.code_paths[0],LIVE_CHECKS:'',
 CHANGEMENTS:'Check missing receipt',REUTILISATION:'Use existing audit',TESTS:'Reject missing input',
 RISQUES:'False positives',ROLLBACK:'Revert patch',CRITERES_DE_FIN:'Both tests pass'};
const replies=['not-json-PRIVATE',JSON.stringify({...complete,TESTS:''})];

export function registerProofRecovery({fixture,rotatedApproval,completedPlans}){
 for(const [name,opts] of [['normal',{}],['concurrent',{observers:12}],['legacy inspection',{}],['unavailable target',{}]]){
  test('V7 text recovery '+name+' keeps one slot for a new review after two proven rejections',()=>fixture(async f=>{
   const preflight=prepareLocalDevelopmentRequest({goal:f.job.goal,context:{job_id:f.job.id}});
   // A newly retired preflight must carry its matching negative review receipt.
   const bridge=f.job.result_json.teacher_bridge;
   const retiredRequest={...bridge.request,council:{status:'REMOVED',removed:true,code:'COUNCIL_REMOVED',development_allowed:false}};
   await f.canonical.update(f.job.id,{plan_json:{...f.job.plan_json,preflight},
    result_json:{...f.job.result_json,teacher_bridge:{...bridge,request:retiredRequest}}},{expected:f.job});
   const {results,job,next,old}=await rotatedApproval(f,{...opts,mutate:(f,j)=>completedPlans(f,j,replies)});
   assert.equal(results.filter(r=>r?.advanced).length,1);
   assert.equal(job.status,'PLANNING');
   assert.equal(job.result_json.teacher_bridge,null);
   assert.equal(job.result_json.max2_local_planning_archive.length,1);
   assert.deepEqual(job.result_json.max2_local_teacher_receipts,old.max2_local_teacher_receipts);
   assert.deepEqual(await collectProofLearningQuestions(f.db,job),['FORMAT','EMPTY']);
   const commands=()=>f.db.prepare('SELECT * FROM computer_commands ORDER BY id').all();
   const prior=await commands();
   assert.equal(prior.results.length,3);
   const head=next.launch_approved_sha;
   Object.assign(f.env,{MEL_CANONICAL_CANDIDATE_SHA:head,MEL_GITHUB_BRANCH:'candidate/mel-clean-autonomy'});
   let unavailable=name==='unavailable target';
   const fetchImpl=async input=>{
    const url=String(input);
    if(url.includes('/git/ref/heads/'))return Response.json({object:{sha:head}});
    if(url.includes('/commits/'))return Response.json({sha:head});
    const path=item.code_paths.find(p=>url.endsWith('/contents/'+p+'?ref='+head));
    if(unavailable&&path===item.code_paths[0])return new Response('',{status:503});
    if(path)return Response.json({type:'file',sha:'e'.repeat(40),content:readFileSync(path).toString('base64')});
    return new Response('',{status:404});
   };
   const tick=()=>runAutonomyRuntimeTick(f.env,{repository:f.canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,roadmap:[item]});
   if(unavailable){
    const waiting=await tick();
    assert.equal(waiting.max2?.code,'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE');
    assert.equal(waiting.advanced,false);
    assert.deepEqual(await commands(),prior);
    assert.equal((await f.canonical.get(job.id)).result_json.teacher_bridge,null);
    unavailable=false;
   }
   const prepared=await tick();
   assert.equal(prepared.max2?.kind,'TEACHER_REQUEST_QUEUED',JSON.stringify(prepared.max2));
   const fresh=await f.canonical.get(job.id),request=fresh.result_json.teacher_bridge.request;
   assert.equal(fresh.status,'WAITING_TEACHER');
   assert.notEqual(request.request_id,old.teacher_bridge.request.request_id);
   assert.equal(request.target_sha,head);
   assert.ok(request.inspection.evidence.some(e=>e.kind==='CODE_READ'&&e.path===item.code_paths[0]&&e.bytes>0&&e.branch===head));
   assert.equal(request.spec.local_proof_format,'keys-en-v3');
   assert.deepEqual(request.spec.local_proof_questions,['FORMAT','EMPTY']);
   const messages=buildLocalTeacherMessages(fresh);
   assert.equal(JSON.parse(messages[1].content).proofFormat,'keys-en-v3');
   assert.equal(JSON.parse(messages[1].content).inspectedFiles[0],item.code_paths[0]);
   const other=structuredClone(fresh);
   other.result_json.teacher_bridge.request.inspection.evidence.shift();
   assert.equal(buildLocalTeacherMessages(other),null);
   assert.doesNotMatch(JSON.stringify(messages),/PRIVATE/);
   assert.deepEqual(await commands(),prior);
   assert.equal(f.dispatches(),1);
   assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
   assert.equal(f.dispatches(),2);
   const reviewed=await f.canonical.get(job.id);
   assert.equal(reviewed.result_json.implementation_proposal,undefined);
   await completedPlans({...f,control:next},reviewed,'next');
   const second=await f.canonical.get(job.id);
   const now=Math.max(Date.now(),next.owner_control_version+1);
   const control={...next,owner_control_version:now,launch_approved_sha:'9'.repeat(40),updated_at:now};
   control.max2_one_click_intent=makeMax2OneClickIntent(f.policy,control,now);
   await f.db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(now,JSON.stringify(control)).run();
   Object.assign(f.env,{MEL_DEPLOYED_GIT_SHA:control.launch_approved_sha,MEL_CANONICAL_CANDIDATE_SHA:control.launch_approved_sha});
   const repository=f.canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:now});
   if(name==='concurrent')await f.db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id='planned-0'").run();
   const retired=await retireStaleMax2LocalTeacherApproval({env:f.env,job:second,repository,runtimeLeaseOwner:f.lease});
   const after=await f.canonical.get(job.id);
   if(name==='concurrent'){
    assert.equal(retired,null);
    assert.deepEqual(after,second);
   }else{
    assert.equal(retired?.advanced,true,JSON.stringify(retired));
    assert.equal(after.status,'QUEUED');
    assert.equal(after.result_json.max2_local_planning_archive.length,2);
    assert.deepEqual(after.result_json.max2_local_planning_archive[0],job.result_json.max2_local_planning_archive[0]);
   }
   assert.equal(f.dispatches(),2);
  },name==='legacy inspection'?{...config,proofTask:'generic-text'}:config));
 }
 for(const [name,opts] of [['same Worker',{sameWorker:true}],['same grant',{rotate:false}],['stop',{stop:true}],['modified',{}],['valid alternative',{}]]){
  test('V7 text recovery does not prioritize '+name,()=>fixture(async f=>{
   const {job}=await rotatedApproval(f,{...opts,mutate:async (f,j)=>{
    await completedPlans(f,j,name==='valid alternative'?[replies[0],JSON.stringify(complete)]:replies);
    if(name==='modified')await f.db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id='planned-1'").run();
   }});
   assert.equal(job.status,name==='valid alternative'?'QUEUED':'TEACHER_APPROVED');
   assert.equal(f.dispatches(),1);
   assert.equal(await collectProofLearningQuestions(f.db,job),null);
  },config));
 }
}
