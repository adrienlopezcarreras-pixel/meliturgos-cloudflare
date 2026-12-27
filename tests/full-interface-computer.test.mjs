import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { onRequestGet } from '../src/pages/full-interface-v2.js';

test('full interface exposes the Computer tab and installer',async()=>{
  const response=await onRequestGet();
  const html=await response.text();
  assert.match(html,/data-view="computer"/);
  assert.match(html,/data-panel="computer"/);
  assert.match(html,/\/api\/computer\/v1\/installer/);
  assert.match(html,/ARRÊTER LE CONTRÔLE/);
  assert.match(html,/computerScreen/);
});

test('offline hardware recipe blocks missing evidence and never performs a device command',async()=>{
 const {offlineHardwareControlReceipt}=await import('../scripts/ui-production-audit.mjs');
 const report=offlineHardwareControlReceipt([
   {control:'screen',online:false,code:'COMPUTER_OFFLINE'},
   {control:'keyboard',permission:'DENIED'},
   {control:'mouse',halted:true},
   {control:'stop',source:'mock',status:'SUCCESS',ok:true,
     physical_receipt:{kind:'ON_DEVICE_OBSERVED',control:'stop',device_id:'test',observed_at:5}}
 ]);
 assert.equal(report.schema,'mel.ui-hardware-offline-receipt/v1');
 assert.deepEqual(report.controls.map(x=>x.reason),
   ['COMPUTER_OFFLINE','PERMISSION_DENIED','OWNER_STOPPED','PHYSICAL_PROOF_MISSING']);
 assert.equal(report.pass,0);
 assert.equal(report.blocked,4);
 assert.equal(report.mutations_performed,0);
 assert.equal(report.simulated_physical_passes,0);
});

test('software-only recipe executes the real UI guards without dispatching hardware commands',async()=>{
 const html=await(await onRequestGet()).text();
 const selected=html.slice(html.indexOf('function selectedComputer()'),html.indexOf('function fmtSeen('));
 const readiness=html.slice(html.indexOf('function companionDesktopReadiness('),html.indexOf('function renderComputer('));
 const command=html.slice(html.indexOf('async function computerCommand('),html.indexOf("qs('#computerRefresh').onclick="));
 assert.ok(selected&&readiness&&command,'exercise the functions shipped in the real page');
 const now=Date.now();
 const healthy={id:'software-fixture',online:true,halted:false,last_seen_at:now,
  metadata:{remote_access_enabled:true,engine_heartbeat_at:now,engine_direct_heartbeat_at:now}};
 const cases=[
  ['COMPUTER_DEVICE_OFFLINE',{...healthy,online:false}],
  ['REMOTE_ACCESS_DISABLED_LOCALLY',{...healthy,metadata:{...healthy.metadata,remote_access_enabled:false}}],
  ['OWNER_HALT_ACTIVE',{...healthy,halted:true}],
 ];
 let requests=0;
 for(const [code,device] of cases){
  const context={computerCache:{devices:[device]},computerSelectionPending:false,computerHaltPending:false,computerContextEpoch:0,Date,Number,Error,
   qs:()=>({value:device.id}),jfetch:async()=>{requests++;throw Error('MUST_NOT_DISPATCH');}};
  const api=runInNewContext(selected+'\n'+readiness+'\n'+command+'\n({computerCommand,companionDesktopReadiness})',context,{timeout:1000});
  assert.equal(api.companionDesktopReadiness(device,now).code,code);
  for(const steps of [[{action:'screen.capture'}],[{action:'app.open',app:'notepad'}],
   [{action:'keyboard.type',text:'software guard recipe'}]])
   await assert.rejects(()=>api.computerCommand(steps,steps[0].action!=='screen.capture'),error=>error.message===code);
  assert.equal(requests,0,'offline, denied and halted UI paths cannot reach the command API');
  assert.equal(api.companionDesktopReadiness(healthy,now).ok,true,'the healthy control path remains available');
 }
 // This is a software guard recipe over the real UI source, not a PC capture.
 assert.equal(requests,0);
});

test('ordinary Computer selection uses only the explicit device, never another registered PC',async()=>{
 const html=await(await onRequestGet()).text();
 const a=html.indexOf('let computerCache='),b=html.indexOf("qs('#computerHalt').onclick=",a);
 const elements=new Map(),calls=[];
 const qs=id=>{if(!elements.has(id))elements.set(id,{value:'',textContent:'',style:{},dataset:{},removeAttribute(){}});return elements.get(id)};
 const now=Date.now(),pc=id=>({id,name:id,online:true,halted:false,last_seen_at:now,metadata:{remote_access_enabled:true,engine_heartbeat_at:now,engine_direct_heartbeat_at:now}});
 const devices=[pc('a'),pc('b')];let resolveRead;
 const api=runInNewContext(html.slice(a,b)+'\n({renderComputer,selectedComputer,loadComputer,computerCommand})',{qs,esc:String,Date,JSON,Number,Error,jfetch:(url,opts={})=>{calls.push({url,opts});return new Promise(r=>resolveRead=r)}});
 api.renderComputer({ok:true,devices,selected_id:'a',commands:[]});
 assert.equal(api.selectedComputer().id,'a');
 qs('#computerSelect').value='b';let pending=qs('#computerSelect').onchange();
 assert.equal(api.selectedComputer(),null);
 await assert.rejects(api.computerCommand([{action:'screen.capture'}]),/Aucun ordinateur/);
 resolveRead({ok:true,devices,selected_id:'b',commands:[]});await pending;
 assert.equal(api.selectedComputer().id,'b');
 pending=api.loadComputer();resolveRead({ok:true,devices:[devices[0]],selected_id:'b',commands:[]});await pending;
 assert.equal(api.selectedComputer(),null);assert.equal(qs('#computerState').textContent,'SÉLECTION REQUISE');
 await assert.rejects(api.computerCommand([{action:'screen.capture'}]),/Aucun ordinateur/);
 assert.equal(calls.length,2);
});

test('ordinary STOP does not report success or keep command authority after a wrong-target receipt',async()=>{
 const html=await(await onRequestGet()).text();
 const a=html.indexOf('let computerCache='),b=html.indexOf("qs('#computerHalt').onclick=",a);
 const elements=new Map(),calls=[];
 const qs=id=>{if(!elements.has(id))elements.set(id,{value:'',textContent:'',style:{},dataset:{},removeAttribute(){}});return elements.get(id)};
 const now=Date.now(),device={id:'a',name:'a',online:true,halted:false,last_seen_at:now,metadata:{remote_access_enabled:true,engine_heartbeat_at:now,engine_direct_heartbeat_at:now}};
 const api=runInNewContext(html.slice(a,b)+'\n({renderComputer,selectedComputer,setComputerHalt,computerCommand})',{qs,esc:String,Date,JSON,Number,Error,jfetch:async(url,opts={})=>{calls.push({url,opts});return {ok:true,computer:{id:'b',halted:true}}}});
 api.renderComputer({ok:true,devices:[device],selected_id:'a',commands:[]});
 await api.setComputerHalt(true);
 assert.equal(api.selectedComputer(),null);
 assert.equal(qs('#computerState').textContent,'INDISPONIBLE');
 assert.match(qs('#computerOut').textContent,/HALT non confirmé/);
 await assert.rejects(api.computerCommand([{action:'screen.capture'}]),/Aucun ordinateur/);
 assert.equal(calls.length,1);
});
