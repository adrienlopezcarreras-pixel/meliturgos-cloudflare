import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');

test('activity stays above both floating widgets and keeps its close control reachable',async()=>{
  const level=selector=>Number(source.split(selector+'{position:fixed;')[1].split('}')[0].match(/z-index:(\d+)/)[1]);
  assert.ok(level('.autonomy-activity-panel')>level('.mel-code-live-panel'));
  assert.ok(level('.autonomy-activity-panel')>level('.professor-objective-panel'));
  assert.match(source,/\.autonomy-activity-head\{position:sticky/);
  assert.match(source,/id="melFullActivity"[^>]+aria-controls="desktopActivityPanel" aria-expanded="false"/);
  const doc={body:{},addEventListener(key,fn){this[key]=fn},querySelector(){return null}};
  const narrow={matches:false,addEventListener(key,fn){this[key]=fn}};
  const control=()=>({isConnected:true,focus(){doc.activeElement=this},getClientRects(){return [1]},setAttribute(k,v){this[k]=v}});
  const trigger=control(),close=control(),panel={hidden:true,contains:el=>el===close};
  doc.activeElement=trigger;
  let loads=0;
  const code=source.slice(source.indexOf('function bindDesktopActivity('),source.indexOf('\nbindDesktopActivity(qs,'));
  const bind=runInNewContext('('+code+')');
  bind(s=>s==='#melFullActivity'?trigger:close,panel,doc,narrow,async()=>{loads++});
  await trigger.onclick();
  assert.equal(doc.activeElement,close);
  assert.equal(trigger['aria-expanded'],'true');
  doc.keydown({key:'Escape',isComposing:true});
  assert.equal(panel.hidden,false);
  doc.keydown({key:'Escape',preventDefault(){}});
  assert.equal(trigger['aria-expanded'],'false');
  assert.equal(doc.activeElement,trigger);
  await trigger.onclick();
  close.onclick();
  assert.equal(panel.hidden,true);
  await trigger.onclick();
  narrow.change({matches:true});
  assert.equal(panel.hidden,true);
  assert.equal(loads,3);
});

test('both activity controls share a single confirmation and can be used again after a confirmed or uncertain result',async()=>{
 const make=()=>({dataset:{},disabled:false,textContent:''});
 const desktop=make(),mobile=make(),status=make(),other=make();
 const lookup={'#melClearActivity':desktop,'#mobileClearActivity':mobile,'#activityResetResult':status,'#mobileAutonomyFeedback':other};
 let agree=false,confirmations=0,posts=0,resolve;
 const updates=[];
 const code=source.slice(source.indexOf('async function clearActivityList('),source.indexOf('async function loadWork(){'));
 runInNewContext(code,{qs:key=>lookup[key],desktopPanel:{hidden:true},
   syncCycleFeedback:(...args)=>updates.push(args),
   window:{confirm(text){confirmations++;assert.match(text,/Annuler tous les travaux ouverts/);return agree}},
   jfetch:async(url,opts)=>{
     assert.equal(url,'/api/gen2/autonomy/activity/reset');assert.equal(opts.method,'POST');
     posts++;return new Promise(r=>{resolve=r});
   }});
 await desktop.onclick();
 assert.equal(posts,0);
 agree=true;
 const pending=desktop.onclick();
 assert.ok(desktop.disabled&&mobile.disabled);
 await mobile.onclick();
 assert.equal(confirmations,2);
 const activity={control:{paused:true},watchdog:{status:'BLOCKED'}};
 resolve({ok:true,reset:{ok:true,cancelled_active:2,epoch:55},activity});
 await pending;
 assert.equal(posts,1);
 assert.equal(status.textContent,'2 travaux annulés.');
 assert.deepEqual(updates,[[activity.watchdog,activity.control,55]]);
 assert.ok(!desktop.disabled&&!mobile.disabled);
 const uncertain=mobile.onclick();
 resolve({ok:true});
 await uncertain;
 assert.match(other.textContent,/non confirmée/);
 assert.equal(posts,2);
 assert.equal(updates.length,1);
 assert.ok(!desktop.disabled&&!mobile.disabled);
});

test('phone composer keeps send and stop side by side and reserves the full width for deferred sending',()=>{
  const phone=source.slice(source.indexOf('@media(max-width:680px){\n  .sidebar #nav'));
  assert.ok(phone.includes('#chatForm{grid-template-columns:repeat(6,minmax(0,1fr))'));
  for(const [id,area] of [['chatInput','1/1/2/-1'],['chatAttach','2/1/3/3'],['chatSend','2/3/3/5'],
    ['chatInterrupt','2/5/3/7'],['chatSendAfter','3/1/4/-1']]){
    assert.ok(phone.includes('#chatForm #'+id+'{grid-area:'+area),id);
  }
});

test('the chat activity control opens, refreshes and restores focus on a narrow screen',async()=>{
  const doc={body:{},addEventListener(key,fn){this[key]=fn},querySelector(){return null}};
  const narrow={matches:true,addEventListener(key,fn){this[key]=fn}};
  const control=()=>({isConnected:true,focus(){doc.activeElement=this},getClientRects(){return [1]},setAttribute(k,v){this[k]=v}});
  const trigger=control(),close=control(),notice=control(),panel={hidden:true,contains:el=>el===close};
  const code=source.slice(source.indexOf('function bindDesktopActivity('),source.indexOf('\nbindDesktopActivity(qs,'));
  const bind=runInNewContext('('+code+')');
  let loads=0;
  bind(s=>s==='#melFullActivity'?trigger:close,panel,doc,narrow,async()=>{loads++});
  for(const from of [trigger,notice]){
    doc.activeElement=from;
    await trigger.onclick();
    assert.equal(panel.hidden,false);
    assert.equal(trigger['aria-expanded'],'true');
    assert.equal(doc.activeElement,close);
    close.onclick();
    assert.equal(panel.hidden,true);
    assert.equal(trigger['aria-expanded'],'false');
    assert.equal(doc.activeElement,from);
  }
  assert.equal(loads,2);
  assert.doesNotMatch(source,/\.autonomy-activity-panel\s*\{\s*display:\s*none\s*!important/);
});

test('collapsed history distinguishes a successful diagnostic from proof of the original behavior',()=>{
  const start=source.indexOf('function activityTime(');
  const render=runInNewContext(source.slice(start,source.indexOf('let activityTimer',start))+';activityMarkup',
    {esc:String,finiteMetric:n=>Number.isFinite(n)?n:null});
  const summary=(pipeline,status='COMPLETED')=>{
    const html=render({ok:true,jobs:[{id:'proof',status,pipeline}]});
    return html.match(/data-activity-job="proof"[^>]*><summary>(.*?)<\/summary>/)[1];
  };
  const missing={key:'original-proof',state:'blocked'};
  assert.match(summary([missing]),/Diagnostic réussi · preuves manquantes/);
  assert.doesNotMatch(summary([missing]),/COMPLETED/);
  assert.match(summary([missing],'FAILED'),/FAILED/);
  assert.match(summary([{...missing,state:'done'}]),/COMPLETED/);
  assert.match(summary([{key:'unrelated',state:'blocked'}]),/COMPLETED/);
});
