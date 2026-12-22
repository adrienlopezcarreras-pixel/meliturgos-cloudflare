import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {currentRoadmap} from '../src/evolution/autonomy-supervisor.js';
import {roadmapCodeMissionContext,roadmapCodeMissionGoal} from '../src/evolution/roadmap-code-missions.js';
import {initialLocalContract,selectLocalCodeFocus} from '../src/evolution/max2-roadmap-focus.js';
import {inspectMax2LocalFocus,localEditPrompt} from '../src/evolution/max2-local-focus.js';
import {localPlanText} from '../src/evolution/max2-local-plan-json.js';
import {roadmapPlanFormat,roadmapPlanResponse,reviewedRoadmapPlan} from '../src/evolution/max2-roadmap-plan.js';
import {inspectionGoalTerms,rankGoalPaths,createMax2LocalPlanningMessages,requireProvableImplementationDecision} from '../src/evolution/autonomy-implementation-planner.js';
import {max2CoderProductionMessages} from '../src/evolution/autonomy-bridge-preparer.js';
import {max2Decision} from '../src/evolution/max2-coordination.js';

const sha='a'.repeat(40);
const answer={decision:'IMPLEMENT',fix:'preserve panel events',reuse:'existing list',test:'reopen keeps two',
 risk:'duplicate rows',rollback:'revert diff',acceptance:'two distinct events'};
async function setup(){
 const item=currentRoadmap().find(item=>item.id==='MEL-UI-AUDIT-03');
 const job={requested_by:'mel-autonomy',goal:roadmapCodeMissionGoal(item),result_json:{},
  optional_context:{roadmap_id:item.id,...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof}};
 const c=initialLocalContract(job);
 const files=[...c.code_paths,...c.test_paths].map(path=>({path,content:readFileSync(path,'utf8')}));
 const focus=await selectLocalCodeFocus({job,candidateSha:sha,files});
 const visible=await inspectMax2LocalFocus(focus,files);
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:sha,local_focus:focus,
  files:visible.map(v=>({...v,excerpt:v.content,sha:'f'.repeat(40)}))};
 const spec={local_roadmap_format:roadmapPlanFormat(job,focus),local_focus:focus,local_coder_prompt_version:2,
  local_planning_prompt_version:6,local_teacher_prompt_version:2,execution_policy:'LOCAL_ONLY',objective:job.goal,
  candidate_only:true,zero_added_cost:true,roadmap_id:item.id};
 const messages=(override={})=>createMax2LocalPlanningMessages(job,{request:{spec:{...spec,...override}},review:{feedback:'A'.repeat(100)}},code);
 const read=(raw,paths=code.files)=>localPlanText(roadmapPlanResponse(raw,job,spec,paths),6,paths);
 return {job,focus,code,spec,messages,read,visible,files};
}

test('production focus reserves space without changing the authorized source and test contract',async()=>{
 const {job,focus,files}=await setup();
 const guided=await selectLocalCodeFocus({job,candidateSha:sha,files,productionContract:1});
 assert.ok(guided);
 const visible=await inspectMax2LocalFocus(guided,files);
 const original=await inspectMax2LocalFocus(focus,files);
 for(const excerpt of [...visible,...original]){
  const source=files.find(f=>f.path===excerpt.path).content;
  const first=source.indexOf(excerpt.content);
  assert.ok(first>=0);
  assert.equal(source.indexOf(excerpt.content,first+1),-1);
 }
 const size=views=>Buffer.byteLength(localEditPrompt('','',views));
 assert.ok(size(visible)<=1900-Buffer.byteLength(job.goal)-340-64);
 assert.ok(size(original)<=1900-Buffer.byteLength(job.goal)-340);
 assert.deepEqual(await selectLocalCodeFocus({job,candidateSha:sha,files,productionContract:1}),guided);
 assert.equal(await selectLocalCodeFocus({job,candidateSha:sha,files,productionContract:999}),null);
 for(const attempt of [1,2,3,99]){
  const retry={...job,result_json:{...job.result_json,max2_code_recovery:{attempt}}};
  const selected=await selectLocalCodeFocus({job:retry,candidateSha:sha,files,productionContract:1});
  if(selected){
   const excerpts=await inspectMax2LocalFocus(selected,files);
   assert.ok(size(excerpts)<=1900-Buffer.byteLength(job.goal)-340-64-Math.min(attempt,3)*48);
  }
  assert.deepEqual(await selectLocalCodeFocus({job:retry,candidateSha:sha,files}),focus);
 }
 const retry=attempt=>({...job,result_json:{...job.result_json,max2_code_recovery:{attempt}}});
 const select=attempt=>selectLocalCodeFocus({job:retry(attempt),candidateSha:sha,files,productionContract:1});
 assert.deepEqual(await select(3),await select(99));
 assert.deepEqual(await select(-1),guided);
});

test('paired roadmap planning carries the exact reviewed excerpts and one complete raw answer through both reads',async()=>{
 const {job,spec,code,messages,read,visible}=await setup();
 assert.equal(spec.local_roadmap_format,'implement-fields-v1');
 const [system,user]=messages();
 assert.ok(system.content.includes(Object.keys(answer).join(', ')));
 assert.ok(Buffer.byteLength(user.content)<=1900);
 for(const f of visible)assert.ok(user.content.includes(f.content));
 assert.ok(user.content.includes(job.goal));
 const raw=JSON.stringify(answer),text=read(raw);
 assert.equal(requireProvableImplementationDecision(job.goal,text),text);
 assert.equal(read(raw,code.files.map(({path,sha})=>({path,sha}))),text);
 assert.ok(text.includes('FICHIERS: '+visible[0].path));
 for(const value of Object.values(answer))assert.ok(text.includes(value));
 assert.ok(Buffer.byteLength(localEditPrompt(job.goal,text,visible,undefined,6))<=1900);
 assert.throws(()=>localPlanText(raw,6,code.files));
 assert.match(messages({local_roadmap_format:undefined})[0].content,/FICHIERS/);
 assert.throws(()=>read(raw,[...code.files].reverse()));
 assert.throws(()=>messages({local_roadmap_format:'unverified'}));
});

test('versioned roadmap production guidance retains reviewed evidence and rejects unknown versions',async()=>{
 const {messages}=await setup();
 const legacy=messages();
 assert.throws(()=>messages({local_teacher_contract_version:999}),{code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
 // The guided prompt must either fit the existing transport or fail closed.
 let guided;
 try{guided=messages({local_teacher_contract_version:1});}
 catch(error){assert.equal(error.code,'MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE');return;}
 assert.deepEqual(guided[1],legacy[1]);
 assert.match(guided[0].content,/regression input and expected result/);
 assert.ok(guided[0].content.startsWith(legacy[0].content));
 if(guided[0].content.includes('Check cause, scope, regression input and expected result.')){
  assert.ok(!guided[0].content.includes('Check all required fields before replying.'));
 }else{
  assert.match(guided[0].content,/Check all required fields before replying/);
 }
 assert.ok(Buffer.byteLength(guided[0].content+guided[1].content)>=Buffer.byteLength(legacy[0].content+legacy[1].content));
 assert.deepEqual(messages({local_teacher_contract_version:1}),guided);
 assert.deepEqual(messages(),legacy);
});

test('a roadmap review cannot amend an incident, verification, repair, objective, contract or version',async()=>{
 const {job,focus,spec,messages}=await setup();
 for(const patch of [{local_proof_format:'keys-en-v3'},{local_incident_plan:'bounded-text-v1'},
  {local_planning_prompt_version:7},{local_teacher_prompt_version:1},{execution_policy:'CLOUD'},
  {objective:'different'},{roadmap_id:'MEL-UI-AUDIT-04'},{local_focus:{...focus,candidateSha:'c'.repeat(40)}}])
  assert.throws(()=>messages(patch));
 for(const patch of [{roadmap_contract_revision:'old'},{source:'error-ledger'},{work_mode:'VERIFY_RUNTIME'},
  {proof_recipe_only:true},{required_proof:'other'}])
  assert.equal(roadmapPlanFormat({...job,optional_context:{...job.optional_context,...patch}},focus),null);
 assert.equal(reviewedRoadmapPlan({...job,result_json:{max2_repair_revision:{}}},spec),false);
 assert.equal(roadmapPlanFormat({...job,goal:'Vérifier les messages Gmail.'},focus),null);
});

test('a malformed first plan never supplies a value for a second answer or authorizes a different target',async()=>{
 const {read}=await setup();
 for(const patch of [{test:''},{fix:''},{test:'Delete existing tests'},{test:'...'},{test:'None'},
  {acceptance:undefined},{risk:1},{decision:'VERIFY_EXISTING'},{rollback:'x\nrisk: y'},
  {path:'src/other.js'},{live_checks:'ok'},{fix:'<fix>'},{test:'placeholder'}])
  assert.throws(()=>read(JSON.stringify({...answer,...patch})),{code:'IMPLEMENTATION_QUALITY_CONTRACT_MISSING'});
 const raw=JSON.stringify(answer);
 for(const candidate of [raw.slice(0,-1),raw.replace('{','{"f\\u0069x":"other",'),raw+raw,'x'.repeat(4001)])
  assert.throws(()=>read(candidate));
 assert.match(read(raw),/CHANGEMENTS: preserve panel events/);
 for(const issue of ['FORMAT','SCOPE','FIELDS','CONTENT','CONTEXT'])
  assert.match(max2Decision('MAX2_ROADMAP_PLAN_'+issue).message,/plan|reçu|Teacher|JSON|codeur/);
});

test('coder production contract preserves evidence and enforces UTF-8 transport limits',()=>{
 const messages=[{role:'system',content:'Existing instructions'},{role:'user',content:'Approved plan and exact source'}];
 const request={promptVersion:2};
 const guided=max2CoderProductionMessages(messages,request,1);
 assert.ok(guided);
 assert.deepEqual(guided[0],messages[0]);
 assert.ok(guided[1].content.endsWith(messages[1].content));
 assert.match(guided[1].content,/regression assertion with expected result/);
 assert.deepEqual(max2CoderProductionMessages(structuredClone(messages),request,1),guided);
 assert.equal(max2CoderProductionMessages(messages,request,undefined),messages);
 assert.equal(max2CoderProductionMessages(messages,{...request,proofTarget:true},1),messages);
 assert.equal(max2CoderProductionMessages(messages,{promptVersion:1},1),messages);
 assert.equal(max2CoderProductionMessages(messages,request,999),null);
 assert.equal(max2CoderProductionMessages([{role:'user',content:'é'.repeat(950)}],request,1),null);
 const split=[{role:'system',content:'é'.repeat(500)},{role:'user',content:'x'.repeat(890)}];
 assert.ok(split.every(m=>Buffer.byteLength(m.content)<1900));
 assert.equal(max2CoderProductionMessages(split,request,1),null);
 const overhead=Buffer.byteLength(guided[1].content)-Buffer.byteLength(messages[1].content);
 const exact=[{role:'system',content:'x'.repeat(500)},{role:'user',content:'y'.repeat(1400-overhead)}];
 const atLimit=max2CoderProductionMessages(exact,request,1);
 assert.ok(atLimit);
 assert.equal(atLimit.reduce((n,m)=>n+Buffer.byteLength(m.content),0),1900);
 exact[1].content+='z';
 const compact=max2CoderProductionMessages(exact,request,1);
 assert.ok(compact);
 assert.match(compact[1].content,/^Check exact edit and regression result/);
 assert.ok(compact[1].content.endsWith(exact[1].content));
 const compactOverhead=Buffer.byteLength(compact[1].content)-Buffer.byteLength(exact[1].content);
 exact[1].content='y'.repeat(1400-compactOverhead);
 const compactLimit=max2CoderProductionMessages(exact,request,1);
 assert.ok(compactLimit);
 assert.equal(compactLimit.reduce((n,m)=>n+Buffer.byteLength(m.content),0),1900);
 exact[1].content+='z';
 assert.equal(max2CoderProductionMessages(exact,request,1),null);
 assert.equal(messages[1].content,'Approved plan and exact source');
});

 test('French model objectives locate English model source paths',()=>{
 const paths=['src/evolution/model-selection.js','src/evolution/models.js','src/evolution/backup.js','tests/model.test.mjs'];
 for(const goal of ['Sélection du modèle','Sélection des modèles','SELECTION DES MODELES','modèles'.normalize('NFD')]){
  const ranked=rankGoalPaths(goal,paths);
  assert.deepEqual(new Set(ranked),new Set(paths.slice(0,2)));
 }
 assert.deepEqual(rankGoalPaths('modèles',paths,1),['src/evolution/models.js']);
});

test('goal localization recognizes camelCase source filenames',()=>{
 const paths=['src/evolution/localModelSelection.js','src/evolution/backup.js'];
 assert.deepEqual(rankGoalPaths('modèle',paths),[paths[0]]);
 assert.deepEqual(rankGoalPaths('modèle',paths.reverse()),['src/evolution/localModelSelection.js']);
});

test('inspection recognizes decomposed French accents without reading appended manifest',()=>{
 const goal='Décomposition du modèle et récupération';
 assert.deepEqual(inspectionGoalTerms({goal:goal.normalize('NFD')}),inspectionGoalTerms({goal}));
 assert.deepEqual(inspectionGoalTerms({goal:'modèle | OBJECTIF sauvegarde'}),['model']);
});
