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
