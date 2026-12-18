import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {currentRoadmap} from '../../src/evolution/autonomy-supervisor.js';
import {roadmapCodeMissionGoal,roadmapCodeMissionContext} from '../../src/evolution/roadmap-code-missions.js';
import {ROADMAP_CODE_CONTRACTS} from '../../src/roadmap/roadmap-code-contracts.js';
import {initialLocalContract,selectLocalCodeFocus} from '../../src/evolution/max2-roadmap-focus.js';
import {inspectMax2LocalFocus} from '../../src/evolution/max2-local-focus.js';
import {regressionAnchors} from '../../src/learning/max2-regression.js';

const candidateSha='b'.repeat(40);
const items=currentRoadmap().filter(m=>Object.hasOwn(ROADMAP_CODE_CONTRACTS,m.id));
const jobFor=item=>({goal:roadmapCodeMissionGoal(item),requested_by:'mel-autonomy',result_json:{},
 optional_context:{roadmap_id:item.id,...roadmapCodeMissionContext(item)}});
const opts={sourceType:'module',ecmaVersion:'latest',allowReturnOutsideFunction:true,allowSuperOutsideMethod:true};

test('the reviewed pair contains complete JavaScript statements on every current development contract',async()=>{
 assert.ok(items.length>0);
 const broken=[];
 for(const item of items){
  const job=jobFor(item),contract=initialLocalContract(job);
  const files=[...contract.code_paths,...contract.test_paths].map(path=>({path,content:readFileSync(path,'utf8')}));
  const focus=await selectLocalCodeFocus({job,candidateSha,files});
  assert.ok(focus,item.id);
  const [code,checks]=await inspectMax2LocalFocus(focus,files);
  for(const f of [code,checks]){
   try{
    const tree=parse(f.content,opts);
    assert.ok(tree.body.some(n=>n.type!=='EmptyStatement'&&n.type!=='ImportDeclaration'));
   }catch{broken.push(item.id+' '+f.path);}
  }
  if(item.id==='MEL-CHAT-07'){
   assert.match(code.content,/function latestUserCorrection\(/);
   assert.match(checks.content,/assert\.equal\(q\.latestUserCorrection\(/);
  }
  const full=files.find(f=>f.path===checks.path);
  assert.ok(regressionAnchors(full.content).some(row=>row.startLine>=checks.startLine&&row.endLine<=checks.endLine),item.id);
 }
 assert.deepEqual(broken,[]);
});

test('selection preserves a short function, a multiline assertion and CRLF irrespective of read order',async()=>{
 const job=jobFor(items[0]),{code_paths:[source],test_paths:[test]}=initialLocalContract(job);
 const snippet='export function actionsRelayDecision(up){\r\n  return !up;\r\n}';
 const check='assert.equal(\r\n  actionsRelayDecision(true),\r\n  false\r\n);';
 const files=[{path:source,content:'const example = "actionsRelayDecision";\r\n'+snippet+'\r\n// tail'},
  {path:test,content:"test('relay',()=>{\r\n"+check+'\r\n});'}];
 const selected=await selectLocalCodeFocus({job,candidateSha,files});
 assert.ok(selected);
 assert.deepEqual(await selectLocalCodeFocus({job,candidateSha,files:[...files].reverse()}),selected);
 const [code,checks]=await inspectMax2LocalFocus(selected,files);
 assert.ok(code.content.includes(snippet));
 assert.ok(checks.content.includes(check));
 assert.doesNotMatch(checks.content,/test\('relay'/);
});

test('a named goal links the matching helper and its assertion without unrelated earlier checks',async()=>{
 const job=jobFor(items.find(i=>i.id==='MEL-AUDIT-07'));
 job.goal='Pour un code de constat inconnu, repairJobFor doit renvoyer null. Conserver le job connu.';
 const {code_paths:[source],test_paths:[test]}=initialLocalContract(job);
 const files=[{path:source,content:readFileSync(source,'utf8')},{path:test,content:readFileSync(test,'utf8')}];
 const selected=await selectLocalCodeFocus({job,candidateSha,files});
 const [code,checks]=await inspectMax2LocalFocus(selected,files);
 assert.match(code.content,/function repairJobFor\(/);
 assert.match(checks.content,/assert\.equal\(repairJobFor\(/);
 assert.equal(regressionAnchors(checks.content).length,1);
});

async function actualFocus(id,goal){
 const job=jobFor(items.find(i=>i.id===id));
 if(goal)job.goal=goal;
 const contract=initialLocalContract(job);
 const files=[...contract.code_paths,...contract.test_paths].map(path=>({path,content:readFileSync(path,'utf8')}));
 const selected=await selectLocalCodeFocus({job,candidateSha,files});
 return inspectMax2LocalFocus(selected,files);
}

test('missions sharing a suite prefer their own regression over incidental vocabulary',async()=>{
 const [source,domain]=await actualFocus('MEL-AUDIT-03');
 const [,core]=await actualFocus('MEL-AUDIT-05');
 assert.match(domain.content,/CHAT_OFF_TOPIC_ANSWERS.*WATCH_STALLED.*WORK_CYCLES_INTERRUPTED/);
 assert.match(source.content,/auditChat\(/);
 assert.match(source.content,/auditWork\(/);
 assert.equal(core.path,domain.path);
 assert.notEqual(core.excerptSha256,domain.excerptSha256);
 assert.match(core.content,/auditCore\(/);
 assert.match(core.content,/MEMORY_UNCONSOLIDATED.*BACKUP_STALE/);
 const [search,query]=await actualFocus('MEL-CHAT-05');
 assert.match(query.content,/await reader\.search\(/);
 assert.match(query.content,/result\.symbol_query/);
 assert.match(search.content,/sourceRelevance\(/);
 const [recommendation,linked]=await actualFocus('MEL-COUNCIL-OPS-02');
 assert.match(linked.content,/councilRecommendationRequest\(/);
 assert.match(recommendation.content,/recommendation|parent_id/);
});

test('a specific presentation goal still links the named helper and its own regression',async()=>{
 const [code,checks]=await actualFocus('MEL-CHAT-07','Corriger inferPresentationMode pour la présentation structurée.');
 assert.match(code.content,/function inferPresentationMode\(/);
 assert.match(checks.content,/assert\.equal\(inferPresentationMode\(/);
});

test('only the exact contract label on a runnable test can guide the reviewed selection',async()=>{
 const job=jobFor(items.find(i=>i.id==='MEL-LIFE-01'));
 const {code_paths:[source],test_paths:[test]}=initialLocalContract(job);
 const code='export function actionsRelayDecision(x){return !x;}\nexport function selectedRoute(x){return x;}';
 const check='  assert.equal(selectedRoute(1),1);';
 for(const label of ["test('MEL-LIFE-01: route',()=>{","// MEL-LIFE-01: route\r\n// more detail\r\ntest('route',()=>{"]){
  const suite=[
   "test('MEL-LIFE-010 unrelated',()=>{","  assert.equal(actionsRelayDecision(true),false);","});",
   "test.skip('MEL-LIFE-01',()=>{","  assert.equal(actionsRelayDecision(1),false);","});",
   "test('other',()=>{","  const example = 'MEL-LIFE-01';","  assert.equal(actionsRelayDecision(2),false);","});",
   label,check,"});",
   "test('adjacent',()=>{","  assert.equal(actionsRelayDecision(3),false);","});"
  ].join('\r\n');
  const files=[{path:source,content:code},{path:test,content:suite}];
  const selected=await selectLocalCodeFocus({job,candidateSha,files});
  const [helper,assertion]=await inspectMax2LocalFocus(selected,files);
  assert.match(helper.content,/function selectedRoute\(/);
  assert.equal(assertion.content,check+'\r');
  const targeted={...job,goal:'Corriger actionsRelayDecision pour le relais.'};
  const explicit=await selectLocalCodeFocus({job:targeted,candidateSha,files});
  const [requested,regression]=await inspectMax2LocalFocus(explicit,files);
  assert.match(requested.content,/function actionsRelayDecision\(/);
  assert.match(regression.content,/assert\.equal\(actionsRelayDecision\(/);
  assert.deepEqual(await selectLocalCodeFocus({job,candidateSha,files:[...files].reverse()}),selected);
 }
});
