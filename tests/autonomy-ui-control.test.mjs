import test from 'node:test';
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
  assert.match(html, /mountMax2Mandate\(document,jfetch,loadAutonomy\)/);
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
 const qs=id=>{if(!nodes.has(id))nodes.set(id,{classList:{toggle(){}},disabled:true,textContent:''});return nodes.get(id)};
 const control={paused:true,max_autonomy:false,owner_control_version:42,updated_at:43};
 let mode='ready';const reads=[];
 const ctx={qs,document:{querySelector:()=>null},isReleaseAutonomyPause:()=>false,
  jfetch:async(url)=>{reads.push(url);
   if(url==='/api/gen2/autonomy/state')throw Error('dashboard timeout');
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
});
