import test from 'node:test';
import assert from 'node:assert/strict';
import {createMax2LocalMentorRequest,validateMax2MentorResponse} from '../../src/learning/mentor-engine.js';
import {coderIssueForError} from '../../src/learning/max2-coder-feedback.js';
import {BOOTSTRAP_CORRECTIONS} from '../../src/learning/bootstrap-corrections.js';
import {validateAgentExperience} from '../../src/learning/agent-xp-protocol.js';

test('the local coder learns which strict comparison to check',()=>{
 const lessons=BOOTSTRAP_CORRECTIONS.filter(row=>row.id==='codex-max2-strict-comparison-semantics-20261218');
 assert.equal(lessons.length,1);
 assert.equal(validateAgentExperience(lessons[0]).ok,true);
 assert.equal(lessons[0].validated,true);
});

async function attempt(from,to,example,extra,{module='../src/calc.js',params='a,b',setup='',property=false,method=property?'assert.ok':'assert.equal',exampleMethod='assert.equal'}={}){
 const line=exampleMethod+'(calc('+example+');';
 const code='export function calc('+params+'){return '+from+';}';
 const suite="import assert from 'node:assert/strict';\nimport {calc} from '"+module+"';\n"+line;
 const inspectedFiles=[{path:'src/calc.js',content:setup+code},{path:'tests/calc.test.mjs',content:suite}];
 const visibleFiles=[{...inspectedFiles[0],content:code,startLine:setup?2:1,endLine:setup?2:1},
  {...inspectedFiles[1],content:line,startLine:3,endLine:3}];
 const request=createMax2LocalMentorRequest({goal:'Corriger le calcul.',approvedPlan:'TESTS: cas limite',planningVersion:6,
  promptVersion:2,inspectedFiles,visibleFiles,allowedPaths:inspectedFiles.map(f=>f.path)});
 return validateMax2MentorResponse({request,pathExists:async()=>true,raw:JSON.stringify({
  find:'return '+from+';',replace:'return '+to+';',add:method+'(calc('+extra+');'
 })});
}
const refused=e=>e.code==='MENTOR_ADDITIVE_TEST_REQUIRED'&&coderIssueForError(e)==='REGRESSION';

test('strict primitive assertions must separate the original and proposed results in every spelling',async()=>{
 for(const method of ['assert.equal','assert.strictEqual','assert.deepEqual','assert.deepStrictEqual']){
  await assert.rejects(attempt('a-b','a+b','2,0),2','3,1),2',{method}),refused,method);
  await assert.rejects(attempt('a-b','a+b','2,0),2','3,1),7',{method}),refused,method);
  await attempt('a-b','a+b','2,0),2','3,1),4',{method});
 }
 for(const method of ['assert.notEqual','assert.notStrictEqual','assert.notDeepEqual','assert.notDeepStrictEqual']){
  await assert.rejects(attempt('a-b','a+b','2,0),2','3,1),5',{method}),refused,method);
  await assert.rejects(attempt('a-b','a+b','2,0),2','3,1),4',{method}),refused,method);
  await attempt('a-b','a+b','2,0),2','3,1),2',{method});
 }
});

test('truth checks and strict comparisons use JavaScript semantics before and after a fix',async()=>{
 for(const method of ['assert','assert.ok']){
  for(const extra of ['3,1) === 2','3,1) !== 7','3,1)','1,1) === 3','1,1) !== 2']){
   await assert.rejects(attempt('a-b','a+b','2,0),2',extra,{method}),refused,method+' '+extra);
  }
  for(const extra of ['3,1) === 4','3,1) !== 2','1,1)','1,1) > 0']){
   await attempt('a-b','a+b','2,0),2',extra,{method});
  }
  await assert.rejects(attempt('a>b','a>=b','2,0),true','3,3) === false',{method}),refused);
  await attempt('a>b','a>=b','2,0),true','3,3) === true',{method});
 }
});

test('signed zero follows the selected equality operation and unknowns remain undecided',async()=>{
 // Node strict assertions distinguish -0 from 0. The JS operator considers them equal.
 await attempt('a*b','a*b+0','2,1),2','0,-1),0',{method:'assert.deepStrictEqual'});
 await attempt('a*b','a*b+0','2,1),2','0,-1),-0',{method:'assert.notEqual'});
 await assert.rejects(attempt('a*b','a*b+0','2,1),2','0,-1) === 0',{method:'assert.ok'}),refused);
 await attempt('a-b','a+b','2,0),2','3,1) == 2',{method:'assert.ok'});
 await attempt('a-b','a+b','2,0),2','3,1),expected',{method:'assert.deepEqual'});
 await attempt('external(a,b)','other(a,b)','2,0),2','3,1)',{method:'assert'});
 await attempt('a-b','a+b','2,0),2','3,1),2',{method:'assert.deepEqual',module:'../src/other.js'});
});

test('a newly green assertion cannot conceal a previously correct primitive expectation',async()=>{
 for(const [exampleMethod,example] of [['assert.deepEqual','5,1),4'],['assert.notEqual','5,1),6'],['assert.ok','5,1) === 4'],['assert','5,1) !== 6']]){
  await assert.rejects(attempt('a-b','a+b',example,'3,1),4',{exampleMethod}),refused,exampleMethod);
 }
});

test('a plausible implementation with an impossible expectation cannot enter review',async()=>{
 await assert.rejects(attempt('a-b','Math.max(0,a-b)','10,3),7','3,10),7'),refused);
 await assert.rejects(attempt('a/60','Math.floor(a/60)','120),2','59),1',{params:'a'}),refused);
 await assert.rejects(attempt('a.length>0','a.trim().length>0',"'Ab'),true","'  '),true",{params:'a'}),refused);
 await assert.rejects(attempt('a>10?0:5','a>=10?0:5','12),0','10),5',{params:'a'}),refused);
});

test('a new literal example must separate the two implementations',async()=>{
 await assert.rejects(attempt('a-b','Math.max(0,a-b)','10,3),7','5,2),3'),refused);
 await assert.rejects(attempt('a-b','0','10,3),7','3,10),0'),refused);
 const result=await attempt('a-b','Math.max(0,a-b)','10,3),7','3,10),0');
 assert.equal(result.changes.length,2);
 await attempt('a','a*b','7,1),7','7,2),14');
});

test('a ceiling must reject both an unchanged exact multiple and a wrong new expectation',async()=>{
 const unary={params:'a'};
 await assert.rejects(attempt('a/7','Math.ceil(a/7)','21),3','0),0',unary),refused);
 await assert.rejects(attempt('a/7','Math.ceil(a/7)','21),3','1),0',unary),refused);
 await attempt('a/7','Math.ceil(a/7)','21),3','1),1',unary);
 await attempt('a/7','Math.ceil(a/7)','21),3','8),2',unary);
 // A shadowed binding is outside the static check.
 await attempt('a/7','Math.ceil(a/7)','21),3','1),0',{...unary,setup:'const Math={ceil:x=>0};\n'});
});

test('a sign check must distinguish the bug without contradicting the fixed function',async()=>{
 const property={property:true};
 await attempt('a-b','Math.max(0,a-b)','10,3),7','0,1) >= 0',property);
 await assert.rejects(attempt('a-b','Math.max(0,a-b)','10,3),7','0,1) > 0',property),refused);
 await assert.rejects(attempt('a-b','Math.max(0,a-b)','10,3),7','7,3) >= 0',property),refused);
 await assert.rejects(attempt('a-b','0','10,3),7','0,1) >= 0',property),refused);
});

test('unknown bindings or expressions stay with the execution checks and are never evaluated here',async()=>{
 await attempt('a-b','Math.max(0,a-b)','10,3),7','3,10),7',{module:'../src/other.js'});
 await attempt('a-b','Math.max(0,a-b)','10,3),7','3,10),7',{setup:'const Math={max:(x,y)=>y};\n'});
 await attempt('a-b','Math.max(0,a-b)','10,3),7','3,10),7',{params:'a,b',setup:'export const other=1;\n'});
 await attempt('a-b','unsupported(a,b)','10,3),7','3,10),7');
});

// Only one side has to establish a contradiction. An opaque expression
// is neither evidence that a test failed nor evidence that it passed.
test('an opaque replacement cannot rescue a test that was already green',async()=>{
 await assert.rejects(attempt('a-b','opaque(a,b)','10,3),7','5,2),3'),refused);
 await assert.rejects(attempt('a-b','opaque(a,b)','10,3),7','5,2) >= 0',{property:true}),refused);
 await attempt('a-b','opaque(a,b)','10,3),7','3,10),0');
});
test('a known wrong result still contradicts a new test when the original is opaque',async()=>{
 await assert.rejects(attempt('opaque(a,b)','Math.max(0,a-b)','10,3),7','3,10),7'),refused);
 await attempt('opaque(a,b)','Math.max(0,a-b)','10,3),7','3,10),0');
 await attempt('opaque(a,b)','other(a,b)','10,3),7','3,10),0');
});
test('an indeterminate new example does not hide a broken, previously green example',async()=>{
 await assert.rejects(attempt('a-b','0','10,3),7',"'3','10'),0"),refused);
 await attempt('a-b','Math.max(0,a-b)','10,3),7',"'3','10'),0");
 await attempt('a-b','0','10,3),8',"'3','10'),0");
});
test('a missing value is distinct from a falsy value and an unknown result',async()=>{
 for(const input of ['false','0','-0',"''"]){
  await attempt('a||b','a??b','null,9),9',input+',9),'+input);
  await assert.rejects(attempt('a||b','a??b','null,9),9',input+',9),9'),refused);
  await assert.rejects(attempt('a||b','a??b','null,9),9',input+',9),null'),refused);
 }
 await assert.rejects(attempt('a||b','a','null,9),9','0,9),0'),refused);
 await attempt('a||b','a??b','null,9),9','false,null),false');
 await attempt('opaque(a)??b','opaque(a)||b','null,9),9','false,9),9');
 await attempt('a&&opaque(b)','a??opaque(b)','null,9),9','null,7),7');
 await assert.rejects(attempt('a&&opaque(b)','a??opaque(b)','null,9),9','null,7),null'),refused);
 await assert.rejects(attempt('a??opaque(b)','a||opaque(b)','null,9),9','false,7),false'),refused);
});
