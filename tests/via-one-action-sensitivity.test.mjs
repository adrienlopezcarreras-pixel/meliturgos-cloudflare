import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyAction,classifyWorkflow} from '../src/via-one/action-sensitivity.js';
const effects={elevated:false,destructive:false,external_transfer:false,secret_access:false,system_scope:false,untrusted_code:false,other_app_state:false,bulk:false,target_uncertain:false};
const step=(action,extra={})=>({action,device_id:'pc-1',resource_id:'resource-1',application_id:'windows',effects:{...effects,...extra}});
test('known low and moderate actions never grant execution',()=>{
 assert.equal(classifyAction(step('system.health')).risk,'low');
 assert.equal(classifyAction(step('file.edit')).risk,'moderate');
 assert.equal(classifyAction(step('file.edit')).execution_authorized,false);
});
test('raw execution and elevated actions require strong approval',()=>{
 for(const a of [step('powershell.raw'),step('file.edit',{elevated:true}),step('file.delete',{bulk:true,destructive:true})]){
  const r=classifyAction(a);assert.equal(r.risk,'critical');assert.ok(r.requirements.includes('single_use_approval'));assert.ok(r.requirements.includes('no_unattended_execution'));
 }
 assert.ok(classifyAction(step('windows.admin')).requirements.includes('windows_native_elevation_if_required'));
});
test('cross-app state and export cannot be downgraded',()=>{
 for(const e of [{other_app_state:true},{external_transfer:true},{destructive:true}])assert.equal(classifyAction(step('app.inspect',e)).risk,'high');
});
test('unknown, forbidden, incomplete and uncertain actions denied',()=>{
 for(const a of [step('uac.bypass'),step('unregistered'),step('app.open',{target_uncertain:true}),{...step('app.open'),effects:{}},{...step('app.open'),resource_id:'*'}])assert.equal(classifyAction(a).state,'denied');
});
test('workflow inherits highest risk and fails if a step is forbidden',()=>{
 assert.equal(classifyWorkflow([step('app.inspect'),step('powershell.raw')]).risk,'critical');
 assert.equal(classifyWorkflow([step('app.inspect'),step('audit.disable')]).state,'denied');
 assert.equal(classifyWorkflow(new Array(2)).state,'denied');
});
test('support session requires separate consent and visible stop control',()=>{
 const r=classifyAction(step('support.remote_control'));
 assert.equal(r.risk,'critical');assert.ok(r.requirements.includes('separate_customer_consent'));assert.ok(r.requirements.includes('customer_stop_control'));
});
