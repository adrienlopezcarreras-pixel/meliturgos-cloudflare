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
