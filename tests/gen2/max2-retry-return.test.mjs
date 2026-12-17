import test from 'node:test';
import assert from 'node:assert/strict';
import {createMax2LocalMentorRequest,validateMax2MentorResponse} from '../../src/learning/mentor-engine.js';
import {coderIssueForError} from '../../src/learning/max2-coder-feedback.js';
import {localEditPrompt} from '../../src/evolution/max2-local-focus.js';

const source="export function jobFor(rows = {}, id = '') {\n  return rows?.[String(id)]?.job || 0;\n}";
const check="assert.equal(jobFor(history.rows, 'known'), 'active');";
const goal='Pour une clé inconnue renvoyer null.';
const plan='DECISION: IMPLEMENT\nTESTS: cas limite';
const edit=({code=source,test=check,task=goal,feedback='REGRESSION',spec=plan}={})=>{
 const visible=[{path:'src/history.js',content:code,startLine:2,endLine:4},
  {path:'tests/history.test.mjs',content:test,startLine:9,endLine:9}];
 return localEditPrompt(task,spec,visible,feedback);
};
const input="jobFor({}, 'missing')";

test('after a rejected example, guide a fresh lookup using only the reviewed declaration and assertion',()=>{
 for(const feedback of ['REGRESSION','SEARCH']){
  const prompt=edit({feedback});
  assert.ok(prompt.includes(input));
  assert.ok(prompt.includes(source)&&prompt.includes(check)&&prompt.includes(plan));
  assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)),{find:'return rows?.[String(id)]?.job || 0;',replace:'...',add:'...'});
  assert.ok(!prompt.includes('assert.equal('+input));
 }
 const plain=edit({task:'Missing key returns null',code:'export function jobFor(map,key){return map[key] ?? 0;}',test:"assert.strictEqual(jobFor({a:3}, 'a'),3);"});
 assert.ok(plain.includes(input));
});

test('keep the ordinary request for other goals, signatures, operations and repeated inputs',()=>{
 for(const args of [
  {task:'Changer le format.'},{task:'Keep new keys.'},{spec:''},{feedback:'FORMAT'},{feedback:'NO_CHANGE'},
  {code:source.replace('String(id)','other(id)')},{code:source.replace('id =','key =')},
  {code:source.replace('rows?.','cache?.')},{code:source.replace(' = {}',' = []')},
  {code:source.replace('function','async function')},{code:source.replace('return','inspect(); return')},
  {code:source.replace('||','&&')},{code:source.replace('String(id)','id + suffix')},
  {code:'/* return fake; */\n'+source},{code:source.slice(0,-1)},
  {test:check.replace('jobFor','lookup')},{test:check.replace("'known'",'getKey()')},
  {test:'assert.equal(jobFor({}, "missing"), null);\n'+check},{test:'assert.equal('},
  {test:check.replace('history.rows','[]')},{test:check.replace('history.rows','getRows()')}
 ])assert.ok(!edit(args).includes('testing '+input),JSON.stringify(args));
});

test('the validator refuses replay after the hint and inserts only the additional assertion',async()=>{
 const files=[{path:'src/history.js',content:source},{path:'tests/history.test.mjs',content:check}];
 const request=feedback=>createMax2LocalMentorRequest({goal,approvedPlan:plan,promptVersion:2,feedback,
  allowedPaths:files.map(f=>f.path),inspectedFiles:files,visibleFiles:files.map(f=>({...f,startLine:1,endLine:f.content.split('\n').length}))});
 const find='return rows?.[String(id)]?.job || 0;';
 const run=(request,add)=>validateMax2MentorResponse({request,pathExists:async()=>true,
  raw:JSON.stringify({find,replace:find.replace('|| 0','|| null'),add})});
 const first=request();
 assert.ok(!first.prompt.includes(input));
 let feedback;
 await assert.rejects(run(first,check),e=>{
  feedback=coderIssueForError(e);
  return e.code==='MENTOR_ADDITIVE_TEST_REQUIRED'&&feedback==='REGRESSION';
 });
 const retry=request(feedback);
 assert.ok(retry.prompt.includes(input));
 assert.equal(retry.executionPolicy,'LOCAL_ONLY');
 await assert.rejects(run(retry,check),{code:'MENTOR_ADDITIVE_TEST_REQUIRED'});
 const add="assert.equal(jobFor({}, 'missing'), null);";
 const {changes}=await run(retry,add);
 assert.equal(changes[0].content,source.replace('|| 0','|| null'));
 assert.equal(changes[1].content,check+'\n'+add);
});

test('a hint cannot displace a single reviewed byte from a full UTF-8 request',()=>{
 const padding='é'.repeat(Math.floor((1900-Buffer.byteLength(edit({task:goal+' '})))/2));
 const task=goal+' '+padding+'é';
 const prompt=edit({task});
 assert.ok(prompt.includes(task)&&prompt.includes(plan)&&prompt.includes(source)&&prompt.includes(check));
 assert.ok(!prompt.includes(input));
 assert.ok(Buffer.byteLength(prompt)<=1900);
});
