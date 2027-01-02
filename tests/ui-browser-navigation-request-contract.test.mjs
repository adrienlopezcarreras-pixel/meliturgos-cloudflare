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
 for(const [path,id,tag] of [['/','promptInput','TEXTAREA'],['/professor','chatInput','TEXTAREA'],['/fides','message','TEXTAREA'],['/professor','multiInput','TEXTAREA'],['/professor','workGoal','TEXTAREA'],['/public/wordpress-chat','q','TEXTAREA']]){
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

import {observePointerDocument,professorDocumentLinkReceipt} from '../scripts/ui-browser-checks.mjs';

test('Professor document link proof is bound to the exact allowed scope and destination',()=>{
 const control={tag:'A',linkScope:'desktop-mode',href:'/professor?mode=workshop',disabled:false};
 const valid={controls:[control],scope:control.linkScope,href:control.href,clicked:true,destination:true,traffic:[{operation_class:'HTTP_READ'}]};
 assert.deepEqual(professorDocumentLinkReceipt(valid),{control,commandRisk:0,passed:true});
 const shard={tag:'A',linkScope:'memory-shardvault',href:'/shardvault',disabled:false};
 assert.equal(professorDocumentLinkReceipt({...valid,controls:[shard],scope:shard.linkScope,href:shard.href}).passed,true);
 assert.equal(professorDocumentLinkReceipt({...valid,controls:[shard],scope:shard.linkScope,href:'/api/gen2/shardvault/snapshot'}).passed,false);
 for(const patch of [{scope:'mobile-mode'},{href:'/professor'},{href:'/api/export'},{scope:'__proto__'},
  {controls:[control,control]},{controls:[{...control,tag:'BUTTON'}]},{controls:[{...control,disabled:true}]},
  {controls:[{...control,href:'/api/export'}],href:'/api/export'},{clicked:false},{destination:false},{traffic:null},
  {traffic:[{operation_class:'COMMAND_OR_UNKNOWN'}]},{traffic:[{}]}])
  assert.equal(professorDocumentLinkReceipt({...valid,...patch}).passed,false,JSON.stringify(patch));
});

test('pointer document proof requires changed stable loader, exact search and destination marker',async()=>{
 const marker="document.querySelector('h1')?.textContent==='Mode Workshop'";
 const previous='old';
 const href='/professor?mode=workshop';
 const context=(loaders,accepted)=>({send:async()=>({frameTree:{frame:{loaderId:loaders.shift()||'old'}}}),
   evaluate:async expression=>{assert.match(expression,/location\.pathname\+location\.search==="\/professor\?mode=workshop"/);assert.match(expression,/Mode Workshop/);return accepted;},pause:async()=>{}});
 assert.equal(await observePointerDocument(context(['new','new'],true),previous,href,marker),true);
 assert.equal(await observePointerDocument(context(['old'],true),previous,href,marker),false);
 assert.equal(await observePointerDocument(context(['new','other'],true),previous,href,marker),false);
 assert.equal(await observePointerDocument(context(['new','new'],false),previous,href,marker),false);
 assert.equal(await observePointerDocument(context([],true),'',href,marker),false);
});

import {delegatedSelectionReceipt} from '../scripts/ui-browser-checks.mjs';
test('delegated selection binds exact mode and scope to pointer effect and rejects unknown traffic',()=>{
 for(const control of [
  {tag:'BUTTON',disabled:false,chatChannel:'mel',panel:'chat'},
  {tag:'BUTTON',disabled:false,secondaryMode:'development',secondaryNav:true,view:'multi'}
 ]){
  const family=control.chatChannel?'chatChannel':'secondaryMode';
  const value=control[family];
  const valid={controls:[control],family,value,clicked:true,observed:true,traffic:[{operation_class:'HTTP_READ'}]};
  assert.deepEqual(delegatedSelectionReceipt(valid),{control,commandRisk:0,passed:true});
  for(const delta of [{family:'__proto__'},{value:'evil'},{controls:[control,control]},{controls:[{...control,disabled:true}]},
   {controls:[{...control,panel:'other',secondaryNav:false}]},{clicked:false},{observed:false},{traffic:null},
   {traffic:[{operation_class:'SKILL_LIST_READ'}]},{traffic:[{operation_class:'COMMAND_OR_UNKNOWN'}]}]){
    assert.equal(delegatedSelectionReceipt({...valid,...delta}).passed,false);
  }
 }
});

import {overviewJumpReceipt,consultationOptionReceipt} from '../scripts/ui-browser-checks.mjs';
test('overview shortcut receipt binds the three actual home buttons and only their local navigation',()=>{
 for(const view of ['chat','roadmap','diagnostics']){
  const control={overviewJump:view,panel:'overview',tag:'BUTTON',disabled:false};
  const valid={controls:[control],view,before:'overview',clicked:true,active:view,visible:true,traffic:[{operation_class:'HTTP_READ'},{operation_class:'SKILL_LIST_READ'}]};
  assert.deepEqual(overviewJumpReceipt(valid),{control,commandRisk:0,passed:true});
  for(const delta of [{view:'lora'},{before:'chat'},{active:'other'},{visible:false},{clicked:false},{controls:[control,control]},{controls:[{...control,panel:'chat'}]},{controls:[{...control,disabled:true}]},{traffic:null},{traffic:[{}]}])assert.equal(overviewJumpReceipt({...valid,...delta}).passed,false);
 }
});
test('consultation selects require actual changed and restored values with output and commands untouched',()=>{
 for(const [id,before,changed] of [['multiN','4','6'],['multiTeacher','true','false']]){
  const control={id,panel:'multi',tag:'SELECT',disabled:false};
  const valid={controls:[control],id,focused:true,before,changed,restored:before,unchangedOutput:true,traffic:[]};
  assert.deepEqual(consultationOptionReceipt(valid),{control,commandRisk:0,passed:true});
  for(const delta of [{id:'rmStatus'},{focused:false},{changed:before},{changed:'invalid'},{restored:changed},{unchangedOutput:false},{controls:[control,control]},{controls:[{...control,tag:'INPUT'}]},{controls:[{...control,disabled:true}]},{traffic:null},{traffic:[{operation_class:'SKILL_LIST_READ'}]},{traffic:[{}]}])assert.equal(consultationOptionReceipt({...valid,...delta}).passed,false);
 }
});

import {pointerHitPoint} from '../scripts/ui-browser-checks.mjs';

test('pointer proof uses visible inline fragments rather than empty bounding-union centre',()=>{
 const part={};const element={contains:hit=>hit===part,getClientRects:()=>[
  {left:300,right:400,top:20,bottom:40},{left:10,right:100,top:40,bottom:60},
 ]};
 const doc={elementFromPoint:(x,y)=>x>=300&&x<400&&y>=20&&y<40?part:null};
 assert.deepEqual(pointerHitPoint(element,doc,500,100),{x:350,y:30});
 const wrapped={...element,getClientRects:()=>[{left:600,right:700,top:20,bottom:40},{left:10,right:100,top:40,bottom:60}]};
 const second={elementFromPoint:(x,y)=>y===50?part:null};
 assert.deepEqual(pointerHitPoint(wrapped,second,500,100),{x:55,y:50});
 assert.equal(pointerHitPoint(element,{elementFromPoint:()=>({})},500,100),null);
 assert.equal(pointerHitPoint(wrapped,second,0,100),null);
 assert.equal(pointerHitPoint(null,second,500,100),null);
});

import {setupFieldReceipt} from '../scripts/ui-browser-checks.mjs';
test('setup draft proof is exact, empty-only, masked when required and request-free',()=>{
 for(const [path,key,fields] of [
  ['/revenus','api_key',{name:'api_key',formId:'devtoForm',type:'password'}],
  ['/revenus','handle',{name:'handle',formId:'blueskyForm',type:'text'}],
  ['/revenus','app_password',{name:'app_password',formId:'blueskyForm',type:'password'}],
  ['/professor','androidPairHost',{id:'androidPairHost',panel:'terminal',type:'text'}],
  ['/professor','pipedreamClientSecret',{id:'pipedreamClientSecret',panel:'connections',type:'password'}],
  ['/professor','googleClientSecret',{id:'googleClientSecret',panel:'connections',type:'password'}],
 ]){
  const control={...fields,tag:'INPUT',disabled:false,accessibleName:true};
  const valid={path,key,controls:[control],initialEmpty:true,focused:true,edited:true,restored:true,traffic:[]};
  assert.deepEqual(setupFieldReceipt(valid),{control,requestCount:0,passed:true});
  for(const delta of [{path:'/unknown'},{key:'__proto__'},{controls:[control,control]},
   {controls:[{...control,type:'file'}]},{controls:[{...control,accessibleName:false}]},
   {controls:[{...control,disabled:true}]},{initialEmpty:false},{focused:false},{edited:false},
   {restored:false},{traffic:null},{traffic:[{operation_class:'HTTP_READ'}]},{traffic:[{operation_class:'COMMAND_OR_UNKNOWN'}]}])
   assert.equal(setupFieldReceipt({...valid,...delta}).passed,false);
 }
});

import {setupFieldRetryAllowed} from '../scripts/ui-browser-checks.mjs';
test('one setup retry may follow only exact read polling, never pass that attempt or retry a command',()=>{
 const attempt={initialEmpty:true,focused:true,edited:true,restored:true,
  traffic:[{method:'GET',path:'/api/gen2/autonomy/activity',operation_class:'HTTP_READ'}]};
 assert.equal(setupFieldRetryAllowed(attempt),true);
 assert.equal(setupFieldRetryAllowed({...attempt,traffic:[{method:'GET',path:'/sw.js',operation_class:'HTTP_READ'}]}),true);
 assert.equal(setupFieldRetryAllowed({...attempt,traffic:[{method:'POST',path:'/sw.js',operation_class:'COMMAND_OR_UNKNOWN'}]}),false);
 assert.equal(setupFieldReceipt({...attempt,path:'/professor',key:'androidConnectHost',controls:[
  {id:'androidConnectHost',tag:'INPUT',type:'text',panel:'terminal',disabled:false,accessibleName:true}
 ]}).passed,false);
 for(const delta of [{initialEmpty:false},{restored:false},{traffic:[]},{traffic:null},
  {traffic:[{method:'POST',path:'/api/gen2/autonomy/activity',operation_class:'HTTP_READ'}]},
  {traffic:[{method:'GET',path:'/api/android/pair',operation_class:'HTTP_READ'}]},
  {traffic:[{method:'GET',path:'/api/gen2/autonomy/activity',operation_class:'COMMAND_OR_UNKNOWN'}]},
  {traffic:[...attempt.traffic,{method:'POST',path:'/api/secret',operation_class:'COMMAND_OR_UNKNOWN'}]}])
  assert.equal(setupFieldRetryAllowed({...attempt,...delta}),false);
});

import {attachmentPickerReceipt} from '../scripts/ui-browser-checks.mjs';
test('file picker inventory requires exact two completed isolated uploads, both removals and no other command',()=>{
 for(const [path,id] of [['/','fileInput'],['/professor','chatFileInput']]){
  const control={id,tag:'INPUT',type:'file',disabled:false,accessibleName:true};
  const upload={method:'POST',path:'/api/files/upload',operation_class:'COMMAND_OR_UNKNOWN'};
  const valid={path,controls:[control],initialEmpty:true,staged:true,removed:true,reselected:true,restored:true,
   traffic:[upload,upload],completed:[{...upload,status:200},{...upload,status:200}]};
  assert.deepEqual(attachmentPickerReceipt(valid),{control,passed:true});
  for(const delta of [{path:'/other'},{controls:[control,control]},{controls:[{...control,type:'text'}]},
   {initialEmpty:false},{staged:false},{removed:false},{reselected:false},{restored:false},
   {traffic:[upload]},{traffic:[upload,upload,{method:'POST',path:'/api/chat',operation_class:'COMMAND_OR_UNKNOWN'}]},
   {completed:[{...upload,status:200},{...upload,status:503}]},{completed:[{...upload,status:200}]}])
   assert.equal(attachmentPickerReceipt({...valid,...delta}).passed,false);
 }
});

import {computePreferenceReceipt} from '../scripts/ui-browser-checks.mjs';
test('local compute preference credits only exact checkbox and conflicting adapter, with restoration and no command',()=>{
 for(const [path,id] of [['/','uncensored'],['/professor','chatLoraMode']]){
  const control={id:'melLocalChat',tag:'INPUT',type:'checkbox',disabled:false,accessibleName:true};
  const adapter={id,tag:'BUTTON',type:'button',disabled:false,accessibleName:true};
  const valid={path,controls:[control,adapter],initial:true,adapterSelected:true,localSelected:true,restored:true,traffic:[]};
  assert.deepEqual(computePreferenceReceipt(valid),{control,adapter,commandRisk:0,passed:true});
  for(const delta of [{path:'/other'},{controls:[control]},{controls:[control,control,adapter]},
   {controls:[{...control,type:'text'},adapter]},{controls:[control,{...adapter,disabled:true}]},
   {initial:false},{adapterSelected:false},{localSelected:false},{restored:false},{traffic:null},
   {traffic:[{method:'POST',path:'/api/chat',operation_class:'COMMAND_OR_UNKNOWN'}]}])
   assert.equal(computePreferenceReceipt({...valid,...delta}).passed,false);
 }
});

import {attachmentOpenerReceipt,normalFullNavigationReceipt} from '../scripts/ui-browser-checks.mjs';
test('exact visible attachment opener must open matching chooser and produce successful attachment receipt',()=>{
 for(const [path,id,tag] of [['/','drop','DIV'],['/professor','chatAttach','BUTTON']]){
  const control={id,tag,disabled:false,accessibleName:true};
  const valid={path,controls:[control],clicked:true,chooserCount:1,matchedInput:true,attached:true};
  assert.deepEqual(attachmentOpenerReceipt(valid),{control,passed:true});
  for(const delta of [{path:'/other'},{controls:[control,control]},{clicked:false},{chooserCount:0},{chooserCount:2},{matchedInput:false},{attached:false}])
    assert.equal(attachmentOpenerReceipt({...valid,...delta}).passed,false);
 }
});
test('Normal full mode requires exact control and committed destination with read-only traffic',()=>{
 const control={id:'full',tag:'BUTTON',type:'button',disabled:false,accessibleName:true};
 const valid={controls:[control],clicked:true,destination:true,traffic:[]};
 assert.deepEqual(normalFullNavigationReceipt(valid),{control,commandRisk:0,passed:true});
 for(const delta of [{controls:[control,control]},{clicked:false},{destination:false},{traffic:null},
  {traffic:[{method:'POST',path:'/api/chat',operation_class:'COMMAND_OR_UNKNOWN'}]}])
  assert.equal(normalFullNavigationReceipt({...valid,...delta}).passed,false);
});

import {coreJumpReceipt} from '../scripts/ui-browser-checks.mjs';
test('CORE jump qualifies only exact local anchor, rendered fixture, real focus and unchanged read state',()=>{
 const control={id:'coreJump',tag:'A',href:'#chatlog',disabled:false,accessibleName:true};
 const valid={controls:[control],fixtureRendered:true,visibleBefore:true,clicked:true,targetFocused:true,targetVisible:true,
  scrollChanged:true,readUnchanged:true,restored:true,traffic:[]};
 assert.deepEqual(coreJumpReceipt(valid),{control,commandRisk:0,passed:true});
 for(const delta of [{controls:[control,control]},{controls:[{...control,href:'/api/chat'}]},
  {fixtureRendered:false},{visibleBefore:false},{clicked:false},{targetFocused:false},{targetVisible:false},
  {scrollChanged:false},{readUnchanged:false},{restored:false},{traffic:null},
  {traffic:[{method:'POST',path:'/api/chat',operation_class:'COMMAND_OR_UNKNOWN'}]}])
  assert.equal(coreJumpReceipt({...valid,...delta}).passed,false);
});

import {pipedreamFreeSelectorReceipt} from '../scripts/ui-browser-checks.mjs';
test('Pipedream free environment requires an exact single Development option and no command',()=>{
 const control={id:'pipedreamEnvironment',tag:'SELECT',type:'select-one',panel:'connections',disabled:false,accessibleName:true};
 const state={value:'development',options:[{value:'development',disabled:false,selected:true,label:'Development · gratuit uniquement'}]};
 const valid={controls:[control],focused:true,initial:state,after:state,blurred:true,traffic:[]};
 assert.deepEqual(pipedreamFreeSelectorReceipt(valid),{control,commandRisk:0,passed:true});
 for(const delta of [{controls:[control,control]},{focused:false},{blurred:false},{initial:{...state,value:''}},
  {after:{...state,options:[...state.options,{value:'production',disabled:false}]}},{after:{...state,value:'production'}},
  {traffic:[{method:'POST',path:'/api/connections/pipedream',operation_class:'COMMAND_OR_UNKNOWN'}]}])
  assert.equal(pipedreamFreeSelectorReceipt({...valid,...delta}).passed,false);
});

import {roadmapFilterReceipt} from '../scripts/ui-browser-checks.mjs';
test('roadmap filter evidence requires the exact status or priority selector and exact observed subset',()=>{
 for(const id of ['rmStatus','rmPriority']){
  const control={id,tag:'SELECT',type:'select-one',panel:'roadmap',disabled:false,accessibleName:true};
  const valid={id,controls:[control],readSucceeded:true,initialMatches:true,selected:true,filteredMatches:true,properSubset:true,restored:true,traffic:[]};
  assert.deepEqual(roadmapFilterReceipt(valid),{control,commandRisk:0,passed:true});
  for(const delta of [{id:'other'},{controls:[control,control]},{readSucceeded:false},{initialMatches:false},{selected:false},
   {filteredMatches:false},{properSubset:false},{restored:false},{traffic:null},
   {traffic:[{method:'POST',path:'/api/gen2/roadmap',operation_class:'COMMAND_OR_UNKNOWN'}]}])
   assert.equal(roadmapFilterReceipt({...valid,...delta}).passed,false);
 }
});

import {memoryArchivePickerReceipt} from '../scripts/ui-browser-checks.mjs';
test('archive picker qualifies only exact inert local selection, locked import and no writes',()=>{
 const control={id:'chatgptFile',tag:'INPUT',type:'file',panel:'memory',disabled:false,accessibleName:true};
 const state={active:true,importDisabled:true,files:[]};
 const selected={...state,files:[{name:'local-audit-inert.json',size:2}],verdict:'Nouveau fichier sélectionné : lance le pré-audit.'};
 const valid={controls:[control],clicked:true,matched:true,initial:state,selected,cleared:state,traffic:[]};
 assert.deepEqual(memoryArchivePickerReceipt(valid),{control,commandRisk:0,passed:true});
 for(const delta of [{controls:[control,control]},{matched:false},{clicked:false},{initial:{...state,importDisabled:false}},
  {selected:{...selected,importDisabled:false}},{selected:{...selected,files:[{name:'other.json',size:2}]}},
  {selected:{...selected,verdict:''}},{cleared:selected},{traffic:null},
  {traffic:[{method:'POST',path:'/api/memory/import',operation_class:'COMMAND_OR_UNKNOWN'}]}])
  assert.equal(memoryArchivePickerReceipt({...valid,...delta}).passed,false);
});

import {memoryArchivePreviewReceipt} from '../scripts/ui-browser-checks.mjs';
test('archive preview is exact, isolated from navigation and cannot credit a write',()=>{
 const path='/api/gen2/import/chatgpt-archive';
 const control={id:'chatgptPreaudit',tag:'BUTTON',panel:'memory',disabled:false,accessibleName:true};
 const read={method:'POST',path,operation_class:classifyNavigationRequest('POST',path,JSON.stringify({archive:{conversations:[]},preview:true}))};
 assert.equal(read.operation_class,'ARCHIVE_PREVIEW_READ');
 for(const payload of [{archive:[],preview:false},{archive:[]},{archive:[],preview:true,confirm_full_export:true}])
  assert.equal(classifyNavigationRequest('POST',path,JSON.stringify(payload)),'COMMAND_OR_UNKNOWN');
 assert.equal(classifyNavigationRequest('POST',path+'?other=1','{"archive":[],"preview":true}'),'COMMAND_OR_UNKNOWN');
 const valid={controls:[control],positiveClick:true,locked:true,positive:true,invalidated:true,negativeClick:true,negative:true,traffic:[read,read],completed:[{...read,status:200},{...read,status:200}]};
 assert.equal(memoryArchivePreviewReceipt(valid).passed,true);
 for(const delta of [{locked:false},{positive:false},{invalidated:false},{negative:false},{controls:[control,control]},
  {traffic:[read]},{traffic:[read,read,{method:'POST',path,operation_class:'COMMAND_OR_UNKNOWN'}]},
  {completed:[{...read,status:200},{...read,status:503}]}])
  assert.equal(memoryArchivePreviewReceipt({...valid,...delta}).passed,false);
});

import {localMemoryArchiveFixture,localMemoryArchiveOperation,memoryArchiveImportReceipt} from '../scripts/ui-browser-checks.mjs';
test('isolated memory database only binds exact fixture and bounded backfill routes',()=>{
 const path='/api/gen2/import/chatgpt-archive';
 const payload={archive:localMemoryArchiveFixture,preview:false,confirm_full_export:true};
 assert.equal(localMemoryArchiveOperation('POST',path,JSON.stringify(payload)),'ARCHIVE_LOCAL_FIXTURE_WRITE');
 for(const change of [{archive:[]},{preview:true},{confirm_full_export:false},{other:true}])
  assert.equal(localMemoryArchiveOperation('POST',path,JSON.stringify({...payload,...change})),null);
 assert.equal(localMemoryArchiveOperation('POST',path+'?other=1',JSON.stringify(payload)),null);
 assert.equal(localMemoryArchiveOperation('POST','/api/gen2/migration/chatgpt-memory-backfill','{"conversation_limit":50}'),'ARCHIVE_LOCAL_BACKFILL_WRITE');
 assert.equal(localMemoryArchiveOperation('POST','/api/gen2/migration/chatgpt-memory-backfill','{"conversation_limit":51}'),null);
 assert.equal(localMemoryArchiveOperation('GET','/api/memory/status',''),null);
 const control={id:'chatgptImport',tag:'BUTTON',panel:'memory',disabled:true,accessibleName:true};
 const write={method:'POST',path,operation_class:'ARCHIVE_LOCAL_FIXTURE_WRITE'};
 const reads=['/api/gen2/import/chatgpt-status','/api/gen2/migration/chatgpt-memory-status'].map(path=>({method:'GET',path,operation_class:'ARCHIVE_LOCAL_READ'}));
 const traffic=[write,...reads],completed=traffic.map(r=>({...r,status:200}));
 const valid={controls:[control],previewQualified:true,clicked:true,finished:true,stored:{conversations:1,messages:2,candidates:2,exact:true},traffic,completed};
 assert.equal(memoryArchiveImportReceipt(valid).passed,true);
 for(const delta of [{finished:false},{stored:{...valid.stored,exact:false}},{traffic:[...traffic,write]},{traffic:[...traffic,{method:'POST',operation_class:'COMMAND_OR_UNKNOWN'}]},{completed:completed.slice(1)},{controls:[{...control,disabled:false}]}])
  assert.equal(memoryArchiveImportReceipt({...valid,...delta}).passed,false);
});

import {roadmapDiagnosticLabel,capabilityDiagnosticLabel} from '../src/pages/professor-diagnostic-labels.js';
test('roadmap and capability diagnostic labels are fail-closed and distinguish declared health from execution',()=>{
 assert.equal(roadmapDiagnosticLabel({total:173,by_status:{DONE_VERIFIED:133,IN_PROGRESS:18,PLANNED:22}}),
  'DÉCLARÉ SEULEMENT · 133/173 étapes déclarées terminées · 0 blocage(s)/échec(s) déclaré(s) · exécution non démontrée par ce contrôle.');
 for(const summary of [null,{total:1},{total:2,by_status:{DONE_VERIFIED:1}},{total:0,by_status:{}},{total:1,by_status:{DONE_VERIFIED:'1'}}])
  assert.match(roadmapDiagnosticLabel(summary),/^NON PROUVÉ/);
 const id='augmentio.fanout';
 for(const [health,label] of [['HEALTHY','SANTÉ OK'],['PROTECTED','PROTÉGÉ'],['DEGRADED','À VÉRIFIER']]){
  assert.equal(capabilityDiagnosticLabel({capabilities:[{id,enabled:true,health}]},id),label+' · '+health+' · exécution non démontrée par ce contrôle.');
 }
 assert.match(capabilityDiagnosticLabel({capabilities:[{id,enabled:false,health:'HEALTHY'}]},id),/^DÉSACTIVÉ/);
 assert.equal(capabilityDiagnosticLabel({capabilities:[]},id),'NON ENREGISTRÉ');
 assert.match(capabilityDiagnosticLabel({capabilities:[{id},{id}]},id),/^NON PROUVÉ/);
 assert.match(capabilityDiagnosticLabel({ok:false,capabilities:[]},id),/^NON PROUVÉ/);
});

import {localChatArchiveOperation,chatArchiveSessionReceipt} from '../scripts/ui-browser-checks.mjs';
test('isolated chat archive grants only exact reads and local new conversation cannot claim a write',()=>{
 const path='/api/mel/conversations/latest';
 assert.equal(localChatArchiveOperation('GET',path),'CHAT_LOCAL_ARCHIVE_READ');
 assert.equal(localChatArchiveOperation('GET','/api/mel/conversations/by-id?id=chatgpt%3Alocal-browser-memory-fixture'),'CHAT_LOCAL_ARCHIVE_READ');
 for(const [method,url] of [['POST',path],['GET',path+'?other=1'],['GET','/api/mel/conversations/by-id?id=foreign'],['POST','/api/chat']])
  assert.equal(localChatArchiveOperation(method,url),null);
 const control={id:'resumeLatestChat',tag:'BUTTON',panel:'chat',disabled:false,accessibleName:true};
 const read={method:'GET',path,operation_class:'CHAT_LOCAL_ARCHIVE_READ'};
 const valid={controls:[control],id:control.id,clicked:true,observed:true,unchanged:true,traffic:[read],completed:[{...read,status:200}]};
 assert.equal(chatArchiveSessionReceipt(valid).passed,true);
 for(const delta of [{unchanged:false},{observed:false},{traffic:[]},{completed:[]},{traffic:[read,read]},{traffic:[read,{method:'POST',operation_class:'COMMAND_OR_UNKNOWN'}]}])
  assert.equal(chatArchiveSessionReceipt({...valid,...delta}).passed,false);
 const fresh={...valid,id:'newCleanChat',controls:[{...control,id:'newCleanChat'}],traffic:[],completed:[]};
 assert.equal(chatArchiveSessionReceipt(fresh).passed,true);
 assert.equal(chatArchiveSessionReceipt({...fresh,traffic:[read]}).passed,false);
});

import {memoryStatusPresentation} from '../src/pages/professor-diagnostic-labels.js';
import {localMemoryPortableOperation,localMemoryPortableReceipt} from '../scripts/ui-browser-checks.mjs';
test('memory counts distinguish absent or malformed evidence from verified zero; export scope is exact and read-only',()=>{
 const valid={ok:true,db_bound:true,counts_verified:true,status:'ONLINE',memory_count:0,archive_count:2,conversation_count:1};
 assert.deepEqual(memoryStatusPresentation(valid),valid);
 for(const delta of [{db_bound:false},{counts_verified:false},{status:'DEGRADED'},{memory_count:'0'},{archive_count:null}]){
  const out=memoryStatusPresentation({...valid,...delta});
  assert.equal(out.counts_verified,false);
  assert.deepEqual([out.memory_count,out.archive_count,out.conversation_count],[null,null,null]);
 }
 assert.equal(localMemoryPortableOperation('GET','/api/export'),'MEMORY_LOCAL_PORTABLE_READ');
 assert.equal(localMemoryPortableOperation('GET','/api/memory/status'),'MEMORY_LOCAL_PORTABLE_READ');
 for(const [method,path] of [['POST','/api/export'],['GET','/api/export?x=1'],['GET','/api/memory/consolidate']])
  assert.equal(localMemoryPortableOperation(method,path),null);
 const read={method:'GET',path:'/api/export',operation_class:'MEMORY_LOCAL_PORTABLE_READ'};
 const control={id:'',tag:'A',panel:'memory',href:'/api/export',disabled:false};
 const receipt={controls:[control],id:'export',clicked:true,observed:true,unchanged:true,traffic:[read],completed:[{...read,status:200}]};
 assert.equal(localMemoryPortableReceipt(receipt).passed,true);
 for(const delta of [{observed:false},{unchanged:false},{controls:[control,control]},{traffic:[read,read]},{traffic:[read,{method:'POST',operation_class:'COMMAND_OR_UNKNOWN'}]},{completed:[]}])
  assert.equal(localMemoryPortableReceipt({...receipt,...delta}).passed,false);
});

test('terminal receipt permits only exact SQL status read with unchanged rows',async()=>{
 const {localTerminalOperation,localTerminalReceipt}=await import('../scripts/ui-browser-checks.mjs');
 assert.equal(localTerminalOperation('GET','/api/device/v1/status'),'TERMINAL_LOCAL_READ');
 for(const [method,path] of [['POST','/api/device/v1/status'],['GET','/api/device/v1/status?x=1'],['GET','/api/device/v1/pair-code']])assert.equal(localTerminalOperation(method,path),null);
 const read={method:'GET',path:'/api/device/v1/status',operation_class:'TERMINAL_LOCAL_READ',status:200};
 const valid={controls:[{id:'terminalRefresh',tag:'BUTTON',panel:'terminal',disabled:false}],clicked:true,observed:true,unchanged:true,traffic:[read],completed:[read]};
 assert.equal(localTerminalReceipt(valid).passed,true);
 for(const patch of [{unchanged:false},{observed:false},{traffic:[read,read]},{traffic:[read,{method:'POST',operation_class:'COMMAND_OR_UNKNOWN'}]},{completed:[{...read,status:503}]},{controls:[]}])assert.equal(localTerminalReceipt({...valid,...patch}).passed,false);
});

test('ShardVault refresh receipt requires two actual distinct fail-closed statuses and no command',async()=>{
 const {localShardVaultOperation,localShardVaultReceipt}=await import('../scripts/ui-browser-checks.mjs');
 assert.equal(localShardVaultOperation('GET','/api/gen2/shardvault/status'),'SHARDVAULT_LOCAL_STATUS_READ');
 assert.equal(localShardVaultOperation('POST','/api/gen2/shardvault/status'),null);
 assert.equal(localShardVaultOperation('GET','/api/gen2/shardvault/status?refresh=1'),null);
 const read={method:'GET',path:'/api/gen2/shardvault/status',operation_class:'SHARDVAULT_LOCAL_STATUS_READ',status:200};
 const valid={controls:[{id:'shardVaultRefresh',tag:'BUTTON',panel:'memory',disabled:false}],id:'shardVaultRefresh',observations:['DISABLED','CONFIG_MISSING'].map(status=>({status,clicked:true,exact:true})),traffic:[read,read],completed:[read,read]};
 assert.equal(localShardVaultReceipt(valid).passed,true);
 for(const patch of [{observations:[valid.observations[0],valid.observations[0]]},{traffic:[read,read,{method:'POST',operation_class:'COMMAND_OR_UNKNOWN'}]},{completed:[read]},{controls:[]}])assert.equal(localShardVaultReceipt({...valid,...patch}).passed,false);
});
