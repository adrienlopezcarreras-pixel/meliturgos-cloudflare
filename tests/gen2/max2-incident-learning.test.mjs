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
 const localJournal=rows.map((r,i)=>({schema:'mel.max2.local-receipt/v1',nodeId:'max2-plan-'+(i+1),commandId:'c'+i,deviceId:'pc',sessionId:r.session_id}));
 const proofs=await Promise.all(rows.map(async r=>({status:'SUCCEEDED',errorCode:null,resultDigest:await planSha256(r.result_json)})));
 const candidate='7'.repeat(40);
 const nodes=proofs.map((proof,i)=>({id:localJournal[i].nodeId,status:'COMPLETED',payload:{deviceId:'pc'},
  result:{resultDigest:proof.resultDigest}}));
 const workDag={job_id:'job',candidate_sha:candidate,status:'COMPLETED',nodes,
  max2_authority:{jobId:'job',teacherRequestId:'old',executionPolicy:'LOCAL_ONLY',candidateSha:candidate}};
 const review={status:'STALE',stale_reason:'PLANNING_PAIR_WORKER_AND_OWNER_ROTATED',request:{request_id:'old',
  target_sha:candidate,spec:{local_planning_prompt_version:6,local_focus:{ranges:[{path}]},local_incident_format:'compact-v2'}}};
 const pair={schema:'mel.max2.completed-planning-archive/v1',jobId:'job',workDag,localJournal,proofs};
 const job={id:'job',result_json:{max2_local_planning_archive:[pair],teacher_bridge_history:[review]}};
 const db={prepare(){return {bind(command,device){assert.equal(device,'pc');return {first:async()=>rows[Number(command.slice(1))]};}}}};
 const ids=await collectIncidentLearningQuestions(db,job);
 assert.deepEqual(ids,['PATH','EMPTY']);
 assert.doesNotMatch(incidentLearningQuestionText(ids),/untrusted content/);
 for(const mutate of [
  a=>delete a.localJournal[0].schema,a=>a.localJournal[1].schema='unknown/v1',
  a=>a.localJournal.reverse(),a=>a.localJournal[1].commandId='c0',a=>a.localJournal[1].sessionId='s0',
  a=>a.workDag.max2_authority.jobId='other',a=>a.workDag.status='RUNNING',
  a=>a.workDag.nodes[1].result.resultDigest=a.proofs[0].resultDigest,
  a=>a.workDag.nodes[1].payload.deviceId='other',a=>a.proofs[0].status='FAILED',
  a=>a.workDag.candidate_sha='8'.repeat(40)
 ]){
  const copy=structuredClone(job);
  mutate(copy.result_json.max2_local_planning_archive[0]);
  assert.equal(await collectIncidentLearningQuestions(db,copy),null);
 }
 const update=async text=>{
  rows[0].result_json=JSON.stringify({outputs:[{text}]});
  nodes[0].result.resultDigest=proofs[0].resultDigest=await planSha256(rows[0].result_json);
 };
 await update(JSON.stringify({...plan,TESTS:'<input expected>'}));
 assert.deepEqual(await collectIncidentLearningQuestions(db,job),['TEMPLATE','EMPTY']);
 await update(JSON.stringify(plan));
 assert.equal(await collectIncidentLearningQuestions(db,job),null);
 await update(raw[0]);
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
 const ids=['EMPTY','LENGTH','CONTENT','CONTEXT','DECISION','PATH','FORMAT','TEMPLATE'];
 for(const mode of ['implement-v1','bounded-text-v1','compact-v2','fields-v3']){
  spec.local_incident_plan=mode==='compact-v2'||mode==='fields-v3'?'bounded-text-v1':mode;
  if(mode==='compact-v2'||mode==='fields-v3')spec.local_incident_format=mode;
  for(const first of ids)for(const second of ids){
   const questions=first===second?[first]:[first,second];
   spec.local_incident_questions=questions;
   files[0].excerpt='return approved;';
   const small=build(job,bridge,code);
   assert.ok(small[0].content.includes(incidentLearningQuestionText(questions)));
   // Keep every previously sealable byte, including a request of exactly 2,400 UTF-8 bytes.
   files[0].excerpt+='x'.repeat(2400-Buffer.byteLength(small[0].content)-Buffer.byteLength(small[1].content));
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

test('template diagnosis follows decoded content and stays inside the approved compact format',async()=>{
 const {compactIncidentIssue}=await import('../../src/evolution/max2-local-plan-json.js');
 const {max2Decision,expertQuestion,max2RepairDetail,activeLesson}=await import('../../src/evolution/max2-coordination.js');
 const text=JSON.stringify({...plan,TESTS:'<input expected>'});
 for(const value of [text,text.replace('<','\\u003c').replace('>','\\u003e')]){
  assert.equal(compactIncidentIssue(value,'compact-v2'),'TEMPLATE');
  assert.deepEqual(incidentLearningQuestionIds(value,path,'compact-v2'),['TEMPLATE']);
  assert.equal(compactIncidentIssue(value,undefined),null);
 }
 assert.equal(compactIncidentIssue(text.replace('input expected','private other text'),'compact-v2'),'CONTENT');
 for(const hint of ['fix cause','existing function','input expected','specific risk','undo step','acceptance check']){
  assert.equal(compactIncidentIssue(JSON.stringify({...plan,TESTS:' '+hint.toUpperCase()+' '}),'compact-v2'),'TEMPLATE');
 }
 assert.equal(compactIncidentIssue(JSON.stringify({...plan,TESTS:'Missing input expected to fail'}),'compact-v2'),null);
 const code='MAX2_INCIDENT_PLAN_TEMPLATE';
 assert.equal(max2Decision(code).replay,false);
 assert.match(max2Decision(code).message,/gabarit/);
 assert.ok(expertQuestion(code).includes(max2RepairDetail(code)));
 const spec={local_incident_plan:'bounded-text-v1',local_incident_format:'compact-v2',local_incident_questions:['TEMPLATE'],
  execution_policy:'LOCAL_ONLY',local_planning_prompt_version:6,local_coder_prompt_version:2,local_focus:{ranges:[{},{}]},roadmap_id:null};
 const job={id:'error-ledger-'+'a'.repeat(32),requested_by:'mel-autonomy',
  optional_context:{source:'error-ledger',roadmap_id:null,candidate_branch_only:true,zero_added_cost:true},
  result_json:{teacher_bridge:{request:{spec}}}};
 assert.match(activeLesson(job),/gabarit/);
});

test('a schema-conforming plan still needs a substantive risk and rollback across local model languages',async()=>{
 const {decodeMax2LocalPlanJson:parse}=await import('../../src/evolution/max2-local-plan-json.js');
 for(const version of [6,7]){
  const files=[{path},{path:'tests/example.test.mjs'}];
  for(const key of ['RISQUES','ROLLBACK','TESTS'])for(const word of ['无','無','暂无','不适用。','没有','無風險','None','aucun']){
   assert.throws(()=>parse(JSON.stringify({...plan,[key]:word}),version,files),{code:'IMPLEMENTATION_QUALITY_CONTRACT_MISSING'});
  }
  assert.ok(parse(JSON.stringify({...plan,RISQUES:'无法读取文件'}),version,files).includes('无法读取文件'));
 }
});

test('first CORE plan exposes keys without fill-in values and leaves every prior signed compact request unchanged',async()=>{
 const {createMax2LocalPlanningMessages:build}=await import('../../src/evolution/autonomy-implementation-planner.js');
 const {compactIncidentIssue}=await import('../../src/evolution/max2-local-plan-json.js');
 const sha='a'.repeat(40),local_focus={ranges:[{},{}]};
 const files=[{path,startLine:1,endLine:3,excerpt:'check(input)'},{path:'tests/example.test.mjs',startLine:5,endLine:6,excerpt:'reject(null)'}];
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:sha,local_focus,files};
 const spec={local_planning_prompt_version:6,local_coder_prompt_version:2,roadmap_id:null,local_focus,local_incident_plan:'bounded-text-v1',local_incident_format:'compact-v2'};
 const bridge={request:{spec},review:{feedback:'Check the missing input.'}};
 const job={goal:'Reject an invalid input.',requested_by:'mel-autonomy',id:'error-ledger-'+'c'.repeat(32),
  result_json:{teacher_bridge:bridge},optional_context:{source:'error-ledger',roadmap_id:null,candidate_branch_only:true,zero_added_cost:true}};
 // Sealed before the new format, from the exact messages above.
 for(const [questions,digest] of [
  [undefined,'ded49de6b68d0c666f29384ed3a0c2bda83caa6fc95a7b843e856e618533ed9b'],
  [['PATH'],'79cf94fa32ffd42b9e21d91cdf32e1d5ac2fa326952c215a63f22abdb3882dee'],
  [['TEMPLATE'],'1880b8f64cfd897fd0e5a23831690ab94996b6384cfadfd6fe6200ab8527985b']]){
  spec.local_incident_questions=questions;
  assert.equal(await planSha256(JSON.stringify(build(job,bridge,code))),digest);
 }
 spec.local_incident_format='fields-v3';
 for(const questions of [undefined,['PATH'],['FORMAT','TEMPLATE']]){
  spec.local_incident_questions=questions;
  const [system,input]=build(job,bridge,code);
  assert.match(system.content,/DECISION=IMPLEMENT/);
  assert.match(system.content,/input.*expected result/);
  assert.match(system.content,/LIVE_CHECKS.*empty/);
  assert.match(system.content,/never claim a test ran/i);
  assert.doesNotMatch(input.content,/<[^>]*>|"CHANGEMENTS"|fill each|fill all blanks/i);
  for(const item of [path,job.goal,bridge.review.feedback,sha,...files.map(f=>f.excerpt),Object.keys(plan).join(',')])
   assert.ok(input.content.includes(item),item);
 }
 for(const v of ['<fix cause>','input expected','TESTS','tests','  CHANGEMENTS ']){
  const raw=JSON.stringify({...plan,TESTS:v});
  assert.equal(compactIncidentIssue(raw,'fields-v3'),'TEMPLATE');
  assert.deepEqual(incidentLearningQuestionIds(raw,path,'fields-v3'),['TEMPLATE']);
 }
 for(const token of ['string',' Placeholder ','?', '  StRiNg  ']){
  const raw=JSON.stringify({...plan,REUTILISATION:token});
  assert.equal(compactIncidentIssue(raw,'fields-v3'),'TEMPLATE');
  assert.equal(compactIncidentIssue(raw,'compact-v2'),null);
 }
 const echo={...plan};
 for(const k of ['CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN'])echo[k]='generic answer';
 echo.TESTS=' Generic Answer ';
 assert.deepEqual(incidentLearningQuestionIds(JSON.stringify(echo),path,'fields-v3'),['TEMPLATE']);
 assert.equal(compactIncidentIssue(JSON.stringify({...plan,TESTS:'Invalid string rejected'}),'fields-v3'),null);
 assert.equal(compactIncidentIssue(JSON.stringify(plan),'fields-v3'),null);
 assert.equal(compactIncidentIssue(JSON.stringify({...plan,TESTS:'Expired tests rejected'}),'fields-v3'),null);
 spec.local_incident_plan='implement-v1';
 assert.throws(()=>build(job,bridge,code),/MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID/);
 spec.local_incident_plan='bounded-text-v1';
 spec.local_incident_format='fields-v9';
 assert.throws(()=>build(job,bridge,code),/MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID/);
});

 test('cross-mission learning rejects invalid device and clock before querying history',async()=>{
 const {preferLabelledProofPlan}=await import('../../src/evolution/max2-incident-learning.js');
 let queries=0;
 const db={prepare(){queries++;throw new Error('unexpected history query');}};
 for(const [device,now] of [[null,1],['',1],['   ',1],[42,1],['pc',0],['pc',-1],['pc',NaN],['pc',1.5]]){
  assert.equal(await preferLabelledProofPlan(db,device,now),false);
 }
 assert.equal(queries,0);
});


test('strategy exclusion requires a valid archived rejection timestamp',async()=>{
 const {rejectedLabelledProofPlan}=await import('../../src/evolution/max2-incident-learning.js');
 const job={id:'job',requested_by:'mel-autonomy',optional_context:{proof_recipe_only:true,roadmap_id:'ROADMAP-PROOF-1'},
  result_json:{max2_plan_recovery:{reason:'MAX2_LOCAL_PROOF_PAIR_REJECTED',previous_request:'old',archive:'max2-rejected-plan:'+'a'.repeat(64)}}};
 let queries=0;
 const db={prepare(){queries++;return {bind(...args){assert.equal(args[1],123);return {first:async()=>({rejected:1})};}}}};
 for(const value of [undefined,null,0,-1,1.5,NaN,Infinity,'123']){
  job.result_json.max2_plan_recovery.archived_at=value;
  assert.equal(await rejectedLabelledProofPlan(db,job),false);
 }
 assert.equal(queries,0);
 job.result_json.max2_plan_recovery.archived_at=123;
 assert.equal(await rejectedLabelledProofPlan(db,job),true);
 assert.equal(queries,1);
});


test('cross-mission strategy preference binds both receipts to the same device',async()=>{
 const {preferLabelledProofPlan}=await import('../../src/evolution/max2-incident-learning.js');
 const now=86400001;
 const db={prepare(sql){
  assert.match(sql,/max2_local_journal\[0\]\.deviceId'\)=\?/);
  assert.match(sql,/max2_local_journal\[1\]\.deviceId'\)=\?/);
  return {bind(...args){
   assert.deepEqual(args,[1,now,'pc','pc']);
   return {first:async()=>({targets:2})};
  }};
 }};
 assert.equal(await preferLabelledProofPlan(db,'pc',now),true);
});


test('historical strategy preference requires a bounded integer count of distinct failed targets',async()=>{
 const {preferLabelledProofPlan}=await import('../../src/evolution/max2-incident-learning.js');
 for(const [targets,expected] of [[0,false],[1,false],[2,true],[12,true],[13,false],['2',false],[2.5,false],[NaN,false],[Infinity,false],[null,false]]){
  const db={prepare(){return {bind(){return {first:async()=>({targets})};}}}};
  assert.equal(await preferLabelledProofPlan(db,'pc',86400001),expected);
 }
});


test('strategy rejection lookup distinguishes the two supported formats',async()=>{
 const {rejectedProofPlanFormat}=await import('../../src/evolution/max2-incident-learning.js');
 const job={id:'job',requested_by:'mel-autonomy',optional_context:{proof_recipe_only:true,roadmap_id:'ROADMAP-PROOF-1'},
  result_json:{max2_plan_recovery:{reason:'MAX2_LOCAL_PROOF_PAIR_REJECTED',previous_request:'old',archive:'max2-rejected-plan:'+'a'.repeat(64),archived_at:123}}};
 let queries=0;
 const db={prepare(){queries++;return {bind(...args){return {first:async()=>args.at(-1)==='details-en-v4'?{rejected:1}:null};}}}};
 assert.equal(await rejectedProofPlanFormat(db,job,'details-en-v4'),true);
 assert.equal(await rejectedProofPlanFormat(db,job,'details-en-v5'),false);
 assert.equal(await rejectedProofPlanFormat(db,job,'unknown'),false);
 assert.equal(queries,2);
});


test('exhausted proof strategies require blocked review and never authorize replay',async()=>{
 const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
 const result=max2Decision('MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED');
 assert.equal(result.decision,'REVIEW');
 assert.equal(result.blocked,true);
 assert.equal(result.replay,false);
});


test('cumulative strategy history is scoped to the exact candidate and deduplicated',async()=>{
 const {rejectedProofPlanFormats}=await import('../../src/evolution/max2-incident-learning.js');
 const job={id:'job',requested_by:'mel-autonomy',optional_context:{proof_recipe_only:true,roadmap_id:'ROADMAP-PROOF-1'}};
 const sha='a'.repeat(40);
 let queries=0;
 const db={prepare(sql){
  queries++;
  assert.match(sql,/request\.target_sha/);
  assert.match(sql,/replaySafe/);
  return {bind(...args){
   assert.deepEqual(args,['job','ROADMAP-PROOF-1',sha]);
   return {all:async()=>({results:[{format:'details-en-v4'},{format:'details-en-v5'},{format:'details-en-v4'},{format:'unknown'}]})};
  }};
 }};
 assert.deepEqual(await rejectedProofPlanFormats(db,job,sha),['details-en-v4','details-en-v5']);
 assert.deepEqual(await rejectedProofPlanFormats(db,job,'invalid'),[]);
 assert.deepEqual(await rejectedProofPlanFormats(db,{...job,requested_by:'other'},sha),[]);
 assert.equal(queries,1);
});


test('unavailable cumulative proof history fails closed instead of returning empty history',async()=>{
 const {rejectedProofPlanFormats}=await import('../../src/evolution/max2-incident-learning.js');
 const job={id:'job',requested_by:'mel-autonomy',optional_context:{proof_recipe_only:true,roadmap_id:'ROADMAP-PROOF-1'}};
 const sha='a'.repeat(40);
 const dbFor=all=>({prepare(){return {bind(){return {all};}}}});
 for(const db of [
  {prepare(){throw new Error('database unavailable');}},
  dbFor(async()=>{throw new Error('query failed');}),
  dbFor(async()=>({success:false,results:[]})),
  dbFor(async()=>({success:true})),
  dbFor(async()=>null)
 ]){
  await assert.rejects(()=>rejectedProofPlanFormats(db,job,sha),{code:'MAX2_LOCAL_PROOF_MEMORY_UNAVAILABLE'});
 }
 assert.deepEqual(await rejectedProofPlanFormats(dbFor(async()=>({success:true,results:[]})),job,sha),[]);
});

test('unavailable proof strategy memory requires blocked review without replay',async()=>{
 const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
 const result=max2Decision('MAX2_LOCAL_PROOF_MEMORY_UNAVAILABLE');
 assert.equal(result.decision,'REVIEW');
 assert.equal(result.blocked,true);
 assert.equal(result.replay,false);
});


test('proof retry selection never chooses a rejected or inadmissible format',async()=>{
 const {selectProofRetryFormat}=await import('../../src/evolution/max2-incident-learning.js');
 for(let mask=0;mask<64;mask++){
  const [rejectedLines,rejectedDetails,rejectedGuided,preferLines,hasQuestions,linesAdmissible]=
   Array.from({length:6},(_,i)=>Boolean(mask&(1<<i)));
  const input={rejectedLines,rejectedDetails,rejectedGuided,preferLines,hasQuestions,linesAdmissible};
  const selected=selectProofRetryFormat(input);
  const admissible=[
   !rejectedLines&&linesAdmissible?'details-en-v5':null,
   !rejectedDetails&&hasQuestions?'details-en-v4':null,
   !rejectedGuided&&hasQuestions?'keys-en-v3':null
  ].filter(Boolean);
  assert.ok(selected===null||admissible.includes(selected),JSON.stringify(input));
  assert.equal(selected===null,admissible.length===0,JSON.stringify(input));
 }
});

test('proof retries advance through three distinct formats and stop',async()=>{
 const {selectProofRetryFormat}=await import('../../src/evolution/max2-incident-learning.js');
 const context={hasQuestions:true,linesAdmissible:true};
 assert.equal(selectProofRetryFormat(context),'details-en-v4');
 assert.equal(selectProofRetryFormat({...context,rejectedDetails:true}),'details-en-v5');
 assert.equal(selectProofRetryFormat({...context,rejectedDetails:true,rejectedLines:true}),'keys-en-v3');
 assert.equal(selectProofRetryFormat({...context,rejectedDetails:true,rejectedLines:true,rejectedGuided:true}),null);
});


test('technical recovery proposal is candidate-scoped and never grants execution',async()=>{
 const {proofStrategyRecoveryProposal}=await import('../../src/evolution/max2-incident-learning.js');
 const block={code:'MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED',candidateSha:'a'.repeat(40),roadmapId:'ROADMAP-PROOF-1'};
 const proposal=proofStrategyRecoveryProposal(block);
 assert.equal(proposal.candidateSha,block.candidateSha);
 assert.equal(proposal.roadmapId,block.roadmapId);
 assert.equal(proposal.executionAuthorized,false);
 assert.equal(proposal.replay,false);
 assert.equal(proposal.teacherReviewRequired,true);
 assert.equal(proposal.ownerAuthorizationRequired,true);
 assert.equal(proposal.reviewRequest.kind,'STRATEGY_RECOVERY_REVIEW_ONLY');
 assert.equal(proposal.reviewRequest.implementationAllowed,false);
 assert.equal(proposal.reviewRequest.candidateSha,block.candidateSha);
 assert.equal(proposal.reviewRequest.roadmapId,block.roadmapId);
 assert.deepEqual(proposal.reviewRequest.requiredOutputs,['failure-cause','revised-scope','alternative-method','regression-test']);
 assert.deepEqual(proofStrategyRecoveryProposal(block),proposal);
 for(const invalid of [null,{...block,candidateSha:'invalid'},{...block,roadmapId:''},{...block,roadmapId:' \t '},{...block,code:'MAX2_LOCAL_PROOF_MEMORY_UNAVAILABLE'}]){
  assert.equal(proofStrategyRecoveryProposal(invalid),null);
 }
});


test('Council recovery requires an answered Teacher receipt bound to the exact job',async()=>{
 const {proofStrategyCouncilProposal}=await import('../../src/evolution/max2-incident-learning.js');
 const sha='a'.repeat(40),roadmapId='ROADMAP-PROOF-1',requestId='review-1';
 const job={id:'job-1',optional_context:{roadmap_id:roadmapId},result_json:{
  max2_strategy_block:{code:'MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED',candidateSha:sha,roadmapId},
  max2_strategy_recovery_review:{targetSha:sha,roadmapId,requestId,executionAuthorized:false,replay:false,
   review:{request_id:requestId,target_sha:sha,development_allowed:false,verdict:'NEEDS_CHANGES',feedback:'Inspect the failing guard and isolate its regression.'}},
  teacher_bridge:{status:'ANSWERED',request:{request_id:requestId,target_sha:sha,provenance:{job_id:'job-1'},
   spec:{strategy_recovery_review:{kind:'STRATEGY_RECOVERY_REVIEW_ONLY'}}}}
 }};
 job.result_json.teacher_bridge.review=structuredClone(job.result_json.max2_strategy_recovery_review.review);
 const proposal=proofStrategyCouncilProposal(job);
 assert.equal(proposal.teacherRequestId,requestId);
 const mismatched=structuredClone(job);
 mismatched.result_json.teacher_bridge.review.feedback='Different recommendation';
 assert.equal(proofStrategyCouncilProposal(mismatched),null);
 assert.equal(proposal.executionAuthorized,false);
 assert.equal(proposal.replay,false);
 for(const mutate of [
  j=>{j.id='other';},
  j=>{j.result_json.teacher_bridge.status='WAITING_TEACHER';},
  j=>{j.result_json.max2_strategy_recovery_review.review.development_allowed=true;},
  j=>{j.result_json.max2_strategy_recovery_review.targetSha='b'.repeat(40);},
  j=>{j.result_json.max2_strategy_recovery_review.requestId='';}
 ]){
  const copy=structuredClone(job);mutate(copy);
  assert.equal(proofStrategyCouncilProposal(copy),null);
 }
});

test('missing independent local Council quorum blocks replay',async()=>{
 const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
 const result=max2Decision('MAX2_STRATEGY_COUNCIL_LOCAL_QUORUM_REQUIRED');
 assert.equal(result.decision,'REVIEW');
 assert.equal(result.blocked,true);
 assert.equal(result.replay,false);
});
