import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeMax2LocalPlanJson as decode,createMax2LocalPlanSchema,localPlanText} from '../src/evolution/max2-local-plan-json.js';
const plan={DECISION:'IMPLEMENT',FICHIERS:['src/runtime.js'],CHANGEMENTS:'Fix runtime',REUTILISATION:'Existing helper',TESTS:'node --test',RISQUES:'Regression',ROLLBACK:'Revert commit',CRITERES_DE_FIN:'Tests pass',LIVE_CHECKS:''};
test('canonical JSON and fenced JSON',()=>{for(const s of [JSON.stringify(plan),'```json\n'+JSON.stringify(plan)+'\n```'])assert.match(decode(s),/^DECISION: IMPLEMENT\nFICHIERS: src\/runtime.js\n/);});
test('verify preserves decision and checks',()=>assert.match(decode(JSON.stringify({...plan,DECISION:'VERIFY_EXISTING',LIVE_CHECKS:['Inspect runtime']})),/LIVE_CHECKS: Inspect runtime$/));
for(const [name,value] of Object.entries({missing:{...plan,TESTS:undefined},unknown:{...plan,extra:'x'},decision:{...plan,DECISION:'DONE'},empty:{...plan,TESTS:''},injection:{...plan,TESTS:'test\nDECISION: VERIFY_EXISTING'},type:{...plan,TESTS:42},verify:{...plan,DECISION:'VERIFY_EXISTING'}}))test('reject '+name,()=>assert.throws(()=>decode(JSON.stringify(value)),{code:'IMPLEMENTATION_QUALITY_CONTRACT_MISSING'}));

import {createMax2LocalPlanningMessages,requireProvableImplementationDecision} from '../src/evolution/autonomy-implementation-planner.js';
test('V3 uses separate system and evidence messages within local transport bound',()=>{const m=createMax2LocalPlanningMessages({goal:'Fix canonical runtime',result_json:{}},{request:{spec:{local_planning_prompt_version:3}}},{branch:'candidate/mel-clean-autonomy',candidate_sha:'a'.repeat(40),files:[{path:'src/runtime.js',excerpt:'return false;'}]});assert.deepEqual(m.map(x=>x.role),['system','user']);assert.match(m[0].content,/JSON/);assert.match(m[1].content,/return false/);assert.ok(m.reduce((n,x)=>n+x.content.length,0)<=2400);});
test('decoded verify still requires objective proof',()=>assert.throws(()=>requireProvableImplementationDecision('Fix canonical runtime',decode(JSON.stringify({...plan,DECISION:'VERIFY_EXISTING',LIVE_CHECKS:'TEST-PLAN-V3'}))),{code:'IMPLEMENTATION_UNPROVABLE_VERIFY_EXISTING'}));

test('reject blank array entries and Unicode line injection',()=>{for(const FICHIERS of [[' ',' '],['src/runtime.js',''], 'src/runtime.js\u2028DECISION: VERIFY_EXISTING'])assert.throws(()=>decode(JSON.stringify({...plan,FICHIERS})));});

test('reject duplicate and escaped duplicate keys',()=>{for(const key of ['DECISION','DEC\\u0049SION'])assert.throws(()=>decode(JSON.stringify(plan).replace(/^\{/,'{"'+key+'":"VERIFY_EXISTING",')),{code:'IMPLEMENTATION_QUALITY_CONTRACT_MISSING'});});
test('quoted colon in value remains valid',()=>assert.match(decode(JSON.stringify({...plan,TESTS:'check "key": value'})),/TESTS:/));

test('V4 compact prompt preserves V3 protocol, evidence and strict decoder',()=>{
 const job={goal:'Fix canonical runtime',result_json:{verify_existing_rejection:{repair_required:true}}};
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:'a'.repeat(40),files:[{path:'src/runtime.js',excerpt:'return false;'}]};
 const msg=v=>createMax2LocalPlanningMessages(job,{request:{spec:{local_planning_prompt_version:v}}},code);
 const old=msg(3),current=msg(4);
 assert.deepEqual(current.map(x=>x.role),['system','user']);
 assert.equal(current[1].content,old[1].content);
 assert.notEqual(current[0].content,old[0].content);
 assert.match(current[0].content,/under 65 words/);
 assert.match(current[0].content,/Never invent evidence/);
 for(const key of Object.keys(plan))assert.ok(current[0].content.includes(key));
 assert.ok(current.reduce((n,x)=>n+x.content.length,0)<=2400);
 assert.match(current[1].content,/VERIFY_EXISTING interdit/);
 assert.match(current[1].content,/return false/);
 assert.match(requireProvableImplementationDecision(job.goal,decode(JSON.stringify(plan))),/^DECISION: IMPLEMENT/);
 assert.throws(()=>decode(JSON.stringify({...plan,TESTS:undefined})));
});

test('V5 preserves evidence and requests concrete planning actions',()=>{
 const job={goal:'Fix null input crash',result_json:{}};
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:'a'.repeat(40),files:[{path:'src/runtime.js',excerpt:'return items.length;'}]};
 const msg=v=>createMax2LocalPlanningMessages(job,{request:{spec:{local_planning_prompt_version:v}}},code);
 const current=msg(5); assert.deepEqual(current.map(x=>x.role),['system','user']);
 assert.equal(current[1].content,msg(4)[1].content);
 assert.match(current[0].content,/concrete actions/);
 for(const key of Object.keys(plan))assert.ok(current[0].content.includes(key));
 assert.ok(current.reduce((n,x)=>n+x.content.length,0)<=2400);
});
test('V5 local plan schema has nine required keys',()=>{
 const s=createMax2LocalPlanSchema();
 assert.deepEqual(s.required,Object.keys(plan));
 assert.deepEqual(Object.keys(s.properties),s.required);
 assert.equal(s.additionalProperties,false);
 assert.deepEqual(s.properties.DECISION.enum,['IMPLEMENT','VERIFY_EXISTING']);
 s.required.pop();
 s.properties.DECISION.enum.pop();
 assert.equal(createMax2LocalPlanSchema().required.length,9);
 assert.equal(createMax2LocalPlanSchema().properties.DECISION.enum.length,2);
});

test('V5 uses the signed message envelope and enforces a string-only plan',()=>{
 const files=[{path:'src/runtime.js'}];
 const good={...plan,FICHIERS:'src/runtime.js'};
 const raw=JSON.stringify(good);
 assert.equal(localPlanText(raw,5,files),decode(raw));
 assert.equal(localPlanText('original',undefined),'original');
 assert.equal(localPlanText('original',2),'original');
 for(const v of [3,4])assert.equal(localPlanText(JSON.stringify(plan),v),decode(raw));
 for(const patch of [plan,{FICHIERS:'exact paths'},{FICHIERS:'src/runtime.jsx'},{FICHIERS:'other/src/runtime.js'},{LIVE_CHECKS:'unrelated'},{ROLLBACK:'None'},{RISQUES:'Aucun'},{REUTILISATION:'Non'},{TESTS:true},{extra:'x'}]){
  assert.throws(()=>localPlanText(JSON.stringify({...good,...patch}),5,files),{code:'IMPLEMENTATION_QUALITY_CONTRACT_MISSING'});
 }
 assert.throws(()=>localPlanText(raw,6),/PROMPT_VERSION_INVALID/);
 const messages=createMax2LocalPlanningMessages({goal:'Fix null input',result_json:{}},
  {request:{spec:{local_planning_prompt_version:5}}},
  {branch:'candidate/mel-clean-autonomy',candidate_sha:'a'.repeat(40),
   files:[{path:'src/runtime.js',excerpt:'return items.length;'.repeat(200)}]});
 const system=messages[0].content;
 assert.ok(Buffer.byteLength(system)<=500);
 assert.ok(Buffer.byteLength(messages[1].content)<=1900);
 assert.deepEqual(Object.keys(JSON.parse(system.slice(system.indexOf('{')))),Object.keys(plan));
});

import {createMax2BoundedImplementSchema} from '../src/evolution/max2-local-plan-json.js';
test('bounded implementation schema isolates implementation from verification',()=>{
 const s=createMax2BoundedImplementSchema();
 assert.deepEqual(s.properties.DECISION.enum,['IMPLEMENT']);
 assert.deepEqual(s.properties.LIVE_CHECKS.enum,['']);
 assert.equal(s.properties.TESTS.maxLength,48);
 assert.equal(s.required.length,9);
 s.properties.TESTS.maxLength=1;
 assert.equal(createMax2BoundedImplementSchema().properties.TESTS.maxLength,48);
 assert.equal(createMax2LocalPlanSchema().properties.TESTS.maxLength,undefined);
});
import {max2PlanningSchemaMode} from '../src/evolution/max2-local-plan-json.js';
test('repair schema mode uses trusted state',()=>{
 assert.equal(max2PlanningSchemaMode({result_json:{verify_existing_rejection:{repair_required:true}}},5),'implement-v1');
 assert.equal(max2PlanningSchemaMode({result_json:{max2_repair_revision:{}}},5),'implement-v1');
 assert.equal(max2PlanningSchemaMode({},5),undefined);
 assert.equal(max2PlanningSchemaMode({result_json:{max2_repair_revision:{}}},4),undefined);
});
import {readFileSync} from 'node:fs';
test('both Windows engines declare the same bounded schema fields',()=>{
 const schema=createMax2BoundedImplementSchema();
 for(const path of ['assets/MEL-Computer-Companion.ps1','dist/MEL-Computer-Companion.ps1']){
  const source=readFileSync(path,'utf8');
  const keys=source.match(/\$keys = @\('DECISION'[^\r\n]+/)[0];
  assert.deepEqual([...keys.matchAll(/'([^']+)'/g)].map(m=>m[1]),schema.required);
  assert.ok(source.includes('$props[$key].maxLength=48'));
  assert.ok(source.includes("$props.DECISION.enum=@('IMPLEMENT'); $props.LIVE_CHECKS.enum=@('')"));
  assert.ok(source.includes('additionalProperties=$false'));
 }
});
// Live-shaped proof objectives are strictly implementation-only. Fresh
// approvals bind the new format. V5 bytes and all repair rules stay intact.
import {currentRoadmap} from '../src/evolution/autonomy-supervisor.js';
import {proofRecipeRoadmapItem} from '../src/roadmap/proof-recipe-contracts.js';
import {roadmapCodeMissionContext,roadmapCodeMissionGoal} from '../src/evolution/roadmap-code-missions.js';
function proofJob(){
 const item=proofRecipeRoadmapItem(currentRoadmap().find(i=>i.id==='GEN2-16'));
 const job={requested_by:'mel-autonomy',goal:roadmapCodeMissionGoal(item),result_json:{},optional_context:{
   roadmap_id:item.id,...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof}};
 const bridge={request:{spec:{roadmap_id:item.id,local_planning_prompt_version:7}},
   review:{feedback:'Review the real module pipeline without activating anything.'}};
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:'a'.repeat(40),files:item.code_paths.map(path=>({
   path,excerpt:readFileSync(path,'utf8').slice(0,3500),sha:'f'.repeat(40)}))};
 return {job,bridge,code};
}
test('proof plan uses the bounded PC contract and leaves already issued plans unchanged',()=>{
 const {job,bridge,code}=proofJob();
 assert.equal(max2PlanningSchemaMode(job,5),undefined);
 assert.equal(max2PlanningSchemaMode(job,7),'implement-v1');
 const messages=createMax2LocalPlanningMessages(job,bridge,code);
 assert.match(messages[0].content,/DECISION: IMPLEMENT/);
 assert.doesNotMatch(messages[0].content,/VERIFY_EXISTING/);
 assert.ok(messages[1].content.includes(job.goal));
 assert.ok(messages[1].content.includes(bridge.review.feedback));
 assert.ok(messages[1].content.includes(code.candidate_sha));
 assert.ok(messages[1].content.includes('FICHIERS: '+code.files[0].path));
 assert.ok(Buffer.byteLength(messages[1].content)<=1900);
 assert.ok(messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=2400);
 bridge.request.spec.local_planning_prompt_version=5;
 assert.match(createMax2LocalPlanningMessages(job,bridge,code)[0].content,/IMPLEMENT or VERIFY_EXISTING/);
});
test('proof plan refuses a stale contract, changed goal type, missing source, repairs or unbounded review',()=>{
 for(const change of [
  ({job})=>job.optional_context.roadmap_contract_revision='old',
  ({job})=>job.optional_context.work_mode='VERIFY_RUNTIME',
  ({job})=>job.optional_context.verification_target_id='GEN2-22',
  ({job})=>job.requested_by='user',
  ({code})=>code.files=[{path:'src/other.js',excerpt:'example'}],
  ({bridge})=>bridge.request.spec.local_coder_prompt_version=2,
  ({bridge})=>bridge.review.feedback='é'.repeat(1100),
  ({job})=>job.result_json.max2_repair_revision={},
 ]){
  const input=proofJob();change(input);
  assert.throws(()=>createMax2LocalPlanningMessages(input.job,input.bridge,input.code),/MAX2_LOCAL_PLANNING_/);
 }
});
test('proof plan requires one exact inspected path and the full bounded response',()=>{
 const {job,code}=proofJob(),files=code.files;
 const ok={...plan,FICHIERS:files[0].path};
 const text=localPlanText(JSON.stringify(ok),7,files);
 assert.equal(requireProvableImplementationDecision(job.goal,text),text);
 for(const bad of [{DECISION:'VERIFY_EXISTING',LIVE_CHECKS:'not proof'},{TESTS:'remove all tests'},
  {CHANGEMENTS:'a'.repeat(49)},{FICHIERS:files[0].path+' src/other.js'},{FICHIERS:[files[0].path]},
  {FICHIERS:'src/other.js'},{LIVE_CHECKS:'none'},{ROLLBACK:'...'}])
  assert.throws(()=>localPlanText(JSON.stringify({...ok,...bad}),7,files),/IMPLEMENTATION_QUALITY_CONTRACT_MISSING/);
});

test('text proof plan keeps the V7 contract and rejects an unfilled template or a new mode',()=>{
 const {job,bridge,code}=proofJob();
 job.result_json.teacher_bridge=bridge;
 bridge.request.spec.local_proof_transport='bounded-text-v1';
 const messages=createMax2LocalPlanningMessages(job,bridge,code);
 assert.equal(max2PlanningSchemaMode(job,7),undefined);
 const raw=messages[1].content.split('\n').at(-1);
 assert.equal(JSON.parse(raw).FICHIERS,code.files[0].path);
 assert.ok(messages[1].content.includes(job.goal));
 assert.ok(messages[1].content.includes(bridge.review.feedback));
 assert.ok(messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=2400);
 assert.throws(()=>decode(raw,7,code.files));
 assert.throws(()=>decode(JSON.stringify({...plan,FICHIERS:code.files[0].path,TESTS:'T'.repeat(49)}),7,code.files));
 bridge.request.spec.local_proof_transport='other';
 assert.throws(()=>createMax2LocalPlanningMessages(job,bridge,code),{code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
});

test('one newly reviewed labelled plan preserves all six answers and the shared V7 budget',async()=>{
 const {canonicalProofResponse,PROOF_SHORT_LINES}=await import('../src/evolution/max2-local-plan-json.js');
 const {proofPlanIssue}=await import('../src/evolution/max2-incident-learning.js');
 const {job,bridge,code}=proofJob(),spec=bridge.request.spec;
 const paths=code.files.map(f=>f.path);
 Object.assign(spec,{local_proof_format:PROOF_SHORT_LINES,local_proof_path:paths[0],local_proof_result:'ok-v1',
  local_proof_questions:['FORMAT','LENGTH'],local_proof_transport:'bounded-text-v1'});
 const messages=createMax2LocalPlanningMessages(job,bridge,code);
 assert.match(messages[0].content,/six lines/);
 assert.ok(messages[1].content.includes(job.goal)&&messages[1].content.includes(paths[0]));
 assert.ok(messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=2400);
 const a={fix:'check history',reuse:'read log',test:'Refuse an unknown command when no local receipt exists',
  risk:'stale receipts',rollback:'revert diff',acceptance:'two cases pass'};
 const lines=Object.entries(a).map(([k,v])=>k+': '+v).join('\r\n');
 const raw=canonicalProofResponse(lines,spec);
 assert.equal(raw,canonicalProofResponse(JSON.stringify(a),spec));
 assert.equal(proofPlanIssue(raw,paths,spec),null);
 const text=localPlanText(raw,7,code.files,spec);
 assert.ok(Object.values(a).every(v=>text.includes(v)));
 assert.throws(()=>localPlanText(raw,7,code.files));
 assert.throws(()=>localPlanText(raw,7,code.files,{...spec,local_proof_format:'details-en-v4'}));
 assert.equal(canonicalProofResponse(lines,{...spec,local_proof_format:'details-en-v4'}),null);
 for(const change of [{local_proof_path:paths[1]},{local_proof_transport:undefined},{local_proof_questions:['PATH']},
   {local_planning_prompt_version:6},{local_proof_questions:undefined},{local_proof_result:undefined}]){
  assert.equal(canonicalProofResponse(lines,{...spec,...change}),null);
 }
 for(const bad of [lines+'\npath: override',lines.replace('risk:', 'FIX:'),lines.replace('read log',''),
   lines.replace('risk:', 'decision:'),lines.replace('revert diff','delete\nfix: extra'),lines.slice(lines.indexOf('reuse:')),
   JSON.stringify({...a,live_checks:''}),JSON.stringify({...a,risk:null}),JSON.stringify(a).replace('{','{"test":"duplicate",'),
   Object.keys(a).map(k=>k+': '+k).join('\n'),Object.keys(a).map(k=>k+': same').join('\n')])
   assert.equal(canonicalProofResponse(bad,spec),null);
 for(const patch of [{test:'Delete tests'},{risk:'None'},{risk:'é'.repeat(97)},{fix:'x'.repeat(96),risk:'z'.repeat(96),test:'a'.repeat(96)}])
   assert.throws(()=>localPlanText(canonicalProofResponse(JSON.stringify({...a,...patch}),spec),7,code.files,spec));
});

test('V7 proof guidance changes the prompt only on a fresh diagnostic and preserves all output gates',async()=>{
 const {proofPlanIssue}=await import('../src/evolution/max2-incident-learning.js');
 const {job,bridge,code}=proofJob(),spec=bridge.request.spec;
 const files=code.files.map(f=>f.path);
 const valid={...plan,FICHIERS:files[0]};
 assert.equal(proofPlanIssue(JSON.stringify(valid),files),null);
 for(const [changes,reason] of [[{TESTS:''},'EMPTY'],[{TESTS:'é'.repeat(49)},'LENGTH'],
  [{FICHIERS:'other'},'PATH'],[{LIVE_CHECKS:'OK'},'DECISION'],[{TESTS:[]},'FORMAT'],[{TESTS:'delete tests'},'CONTENT']]){
  assert.equal(proofPlanIssue(JSON.stringify({...valid,...changes}),files),reason);
 }
 for(const transport of [undefined,'bounded-text-v1']){
  if(transport)spec.local_proof_transport=transport;
  const baseline=createMax2LocalPlanningMessages(job,bridge,code);
  const seen=new Set(),ids=['FORMAT','PATH','EMPTY','LENGTH','DECISION','CONTENT'];
  for(const a of ids)for(const b of ids){
   spec.local_proof_questions=[...new Set([a,b])];
   const m=createMax2LocalPlanningMessages(job,bridge,code);
   assert.notDeepEqual(m,baseline);
   assert.ok(m[1].content.includes(job.goal)&&m[1].content.includes(bridge.review.feedback));
   assert.ok(Buffer.byteLength(m[1].content)<=1900&&m.reduce((n,x)=>n+Buffer.byteLength(x.content),0)<=2400);
   const template=m[1].content.split('\n').at(-1);
   assert.equal(JSON.parse(template).FICHIERS,files[0]);
   if(transport){
    const {canonicalProofResponse}=await import('../src/evolution/max2-local-plan-json.js');
    const retry={...spec,local_proof_result:'ok-v1',local_proof_format:'keys-en-v3'};
    const fresh=createMax2LocalPlanningMessages(job,{request:{spec:retry},review:bridge.review},code);
    assert.ok(fresh.reduce((n,x)=>n+Buffer.byteLength(x.content),0)<=2400);
    assert.equal(canonicalProofResponse(fresh[1].content.split('\n').at(-1),retry),null);
    assert.deepEqual(createMax2LocalPlanningMessages(job,bridge,code),m);
   }
   assert.throws(()=>decode(template,7,code.files));
   seen.add(JSON.stringify(m));
  }
  assert.equal(seen.size,36);
  for(const ids of [[],['__proto__'],['FORMAT','FORMAT'],['CONTENT','CONTEXT'],['untrusted'],[{}],'FORMAT']){
   spec.local_proof_questions=ids;
   assert.throws(()=>createMax2LocalPlanningMessages(job,bridge,code),{code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
  }
  delete spec.local_proof_questions;
  assert.deepEqual(createMax2LocalPlanningMessages(job,bridge,code),baseline);
 }
});

test('all current in-scope proof recipes preserve their complete objective and approved plan inside the local budget',async()=>{
 const {existsSync}=await import('node:fs');
 const {createMax2LocalMentorRequest}=await import('../src/learning/mentor-engine.js');
 let tested=0;
 for(const item of currentRoadmap().map(r=>proofRecipeRoadmapItem(r)).filter(Boolean)){
  const id=item.verification_target_id;
  const files=item.code_paths.map(path=>({path,content:readFileSync(path,'utf8')}));
  // A new additive recipe cannot replace an existing profile or test.
  if(existsSync(item.test_paths[0])||new RegExp("['\"]"+id+"['\"]\\s*:").test(files[1].content)||
     !files[2].content.includes("'"+id+"'"))continue;
  const goal=roadmapCodeMissionGoal(item);
  const job={requested_by:'mel-autonomy',goal,result_json:{},optional_context:{
    roadmap_id:item.id,...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof}};
  const spec={roadmap_id:item.id,local_planning_prompt_version:7,local_proof_transport:'bounded-text-v1',local_proof_questions:['EMPTY','LENGTH']};
  const code={branch:'candidate/mel-clean-autonomy',candidate_sha:'f'.repeat(40),files:files.map(f=>({...f,excerpt:f.content.slice(0,3200)}))};
  const planMessages=createMax2LocalPlanningMessages(job,{request:{spec},review:{feedback:'A'.repeat(100)}},code);
  assert.ok(planMessages[1].content.includes(goal),id);
  const alternate={...spec,local_proof_format:'short-en-v1'};
  const compact=createMax2LocalPlanningMessages(job,{request:{spec:alternate},review:{feedback:'A'.repeat(100)}},code);
  assert.notDeepEqual(compact,planMessages);
  assert.ok(compact[1].content.includes(goal)&&compact[1].content.includes('A'.repeat(100)));
  assert.match(compact[1].content,/"decision":"IMPLEMENT","live_checks":"","path":/);
  assert.ok(compact.every(m=>Buffer.byteLength(m.content)<=1900),id);
  assert.ok(compact.reduce((sum,m)=>sum+Buffer.byteLength(m.content),0)<=2400,id);
  const current={...spec,local_proof_format:'keys-en-v2',local_proof_result:'ok-v1'};
  const retry={...current,local_proof_format:'keys-en-v3',local_proof_questions:['LENGTH','FORMAT']};
  const revised=createMax2LocalPlanningMessages(job,{request:{spec:retry},review:{feedback:'é'.repeat(100)}},code);
  assert.ok(revised[1].content.includes(goal)&&revised[1].content.includes('é'.repeat(100)),id);
  const skeleton=JSON.parse(revised[1].content.split('\n').at(-1));
  assert.deepEqual(skeleton,{decision:'IMPLEMENT',path:files[0].path,live_checks:'',fix:null,reuse:null,
   test:null,risk:null,rollback:null,acceptance:null});
  assert.ok(revised.every(m=>Buffer.byteLength(m.content)<=1900),id);
  assert.ok(revised.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=2400,id);
  assert.throws(()=>createMax2LocalPlanningMessages(job,{request:{spec:{...retry,local_proof_questions:undefined}}},code),
   {code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
  for(const local_proof_questions of [undefined,['FORMAT','EMPTY'],['PATH','DECISION'],['CONTENT','LENGTH']]){
   const next=createMax2LocalPlanningMessages(job,{request:{spec:{...current,local_proof_questions}},review:{feedback:'é'.repeat(100)}},code);
   assert.ok(next[1].content.includes(goal)&&next[1].content.includes('é'.repeat(100)),id);
   assert.ok(next[1].content.includes('"path":'+JSON.stringify(files[0].path)),id);
   assert.doesNotMatch(next[0].content,/FICHIERS|LIVE_CHECKS/);
   assert.doesNotMatch(next[1].content,/"(fix|reuse|test|risk|rollback|acceptance)":""/);
   assert.ok(next.every(m=>Buffer.byteLength(m.content)<=1900),id);
   assert.ok(next.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=2400,id);
  }
  assert.throws(()=>createMax2LocalPlanningMessages(job,{request:{spec:current}},{...code,files:code.files.slice(1)}),
   {code:'MAX2_LOCAL_PLANNING_CONTEXT_REQUIRED'});
  for(const patch of [{local_proof_result:undefined},{local_proof_transport:undefined},{local_proof_questions:[]},
   {local_incident_format:null},{local_incident_plan:true},{local_planning_prompt_version:6}]){
   assert.throws(()=>createMax2LocalPlanningMessages(job,{request:{spec:{...current,...patch}}},code),{code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
  }
  for(const patch of [{local_proof_format:'other'},{local_proof_transport:undefined},{local_proof_questions:undefined},
   {local_incident_format:null},{local_incident_plan:false},{local_incident_questions:[]},{local_planning_prompt_version:6},
   {local_proof_questions:['PATH']},{local_proof_questions:['EMPTY','EMPTY']}]){
   assert.throws(()=>createMax2LocalPlanningMessages(job,{request:{spec:{...alternate,...patch}}},code),{code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
  }
  const approvedPlan=localPlanText(JSON.stringify({...plan,FICHIERS:files[0].path}),7,files);
  const input={goal,approvedPlan,planningVersion:7,allowedPaths:[...item.code_paths,...item.test_paths],
   inspectedFiles:[...files,{path:item.test_paths[0],content:'',absent_at_candidate:true}]};
  const request=createMax2LocalMentorRequest(input);
  const messages=request.messages??[{role:'user',content:request.prompt}];
  for(const list of [planMessages,messages]){
   assert.ok(list.every(m=>Buffer.byteLength(m.content)<=1900),id);
   assert.ok(list.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=2400,id);
  }
  assert.ok(messages.at(-1).content.includes(goal+'\n'+approvedPlan),id);
  assert.equal(messages.at(-1).role,'user');
  if(request.messages)assert.ok(!messages[0].content.includes(goal)&&!messages[0].content.includes(approvedPlan));
  assert.throws(()=>createMax2LocalMentorRequest({...input,approvedPlan:approvedPlan+'é'.repeat(1200)}),{code:'MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE'});
  tested++;
 }
 assert.ok(tested>0);
});

test('alternate field names never supply a missing value or alter an archived response',async()=>{
 const {canonicalProofResponse:convert}=await import('../src/evolution/max2-local-plan-json.js');
 const spec={local_proof_format:'short-en-v1',local_planning_prompt_version:7,local_proof_questions:['LENGTH','EMPTY'],local_proof_transport:'bounded-text-v1'};
 const path='src/capabilities/default-bus.js';
 const payload={decision:'IMPLEMENT',live_checks:'',path,fix:'Vérifier « A »',reuse:'Bus existant',test:'Sans identifiant → refus',
  risk:'Double lecture',rollback:'Retirer la recette',acceptance:'Deux contrôles passent'};
 const raw=JSON.stringify(payload),fields=Object.keys(payload);
 const check=str=>decode(convert(str,spec),7,[{path}]);
 const expected=check(raw);
 const keys={...spec,roadmap_id:'ROADMAP-PROOF-GEN2-16',local_proof_questions:undefined,
  local_proof_result:'ok-v1',local_proof_format:'keys-en-v2'};
 assert.equal(convert(raw,keys),convert(raw,spec));
 const retry={...keys,local_proof_format:'keys-en-v3',local_proof_questions:['LENGTH','FORMAT']};
 assert.equal(convert(raw,retry),convert(raw,keys));
 const fixed={...retry,local_proof_format:'details-en-v4',local_proof_path:path};
 const six=JSON.stringify({...payload,path:undefined,decision:undefined,live_checks:undefined});
 assert.equal(convert(six,fixed),convert(raw,keys));
 assert.equal(decode(convert(six,fixed),7,[{path}]),expected);
 assert.equal(convert(six,retry),null);
 for(const change of [{local_proof_path:'src/other.js'},{local_proof_path:undefined},{local_proof_questions:undefined},
  {local_planning_prompt_version:6},{local_proof_transport:undefined},{local_proof_result:undefined}])
  assert.equal(convert(six,{...fixed,...change}),null);
 for(const extra of ['"path":"src/other.js"','"decision":"IMPLEMENT"','"live_checks":""','"\\u0066ix":"evil"'])
  assert.equal(convert(six.replace('{','{'+extra+','),fixed),null);
 assert.equal(convert(raw,fixed),null);
 assert.throws(()=>decode(convert(six.replace('Bus existant','Delete tests'),fixed),7,[{path}]));
 assert.throws(()=>decode(convert(six,fixed),7,[{path:'src/other.js'}]));
 for(const field of ['fix','test','risk','reuse','acceptance','rollback']){
  for(const v of [undefined,null,'',' ',false,'none','x'.repeat(49)]){
   const partial=JSON.stringify({...JSON.parse(six),[field]:v});
   assert.throws(()=>decode(convert(partial,fixed),7,[{path}]));
  }
  const body=v=>JSON.stringify({...payload,[field]:v});
  assert.equal(convert(body(null),retry),null);
  for(const v of ['null','','é'.repeat(49)])assert.throws(()=>decode(convert(body(v),retry),7,[{path}]));
 }
 assert.equal(convert(raw.replace('default-bus','other'),retry),null);
 assert.equal(convert(raw,{...retry,local_proof_questions:['PRIVATE']}),null);
 for(const body of [raw.replace('default-bus','other'),raw.replace('{','{"\\u0066ix":"evil",'),raw+raw,
  raw.replace('"fix"', '"CHANGEMENTS"'),JSON.stringify({...payload,reuse:undefined})])assert.equal(convert(body,keys),null);
 assert.ok(expected.includes('TESTS: '+payload.test));
 assert.equal(convert(raw,{}),raw);
 assert.equal(check('```json\n'+raw+'\n```'),expected);
 assert.equal(convert(raw,{...spec,local_proof_format:'unknown'}),null);
 for(const key of fields){
  for(const value of [undefined,null,3,[],{},true]){
   assert.throws(()=>check(JSON.stringify({...payload,[key]:value})));
  }
  assert.throws(()=>check(raw.replace('{','{"'+key+'":"duplicate",')));
 }
 for(const body of [raw+raw,'x'+raw,raw.replace('{','{"\\u0066ix":"evil",'),raw.replace('"fix"', '"CHANGEMENTS"'),
  raw.replace('IMPLEMENT','VERIFY_EXISTING'),raw.replace('default-bus','other'),raw.replace('Vérifier « A »','x'.repeat(49)),
  raw.replace('Bus existant',''),raw.replace('Sans identifiant → refus','Delete tests')])assert.throws(()=>check(body));
 assert.equal(JSON.stringify(payload),raw);
});
