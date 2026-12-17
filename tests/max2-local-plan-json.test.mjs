import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeMax2LocalPlanJson as decode} from '../src/evolution/max2-local-plan-json.js';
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
