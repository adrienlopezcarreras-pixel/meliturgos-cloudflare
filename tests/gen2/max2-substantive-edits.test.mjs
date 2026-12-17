import test from 'node:test';
import assert from 'node:assert/strict';
import {createMax2LocalMentorRequest, validateMax2MentorResponse} from '../../src/learning/mentor-engine.js';
import {assertMentorCodeContract} from '../../src/learning/mentor-code-contract.js';
import {coderIssueForError} from '../../src/learning/max2-coder-feedback.js';

const source='export function add(a,b){return a-b;}';
const assertion='assert.equal(add(1,2),3);';
const valid={find:'return a-b;',replace:'return a+b;',add:assertion};
function review(code=source){
 const inspectedFiles=[{path:'src/fixture.js',content:code},
  {path:'tests/fixture.test.mjs',content:'assert.equal(add(0,0),0);'}];
 return createMax2LocalMentorRequest({
  goal:'Additionner deux nombres',approvedPlan:'TESTS: deux valeurs positives',
  promptVersion:2,inspectedFiles,allowedPaths:inspectedFiles.map(f=>f.path),
  visibleFiles:inspectedFiles.map(f=>({...f,startLine:1,endLine:1}))
 });
}
const check=(edit,request=review())=>validateMax2MentorResponse({raw:JSON.stringify({...valid,...edit}),request,pathExists:async()=>true});

test('a formatting-only change cannot count as a local implementation',async()=>{
 for(const replace of ['return a - b;','return (a-b);','return a-b; /* updated */','return a-b; // updated\n','return a-b','return a - b;;']){
  await assert.rejects(check({replace}),error=>error.code==='MENTOR_IMPLEMENTATION_REQUIRED'&&coderIssueForError(error)==='NO_CHANGE',replace);
 }
 const before="export const label = 'one';";
 await assert.rejects(check({find:"'one'",replace:'"one"'},review(before)),{code:'MENTOR_IMPLEMENTATION_REQUIRED'});
 for(const [code,find,replace] of [[before,"'one'","'two'"],[source,'a-b','a+b'],
   ['export const a=1n;','1n','2n'],['export const p=/add/i;','/add/i','/add/g']]){
  assert.equal((await check({find,replace},review(code))).changes[0].content,code.replace(find,replace));
 }
});

test('paired edits preserve callable exports, aliases, defaults and methods',async()=>{
 const functions=[
  [source,'export const add=3;'],[source,source.replace('a,b','a')],
  [source,source.replace('function','async function')],[source,source.replace('function','function*')],
  ['export const add=(a,b)=>a-b;','export const add=()=>1;'],
  ['function sum(a,b){return a-b;} export {sum as add};','const sum=7; export {sum as add};'],
  ['export default function(a,b){return a-b;}','export default 1;'],
  ['const sum=(a,b)=>a-b; export default sum;','const sum=(a)=>a; export default sum;'],
  ['export function add(a,b=0){return a-b;}','export function add(a,b){return a+b;}']
 ];
 for(const [find,replace] of functions)await assert.rejects(check({find,replace},review(find)),{code:'MENTOR_EXPORT_CONTRACT_REMOVED'},find);
 const classes=[
  ['export class A {sum(a,b){return a-b;}}','export class A {sum(a){return a;}}'],
  ['export default class {sum(a,b){return a-b;}}','export default class {}'],
  ['class C {static sum(a,b){return a-b;}} export {C as A};','class C {sum(a,b){return a+b;}} export {C as A};'],
  ['export const A=class {sum=(a,b)=>a-b;};','export const A=class {sum=3;};'],
  ['export class A {async sum(){return 1;}}','export class A {sum(){return 2;}}']
 ];
 for(const [find,replace] of classes)await assert.rejects(check({find,replace},review(find)),{code:'MENTOR_CLASS_CONTRACT_REMOVED'},find);
 for(const replace of ['export function add(x,y){return x+y;}', 'export function add(a,b,c=0){return a+b+c;}']){
  assert.equal((await check({find:source,replace})).changes[0].content,replace);
 }
 // These stricter rules apply to the paired local format only.
 assert.doesNotThrow(()=>assertMentorCodeContract('src/fixture.js',source,'export function add(a){return a;}'));
});

test('the assertion must observe a value, independently of messages and formatting',async()=>{
 for(const add of [
  'assert.equal(1+2,3);','assert.equal(true,true,add(1,2));','assert.ok(()=>add(1,2));',
  'assert.equal(add(1,2), add(1, 2));','assert.ok(add(1,2) === add(1, 2));',
  'assert.deepEqual({n:1},{n:1});','assert.ok([add(1,2)]);','assert.ok({value:add(1,2)});',
  'assert.equal(Math.max(1,2),2);','assert.doesNotThrow(()=>Math.abs(-1));',
  'assert.ok(add(1,2) || true);','assert.ok(add(1,2) && false);',
  'assert.ok(true || add(1,2));','assert.ok("passed",add(1,2));','assert.throws(()=>{});',
  'assert.doesNotThrow(()=>42);','assert.match("literal",/lit/);','assert.ok(1, "x", "y");'
 ])await assert.rejects(check({add}),error=>error.code==='MENTOR_ADDITIVE_TEST_REQUIRED'&&coderIssueForError(error)==='REGRESSION',add);
 for(const add of [assertion,'assert.ok(add(1,2) === 3);','assert.notStrictEqual(add(1,2),add(2,3));',
  'assert.deepStrictEqual({n:add(1,2)},{n:3});','assert.equal([add(1,2)][0],3);',
  'assert.throws(()=>add(null,1),TypeError);','assert.doesNotThrow(()=>{ add(3,4); });',
  'assert.match(String(add(1,2)),/3/);','assert.ok(Number.isFinite(add(1,2)));']){
  const r=await check({add});
  assert.equal(r.changes[1].content,'assert.equal(add(0,0),0);\n'+add);
 }
});
