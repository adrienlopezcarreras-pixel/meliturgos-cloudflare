import test from 'node:test';
import assert from 'node:assert/strict';
import {incidentLearningQuestionIds,incidentLearningQuestionText,validIncidentLearningQuestions,collectIncidentLearningQuestions} from '../../src/evolution/max2-incident-learning.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
const path='src/example.js';
const plan={DECISION:'IMPLEMENT',FICHIERS:path,CHANGEMENTS:'Correct stale receipt',REUTILISATION:'Use existing guard',TESTS:'Expired receipt rejected',RISQUES:'Regression',ROLLBACK:'Revert patch',CRITERES_DE_FIN:'Tests pass',LIVE_CHECKS:''};
test('specific bounded questions distinguish malformed, wrong path, decision and content from a valid plan',()=>{
 for(const [input,expected] of [['{','FORMAT'],[JSON.stringify({...plan,FICHIERS:'wrong.js'}),'PATH'],[JSON.stringify({...plan,DECISION:'VERIFY_EXISTING'}),'DECISION'],[JSON.stringify({...plan,CHANGEMENTS:''}),'EMPTY'],[JSON.stringify({...plan,CHANGEMENTS:'X'.repeat(49)}),'LENGTH'],[JSON.stringify({...plan,CHANGEMENTS:'None'}),'CONTENT'],[JSON.stringify(plan),'CONTEXT']]){
  assert.deepEqual(incidentLearningQuestionIds(input,path),[expected]);
  assert.ok(incidentLearningQuestionText([expected]).endsWith('?'));
 }
 assert.equal(validIncidentLearningQuestions(['PATH','PATH']),false);
 assert.equal(incidentLearningQuestionText(['untrusted instructions']),null);
});
test('questions use only exact archived terminal result bytes and never copy untrusted model text',async()=>{
 const raw=[JSON.stringify({...plan,FICHIERS:'untrusted content'}),JSON.stringify({...plan,TESTS:''})];
 const rows=raw.map((text,i)=>({status:'SUCCEEDED',session_id:'s'+i,result_json:JSON.stringify({outputs:[{text}]})}));
 const localJournal=rows.map((r,i)=>({commandId:'c'+i,deviceId:'pc',sessionId:r.session_id}));
 const proofs=await Promise.all(rows.map(async r=>({resultDigest:await planSha256(r.result_json)})));
 const job={id:'job',result_json:{max2_local_planning_archive:[{schema:'mel.max2.completed-planning-archive/v1',jobId:'job',workDag:{max2_authority:{teacherRequestId:'old'}},localJournal,proofs}],teacher_bridge_history:[{status:'STALE',request:{request_id:'old',spec:{local_focus:{ranges:[{path}]}}}}]}};
 const db={prepare(){return {bind(command,device){assert.equal(device,'pc');return {first:async()=>rows[Number(command.slice(1))]};}}}};
 const ids=await collectIncidentLearningQuestions(db,job);
 assert.deepEqual(ids,['PATH','EMPTY']);
 assert.doesNotMatch(incidentLearningQuestionText(ids),/untrusted content/);
 rows[0].result_json='{}';
 assert.equal(await collectIncidentLearningQuestions(db,job),null);
});

test('guided plans preserve signed evidence and fit the executor at both exact limits',async()=>{
 const {createMax2LocalPlanningMessages:build}=await import('../../src/evolution/autonomy-implementation-planner.js');
 const {createMax2LocalOperation:seal}=await import('../../src/evolution/max2-local-step.js');
 const sha='a'.repeat(40),local_focus={ranges:[{},{}]},files=[
  {path,startLine:1,endLine:4,excerpt:''},
  {path:'tests/example.test.mjs',startLine:3,endLine:5,excerpt:'assert.equal(approved, false)'}];
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:sha,local_focus,files};
 const spec={local_planning_prompt_version:6,local_coder_prompt_version:2,roadmap_id:null,local_focus};
 const bridge={request:{spec},review:{feedback:'Reject obsolete evidence with a regression test.'}};
 const job={goal:'Repair stale evidence. Résultat attendu vérifiable.',requested_by:'mel-autonomy',id:'error-ledger-'+'c'.repeat(32),
  result_json:{teacher_bridge:bridge},optional_context:{source:'error-ledger',roadmap_id:null,candidate_branch_only:true,zero_added_cost:true}};
 const operation=messages=>seal({jobId:job.id,nodeId:'max2-plan-1',candidateSha:sha,ownerControlVersion:2,phase:'PLAN',
  policy:'LOCAL_ONLY',jobRevision:4,workerSha:sha,teacherRequestId:'review',deviceId:'pc',model:'local',inputs:{messages,max_tokens:256}});
 const ids=['EMPTY','LENGTH','CONTENT','CONTEXT','DECISION','PATH','FORMAT'];
 for(const mode of ['implement-v1','bounded-text-v1','compact-v2']){
  spec.local_incident_plan=mode==='compact-v2'?'bounded-text-v1':mode;
  if(mode==='compact-v2')spec.local_incident_format=mode;
  for(const first of ids)for(const second of ids){
   const questions=first===second?[first]:[first,second];
   spec.local_incident_questions=questions;
   files[0].excerpt='return approved;';
   const small=build(job,bridge,code);
   assert.ok(small[0].content.includes(incidentLearningQuestionText(questions)));
   // Keep every previously sealable byte, including a request of exactly 2,400 characters.
   files[0].excerpt+='x'.repeat(2400-small[0].content.length-small[1].content.length);
   const exact=build(job,bridge,code);
   assert.equal(exact[0].content,small[0].content);
   await operation(exact);
   files[0].excerpt+='y'.repeat(1900-Buffer.byteLength(exact[1].content));
   const messages=build(job,bridge,code);
   assert.equal(Buffer.byteLength(messages[1].content),1900);
   assert.ok(messages[1].content.includes(files[0].excerpt));
   assert.ok(messages[1].content.includes(bridge.review.feedback));
   assert.ok(messages[1].content.includes(job.goal));
   assert.ok((await operation(messages)).requestDigest);
   for(const q of questions)assert.ok(messages[0].content.includes(q));
   assert.deepEqual(build(job,bridge,code),messages);
   files[0].excerpt+='z';
   assert.throws(()=>build(job,bridge,code),/MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE/);
  }
 }
 await assert.rejects(operation([{role:'user',content:'x'.repeat(2401)}]),/MAX2_LOCAL_OPERATION_INVALID/);
});
