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

const modeCode="export function label({ready=false,empty=false}={}){\n if(ready)return 'BAD';\n if(empty)return 'IDLE';\n return 'WAIT';\n}";
const modeTest="assert.equal(label({ready:false,empty:true}), 'IDLE');";
function statusRetry({code=modeCode,test=modeTest,task='Si ready vaut true, renvoyer OK.',version=6,
 spec='TESTS: cas direct pour ready',feedback='REGRESSION'}={}){
 return localEditPrompt(task,spec,[{path:'src/status.js',content:code,startLine:1,endLine:5},
  {path:'tests/status.test.mjs',content:test,startLine:1,endLine:1}],feedback,version);
}
test('a direct flag retry uses the first reviewed guard and a single new input',()=>{
 for(const args of [{},{feedback:'SEARCH'},{spec:'TESTS: cas limite'},
  {task:'When ready is true, return OK.',spec:'TESTS: test ready'}]){
  const text=statusRetry(args);
  assert.match(text,/testing label\(\{ready: true\}\)/);
  assert.deepEqual(JSON.parse(text.split('\n').at(-1)),{find:"return 'BAD';",replace:'return ...;',add:'assert.equal(label({ready: true}), ...);'});
  assert.doesNotMatch(text,/return 'OK'|, 'OK'/);
  assert.ok(Buffer.byteLength(text)<=1900);
 }
});
test('an unrelated, ambiguous, negated or previously covered branch cannot seed an edit',()=>{
 for(const args of [{version:5},{feedback:'FORMAT'},{spec:'TESTS: conserver le cas de empty'},
  {task:'Si ready vaut false, répondre OK.'},{task:'Si ready vaut true, ne pas renvoyer OK.'},
  {task:'Si ready vaut true et empty vaut false.'},{task:'Si ready vaut true et empty est absent.'},{task:'If other is true, return OK.'},
  {test:modeTest.replace('label','other')},{test:modeTest.replace('false','true')},
  {test:modeTest.replace('false','get()')},{test:modeTest.replace('ready:false','...args')},
  {test:"assert.equal(label({ready:true}), 'OK');\n"+modeTest},
  {code:modeCode.replace('if(ready)','if(empty)')},{code:modeCode.replace('ready=false','ready:alias=false')},
  {code:modeCode.replace("'BAD'",'read()')},{code:modeCode.replace("'WAIT'","'BAD'")},
  {code:modeCode.replace('if(ready)','if(!ready)')},{code:modeCode.replace('if(ready)','if(ready && empty)')},
  {code:modeCode.replace('function','async function')},{code:modeCode.slice(0,-1)},{code:modeCode+'// ignored'}]){
  assert.ok(!statusRetry(args).includes('testing label('),JSON.stringify(args));
 }
});

test('copying the flag example unchanged cannot produce a valid proposal',async()=>{
 const files=[{path:'src/status.js',content:modeCode},{path:'tests/status.test.mjs',content:modeTest}];
 const request=createMax2LocalMentorRequest({goal:'Si ready vaut true, renvoyer OK.',approvedPlan:'TESTS: cas direct pour ready',
  planningVersion:6,promptVersion:2,feedback:'REGRESSION',inspectedFiles:files,allowedPaths:files.map(f=>f.path),
  visibleFiles:files.map(f=>({...f,startLine:1,endLine:f.content.split('\n').length}))});
 const raw=request.prompt.split('\n').at(-1);
 const run=raw=>validateMax2MentorResponse({raw,request,pathExists:async()=>true});
 await assert.rejects(run(raw),{code:'MENTOR_CODE_SYNTAX_INVALID'});
 const proposal=await run(raw.replaceAll('...',"'OK'"));
 assert.equal(proposal.changes[0].content,modeCode.replace("'BAD'","'OK'"));
 assert.equal(proposal.changes[1].content,modeTest+"\nassert.equal(label({ready: true}), 'OK');");
});

const routeCode = [
  "export function phase({stopped=false,ready=true,busy=false}={}){",
  " if(stopped)return 'STOP';",
  " if(!ready)return 'OFF';",
  " return busy ? 'RUN' : 'OLD';",
  "}",
].join('\n');
const alternative = "assert.equal(phase({stopped:false,busy:true}), 'RUN');";
const guided = (flag, state, overrides={}) => statusRetry({
  code:routeCode,test:alternative,task:'Si '+flag+' vaut '+state+', retourner NEW.',
  spec:'TESTS: cas limite',...overrides,
});

test('a fresh boolean case follows the reviewed default path through preceding guards', () => {
  for (const [flag,state,check,find,replace] of [
    ['ready',false,alternative,"return 'OFF';","return ...;"],
    ['busy',false,alternative,"return busy ? 'RUN' : 'OLD';","return busy ? 'RUN' : ...;"],
    ['busy',true,"assert.equal(phase({busy:false}), 'OLD');","return busy ? 'RUN' : 'OLD';","return busy ? ... : 'OLD';"],
  ]) {
    const text = guided(flag,state,{test:check});
    assert.deepEqual(JSON.parse(text.split('\n').at(-1)),{
      find,replace,add:'assert.equal(phase({'+flag+': '+state+'}), ...);',
    });
    assert.ok(text.includes(routeCode)&&text.includes(check)&&Buffer.byteLength(text)<=1900);
    assert.doesNotMatch(text,/return 'NEW'|, 'NEW'/);
  }
  // A prior example can explicitly exit early, leaving the default branch uncovered.
  const text=guided('busy',false,{test:"assert.equal(phase({ready:false}), 'OFF');",feedback:'FORMAT'});
  assert.ok(text.includes('phase({busy: false})'));
});

test('a retry cannot assume a hidden default, a side effect or a second condition', () => {
  for (const o of [
    {code:routeCode.replace('stopped=false','stopped=true')},
    {code:routeCode.replace('ready=true','ready=read()')},
    {code:routeCode.replace('!ready','ready && busy')},
    {code:routeCode.replace("return 'OFF';","return external();")},
    {code:routeCode.replace("return busy","ready=false; return busy")},
    {code:routeCode.replace("return busy","return other")},
    {code:routeCode.replace("return busy","return !busy")},
    {test:"assert.equal(phase({}), 'OLD');"},
    {test:"assert.equal(phase({busy:true}), 'WRONG');"},
    {test:"assert.equal(phase({busy:read()}), 'RUN');"},
    {task:'Si busy vaut false ou ready vaut true, retourner NEW.'},
    {task:'Si busy vaut false, ne jamais retourner NEW.'},
    {version:5},
  ]) assert.ok(!guided('busy',false,o).includes('testing phase('),JSON.stringify(o));
});

test('a local status assertion must detect the old answer and agree with the new one',async()=>{
  const files=[{path:'src/status.js',content:routeCode},{path:'tests/status.test.mjs',content:alternative}];
  const request=createMax2LocalMentorRequest({goal:'Si busy vaut false, retourner NEW.',approvedPlan:'TESTS: cas limite',
    planningVersion:6,promptVersion:2,feedback:'REGRESSION',inspectedFiles:files,allowedPaths:files.map(f=>f.path),
    visibleFiles:files.map(f=>({...f,startLine:1,endLine:f.content.split('\n').length}))});
  const run=(find,replace,add)=>validateMax2MentorResponse({raw:JSON.stringify({find,replace,add}),request,pathExists:async()=>true});
  for (const [find,replace,add] of [
    ['busy=false','busy=true',"assert.equal(phase({stopped:false,busy:false}), 'RUN');"],
    ["'OLD'","'NEW'","assert.equal(phase({busy:false}), 'OTHER');"],
    ["'OLD'","'NEW'","assert.equal(phase({ready:false}), 'OFF');"],
    ["'OLD'","'NEW'","assert.equal(phase({busy:false,stopped:true}), 'NEW');"],
  ]) await assert.rejects(run(find,replace,add),{code:'MENTOR_ADDITIVE_TEST_REQUIRED'});
  const answer=await run("'OLD'","'NEW'","assert.equal(phase({busy:false}), 'NEW');");
  assert.equal(answer.changes[0].content,routeCode.replace("'OLD'","'NEW'"));
});

test('a formatting retry can repeat one explicit status as data without writing the answer',()=>{
  const cue='Si busy vaut false, le résultat exact doit être AVAILABLE.';
  const check=value=>guided('busy',false,{task:value,feedback:'FORMAT'});
  const text=check(cue);
  assert.ok(text.includes('Requested new status: AVAILABLE.'));
  const template=JSON.parse(text.split('\n').at(-1));
  assert.ok(!JSON.stringify(template).includes('AVAILABLE'));
  assert.ok(template.add.endsWith(', ...);'));
  for(const value of [cue+' L’autre doit être SECOND.',cue.replace('AVAILABLE.','AVAILABLE()'),
    cue.replace('AVAILABLE.','invoke.'),cue.replace('AVAILABLE.','A'.repeat(60)+'.')])
    assert.ok(!check(value).includes('Requested new status:'));
});
