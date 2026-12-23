import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');

test('a pending mission stop is displayed as awaiting confirmation, not completed',async()=>{
  const {runInNewContext}=await import('node:vm');
  const start=source.indexOf('const pendingAutonomyActions=');
  const end=source.indexOf('function renderPcMode(',start);
  const action=runInNewContext(source.slice(start,end)+'\nautonomyAction',{
    qs:()=>null,renderAutonomy:()=>{},reloadAutonomyAfterAction:async()=>({}),
    jfetch:async()=>({tick:{status:'MISSION_STOP_REQUESTED'},state:{}}),
  });
  const button={id:'next',textContent:'Suivante'},feedback={};
  await action(button,'/api/gen2/autonomy/next-mission',{},'Mission suivante',feedback);
  assert.match(feedback.textContent,/demande enregistrée.*attente de confirmation/);
  assert.doesNotMatch(feedback.textContent,/OK|arrêté|terminé/);
});

test('MAX2 cycle feedback follows a newer watchdog, preserves other actions and rejects older snapshots',async()=>{
  const {runInNewContext}=await import('node:vm');
  const start=source.indexOf('function autonomyCycleFeedback(');
  const end=source.indexOf('async function autonomyAction(',start);
  const desktop={},mobile={};
  const api=runInNewContext(source.slice(start,end)+'\n({autonomyCycleFeedback,rememberCycleFeedback,syncCycleFeedback})',
    {qs:selector=>selector==='#melFullFeedback'?desktop:mobile});
  const deferred=api.autonomyCycleFeedback('Cycle MEL',{advanced:false,max2:{kind:'LOCAL_TEACHER_PARKED',code:'MAX2_LOCAL_PLAN_DEFERRED'}});
  assert.match(deferred,/second passage.*conservés.*aucune commande/);
  assert.doesNotMatch(deferred,/progression|terminé|réussi/);
  assert.doesNotMatch(api.autonomyCycleFeedback('Cycle MEL',{max2:{kind:'WAIT',code:'MAX2_LOCAL_PLAN_DEFERRED'}}),/second passage/);
  const tick={advanced:true,max2:{kind:'LOCAL_TEACHER_STALE_ARCHIVED',code:'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED'}};
  const pair={...tick,max2:{...tick.max2,kind:'LOCAL_PLAN_REJECTION_ARCHIVED'}};
  assert.match(api.autonomyCycleFeedback('Cycle MEL',pair),/Deux plans rejetés et archivés.*Teacher/);
  assert.doesNotMatch(api.autonomyCycleFeedback('Cycle MEL',{...pair,paused:true}),/plans rejetés/);
  for(const kind of ['LOCAL_CODE_REJECTION_ARCHIVED','LOCAL_CODE_FAILURE_ARCHIVED']){
    const archived={...tick,max2:{...tick.max2,kind}};
    assert.match(api.autonomyCycleFeedback('Cycle MEL',archived),/code archivé.*sans renvoi/);
    assert.doesNotMatch(api.autonomyCycleFeedback('Cycle MEL',{...archived,paused:true}),/code archivé/);
  }
  const at=n=>new Date(100000+n).toISOString();
  for(const node of [desktop,mobile]){
    node.textContent=api.autonomyCycleFeedback('Cycle MEL',tick);
    assert.match(node.textContent,/archiv/i);assert.doesNotMatch(node.textContent,/progression signalée/);
    api.rememberCycleFeedback(node,{progress_watchdog:{last_tick_at:at(1)}});
  }
  mobile.textContent='Sauvegarde en cours';
  const update=(n,code,status='BLOCKED')=>api.syncCycleFeedback({last_tick_at:at(n),last_block_reason:code,status});
  update(2,'MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED');
  assert.match(desktop.textContent,/MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED/);
  assert.doesNotMatch(desktop.textContent,/REINSPECTION/);
  assert.equal(mobile.textContent,'Sauvegarde en cours');
  update(1,'PREVIOUS');
  assert.match(desktop.textContent,/MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED/);
  update(3,'PRIVATE TEXT');
  assert.doesNotMatch(desktop.textContent,/PRIVATE|PLAN_COMMAND/);
  update(4,null,'ADVANCING');
  assert.match(desktop.textContent,/progression/i);
  update(5,'MAX2_LOCAL_PLAN_DEFERRED','WAITING_EXTERNAL');
  assert.match(desktop.textContent,/second passage.*missions peuvent avancer/);
  update(6,'MAX2_LOCAL_PLAN_DEFERRED','PAUSED');
  assert.doesNotMatch(desktop.textContent,/second passage/);
  assert.match(desktop.textContent,/pause/i);
  assert.doesNotMatch(desktop.textContent,/progression/i);
  update(7,'AUTONOMY_TICK_TIMEOUT','NO_PROGRESS');
  assert.match(desktop.textContent,/Délai du cycle dépassé.*reçus/);
  const cases=[
    ['MAX2_LOCAL_CONTROL_INTERRUPTED','LOCAL_TEACHER_PARKED',/Contrôle PC interrompu.*sans renvoi/],
    ['MAX2_LOCAL_PLAN_RETRY_LIMIT','LOCAL_TEACHER_PARKED',/essais de plan épuisés/i],
    ['AUTONOMY_TICK_TIMEOUT','TICK_TIMEOUT',/Délai du cycle dépassé.*reçus/],
    ['MAX2_LOCAL_TEACHER_RETRY_READY','LOCAL_TEACHER_RETRY_ARCHIVED',/prochain cycle.*aucun plan validé/i],
    ['MAX2_LOCAL_CODE_DEFERRED','LOCAL_CODE_DEFERRED',/code à revoir au second passage/i],
    ['MAX2_LOCAL_CODE_RETRY_LIMIT','LOCAL_CODE_DEFERRED',/essais de code épuisés/i],
  ];
  let step=7;
  for(const [code,kind,words] of cases){
    assert.match(api.autonomyCycleFeedback('Cycle MEL',{max2:{kind,code}}),words);
    assert.doesNotMatch(api.autonomyCycleFeedback('Cycle MEL',{paused:true,max2:{kind,code}}),words);
    update(++step,code,'WAITING_EXTERNAL');
    assert.match(desktop.textContent,words);
    update(++step,code,'PAUSED');
    assert.doesNotMatch(desktop.textContent,words);
  }
});

test('pause and cancellation supersede old Teacher feedback even when the heartbeat has not moved',async()=>{
  const {runInNewContext}=await import('node:vm');
  const start=source.indexOf('function autonomyCycleFeedback(');
  const end=source.indexOf('async function autonomyAction(',start);
  const desktop={},mobile={};
  const api=runInNewContext(source.slice(start,end)+'\n({rememberCycleFeedback,syncCycleFeedback})',
    {qs:selector=>selector==='#melFullFeedback'?desktop:mobile});
  const blocked=n=>({last_tick_at:new Date(n).toISOString(),status:'BLOCKED',last_block_reason:'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED'});
  const running={paused:false,updated_at:10},pause={paused:true,updated_at:30};
  for(const node of [desktop,mobile]){
    node.textContent='Cycle bloqué · MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED';
    api.rememberCycleFeedback(node,{progress_watchdog:blocked(20),control:running});
  }
  api.syncCycleFeedback(blocked(20),pause,31);
  api.syncCycleFeedback(blocked(40),running);
  api.syncCycleFeedback(blocked(40),pause);
  for(const node of [desktop,mobile]){
    assert.match(node.textContent,/pause/i);
    assert.doesNotMatch(node.textContent,/bloqué|TEACHER/);
  }
  mobile.textContent='30 travaux annulés.';
  const resumed={paused:false,updated_at:50};
  api.syncCycleFeedback(blocked(40),resumed);
  assert.match(desktop.textContent,/prochain cycle/);
  api.syncCycleFeedback(blocked(55),resumed);
  assert.match(desktop.textContent,/TEACHER/);
  api.syncCycleFeedback(undefined,undefined,60);
  api.syncCycleFeedback(blocked(55),resumed);
  assert.match(desktop.textContent,/prochain cycle/);
  api.syncCycleFeedback({...blocked(61),status:'ADVANCING'},resumed);
  assert.match(desktop.textContent,/progression/);
  assert.equal(mobile.textContent,'30 travaux annulés.');
  desktop.textContent='Cycle bloqué';
  api.rememberCycleFeedback(desktop,{progress_watchdog:blocked(70),control:{paused:true,updated_at:65}});
  assert.match(desktop.textContent,/pause/i);
  // Every ordering of the same readings must converge to the newest state.
  function* orders(rows){
    if(!rows.length){yield [];return}
    for(let i=0;i<rows.length;i++)for(const tail of orders(rows.filter((_,k)=>k!==i)))yield [rows[i],...tail];
  }
  const reads=[[blocked(20),running],[blocked(20),pause,31],[blocked(40),pause],
    [blocked(40),resumed],[undefined,undefined,60],[{...blocked(61),status:'ADVANCING'},resumed]];
  let count=0;
  for(const order of orders(reads)){
    desktop.textContent='Cycle demandé';
    api.rememberCycleFeedback(desktop,{progress_watchdog:blocked(11),control:running});
    for(const args of order)api.syncCycleFeedback(...args);
    assert.match(desktop.textContent,/progression/);
    count++;
  }
  assert.equal(count,720);
});
