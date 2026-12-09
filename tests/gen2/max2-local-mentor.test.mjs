import test from 'node:test';
import assert from 'node:assert/strict';
import {createMax2LocalMentorRequest,validateMax2MentorResponse} from '../../src/learning/mentor-engine.js';
const code='src/fixture.js',reg='tests/fixture.test.mjs';
function fixture(){
 return {goal:'Return false',approvedPlan:'Change the boolean and assert false in regression.',
  inspectedFiles:[{path:code,content:'export function actual(){return true;}\n'},
   {path:reg,content:'import test from "node:test"; import assert from "node:assert/strict"; import { actual } from "../src/fixture.js"; test("value",()=>assert.equal(actual(),true));\n'}],
  allowedPaths:[code,reg]};
}
test('local coder keeps exact small source and approval; no partial or out-of-scope source',()=>{
 const f=fixture(),req=createMax2LocalMentorRequest(f);
 assert.equal(req.executionPolicy,'LOCAL_ONLY');
 assert.ok(req.prompt.includes(f.goal)&&req.prompt.includes(f.approvedPlan));
 assert.deepEqual(req.visible,req.files);
 assert.ok(new TextEncoder().encode(req.prompt).length<=1900);
 assert.throws(()=>createMax2LocalMentorRequest({...f,approvedPlan:'x'.repeat(2000)}),{code:'MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE'});
 assert.throws(()=>createMax2LocalMentorRequest({...f,inspectedFiles:[f.inspectedFiles[0]]}),{code:'MAX2_LOCAL_MENTOR_SOURCE_SCOPE_REQUIRED'});
 assert.throws(()=>createMax2LocalMentorRequest({...f,inspectedFiles:[{...f.inspectedFiles[0],content:'x'.repeat(3000)},f.inspectedFiles[1]]}),{code:'MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE'});
});
test('local exact edits reuse the existing code and regression contract',async()=>{
 const request=createMax2LocalMentorRequest(fixture());
 const raw=JSON.stringify({summary:'Fix boolean',edits:[
  {path:code,find:'return true;',replace:'return false;'},
  {path:reg,find:'actual(),true',replace:'actual(),false'}
 ],tests:['test']});
 const proposal=await validateMax2MentorResponse({raw,request,pathExists:async p=>p===code||p===reg,provenance:{source:'max2-local-receipt-code'}});
 assert.deepEqual(proposal.changes.map(x=>x.path),[code,reg]);
 assert.ok(proposal.changes[0].content.includes('return false;'));
 assert.ok(proposal.changes[1].content.includes('actual(),false'));
 await assert.rejects(validateMax2MentorResponse({raw:JSON.stringify({edits:[{path:code,find:'not present',replace:'return false;'}]}),request,pathExists:async()=>true}),{code:'MENTOR_UNINSPECTED_EDIT'});
 await assert.rejects(validateMax2MentorResponse({raw:JSON.stringify({edits:[{path:code,find:'return true;',replace:'return false;'}]}),request,pathExists:async()=>true}),{code:'MENTOR_TEST_REQUIRED'});
 await assert.rejects(validateMax2MentorResponse({raw:JSON.stringify({edits:[{path:'src/outside.js',find:'return true;',replace:'return false;'}]}),request,pathExists:async()=>true}),{code:'MENTOR_UNINSPECTED_PATH'});
});

import {normalizeMax2LocalFocus,inspectMax2LocalFocus} from '../../src/evolution/max2-local-focus.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
test('exact approved source ranges let the local coder work on long files without exposing or editing hidden lines',async()=>{
 const f=fixture(),sha='a'.repeat(40);
 const padding=Array.from({length:100},(_,i)=>'// irrelevant padding '+i).join('\n');
 f.inspectedFiles[0].content=padding+'\n'+f.inspectedFiles[0].content+'export const hidden = 17;\n';
 f.inspectedFiles[1].content=padding+'\n'+f.inspectedFiles[1].content;
 const ranges=await Promise.all(f.inspectedFiles.map(file=>({path:file.path,startLine:101,endLine:101})).map(async r=>({
  ...r,excerptSha256:await planSha256(f.inspectedFiles.find(x=>x.path===r.path).content.split('\n')[100])})));
 const value={schema:'mel.max2.local-focus/v1',candidateSha:sha,ranges};
 const options={allowedPaths:f.allowedPaths,inspectedPaths:f.allowedPaths,candidateSha:sha};
 const focus=normalizeMax2LocalFocus(value,options);
 const visible=await inspectMax2LocalFocus(focus,f.inspectedFiles);
 assert.throws(()=>createMax2LocalMentorRequest(f),{code:'MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE'});
 const request=createMax2LocalMentorRequest({...f,visibleFiles:visible});
 assert.ok(request.focused);
 assert.ok(request.prompt.includes('EXTRAITS PARTIELS AUTORISÉS'));
 assert.ok(!request.prompt.includes('irrelevant padding')&&!request.prompt.includes('hidden'));
 const raw=JSON.stringify({edits:[{path:code,find:'return true;',replace:'return false;'},
  {path:reg,find:'actual(),true',replace:'actual(),false'}],tests:['test']});
 const proposal=await validateMax2MentorResponse({raw,request,pathExists:async p=>f.allowedPaths.includes(p)});
 assert.ok(proposal.changes[0].content.includes(padding)&&proposal.changes[0].content.includes('hidden = 17'));
 for(const edits of [[{path:code,find:'hidden = 17',replace:'hidden = 0'}],
   [{path:reg,find:'',replace:'test("outside",()=>{});'}]]){
  await assert.rejects(validateMax2MentorResponse({raw:JSON.stringify({edits}),request,pathExists:async()=>true}),{code:'MENTOR_UNINSPECTED_EDIT'});
 }
 await assert.rejects(inspectMax2LocalFocus({...focus,ranges:[{...ranges[0],excerptSha256:'b'.repeat(64)},ranges[1]]},f.inspectedFiles),{code:'MAX2_LOCAL_FOCUS_EXCERPT_MISMATCH'});
 assert.throws(()=>normalizeMax2LocalFocus(value,{...options,candidateSha:'b'.repeat(40)}),{code:'MAX2_LOCAL_FOCUS_CONTRACT_INVALID'});
 assert.throws(()=>normalizeMax2LocalFocus(value,{...options,inspectedPaths:[code]}),{code:'MAX2_LOCAL_FOCUS_RANGE_INVALID'});
});

test('focused exact edits reject overlapping anchors and copies outside the approved line range',async()=>{
 const f=fixture();
 f.inspectedFiles[0].content='export const value = "aaaa";\nexport function actual(){return true;}\n// return true;\n';
 const visibleFiles=f.inspectedFiles.map(file=>({path:file.path,startLine:1,endLine:file.path===code?2:1,content:file.content.split('\n').slice(0,file.path===code?2:1).join('\n')}));
 const request=createMax2LocalMentorRequest({...f,visibleFiles});
 for(const find of ['aaa','return true;']){
  await assert.rejects(validateMax2MentorResponse({raw:JSON.stringify({edits:[{path:code,find,replace:'false'},{path:reg,find:'actual(),true',replace:'actual(),false'}],tests:['test']}),request,pathExists:async()=>true}),{code:'MENTOR_UNINSPECTED_EDIT'});
 }
});
