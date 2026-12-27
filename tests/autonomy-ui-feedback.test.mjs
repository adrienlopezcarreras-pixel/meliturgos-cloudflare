import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { onRequestGet } from '../src/pages/full-interface-v2.js';

const source = fs.readFileSync(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');

function feedbackApi(){
  const start=source.indexOf('function autonomyReasonText(');
  const end=source.indexOf('function renderPcMode(',start);
  return import('node:vm').then(({runInNewContext})=>runInNewContext(
    source.slice(start,end)+'\n({autonomyCycleFeedback,rememberCycleFeedback,syncCycleFeedback})',
    {qs:selector=>selector==='#melFullFeedback'?desktop:mobile},
  ));
}

const desktop={},mobile={};

test('cycle feedback keeps progress states distinct and hides retired engine codes', async()=>{
  const api=await feedbackApi();
  assert.equal(api.autonomyCycleFeedback('Cycle MEL',{
    advanced:false,status:'BLOCKED',progress:{block_reason:'MAX2_LOCAL_PLAN_UNRESOLVED'},
  }), 'Cycle MEL : bloqué / en attente (moteur indisponible)');
  assert.equal(api.autonomyCycleFeedback('Cycle MEL',{status:'OK',advanced:false}),
    'Cycle MEL : aucune progression confirmée (OK)');
  assert.equal(api.autonomyCycleFeedback('Cycle MEL',{advanced:true,status:'RUNNING'}),
    'Cycle MEL : progression signalée (RUNNING)');
});

test('owner pause supersedes stale cycle feedback without erasing unrelated actions', async()=>{
  const api=await feedbackApi();
  const tick={last_tick_at:new Date(100).toISOString(),status:'BLOCKED',last_block_reason:'MAX2_LOCAL_RECEIPT_REQUIRED'};
  desktop.textContent='Cycle demandé';
  mobile.textContent='30 travaux annulés.';
  api.rememberCycleFeedback(desktop,{progress_watchdog:tick,control:{paused:false,updated_at:50}});
  api.syncCycleFeedback(tick,{paused:true,updated_at:150},151);
  assert.match(desktop.textContent,/pause/i);
  assert.doesNotMatch(desktop.textContent,/MAX2|RECEIPT/);
  assert.equal(mobile.textContent,'30 travaux annulés.');
});

test('desktop and mobile share one pending cycle while owner pause stays independent',async()=>{
  const {runInNewContext}=await import('node:vm');
  const reasonStart=source.indexOf('function autonomyReasonText(');
  const reasonEnd=source.indexOf('function renderAutonomy(',reasonStart);
  const cycleStart=source.indexOf('function autonomyCycleFeedback(');
  const end=source.indexOf('function renderPcMode(',cycleStart);
  const code=source.slice(reasonStart,reasonEnd)+source.slice(cycleStart,end);
  let releaseTick;
  const tick=new Promise(resolve=>{releaseTick=resolve});
  const calls=[];
  const action=runInNewContext(code+'\nautonomyAction',{
    qs:()=>null,renderAutonomy:()=>{},reloadAutonomyAfterAction:async()=>({control:{paused:true}}),
    jfetch:async url=>{
      calls.push(url);
      return url.endsWith('/tick')?tick:{ok:true,control:{paused:true,max_autonomy:false,owner_stopped:true,source:'owner-ui',reason:'owner-emergency-stop',updated_at:1,owner_control_version:1}};
    },
  });
  const cycle='/api/gen2/autonomy/tick',pause='/api/gen2/autonomy/pause';
  const pending=[
    action({id:'melFullCycle',textContent:'Cycle'},cycle,{},'Cycle MEL',{}),
    action({id:'mobileStartCycle',textContent:'Cycle'},cycle,{},'Cycle MEL',{}),
  ];
  await action({id:'melFullStop',textContent:'Pause'},pause,{},'Pause MEL',{});
  releaseTick({tick:{status:'WAITING'},control:{paused:true}});
  await Promise.all(pending);
  assert.deepEqual(calls,[cycle,pause]);
});

test('deployment holds lock owner controls while an owner stop remains resumable', async()=>{
  const html=await(await onRequestGet()).text();
  const start=html.indexOf('function isReleaseAutonomyPause(');
  const end=html.indexOf('function runtimeConfigurationText(',start);
  assert.ok(start>=0&&end>start);
  const {runInNewContext}=await import('node:vm');
  for(const [source,reason,locked] of [
    ['release-predeploy-binder','predeploy-release-safety',true],
    ['release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH',false],
    ['owner-ui','OWNER_STOP',false],
  ]){
    const nodes=new Map();
    const qs=id=>{
      if(!nodes.has(id))nodes.set(id,{textContent:'',disabled:false,className:'',
        previousElementSibling:{textContent:''},classList:{toggle(){}}});
      return nodes.get(id);
    };
    const render=runInNewContext(html.slice(start,end)+
      '\nrenderAutonomy({control:{paused:true,max_autonomy:false,source,reason}}); autonomyControl;',{
        qs,source,reason,document:{querySelector:()=>null},
      });
    assert.equal(render.paused,true);
    assert.equal(qs('#melFullStop').disabled,locked);
    assert.equal(qs('#mobilePauseAutonomy').disabled,locked);
    assert.equal(qs('#melFullCycle').disabled,true);
    assert.equal(qs('#mobileStartCycle').disabled,true);
  }
});

test('a pending Companion stop is displayed as awaiting confirmation, not completed', async()=>{
  const {runInNewContext}=await import('node:vm');
  const start=source.indexOf('const pendingAutonomyActions=');
  const end=source.indexOf('function renderPcMode(',start);
  const action=runInNewContext(source.slice(start,end)+'\nautonomyAction',{
    qs:()=>null,renderAutonomy:()=>{},reloadAutonomyAfterAction:async()=>({}),
    jfetch:async()=>({ok:true,tick:{status:'MISSION_STOP_REQUESTED',mission_job_id:'fixture'},state:{}}),
  });
  const button={id:'next',textContent:'Suivante'},feedback={};
  await action(button,'/api/gen2/autonomy/next-mission',{},'Mission suivante',feedback);
  assert.match(feedback.textContent,/demande enregistrée.*attente de confirmation/);
  assert.doesNotMatch(feedback.textContent,/OK|arrêté|terminé/);
});

test('the verified post-action readback XP remains deduplicated and valid',async()=>{
  const {BOOTSTRAP_CORRECTIONS}=await import('../src/learning/bootstrap-corrections.js');
  const {validateAgentExperience}=await import('../src/learning/agent-xp-protocol.js');
  const lesson=BOOTSTRAP_CORRECTIONS.filter(row=>row.id==='codex-max2-post-action-readback-20261218');
  assert.equal(lesson.length,1);
  assert.equal(validateAgentExperience(lesson[0]).ok,true);
  assert.equal(lesson[0].validated,true);
});

test('failed or partial observation disarms desktop and mobile start without relabelling a stop as resume', async()=>{
  const html=await(await onRequestGet()).text();
  const start=html.indexOf('function isReleaseAutonomyPause(');
  const end=html.indexOf('function runtimeConfigurationText(',start);
  const {runInNewContext}=await import('node:vm');
  const nodes=new Map();
  const qs=id=>{
    if(!nodes.has(id))nodes.set(id,{textContent:'',disabled:false,className:'',
      previousElementSibling:{textContent:''},classList:{toggle(){}}});
    return nodes.get(id);
  };
  const render=runInNewContext(html.slice(start,end)+'\nrenderAutonomy',{
    qs,document:{querySelector:()=>null},
  });
  const starts=['#melFullCycle','#mobileStartCycle'],stops=['#melFullStop','#mobilePauseAutonomy'];
  render({control:{paused:false}});
  for(const id of starts)assert.equal(qs(id).disabled,false);
  for(const snapshot of [{ok:false},{control:{paused:false},ok:false},{control:{}}]){
    render(snapshot);
    for(const id of starts)assert.equal(qs(id).disabled,true);
    for(const id of stops){
      assert.equal(qs(id).disabled,false);
      assert.equal(qs(id).textContent,'Mettre MEL en pause');
    }
    assert.equal(qs('#autonomyBadge').textContent,'NON CONFIRMÉ');
  }
  render({control:{paused:true,source:'release-predeploy-binder',reason:'predeploy-release-safety'}});
  render({ok:false});
  for(const id of stops)assert.equal(qs(id).disabled,true);
  for(const id of starts)assert.equal(qs(id).disabled,true);
});

test('owner intent rechecks the full snapshot, never reverses intent, and a stop supersedes a pending start read',async()=>{
  const {runInNewContext}=await import('node:vm');
  const a=source.indexOf('let ownerAutonomyIntentEpoch='),b=source.indexOf('if(mobilePause)mobilePause.onclick=',a);
  let snapshot=null,read=async()=>snapshot;
  const calls=[],feedback={};
  const request=runInNewContext(source.slice(a,b)+'\nrequestOwnerAutonomy',{
    autonomyControl:{paused:false},pendingAutonomyActions:new Set(),isReleaseAutonomyPause:c=>c.reason==='predeploy-release-safety',
    reloadAutonomyAfterAction:()=>read(),autonomyAction:async(...args)=>{calls.push(args)},
  });
  for(const invalid of [null,{paused:false},{control:{paused:false},ok:false},{control:{paused:true}}]){
    snapshot=invalid;
    await request({},'cycle',feedback);
  }
  assert.equal(calls.length,0);
  snapshot={control:{paused:false}};
  await request({},'cycle',feedback);
  assert.equal(calls[0][1],'/api/gen2/autonomy/tick');
  await request({},'resume',feedback);
  snapshot={control:{paused:true,reason:'predeploy-release-safety'}};
  await request({},'resume',feedback);
  assert.equal(calls.length,1);
  snapshot={control:{paused:true}};
  await request({},'resume',feedback);
  assert.equal(calls[1][1],'/api/gen2/autonomy/resume');
  let finish;
  read=()=>new Promise(resolve=>{finish=resolve});
  const pending=request({},'cycle',feedback);
  await request({},'pause',feedback,'owner-control-center-pause');
  finish({control:{paused:false}});
  await pending;
  assert.equal(calls.length,3);
  assert.equal(calls[2][1],'/api/gen2/autonomy/pause');
});

test('full-state reader never authorizes a fallback and displays the loss of both reads explicitly',async()=>{
  const {runInNewContext}=await import('node:vm');
  const a=source.indexOf('let autonomyRefreshFlight=null;'),b=source.indexOf('function autonomyCycleFeedback(',a);
  assert.ok(a>=0&&b>a);
  const note={textContent:'',dataset:{}},rendered=[],read=[];
  let response=async()=>{throw Error('network unavailable')};
  const load=runInNewContext(source.slice(a,b)+'\n({loadAutonomy,reloadAutonomyAfterAction})',{
    qs:()=>note,refreshPcMode:()=>{},jfetch:async(url)=>{read.push(url);return response(url)},
    renderAutonomy:data=>rendered.push(data),autonomyReasonText:x=>x,
    runtimeConfigurationText:()=> 'configuration',showCoreMessages:()=>{},melSyncMaxActivity:()=>{},
    autonomyRuntimeConfiguration:null,
  });
  assert.equal(await load.reloadAutonomyAfterAction(),null);
  assert.deepEqual(read,['/api/gen2/autonomy/state','/api/gen2/autonomy/control']);
  assert.equal(note.dataset.observation,'unavailable');
  assert.equal(note.textContent,'État autonomie indisponible : aucune lecture confirmée.');
  response=async url=>url.endsWith('/state')?{ok:false,control:{paused:false,max_autonomy:true}}:{ok:true,paused:false,max_autonomy:true};
  assert.equal(await load.reloadAutonomyAfterAction(),null);
  assert.equal(note.dataset.observation,'partial');
  assert.equal(rendered.at(-1).ok,false);
  assert.match(note.textContent,/démarrage non autorisé/);
  response=async url=>url.endsWith('/state')?{ok:true,control:{paused:false}}:{ok:true,control:{paused:false,max_autonomy:true}};
  assert.equal(await load.reloadAutonomyAfterAction(),null);
  assert.equal(note.dataset.observation,'unavailable');
  const full={ok:true,control:{paused:false,max_autonomy:false},runtime_configuration:{}};
  response=async()=>full;
  assert.equal(await load.reloadAutonomyAfterAction(),full);
  assert.equal(note.dataset.observation,'confirmed');
});

test('owner STOP needs an exact write receipt and authenticated current control, never claims a physical stop',async()=>{
  const {runInNewContext}=await import('node:vm');
  const start=source.indexOf('const pendingAutonomyActions='),end=source.indexOf('function renderPcMode(',start);
  const control={paused:true,max_autonomy:false,owner_stopped:true,source:'owner-ui',reason:'owner-control-center-pause',updated_at:123,owner_control_version:123};
  let reply={ok:true,control},observed={ok:true,control},rendered=[];
  const action=runInNewContext(source.slice(start,end)+'\nautonomyAction',{
    qs:()=>null,renderAutonomy:d=>rendered.push(d),reloadAutonomyAfterAction:async()=>observed,jfetch:async()=>reply,
  });
  const button={id:'melFullStop',textContent:'Mettre MEL en pause'},feedback={},body={reason:control.reason};
  const invoke=()=>action(button,'/api/gen2/autonomy/pause',body,'Mise en pause',feedback);
  await invoke();
  assert.match(feedback.textContent,/STOP propriétaire confirmé côté serveur/);
  assert.match(feedback.textContent,/Arrêt physique non confirmé/);
  assert.equal(rendered[0].ok,false,'write response must not arm resume');
  for(const patch of [{ok:false},{control:{...control,owner_stopped:false}},{control:{...control,reason:'other'}},{control:{...control,updated_at:null}},{control:{...control,max_autonomy:true}}]){
    reply={ok:true,control,...patch};
    await assert.rejects(invoke(),/Reçu STOP non vérifié/);assert.match(feedback.textContent,/demande non confirmée/);
  }
  reply={ok:true,control};observed=null;await invoke();
  assert.match(feedback.textContent,/état actuel non confirmé/);
  observed={ok:true,control:{...control,updated_at:124}};await invoke();
  assert.match(feedback.textContent,/contrôle modifié depuis le reçu/);
});

test('mission feedback requires the matching receipt and authenticated current mission state',async()=>{
 const {runInNewContext}=await import('node:vm');
 const f=runInNewContext(source.slice(source.indexOf('function missionActionFeedback('),source.indexOf('async function autonomyAction('))+'\nmissionActionFeedback');
 const next='/api/gen2/autonomy/next-mission',del='/api/gen2/autonomy/delete-mission';
 const state=(status,id='fixture')=>({ok:true,control:{paused:true},recent_activity:[{id,status,requested_by:'mel-autonomy'}]});
 const reply=(status,tick)=>({ok:true,state:state(status),tick:{status:tick,mission_job_id:'fixture',next_job_id:null}});
 for(const [url,status,tick,expected] of [[next,'QUEUED','MISSION_SKIPPED','mission remise en file'],[del,'CANCELLED','MISSION_CANCELLED','mission annulée, trace conservée']]){
  const d=reply(status,tick);
  assert.match(f(url,'Action',d,state(status)),new RegExp(expected+'.*pause'));
  assert.match(f(url,'Action',d,state(status,'wrong')),/état actuel.*non confirmé/);
  assert.match(f(url,'Action',{...d,state:state('PLANNING')},state(status)),/discordant.*non confirmé/);
  assert.match(f(url,'Action',{...d,ok:false},state(status)),/demande non confirmée/);
  assert.match(f(url,'Action',{...d,tick:{status:tick}},state(status)),/demande non confirmée/);
 }
 assert.match(f(del,'Action',reply('QUEUED','MISSION_SKIPPED'),state('QUEUED')),/demande non confirmée/);
});

test('next and delete share one mission mutation lock without blocking STOP',async()=>{
 const {runInNewContext}=await import('node:vm');
 const start=source.indexOf('const pendingAutonomyActions='),end=source.indexOf('function renderPcMode(',start);
 let resolveNext;const pending=new Promise(resolve=>{resolveNext=resolve}),calls=[];
 const action=runInNewContext(source.slice(start,end)+'\nautonomyAction',{
  qs:()=>null,renderAutonomy:()=>{},reloadAutonomyAfterAction:async()=>({}),
  jfetch:async url=>{calls.push(url);return url.endsWith('/next-mission')?pending:{ok:true,control:{paused:true,max_autonomy:false,owner_stopped:true,source:'owner-ui',reason:'owner-stop',updated_at:1,owner_control_version:1}};},
 });
 const next='/api/gen2/autonomy/next-mission',del='/api/gen2/autonomy/delete-mission',stop='/api/gen2/autonomy/pause';
 const first=action({id:'next',textContent:'Suivante'},next,{},'Suivante',{});
 assert.equal(await action({id:'delete',textContent:'Supprimer'},del,{},'Supprimer',{}),null);
 await action({id:'melFullStop',textContent:'STOP'},stop,{reason:'owner-stop'},'STOP',{});
 resolveNext({ok:true,tick:{status:'MISSION_STOP_REQUESTED',mission_job_id:'fixture'}});
 await first;assert.deepEqual(calls,[next,stop]);
});
