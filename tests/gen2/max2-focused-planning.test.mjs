import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {currentRoadmap} from '../../src/evolution/autonomy-supervisor.js';
import {roadmapCodeMissionContext,roadmapCodeMissionGoal} from '../../src/evolution/roadmap-code-missions.js';
import {ROADMAP_CODE_CONTRACTS} from '../../src/roadmap/roadmap-code-contracts.js';
import {initialLocalContract,selectLocalCodeFocus} from '../../src/evolution/max2-roadmap-focus.js';
import {inspectMax2LocalFocus} from '../../src/evolution/max2-local-focus.js';
import {createMax2LocalPlanningMessages as planning,requireProvableImplementationDecision as verify} from '../../src/evolution/autonomy-implementation-planner.js';
import {localPlanText} from '../../src/evolution/max2-local-plan-json.js';

const candidateSha='a'.repeat(40);
test('the paired planning format keeps every reviewed byte and separates live proof from the change decision',async()=>{
 const entries=currentRoadmap().filter(item=>Object.hasOwn(ROADMAP_CODE_CONTRACTS,item.id));
 assert.equal(entries.length,Object.keys(ROADMAP_CODE_CONTRACTS).length);
 for(const item of entries){
  const job={requested_by:'mel-autonomy',goal:roadmapCodeMissionGoal(item),result_json:{},
   optional_context:{roadmap_id:item.id,...roadmapCodeMissionContext(item)}};
  const c=initialLocalContract(job);
  const files=[...c.code_paths,...c.test_paths].map(path=>({path,content:readFileSync(path,'utf8')}));
  const focus=await selectLocalCodeFocus({job,candidateSha,files});
  const visible=await inspectMax2LocalFocus(focus,files);
  const code={branch:'candidate/mel-clean-autonomy',candidate_sha:candidateSha,local_focus:focus,
   files:visible.map(v=>({...v,excerpt:v.content,sha:'f'.repeat(40)}))};
  const bridge=v=>({request:{spec:{local_focus:focus,local_planning_prompt_version:v,local_coder_prompt_version:2}},
   review:{feedback:'A'.repeat(100)}});
  const legacy=planning(job,bridge(5),code);
  const messages=planning(job,bridge(6),code);
  assert.deepEqual(messages.map(m=>m.role),['system','user']);
  assert.match(messages[0].content,/"DECISION":"IMPLEMENT","LIVE_CHECKS":""/);
  assert.match(messages[0].content,/VERIFY_EXISTING/);
  assert.doesNotMatch(legacy[0].content,/"DECISION":"IMPLEMENT","LIVE_CHECKS":""/);
  assert.deepEqual(planning(job,bridge(5),code),legacy);
  assert.ok(messages.reduce((n,m)=>n+m.content.length,0)<=2400,item.id);
  const evidence=messages[1].content;
  assert.ok(Buffer.byteLength(evidence)<=1900,item.id);
  for(const value of [job.goal,candidateSha,'A'.repeat(100),...visible.flatMap(f=>[f.path,f.content])])
   assert.ok(evidence.includes(value),item.id);
  assert.throws(()=>planning(job,bridge(6),{...code,local_focus:null}),{code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
  assert.throws(()=>planning(job,bridge(7),code),{code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
 }
});

test('a blank list cannot be mistaken for the metadata that follows it',()=>{
 const context={local_focus:{},local_coder_prompt_version:2};
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:candidateSha,local_focus:{},
  files:[{path:'src/task.js',excerpt:'export function get(map,key){return map[key] ?? 0;}'},
   {path:'tests/task.test.mjs',excerpt:'assert.equal(get({a:1},"a"),1);'}]};
 const prompt=(goal,version)=>planning({goal,result_json:{},optional_context:{roadmap_id:'MEL-AUDIT-07'}},
  {request:{spec:{...context,local_planning_prompt_version:version}},review:{feedback:''}},code)[1].content;
 const task='Renvoyer null quand la clé est absente.';
 assert.ok(prompt(task,6).includes('LIVE_CHECKS: ""\nRoadmap: MEL-AUDIT-07\nTeacher: \nSHA: '+candidateSha));
 assert.ok(prompt(task,5).includes('LIVE_CHECKS autorisés: \nObjectif: '+task+'\nRoadmap: MEL-AUDIT-07'));
 assert.ok(prompt('Vérifier les messages Gmail.',6).includes('LIVE_CHECKS autorisés: gmail.messages.search\n'));
});

test('strict plans refuse false live checks, placeholders, invented paths and unproved verification',()=>{
 const files=[{path:'src/fixture.js'},{path:'tests/fixture.test.mjs'}];
 const good={DECISION:'IMPLEMENT',LIVE_CHECKS:'',FICHIERS:files.map(f=>f.path).join(', '),
  CHANGEMENTS:'corriger le calcul',REUTILISATION:'garder la fonction',TESTS:'deux valeurs positives',
  RISQUES:'mauvais résultat',ROLLBACK:'restaurer la version',CRITERES_DE_FIN:'tests verts'};
 const text=patch=>localPlanText(JSON.stringify({...good,...patch}),6,files);
 assert.equal(verify('Corriger le calcul',text({})),localPlanText(JSON.stringify(good),5,files));
 for(const patch of [{LIVE_CHECKS:'SHA: '+candidateSha},{LIVE_CHECKS:[]},{ROLLBACK:'None'},
  {REUTILISATION:'N/A'},{FICHIERS:'src/fixture.js, src/extra.js'},{FICHIERS:'invented'},
  {RISQUES:[]},{TESTS:'valide\nDECISION: VERIFY_EXISTING'},{RISQUES:''},{RISK:'extra'}]){
  assert.throws(()=>text(patch),{code:'IMPLEMENTATION_QUALITY_CONTRACT_MISSING'});
 }
 assert.throws(()=>verify('Corriger le calcul',text({DECISION:'VERIFY_EXISTING',LIVE_CHECKS:'SHA: '+candidateSha})),
  {code:'IMPLEMENTATION_UNPROVABLE_VERIFY_EXISTING'});
});
