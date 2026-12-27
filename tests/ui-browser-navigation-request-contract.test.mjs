import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyNavigationRequest, localControlReceipt } from '../scripts/ui-browser-checks.mjs';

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


test('local control receipt requires exact unique enabled button, effect and non-mutating traffic',()=>{
  const control={id:'melRoleCode',tag:'BUTTON',disabled:false};
  const params={controls:[control],id:control.id,clicked:true,observed:true,traffic:[{operation_class:'HTTP_READ'},{operation_class:'SKILL_LIST_READ'}]};
  assert.deepEqual(localControlReceipt(params),{control,commandRisk:0,passed:true});
  for(const delta of [
    {controls:[]},{controls:[control,control]},{controls:[{...control,tag:'INPUT'}]},
    {controls:[{...control,disabled:true}]},{controls:[{...control,disabled:undefined}]},
    {id:'other'},{id:''},{clicked:false},{clicked:undefined},{observed:false},{traffic:undefined},
    {traffic:[{operation_class:'COMMAND_OR_UNKNOWN'}]},{traffic:[{}]},{traffic:[null]}
  ]) assert.equal(localControlReceipt({...params,...delta}).passed,false,JSON.stringify(delta));
});

import {fidesLocalReceipt} from '../scripts/ui-browser-checks.mjs';

test('FIDES local receipts require a clicked tab or example, changed state and zero requests',()=>{
  const tab={tag:'BUTTON',disabled:false,visible:true,view:'method'};
  const example={tag:'BUTTON',disabled:false,visible:false,panel:'chat',type:'button',label:'example'};
  for(const control of [tab,example]){
    const ok={control,clicked:true,observed:true,traffic:[]};
    assert.equal(fidesLocalReceipt(ok),true);
    for(const patch of [{control:null},{clicked:false},{observed:false},{traffic:null},
      {traffic:[{operation_class:'HTTP_READ'}]},{traffic:[{method:'POST'}]},
      {control:{...control,id:'send'}},{control:{...control,disabled:true}}])
      assert.equal(fidesLocalReceipt({...ok,...patch}),false);
  }
});

import {draftEditReceipt} from '../scripts/ui-browser-checks.mjs';

test('draft edit receipt binds only the six known draft fields to reversible real input and no command',()=>{
 for(const [path,id,tag] of [['/','promptInput','TEXTAREA'],['/professor','chatInput','INPUT'],['/fides','message','TEXTAREA'],['/professor','multiInput','TEXTAREA'],['/professor','workGoal','TEXTAREA'],['/public/wordpress-chat','q','TEXTAREA']]){
  const control={id,tag,disabled:false};
  const params={path,id,controls:[control],clicked:true,edited:true,restored:true,unchangedLog:true,traffic:[]};
  assert.deepEqual(draftEditReceipt(params),{control,commandRisk:0,passed:true});
  assert.equal(draftEditReceipt({...params,traffic:[{operation_class:'HTTP_READ'}]}).passed,true);
  for(const delta of [{path:'/unknown'},{path:'__proto__'},{id:'__proto__'},{id:'send'},{id:undefined},{controls:[control,control]},{controls:[{...control,disabled:true}]},{controls:[{...control,tag:'BUTTON'}]},{controls:[{...control,id:'send'}]}, {clicked:false},{edited:false},{restored:false},{unchangedLog:false},{traffic:null},{traffic:[{}]},{traffic:[{operation_class:'SKILL_LIST_READ'}]},{traffic:[{operation_class:'COMMAND_OR_UNKNOWN'}]}]){
   assert.equal(draftEditReceipt({...params,...delta}).passed,false,JSON.stringify(delta));
  }
 }
});

import {learningDisclosureReceipt} from '../scripts/ui-browser-checks.mjs';
test('exact learning disclosure needs real pointer and keyboard effect and no command',()=>{
 const control={id:'learningChip',tag:'SPAN',accessibleName:true,disabled:false};
 const valid={controls:[control],clicked:true,opened:true,keyboardClosed:true,traffic:[]};
 assert.deepEqual(learningDisclosureReceipt(valid),{control,commandRisk:0,passed:true});
 for(const change of [{controls:[{...control,id:'melLocalChat'}]},{controls:[{...control,tag:'BUTTON'}]},
  {controls:[control,control]},{controls:[{...control,accessibleName:false}]},{clicked:false},
  {opened:false},{keyboardClosed:false},{traffic:null},{traffic:[{operation_class:'COMMAND_OR_UNKNOWN'}]},
  {traffic:[{operation_class:'SKILL_LIST_READ'}]}]){
  assert.equal(learningDisclosureReceipt({...valid,...change}).passed,false);
 }
});
