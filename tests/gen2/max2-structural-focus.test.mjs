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
   assert.match(code.content,/function inferPresentationMode\(/);
   assert.match(checks.content,/assert\.equal\(inferPresentationMode\(/);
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
