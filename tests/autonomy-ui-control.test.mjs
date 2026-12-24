import test from 'node:test';
import { recordAutonomyProgressWatchdog } from '../src/evolution/autonomy-progress-watchdog.js';
import assert from 'node:assert/strict';
import { onRequestGet } from '../src/pages/full-interface-v2.js';

test('full mode exposes phone-only autonomy controls without replacing desktop layout', async () => {
  const response = await onRequestGet();
  assert.equal(response.status, 200);
  const html = await response.text();

  assert.match(html, /id="autonomyBadge"/);
  assert.match(html, /id="autonomyMode"/);
  assert.match(html, /id="autonomyNext"/);
  assert.match(html, /class="mobile-home-controls"/);
  assert.doesNotMatch(html, /id="mobileMaxAutonomy"/);
  assert.match(html, /<header class="top">[\s\S]*?<button id="melFullMax"[^>]*>Lancer MAX2<\/button>[\s\S]*?<\/header>/);
  assert.match(html, /id="melFullMax2Mandate"[^>]*>Mandat local Teacher MAX2<\/button>/);
  assert.match(html, /id="max2MandateDialog"/);
  assert.match(html, /mountMax2Mandate\(document,jfetch,reloadAutonomyAfterAction\)/);
  assert.match(html, /function max2DraftIdentity/);
  assert.match(html, /function mountMax2Mandate/);
  assert.match(html, /id="mobileStartCycle"/);
  assert.match(html, /id="mobilePauseAutonomy"/);
  assert.doesNotMatch(html, /id="mobileResumeAutonomy"/);
  assert.match(html, /id="mobileActivityAutonomy"/);
  assert.match(html, /\/api\/gen2\/autonomy\/max/);
  assert.match(html, /\/api\/gen2\/autonomy\/tick/);
  assert.match(html, /\/api\/gen2\/autonomy\/pause/);
  assert.match(html, /mobilePause[^\n]*\/api\/gen2\/autonomy\/resume/);
  assert.match(html, /\.mobile-home-controls\{display:none\}/);
  assert.match(html, /@media\(max-width:960px\)[\s\S]*\.mobile-home-controls\{display:grid/);
  assert.match(html, /production verrouillée/i);
});


test('rollback safety pause permits explicit owner controls while deployment pauses remain locked', async () => {
  const { runInNewContext } = await import('node:vm');
  const html = await (await onRequestGet()).text();
  const start = html.indexOf('function renderAutonomy(state)');
  const end = html.indexOf('async function loadAutonomy()', start);
  const helperStart = html.indexOf('function isReleaseAutonomyPause(');
  const helper = helperStart < 0 ? '' : html.slice(helperStart, html.indexOf('let autonomyControl=', helperStart));
  for (const [source, reason, locked] of [
    ['release-predeploy-binder', 'predeploy-release-safety', true],
    ['release-launch-bootstrap', 'predeploy-release-safety', true],
    ['release-launch-bootstrap', 'NEW_RELEASE_AWAITING_OWNER_LAUNCH', false],
    ['release-rollback-restore', 'restore-predeploy-autonomy-state', false],
    ['owner-ui', 'owner-emergency-stop', false],
    ['watchdog', 'NO_PROGRESS', false],
  ]) {
    const nodes = new Map();
    const qs = id => {
      if (!nodes.has(id)) nodes.set(id, {classList:{toggle(){}},disabled:false});
      return nodes.get(id);
    };
    const control = {paused:true,max_autonomy:false,max_remembered:false,source,reason};
    runInNewContext(helper + html.slice(html.indexOf('function max2CutoverLive('),start) + html.slice(start,end) + ";renderAutonomy({control,runtime_configuration:{engine:'MAX2_ONLY'}});", {
      autonomyControl:{},control,qs,document:{querySelector:()=>null},
    });
    for (const id of ['#melFullMax','#melFullStop','#mobilePauseAutonomy']) {
      assert.equal(qs(id).disabled, locked, source + ':' + id);
    }
    for (const id of ['#melFullCycle','#mobileStartCycle']) assert.equal(qs(id).disabled,true);
    assert.equal(control.paused,true,'render must never resume runtime');
  }
});

test('the learning corpus includes codex-max2-post-action-readback-20261218 once',async()=>{
 const {BOOTSTRAP_CORRECTIONS}=await import('../src/learning/bootstrap-corrections.js');
 const {validateAgentExperience}=await import('../src/learning/agent-xp-protocol.js');
 const lessons=BOOTSTRAP_CORRECTIONS.filter(row=>row.id==='codex-max2-post-action-readback-20261218');
 assert.equal(lessons.length,1);
 assert.equal(validateAgentExperience(lessons[0]).ok,true);
 assert.equal(lessons[0].validated,true);
});

async function controlRuntime(read,write) {
 const {runInNewContext}=await import('node:vm');
 const html=await(await onRequestGet()).text();
 const section=(from,to)=>{
  const start=html.indexOf(from),end=html.indexOf(to,start);
  assert.ok(start>=0&&end>start);
  return html.slice(start,end);
 };
 const nodes=new Map();
 const qs=id=>{
  if(!nodes.has(id))nodes.set(id,{id:id.slice(1),hidden:true,disabled:true,classList:{toggle(){}},textContent:''});
  return nodes.get(id);
 };
 const snapshots=[];
 const context={qs,melSyncMaxActivity:value=>snapshots.push(value),document:{querySelector:()=>null},isReleaseAutonomyPause:()=>false,
  getInflight:new Map(),requestTimeoutMs:()=>5000,refreshPcMode(){},
  fetchJsonWithTimeout:read,fetchActionWithReceipt:write,topMax:qs('#melFullMax')};
 const runtime=runInNewContext(section('async function jfetch(','async function loadCapabilitiesData(')+
  section('let autonomyControl={paused:true,max_autonomy:false','function renderPcMode(')+
  section('let max2LaunchInFlight=false;','if(topCycle)')+
  ';({loadAutonomy,renderAutonomy,autonomyAction,jfetch})',context);
 return {...runtime,qs,snapshots};
}
function controlSnapshot(active) {
 return {ok:true,control:{paused:!active,max_autonomy:active,updated_at:active?40:41,
  owner_control_version:active?1:2,max2_one_click_intent:active?{schema:'test'}:null},
  runtime_configuration:{engine:'MAX2_ONLY'},progress_watchdog:{status:active?'WAITING_EXTERNAL':'IDLE'},
  next:{id:active?'A':'B',title:active?'en attente':'en pause'}};
}

test('a pre-stop dashboard read cannot undo the fresh readback or authorize another action',async()=>{
 for(const fail of [false,true]){
  let release,reads=0,writes=0;
  const slow=new Promise((resolve,reject)=>{release=()=>fail?reject(Error('late')):resolve(controlSnapshot(true));});
  const ui=await controlRuntime(async url=>{
   assert.equal(url,'/api/gen2/autonomy/state');
   return ++reads===1?slow:controlSnapshot(false);
  },async()=>{writes++;return controlSnapshot(false);});
  ui.renderAutonomy(controlSnapshot(true));
  const initial=ui.loadAutonomy(),duplicate=ui.loadAutonomy();
  const stop=ui.autonomyAction(ui.qs('#melFullMax'),'/api/gen2/autonomy/max',{enabled:false},'MAX2');
  await new Promise(resolve=>setImmediate(resolve));
  release();
  await Promise.all([initial,duplicate,stop]);
  assert.equal(reads,2);
  assert.equal(writes,1);
  assert.equal(ui.snapshots.length,1);
  assert.equal(ui.snapshots[0].paused,true);
  assert.equal(ui.qs('#autonomyBadge').textContent,'PAUSE');
  assert.match(ui.qs('#autonomyNext').textContent,/en pause/);
  assert.equal(ui.qs('#melFullMax').textContent,'Lancer MAX2');
  assert.equal(ui.qs('#melFullCycle').disabled,true);
 }
});

test('finishing the MAX button handler preserves the refreshed status, next task and metrics',async()=>{
 const waiting=controlSnapshot(true),initial=controlSnapshot(false);
 const ui=await controlRuntime(async url=>url.includes('view=launch')?initial:waiting,async()=>waiting);
 ui.renderAutonomy(initial);
 await ui.qs('#melFullMax').onclick();
 assert.equal(ui.qs('#autonomyBadge').textContent,'MAX ATTENTE');
 assert.match(ui.qs('#autonomyNext').textContent,/en attente/);
 assert.match(ui.qs('#autonomyProgress').textContent,/ATTENTE/);
});

test('an explicit launch read cannot reuse an older in-flight launch snapshot',async()=>{
 let reads=0,release;
 const slow=new Promise(resolve=>{release=resolve;});
 const ui=await controlRuntime(async()=>++reads===1?slow:controlSnapshot(false));
 const url='/api/gen2/autonomy/state?view=launch';
 const first=ui.jfetch(url,{cache:'no-store'});
 const second=ui.jfetch(url,{cache:'no-store'});
 release(controlSnapshot(true));
 assert.equal((await first).control.paused,false);
 assert.equal((await second).control.paused,true);
 assert.equal(reads,2);
});

test('an interrupted MAX command is read back once with no automatic replay',async()=>{
 for(const offline of [false,true]){
  const initial=controlSnapshot(false);
  let writes=0;
  const reads=[];
  const ui=await controlRuntime(async url=>{
   reads.push(url);
   if(reads.length===1)return initial;
   if(offline)throw Error('offline');
   return controlSnapshot(true);
  },async()=>{writes++;throw Error('receipt lost');});
  ui.renderAutonomy(initial);
  const max=ui.qs('#melFullMax');
  await Promise.all(Array.from({length:30},()=>max.onclick()));
  assert.equal(writes,1);
  assert.equal(reads.filter(x=>x.endsWith('/state')).length,1);
  assert.equal(max.disabled,offline);
  assert.match(ui.qs('#max2LaunchFeedback').textContent,offline?/non confirmé/:/relu après interruption/);
  if(!offline)assert.equal(ui.qs('#autonomyBadge').textContent,'MAX ATTENTE');
 }
});

test('phone and desktop share a pending cycle while owner pause remains independent',async()=>{
 let release;
 const slow=new Promise(resolve=>{release=resolve;});
 const writes=[];
 const ui=await controlRuntime(async()=>controlSnapshot(false),async url=>{
  writes.push(url);
  if(url.endsWith('/tick'))return slow;
  return controlSnapshot(false);
 });
 ui.renderAutonomy(controlSnapshot(true));
 const cycle='/api/gen2/autonomy/tick',pause='/api/gen2/autonomy/pause';
 const requests=Array.from({length:20},(_,i)=>ui.autonomyAction(
  ui.qs(i%2?'#mobileStartCycle':'#melFullCycle'),cycle,{},'Cycle'));
 await ui.autonomyAction(ui.qs('#melFullStop'),pause,{},'Pause');
 release({tick:{status:'WAITING'}});
 await Promise.all(requests);
 assert.deepEqual(writes,[cycle,pause]);
 assert.equal(ui.qs('#melFullCycle').disabled,true);
 assert.equal(ui.qs('#mobileStartCycle').disabled,true);
});

test('one visible MAX2 button sends only a bounded launch request, then stops the same delegation',async()=>{
 const {runInNewContext}=await import('node:vm');
 const html=await(await onRequestGet()).text();
 const start=html.indexOf('let max2LaunchInFlight=false;'),end=html.indexOf('if(topCycle)',start);
 assert.ok(start>=0&&end>start);
 for(const active of [false,true]){
  const control={paused:!active,max_autonomy:active,owner_control_version:42,updated_at:43,...(active?{max2_one_click_intent:{schema:'test'}}:{})};
  const runtime_configuration={engine:'MAX2_ONLY'};
  const topMax={disabled:false},calls=[];
  const ctx={topMax,autonomyControl:control,autonomyRuntimeConfiguration:runtime_configuration,
   qs:()=>({}),renderAutonomy:()=>{},loadAutonomy:async()=>{},
   jfetch:async(url,opts)=>{calls.push({url,method:opts.method});return {ok:true,control,runtime_configuration};},
   autonomyAction:async(button,url,body)=>{calls.push({url,body:JSON.parse(JSON.stringify(body))});}};
  runInNewContext(html.slice(start,end),ctx);await topMax.onclick();
  assert.deepEqual(calls,[{url:'/api/gen2/autonomy/state?view=launch',method:'GET'},
   {url:'/api/gen2/autonomy/max',body:active?{enabled:false}:{enabled:true,max2_one_click:true,max2_observed_control_version:42,max2_observed_control_revision:43}}]);
 }
});
test('a stale start/stop label cannot send a mutation after state changes',async()=>{
 const {runInNewContext}=await import('node:vm');
 const html=await(await onRequestGet()).text();
 const start=html.indexOf('let max2LaunchInFlight=false;'),end=html.indexOf('if(topCycle)',start);
 const topMax={disabled:false},runtime_configuration={engine:'MAX2_ONLY'};
 let writes=0;
 runInNewContext(html.slice(start,end),{topMax,autonomyControl:{paused:true,max_autonomy:false},
  autonomyRuntimeConfiguration:runtime_configuration,qs:()=>({}),renderAutonomy:()=>{},loadAutonomy:async()=>{},
  jfetch:async()=>({ok:true,runtime_configuration,control:{paused:false,max_autonomy:true,max2_one_click_intent:{}}}),
  autonomyAction:async()=>{writes++;}});
 await topMax.onclick();assert.equal(writes,0);
});

test('MAX2 launch recovers from dashboard failure but fails closed when authenticated state is lost',async()=>{
 const {runInNewContext}=await import('node:vm');
 const html=await(await onRequestGet()).text();
 const start=html.indexOf('let autonomyControl={paused:true,max_autonomy:false');
 const end=html.indexOf('function autonomyCycleFeedback(',start);
 assert.ok(start>=0&&end>start);
 const nodes=new Map();
 const qs=id=>{if(!nodes.has(id))nodes.set(id,{classList:{toggle(){}},disabled:true,hidden:false,textContent:''});return nodes.get(id)};
 const control={paused:true,max_autonomy:false,owner_control_version:42,updated_at:43};
 let mode='ready';const reads=[];
 const ctx={qs,document:{querySelector:()=>null},isReleaseAutonomyPause:()=>false,
  jfetch:async(url)=>{reads.push(url);
   if(url==='/api/gen2/autonomy/state')throw Error('dashboard timeout');
   if(url==='/api/gen2/autonomy/state?view=launch'&&mode==='retired')
     return {ok:true,control,runtime_configuration:{engine:'MAX2_RETIRED',disabled_reason:'MAX2_RETIRED'}};
   if(url==='/api/gen2/autonomy/state?view=launch'&&mode!=='lost')
     return {ok:true,control,runtime_configuration:{engine:'MAX2_ONLY',disabled_reason:mode==='veto'?'MAX2_LOCAL_RUNTIME_DISABLED':null}};
   throw Error('state unavailable');
  }};
 const refresh=runInNewContext(html.slice(start,end)+';loadAutonomy',ctx);
 await refresh();
 assert.deepEqual(reads,['/api/gen2/autonomy/state','/api/gen2/autonomy/state?view=launch']);
 assert.equal(qs('#melFullMax').disabled,false);
 mode='veto';await refresh();
 assert.equal(qs('#melFullMax').disabled,true);
 assert.match(qs('#max2LaunchFeedback').textContent,/MAX2_LOCAL_RUNTIME_DISABLED/);
 mode='lost';await refresh();
 assert.equal(qs('#melFullMax').disabled,true);
 assert.match(qs('#max2LaunchFeedback').textContent,/état authentifié du moteur non reçu/);
 mode='retired';await refresh();
 assert.equal(qs('#melFullMax').hidden,true);
});

async function progressScreen() {
  const { runInNewContext } = await import('node:vm');
  const html = await (await onRequestGet()).text();
  const start = html.indexOf('let autonomyControl={paused:true,max_autonomy:false');
  const end = html.indexOf('function autonomyCycleFeedback(', start);
  assert.ok(start > 0 && end > start);
  const nodes = new Map(), now = Date.now();
  const qs = id => {
    if (!nodes.has(id)) nodes.set(id,{classList:{toggle(){}},textContent:''});
    return nodes.get(id);
  };
  let snapshot;
  const refresh = runInNewContext(html.slice(start,end)+';loadAutonomy',{
    qs, document:{querySelector:qs}, isReleaseAutonomyPause:()=>false, refreshPcMode(){},
    jfetch:async (path,options)=>{
      assert.equal(path,'/api/gen2/autonomy/state');
      assert.equal(options?.method || 'GET','GET');
      return snapshot;
    },
  });
  const sha='a'.repeat(40);
  const grant={schema:'mel.max2.owner-cutover/v1',jobId:'mission-1',workerSha:sha,
    executionPolicy:'LOCAL_ONLY',ownerControlVersion:17,approvedAt:now-60000,expiresAt:now+60000};
  const intent={schema:'mel.max2.one-click-intent/v1',workerSha:sha,
    ownerControlVersion:17,issuedAt:now-60000,expiresAt:now-60000+86400000,policy:{executionPolicy:'LOCAL_ONLY'}};
  const base={ok:true,runtime_configuration:{engine:'MAX2_ONLY',deployed_sha:sha,launch_approved_sha:sha,sha_match:true,
      runtime_enabled:true,local_runtime_enabled:true,local_execution_proven:false},
    control:{paused:false,max_autonomy:true,owner_control_version:17,launch_approved_sha:sha,max2_cutover:grant},
    active_jobs:[{id:'mission-1',requested_by:'mel-autonomy',status:'TEACHER_APPROVED',updated_at:now-2000}],
    max2_local_admission:{schema:'mel.max2.local-release-preflight/v1',production_readiness:false,
      provider_invocation_attempted:false,activation_authorized:false,cloud_invocation_allowed:false,
      local_readiness:'READY',reason:'LOCAL_ADMISSION_METADATA_READY'},
    progress_watchdog:await recordAutonomyProgressWatchdog(null,{
      progress:{advanced:true,events:['MAX2_LOCAL_TEACHER_REVIEW_RECORDED'],job_id:'mission-1',job_status:'TEACHER_APPROVED',work_remaining:true},
    },{maxAutonomy:true,now:now-1000})};
  const show = async patch => {
    snapshot={...base,...patch};
    assert.equal(await refresh(),snapshot);
    return Object.fromEntries(['autonomyBadge','autonomyMode','autonomyNote','autonomyProgress','melFullMax'].map(id=>[id,qs('#'+id).textContent]));
  };
  return {base,show,grant,intent,now,qs};
}

test('MAX2 never presents an unrelated or stale step as progress for the selected mission',async()=>{
  const {base,show,grant,now,qs}=await progressScreen();
  const healthy=await show({});
  assert.equal(healthy.autonomyBadge,'MAX AVANCE');
  assert.match(healthy.melFullMax,/actif · Arrêter/);
  assert.doesNotMatch(healthy.autonomyMode,/100\s*%/);
  for(const patch of [
    {active_jobs:[]},{active_jobs:[...base.active_jobs,...base.active_jobs]},
    {active_jobs:[{...base.active_jobs[0],id:'mission-2'}]},
    {control:{...base.control,max2_cutover:{...grant,jobId:'another'}}},
    {active_jobs:[{...base.active_jobs[0],updated_at:now}]},
    {control:{...base.control,owner_control_version:18}},
    {runtime_configuration:{...base.runtime_configuration,sha_match:false}},
    ...[{last_job_id:'older'},{last_job_status:'PLANNING'},{last_advanced_at:null},
      ...[now-9000000,now-70000,now+120000].map(t=>({last_advanced_at:new Date(t).toISOString(),last_tick_at:new Date(t).toISOString()}))
    ].map(delta=>({progress_watchdog:{...base.progress_watchdog,...delta}}))
  ]){
    const screen=await show(patch);
    assert.doesNotMatch(JSON.stringify(screen),/MAX AVANCE|MAX2 actif|MAX actif|100\s*%|AVANCE ·|Boucle prête/);
    assert.match(screen.melFullMax,/Arrêter/);
    assert.equal(qs('#melFullMax').disabled,false);
  }
  assert.deepEqual(await show({}),healthy);
});

test('MAX2 distinguishes a selected mode, expiring intent, PC mismatch, pause and genuine progress',async()=>{
  const {base,show,intent,now,qs}=await progressScreen();
  const control={...base.control,max2_cutover:null};
  const unbound=await show({control});
  assert.match(unbound.autonomyMode,/autorisation locale/i);
  assert.equal(unbound.melFullMax,'Lancer MAX2');
  assert.doesNotMatch(unbound.autonomyNote,/MAX actif|Boucle prête/);
  const signed={...control,max2_one_click_intent:intent};
  assert.equal((await show({control:signed})).autonomyBadge,'MAX AVANCE');
  const expired=await show({control:{...signed,max2_one_click_intent:{...intent,issuedAt:now-86401000,expiresAt:now-1000}}});
  assert.match(expired.autonomyMode,/expirée/);
  assert.match(expired.melFullMax,/Arrêter/);
  const mismatch=await show({max2_local_admission:{...base.max2_local_admission,
    local_readiness:'WAIT',reason:'MAX2_REVIEW_DEVICE_CHANGED'}});
  assert.match(mismatch.autonomyNote,/PC connecté ne correspond pas/);
  assert.doesNotMatch(JSON.stringify(mismatch),/MAX AVANCE|MAX actif|MAX2 actif|100\s*%/);
  assert.match(mismatch.melFullMax,/Arrêter/);
  assert.match(qs('#max2LaunchFeedback').textContent,/Association du PC/);
  assert.equal(qs('#melFullMax').disabled,false);
  const stopped=await show({control:{...control,paused:true,max_autonomy:false}});
  assert.equal(stopped.autonomyBadge,'PAUSE');
  assert.equal(qs('#max2LaunchFeedback').textContent,'');
  assert.doesNotMatch(stopped.autonomyNote,/MAX actif|Boucle prête/);
  assert.equal((await show({})).autonomyBadge,'MAX AVANCE');
});

test('Teacher device mismatch is shown only for a current waiting job and disappears on recovery',async()=>{
  const {base,show,now,qs}=await progressScreen();
  const active_jobs=[{...base.active_jobs[0],status:'WAITING_TEACHER'}];
  const progress_watchdog=await recordAutonomyProgressWatchdog(null,{progress:{
    advanced:false,job_id:'mission-1',job_status:'WAITING_TEACHER',work_remaining:true,
    waiting_external:true,block_reason:'MAX2_LOCAL_TEACHER_DEVICE_MISMATCH'
  }},{maxAutonomy:true,now:now-500});
  const screen=await show({active_jobs,progress_watchdog});
  assert.match(screen.autonomyMode,/Teacher.*PC/);
  assert.match(screen.autonomyNote,/Teacher.*PC/);
  assert.match(qs('#max2LaunchFeedback').textContent,/Teacher.*PC/);
  assert.match(screen.melFullMax,/Arrêter/);
  for(const delta of [{last_job_id:'previous'},{last_job_status:'PLANNING'},
    {last_tick_at:new Date(now-3600000).toISOString()},{last_tick_at:new Date(now+60000).toISOString()},
    {last_block_reason:'sensitive details'}]){
    const current=await show({active_jobs,progress_watchdog:{...progress_watchdog,...delta}});
    assert.doesNotMatch(JSON.stringify(current),/Teacher.*PC|sensitive details/);
    assert.equal(qs('#max2LaunchFeedback').textContent,'');
  }
  assert.equal((await show({})).autonomyBadge,'MAX AVANCE');
});

test('MAX2 names the local planning limit, a rejected plan and a missing Teacher receipt only on the right mission',async()=>{
  const {base,show,grant,now,qs}=await progressScreen();
  const control={...base.control,max2_cutover:{...grant,localPublication:false}};
  for(const [reason,expected] of [
    ['MAX2_LOCAL_PLANNING_ONLY_COMPLETE',/planification terminée.*code/i],
    ['MAX2_PLANNING_QUALITY_NOT_PROVEN',/aucun plan.*critères/i],
    ['MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED',/reçu Teacher.*inspection/i],
    ['MAX2_LOCAL_TERMINAL_FAILURE',/commande locale.*échoué/i],
    ['MAX2_LOCAL_PLAN_RESULT_INCOMPLETE',/plan incomplète.*reçu.*Teacher/i],
  ]){
    const progress_watchdog=await recordAutonomyProgressWatchdog(null,{progress:{
      advanced:false,job_id:'mission-1',job_status:'TEACHER_APPROVED',work_remaining:true,
      waiting_external:true,block_reason:reason
    }},{maxAutonomy:true,now:now-500});
    const current=await show({control,progress_watchdog});
    assert.match(current.autonomyMode,expected);
    assert.match(current.autonomyNote,expected);
    assert.match(qs('#max2LaunchFeedback').textContent,expected);
    assert.equal(current.autonomyProgress,'EN ATTENTE');
    assert.match(current.melFullMax,/Arrêter/);
    assert.equal(qs('#melFullMax').disabled,false);
    for(const delta of [{last_job_id:'previous'},{last_job_status:'PLANNING'},
      {last_tick_at:new Date(now-5000).toISOString()},{last_tick_at:new Date(now+5000).toISOString()},
      {last_block_reason:'private text'}]){
      const stale=await show({control,progress_watchdog:{...progress_watchdog,...delta}});
      assert.doesNotMatch(JSON.stringify(stale),expected);
      assert.doesNotMatch(JSON.stringify(stale),/private text/);
      assert.equal(qs('#max2LaunchFeedback').textContent,'');
    }
    if(reason==='MAX2_LOCAL_PLAN_RESULT_INCOMPLETE'){
      const blocked={...progress_watchdog,status:'BLOCKED'};
      const stalled=await show({control,progress_watchdog:blocked});
      assert.match(stalled.autonomyNote,expected);
      const old=await show({control,progress_watchdog:{...blocked,last_job_id:'previous'}});
      assert.doesNotMatch(JSON.stringify(old),expected);
    }
    if(reason==='MAX2_LOCAL_PLANNING_ONLY_COMPLETE'){
      const changed=await show({control:{...control,max2_cutover:{...grant,localPublication:true}},progress_watchdog});
      assert.doesNotMatch(JSON.stringify(changed),expected);
    }
    assert.equal((await show({})).autonomyBadge,'MAX AVANCE');
  }
});
