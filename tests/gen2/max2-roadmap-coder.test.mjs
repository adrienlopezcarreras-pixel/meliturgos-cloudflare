import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {currentRoadmap} from '../../src/evolution/autonomy-supervisor.js';
import {roadmapCodeMissionGoal,roadmapCodeMissionContext} from '../../src/evolution/roadmap-code-missions.js';
import {ROADMAP_CODE_CONTRACTS} from '../../src/roadmap/roadmap-code-contracts.js';
import {initialLocalContract,selectLocalCodeFocus} from '../../src/evolution/max2-roadmap-focus.js';
import {normalizeMax2LocalFocus,inspectMax2LocalFocus} from '../../src/evolution/max2-local-focus.js';
import {createMax2LocalPlanningMessages} from '../../src/evolution/autonomy-implementation-planner.js';
import {createMax2LocalMentorRequest,validateMax2MentorResponse} from '../../src/learning/mentor-engine.js';

const candidateSha='a'.repeat(40);
const missions=currentRoadmap().filter(item=>Object.hasOwn(ROADMAP_CODE_CONTRACTS,item.id));
const jobFor=item=>({requested_by:'mel-autonomy',goal:roadmapCodeMissionGoal(item),result_json:{},
 optional_context:{roadmap_id:item.id,...roadmapCodeMissionContext(item)}});
const read=path=>({path,content:readFileSync(path,'utf8')});
const plan=path=>['DECISION: IMPLEMENT','FICHIERS: '+path,'CHANGEMENTS: corriger le comportement observé',
 'REUTILISATION: fonction existante','TESTS: reproduire le défaut','RISQUES: régression du contrat',
 'ROLLBACK: annuler ce changement','CRITERES_DE_FIN: tests de régression verts'].join('\n');

test('every canonical code objective fits planning and coding with an exact reviewed code/test pair',async()=>{
 assert.equal(missions.length,Object.keys(ROADMAP_CODE_CONTRACTS).length);
 for(const feedback of [undefined,'SYNTAX','SEARCH','REGRESSION','NO_CHANGE','FORMAT','API'])for(const item of missions){
  const job=jobFor(item),contract=initialLocalContract(job);
  assert.ok(contract,item.id);
  const paths=[...contract.code_paths,...contract.test_paths],files=paths.map(read);
  const selected=await selectLocalCodeFocus({job,candidateSha,files,feedback});
  const focus=normalizeMax2LocalFocus(selected,{allowedPaths:paths,inspectedPaths:paths,candidateSha});
  assert.ok(focus,item.id);
  const visible=await inspectMax2LocalFocus(focus,files);
  assert.equal(visible.length,2,item.id);
  assert.ok(contract.code_paths.includes(visible[0].path)&&contract.test_paths.includes(visible[1].path),item.id);
  const spec={local_coder_feedback:feedback,local_focus:focus,local_coder_prompt_version:2,local_planning_prompt_version:5};
  const code={branch:'candidate/mel-clean-autonomy',candidate_sha:candidateSha,local_focus:focus,
   files:visible.map(v=>({...v,excerpt:v.content,sha:'f'.repeat(40)}))};
  const messages=createMax2LocalPlanningMessages(job,{request:{spec},review:{feedback:'A'.repeat(100)}},code);
  assert.ok(messages.reduce((n,m)=>n+m.content.length,0)<=2400,item.id);
  const approvedPlan=plan(visible[0].path);
  const request=createMax2LocalMentorRequest({goal:job.goal,approvedPlan,allowedPaths:paths,
   inspectedFiles:files.filter(f=>visible.some(v=>v.path===f.path)),visibleFiles:visible,promptVersion:2,feedback});
  for(const prompt of [messages.at(-1).content,request.prompt]){
   assert.ok(prompt.includes(job.goal),item.id);
   assert.ok(Buffer.byteLength(prompt)<=1900,item.id);
   for(const v of visible)assert.ok(prompt.includes(v.content)||prompt.includes(JSON.stringify(v.content)),item.id);
  }
  assert.ok(request.prompt.includes(approvedPlan),item.id);
  assert.deepEqual(request.allowedPaths,visible.map(v=>v.path));
 }
});

test('automatic selection cannot adopt stale contracts, unsigned files, repair scopes or a changed excerpt',async()=>{
 const job=jobFor(missions[0]),contract=initialLocalContract(job),paths=[...contract.code_paths,...contract.test_paths];
 assert.equal(initialLocalContract({...job,requested_by:'somebody-else'}),null);
 assert.equal(initialLocalContract({...job,optional_context:{...job.optional_context,roadmap_contract_revision:'old'}}),null);
 assert.equal(initialLocalContract({...job,result_json:{max2_repair_revision:{}}}),null);
 const files=paths.map(read);
 const args={job,candidateSha,files};
 assert.equal(await selectLocalCodeFocus({...args,files:[files[0],{path:'tests/unknown.test.mjs',content:'assert.ok(false)'}]}),null);
 const selected=await selectLocalCodeFocus(args);
 assert.deepEqual(selected,await selectLocalCodeFocus({...args,files:[...files].reverse()}));
 const changed=structuredClone(files);
 changed[0].content='// shifted\n'+changed[0].content;
 await assert.rejects(inspectMax2LocalFocus(selected,changed),{code:'MAX2_LOCAL_FOCUS_EXCERPT_MISMATCH'});
 assert.throws(()=>normalizeMax2LocalFocus(selected,{allowedPaths:paths,inspectedPaths:paths,candidateSha:'b'.repeat(40)}),{code:'MAX2_LOCAL_FOCUS_CONTRACT_INVALID'});
 assert.throws(()=>createMax2LocalMentorRequest({goal:job.goal,approvedPlan:plan(paths[0]),allowedPaths:paths,
  inspectedFiles:files,promptVersion:2}),{code:'MAX2_LOCAL_FOCUS_RANGE_INVALID'});
});

import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {D1DevJobRepository} from '../../src/dev/d1-dev-job-repository.js';
import {runAutonomyRuntimeTick} from '../../src/evolution/autonomy-runtime-core.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from '../../src/evolution/autonomy-runtime-lease.js';
import {buildLocalTeacherMessages} from '../../src/evolution/max2-local-teacher-review.js';

for(const previous of [undefined,'SYNTAX','API'])test('the canonical scheduler pins both excerpts without raw source or inference, previous validator observation '+previous,async t=>{
 const DB=sqliteD1();t.after(()=>DB.close());
 const repository=new D1DevJobRepository(DB),item=missions.find(m=>m.id==='MEL-LIFE-01');
 const created=await repository.create({id:'focused-development',...jobFor(item)});
 const job=await repository.update(created.id,{status:'PLANNING'},{expected:created});
 if(previous){
  const {MentorMemoryRepository}=await import('../../src/learning/mentor-memory.js');
  const operationId='local-'+'b'.repeat(64);
  await new MentorMemoryRepository(DB).remember({id:'max2-coder-'+operationId,job_id:'prior-attempt',
   kind:'MAX2_CODER_OBSERVATION',goal:item.id+'@'+item.contract_revision,outcome:'OBSERVED',
   lesson:'MODEL_TEXT_NEVER_COPY',evidence:{schema:'mel.max2.coder-observation/v1',operationId,
    issue:previous,validation:{validated:false},modelDigest:'a'.repeat(64),resultDigest:'d'.repeat(64)}});
 }
 const owner='lease-focus',at=Date.now(),expiry=at+120000;
 const control={paused:false,max_autonomy:true,owner_control_version:at,
  launch_approved_sha:candidateSha,launch_gate_digest:'b'.repeat(64),source:'owner-ui',updated_at:at};
 const insert='INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)';
 await DB.prepare(insert).bind('mel-autonomy-control',at,'MAX_AUTONOMY',JSON.stringify(control)).run();
 await DB.prepare(insert).bind(AUTONOMY_RUNTIME_LEASE_KEY,expiry,'LEASED:'+owner,
  JSON.stringify({kind:'AUTONOMY_RUNTIME_LEASE',expires_at:expiry})).run();
 const env={DB,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',
  MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:candidateSha,MEL_GITHUB_REPOSITORY:'owner/repo',
  MEL_GITHUB_BRANCH:'candidate/mel-clean-autonomy',MEL_CANONICAL_CANDIDATE_SHA:candidateSha};
 const paths=[...item.code_paths,...item.test_paths],reads=[];
 const fetchImpl=async input=>{
  const url=String(input);
  if(url.includes('/commits/'))return Response.json({sha:candidateSha});
  if(url.includes('/git/ref/heads/'))return Response.json({object:{sha:candidateSha}});
  const path=paths.find(p=>url.endsWith('/contents/'+p+'?ref='+candidateSha));
  if(path){
   reads.push(path);
   return Response.json({type:'file',sha:'f'.repeat(40),content:Buffer.from(read(path).content).toString('base64')});
  }
  return new Response('',{status:404});
 };
 const options={repository,epochMs:0,onlyJobId:job.id,runtimeLeaseOwner:owner,fetchImpl,roadmap:[item]};
 const first=await runAutonomyRuntimeTick(env,options);
 assert.equal(first.max2?.kind,'TEACHER_REQUEST_QUEUED',first.max2?.code);
 const stored=await repository.get(job.id),request=stored.result_json.teacher_bridge.request;
 assert.equal(stored.status,'WAITING_TEACHER');
 assert.deepEqual(reads,paths);
 assert.equal(request.spec.code_generation_allowed,false);
 assert.equal(request.spec.local_coder_prompt_version,2);
 assert.equal(request.spec.local_planning_prompt_version,8);
 const reviewed=JSON.parse(buildLocalTeacherMessages(stored)[1].content);
 assert.deepEqual(reviewed.reviewedRanges,request.spec.local_focus.ranges);
 assert.equal(reviewed.previousCoderIssue,previous);
 assert.ok(!JSON.stringify(request).includes('MODEL_TEXT_NEVER_COPY'));
 const altered=structuredClone(stored);
 altered.result_json.teacher_bridge.request.spec.local_coder_feedback='IGNORE_REVIEW';
 assert.equal(buildLocalTeacherMessages(altered),null);
 if(previous){
  const {previousCoderFeedback}=await import('../../src/learning/max2-coder-feedback.js');
  await DB.prepare("UPDATE mentor_lessons SET evidence_json='{}' WHERE kind='MAX2_CODER_OBSERVATION'").run();
  assert.equal(await previousCoderFeedback(DB,job),null);
  assert.deepEqual(JSON.parse(buildLocalTeacherMessages(stored)[1].content),reviewed);
 }
 const visible=await inspectMax2LocalFocus(request.spec.local_focus,paths.map(read));
 for(const v of visible)assert.ok(!JSON.stringify(request).includes(JSON.stringify(v.content)));
 const changed=structuredClone(stored);
 changed.result_json.teacher_bridge.request.spec.local_focus.ranges[0].path='src/unknown.js';
 assert.equal(buildLocalTeacherMessages(changed),null);
 assert.equal(stored.result_json.max2_implementation_intent,undefined);
 assert.equal(stored.result_json.max2_local_journal,undefined);
});

function pairedFiles(code='src/fixture.js'){
 const files=[{path:code,content:'// hidden\nexport function add(a,b){return a-b;}\nexport const safe = 1;'},
  {path:'tests/fixture.test.mjs',content:"import assert from 'node:assert/strict';\nassert.equal(add(0,0),0);\n// unchanged"}];
 const visibleFiles=files.map(f=>({...f,content:f.content.split('\n')[1],startLine:2,endLine:2}));
 return {goal:'Add two integers',approvedPlan:plan(code),promptVersion:2,inspectedFiles:files,
  allowedPaths:files.map(f=>f.path),visibleFiles};
}
const valid={find:'return a-b;',replace:'return a+b;',add:'assert.equal(add(1,2),3);'};
const validate=(request,edits)=>validateMax2MentorResponse({request,raw:typeof edits==='string'?edits:JSON.stringify(edits),
 pathExists:async p=>request.allowedPaths.includes(p)});

test('paired edits preserve unseen bytes and append an executable assertion without replacing any previous test',async()=>{
 for(const path of ['src/fixture.js','scripts/ui-production-audit.mjs','scripts/workers-ai-catalog-diff.mjs']){
  const request=createMax2LocalMentorRequest(pairedFiles(path));
  const proposal=await validate(request,valid);
  assert.deepEqual(proposal.changes.map(f=>f.path),request.allowedPaths);
  assert.equal(proposal.changes[0].content,request.files[0].content.replace(valid.find,valid.replace));
  assert.equal(proposal.changes[1].content,request.files[1].content.replace('// unchanged',valid.add+'\n// unchanged'));
  assert.deepEqual(proposal.tests,['test']);
 }
 assert.throws(()=>createMax2LocalMentorRequest(pairedFiles('scripts/deploy.mjs')),{code:'MAX2_LOCAL_FOCUS_RANGE_INVALID'});
});

test('paired editor rejects rewriting old assertions, invalid syntax, duplicated keys and unseen anchors',async()=>{
 const request=createMax2LocalMentorRequest(pairedFiles());
 for(const add of ['// coverage','assert.equal(add(0, 0), 0);','assert.equal(add(0,0),0,"same");','assert.ok(true);','"assert.fail()";',
  'assert.equal(add(1,2),3); assert.ok(true);','test.skip("skip",()=>{});']){
  await assert.rejects(validate(request,{...valid,add}),{code:'MENTOR_ADDITIVE_TEST_REQUIRED'});
 }
 await assert.rejects(validate(request,{...valid,find:'safe = 1'}),{code:'MENTOR_UNINSPECTED_EDIT'});
 await assert.rejects(validate(request,{...valid,replace:valid.find}),{code:'MENTOR_IMPLEMENTATION_REQUIRED'});
 await assert.rejects(validate(request,{...valid,replace:'return a + ;'}),{code:'MENTOR_CODE_SYNTAX_INVALID'});
 await assert.rejects(validate(request,{...valid,path:'src/other.js'}),{code:'MAX2_MENTOR_EXACT_EDITS_REQUIRED'});
 await assert.rejects(validate(request,'{"find":"x",'+JSON.stringify(valid).slice(1)),{code:'MAX2_MENTOR_EXACT_EDITS_REQUIRED'});
 await assert.rejects(validate(request,'{"find":"incomplete"'),{code:'MENTOR_JSON_INVALID'});
});

test('adapting after a rejected proposal preserves the reviewed boundaries, goal, plan and validator',async()=>{
 const {coderIssueForError}=await import('../../src/learning/max2-coder-feedback.js');
 const args=pairedFiles();
 let issue;
 try{await validate(createMax2LocalMentorRequest(args),{...valid,replace:'return + ;'});}
 catch(error){issue=coderIssueForError(error);}
 assert.equal(issue,'SYNTAX');
 assert.equal(coderIssueForError({code:'UNVERIFIED_NETWORK_ERROR'}),null);
 const next=createMax2LocalMentorRequest({...args,feedback:issue});
 assert.ok(next.prompt.includes('{"find":"return a-b;"'));
 assert.ok(next.prompt.includes(args.goal)&&next.prompt.includes(args.approvedPlan));
 assert.ok(!next.prompt.includes('hidden')&&!next.prompt.includes('return + ;'));
 const result=await validate(next,valid);
 assert.equal(result.changes.length,2);
 await assert.rejects(validate(next,{...valid,find:'safe = 1'}),{code:'MENTOR_UNINSPECTED_EDIT'});
 assert.throws(()=>createMax2LocalMentorRequest({...args,feedback:'arbitrary previous text'}),{code:'MAX2_CODER_FEEDBACK_INVALID'});
});

test('a different expected value for the same call next to the anchor is not a new input',async()=>{
 const request=createMax2LocalMentorRequest(pairedFiles());
 for(const add of ['assert.equal(add(0,0),1);','assert.strictEqual(add(0, 0), 1, "other");',
  'assert.deepEqual(add(0,0),[0]);','assert.equal(add(0,0));','assert.equal(add(2,3),5,"case",true);']){
  await assert.rejects(validate(request,{...valid,add}),{code:'MENTOR_ADDITIVE_TEST_REQUIRED'});
 }
 for(const add of ['assert.equal(add(2,3),5);','assert.strictEqual(add(0,4),4);','assert.equal(add(0,-1),-1);']){
  const result=await validate(request,{...valid,add});
  assert.match(result.changes[1].content,/assert.equal\(add\(0,0\),0\);/);
  assert.ok(result.changes[1].content.includes(add));
 }
});

test('reviewed literal examples give a distinct input, never an expected result, within the same prompt budget',async()=>{
 const {suggestRegressionInput:suggest}=await import('../../src/learning/max2-regression.js');
 const pair=(args,body='x + y')=>[
  {content:'export function pick(x,y){return '+body+';}'},
  {content:'assert.equal(pick('+args+'),1);'}
 ];
 for(const [args,need,want] of [
  ['3,9','tester les entrées égales','9,9'],
  ['7,8','deux valeurs positives','7,9'],
  ['8,2','diviser un entier positif par zéro','8,0'],
  ['15,5','positive integer divided by zero','15,0'],
  ['false,true','valeurs booléennes','false,false'],
  ['[2,1],1','le premier élément','[2,1],2'],
  ['null,6','conserver zéro','0,6']
 ]){
  const sample=pair(args);
  const hint=suggest(sample,'TESTS: '+need);
  assert.equal(hint.find,'return x + y;');
  assert.equal(hint.input,'pick('+want+')');
  assert.equal(hint.edge===true,want.endsWith(',0'));
  sample[1].content='assert.equal(pick('+want+'),2);\n'+sample[1].content;
  assert.equal(suggest(sample,'TESTS: '+need),null);
 }
 assert.equal(suggest(pair('7,8'),'TESTS: un montant positif et un montant négatif'),null);
 for(const args of ['3,3','next(),4','"untrusted",5','...values','obj.x,7']){
  assert.equal(suggest(pair(args),'TESTS: cas égal'),null);
 }
 for(const partial of ['return x + y;','/* return x; */','function pick(x,y){if(x)return x;return y;}',
   'export function other(x,y){return x + y;}','export async function pick(x,y){return x + y;}']){
  const visible=pair('3,9');
  visible[0].content=partial;
  assert.equal(suggest(visible,'TESTS: cas égal'),null);
 }
 const args=pairedFiles();
 args.approvedPlan='TESTS: deux nombres positifs';
 const first=createMax2LocalMentorRequest(args);
 assert.match(first.prompt,/Trace add\(1,1\)/);
 assert.doesNotMatch(first.prompt,/add\(1,1\),/);
 assert.ok(first.prompt.includes(args.approvedPlan));
 const second=createMax2LocalMentorRequest({...args,feedback:'REGRESSION'});
 assert.notEqual(first.prompt,second.prompt);
 assert.ok(second.prompt.includes('add(1,1)'));
 const near={...args,goal:'x'.repeat(1901-Buffer.byteLength(first.prompt)+Buffer.byteLength(args.goal))};
 const fallback=createMax2LocalMentorRequest(near);
 assert.ok(Buffer.byteLength(fallback.prompt)<=1900);
 assert.ok(fallback.prompt.includes(near.goal)&&fallback.prompt.includes(near.approvedPlan));
 assert.ok(near.visibleFiles.every(f=>fallback.prompt.includes(f.content)));
});

test('edge cases are scoped to the reviewed operation and do not supply an expected result',async()=>{
 const {suggestRegressionInput:suggest}=await import('../../src/learning/max2-regression.js');
 const example=expr=>[{content:'export function parsePart(text){return '+expr+';}'},
  {content:"assert.equal(parsePart('start'),'start');"}];
 const plan='CHANGEMENTS: prendre le dernier élément\nTESTS: plusieurs éléments';
 for(const separator of ['.',':','-','/']){
  const code="text.split('"+separator+"')[0]";
  const sample=example(code);
  const hint=suggest(sample,plan);
  assert.equal(hint.input,"parsePart('a"+separator+"b"+separator+"c')");
  assert.equal(hint.lastPart,true);
  assert.equal(hint.find,'return '+code+';');
  assert.equal(suggest(sample,'TESTS: vérifier le premier élément'),null);
 }
 for(const expr of ["text.slice(1)[0]","other.split('.')[0]","text.split(delimiter)[0]","text.split('unsafe')[0]"])
  assert.equal(suggest(example(expr),plan),null);
 const invalid=[{content:'export function parseIndex(s){return Number.parseInt(s,10);}'},
  {content:"assert.equal(parseIndex('75'),75);"}];
 assert.deepEqual(suggest(invalid,'TESTS: entrée invalide'),{find:'return Number.parseInt(s,10);',input:"parseIndex('abc')",edge:true});
});

test('concurrent reviews preserve the exact line endings and isolate test insertions',async()=>{
 await Promise.all(Array.from({length:24},async(_,index)=>{
  const args=pairedFiles();
  const newline=index%2?'\n':'\r\n';
  for(const [i,file] of args.inspectedFiles.entries()){
   file.content=file.content.replaceAll('\n',newline);
   args.visibleFiles[i].content=file.content.split('\n')[1];
  }
  const request=createMax2LocalMentorRequest(args);
  const add='assert.equal(add('+index+',2),'+(index+2)+');';
  const result=await validate(request,{...valid,add});
  const old=args.inspectedFiles[1].content;
  assert.equal(result.changes[1].content,old.replace('// unchanged',add+newline+'// unchanged'));
  assert.equal(request.files[1].content,old);
 }));
});

test('the local coder learns to preserve the public API after a removed export or class member',async()=>{
 const {coderIssueForError}=await import('../../src/learning/max2-coder-feedback.js');
 const args=pairedFiles(), first=createMax2LocalMentorRequest(args);
 let issue;
 try{
  await validate(first,{...valid,find:'function add(',replace:'function renamed('});
 }catch(error){
  assert.equal(error.code,'MENTOR_EXPORT_CONTRACT_REMOVED');
  issue=coderIssueForError(error);
 }
 assert.equal(issue,'API');
 const next=createMax2LocalMentorRequest({...args,feedback:issue});
 assert.match(next.prompt,/public API|function signatures/);
 assert.ok(next.prompt.includes('{"find":"return a-b;"'));
 assert.ok(!next.prompt.includes('renamed')&&!next.prompt.includes('hidden'));
 assert.equal((await validate(next,valid)).changes.length,2);
 await assert.rejects(validate(next,{...valid,find:'function add(',replace:'function renamed('}),{code:'MENTOR_EXPORT_CONTRACT_REMOVED'});
});

test('a removed public class method is rejected before and after using its typed hint',async()=>{
 const {coderIssueForError}=await import('../../src/learning/max2-coder-feedback.js');
 const args=pairedFiles();
 for(const pair of [args.inspectedFiles,args.visibleFiles]){
  pair[0].content=pair[0].content.replace('export function add(a,b){return a-b;}',
   'export class Sum {static add(a,b){return a-b;}}');
  pair[1].content=pair[1].content.replace('add(', 'Sum.add(');
 }
 const add='assert.equal(Sum.add(1,2),3);';
 const invalid={find:'static add(',replace:'static other(',add};
 await assert.rejects(validate(createMax2LocalMentorRequest(args),invalid),error=>
  error.code==='MENTOR_CLASS_CONTRACT_REMOVED'&&coderIssueForError(error)==='API');
 const retry=createMax2LocalMentorRequest({...args,feedback:'API'});
 assert.ok(retry.prompt.includes('{"find":"return a-b;"'));
 await assert.rejects(validate(retry,invalid),{code:'MENTOR_CLASS_CONTRACT_REMOVED'});
 assert.equal((await validate(retry,{...valid,add})).changes.length,2);
});

test('API guidance only varies an unambiguous instant in the approved test plan',async()=>{
 const {reviewedReturn}=await import('../../src/learning/max2-regression.js');
 const code='export function active(date){return date.getUTCSeconds() === 0;}';
 const plan='TESTS: un instant au milieu de la minute 29 à 06h UTC';
 const check="assert.equal(active(new Date('2026-10-24T06:29:00Z')), true);";
 const extract=(test,approved=plan,source=code)=>reviewedReturn([{content:source},{content:test}],approved);
 const input="active(new Date('2026-10-24T06:29:30Z'))";
 assert.deepEqual(extract(check),{find:'return date.getUTCSeconds() === 0;',input});
 assert.equal(extract(check.replace('equal','strictEqual'),'TESTS: mid-minute').input,input);
 assert.equal(extract(check.replace('06:29','12:29')+'\n'+check).input,input);
 for(const time of ['06:29','6h29','06 h 29']){
  const scenario='TESTS: au milieu de la minute à '+time+' UTC';
  assert.equal(extract(check,scenario).input,input);
  assert.equal(extract(check.replace('06:29','12:29'),scenario).input,null,time);
  assert.equal(extract(check.replace('06:29','06:17'),scenario).input,null,time);
 }
 for(const spec of ['06:29 et 07:29','6h et 12h','06:29:10','07:29','06h17','29 à 06:17']){
  assert.equal(extract(check,'TESTS: milieu de la minute '+spec).input,null,spec);
 }
 for(const invalid of [
  check.replace('active','other'),check.replace('true','false'),check.replace('06:29','07:29'),
  check.replace('06:29','06:30'),check.replace('10-24','02-30'),check.replace('00Z','30Z'),
  check+'\n'+check.replace('00Z','30Z'),check+'\n'+check.replace('10-24','10-25'),
  check.replace('new Date','convert'),check.replace('00Z','00+01:00'),'// '+check,'not a statement'
 ])assert.equal(extract(invalid).input,null,invalid);
 assert.equal(extract(check,'CHANGEMENTS: milieu de la minute\nTESTS: horaires').input,null);
 assert.equal(extract(check,'TESTS: normal\nRISQUES: middle of the minute').input,null);
 for(const source of [code+'\n'+code.replace('active','other'),code.replace('return','if(date)return'),
  code.replace('return ','return\n'),code.replace('return ','return /* private */ '),
  'export class A { a(){return 1;} b(){return 2;} }', 'return true;', '// '+code]){
  assert.equal(extract(check,plan,source),null,source);
 }
 const args=pairedFiles();
 for(const pair of [args.inspectedFiles,args.visibleFiles]){
  pair[0].content=pair[0].content.replace('export function add(a,b){return a-b;}',code);
  pair[1].content=pair[1].content.replace('assert.equal(add(0,0),0);',check);
 }
 const request=createMax2LocalMentorRequest({...args,feedback:'API',approvedPlan:plan});
 assert.ok(request.prompt.includes(input));
 assert.ok(!request.prompt.includes(input+', true')&&!request.prompt.includes(input+', false'));
 assert.ok(request.prompt.includes(plan)&&request.prompt.includes(check));
 assert.ok(Buffer.byteLength(request.prompt)<=1900);
});
