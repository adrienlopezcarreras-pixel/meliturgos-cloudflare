import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyNavigationRequest } from '../scripts/ui-browser-checks.mjs';

const path='/api/gen2/capabilities/execute';
const body=JSON.stringify({id:'skill.list',input:{active_only:true}});

test('navigation audit admits only the exact existing skill-registry read over POST',()=>{
  assert.equal(classifyNavigationRequest('POST',path,Buffer.from(body)),'SKILL_LIST_READ');
  for(const method of ['GET','HEAD','OPTIONS'])assert.equal(classifyNavigationRequest(method,path,''),'HTTP_READ');
  for(const method of ['PUT','PATCH','DELETE','post',undefined])assert.equal(classifyNavigationRequest(method,path,body),'COMMAND_OR_UNKNOWN');
  for(const otherPath of [path+'?mode=write',path+'/', '/api/chat','/api/work/jobs']) {
    assert.equal(classifyNavigationRequest('POST',otherPath,body),'COMMAND_OR_UNKNOWN');
  }
  for(const invalid of [
    '', '{', 'null', '[]',
    JSON.stringify({id:'skill.register',input:{active_only:true}}),
    JSON.stringify({id:'skill.list',input:{active_only:false}}),
    JSON.stringify({id:'skill.list',input:{active_only:true,extra:'write'}}),
    JSON.stringify({id:'skill.list',input:{active_only:true},extra:'write'}),
    JSON.stringify({id:'skill.list',input:null}),
    JSON.stringify({id:'skill.list',input:{active_only:'true'}})
  ])assert.equal(classifyNavigationRequest('POST',path,invalid),'COMMAND_OR_UNKNOWN',invalid);
});
