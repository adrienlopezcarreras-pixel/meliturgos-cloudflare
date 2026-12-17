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