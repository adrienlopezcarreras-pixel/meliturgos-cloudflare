import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { onRequestGet } from '../src/pages/full-interface-v2.js';
import { enhanceFullModeControls } from '../src/pages/full-mode-control-enhancer.js';

test('Professor presents only the generic MAX identity and no versioned MAX controls', async () => {
  const html = await (await onRequestGet()).text();
  const document = new JSDOM(html).window.document;
  document.querySelectorAll('script,style').forEach(node => node.remove());

  assert.match(document.body.textContent, /\bMAX\b/);
  assert.doesNotMatch(document.body.textContent, /MAX2|MAX3/);
  for (const id of ['melFullMax','mobileMax']) {
    const button=document.getElementById(id);
    assert.ok(button?.disabled,id+' must remain disabled before observing the runtime');
    assert.equal(button.textContent,'Démarrer MAX');
  }
  for (const id of ['max2LaunchFeedback', 'melFullMax2Mandate', 'max2MandateDialog']) {
    assert.equal(document.getElementById(id), null, id + ' must not be rendered');
  }
  assert.doesNotMatch(html, /Lancer MAX2|Mandat local Teacher MAX2|Options expertes MAX2/);
  assert.doesNotMatch(html, /mountMax2Mandate|MAX2_MANDATE/);
});

test('MEL core and Companion entry points remain available with a guarded MAX3-only launch', async () => {
  const html = await (await onRequestGet()).text();
  assert.doesNotMatch(html, /id="melFullCycle"/);
  assert.match(html, /id="melFullStop"/);
  assert.doesNotMatch(html, /id="mobileStartCycle"/);
  assert.match(html, /id="mobilePauseAutonomy"/);
  assert.match(html, /id="pcMode"/);
  assert.match(html, /id="chatForm"/);
  assert.match(html, /\/api\/gen2\/autonomy\/max/);
  assert.match(html, /expected_engine:'MAX3_ONLY'/);
  assert.match(html, /const snapshot=await reloadAutonomyAfterAction\(\)/);
  assert.match(html, /if\(view\.disabled\)/);
  assert.doesNotMatch(html, /\/api\/gen2\/autonomy\/state\?view=launch/);
  assert.doesNotMatch(html, /max2-owner-mandate-ui/);
});

test('full-mode enhancer does not reintroduce a MAX launch or versioned API path', async () => {
  const response = await enhanceFullModeControls(new Response(
    '<!doctype html><html><body><header class="top"></header><section data-panel="chat"><div id="chatlog"></div><div class="composer"><input id="chatInput"><button id="chatSend">Envoyer</button></div></section></body></html>',
    { headers: { 'content-type': 'text/html' } },
  ));
  const html = await response.text();
  assert.doesNotMatch(html, /id="melFullMax"|\/api\/gen2\/autonomy\/max/);
  assert.match(html, /id="melFullCycle"/);
  assert.match(html, /id="melFullStop"/);
});

test('MAX3 runtime state stays generic, a blocked engine cannot be started, and an active engine can be stopped', async()=>{
  const html=await(await onRequestGet()).text();
  const start=html.indexOf('function isReleaseAutonomyPause(');
  const end=html.indexOf('function runtimeConfigurationText(',start);
  assert.ok(start>=0&&end>start);
  const {runInNewContext}=await import('node:vm');
  const nodes=new Map();
  const qs=id=>{
    if(!nodes.has(id))nodes.set(id,{textContent:'',disabled:false,className:'',
      previousElementSibling:{textContent:''},classList:{toggle(){}}});
    return nodes.get(id);
  };
  runInNewContext(html.slice(start,end)+
    '\nrenderAutonomy({control:{paused:false,max_autonomy:true},runtime_configuration:{engine:"MAX3_ONLY",runtime_enabled:false,local_runtime_enabled:false,disabled_reason:"MAX3_ASSIGNMENT_DISABLED"},progress_watchdog:{status:"IDLE"}});',
    {qs,document:{querySelector:()=>null}});
  assert.equal(qs('#autonomyBadge').textContent,'MAX BLOQUÉ');
  assert.match(qs('#autonomyMode').textContent,/moteur indisponible/);
  assert.equal(qs('#autonomyProgress').previousElementSibling.textContent,'Progression MAX');
  assert.match(qs('#autonomyProgress').textContent,/BLOQUÉ/);
  assert.doesNotMatch(qs('#autonomyMode').textContent,/MAX2|MAX3/);
  assert.equal(qs('#melFullMax').textContent,'Arrêter MAX');
  assert.equal(qs('#melFullMax').disabled,false,'a blocked active runtime may still be stopped');
  runInNewContext(html.slice(start,end)+
    '\nrenderAutonomy({control:{paused:false,max_autonomy:false},runtime_configuration:{engine:"MAX3_ONLY",runtime_enabled:false,disabled_reason:"MAX3_ASSIGNMENT_DISABLED"}});',
    {qs,document:{querySelector:()=>null}});
  assert.equal(qs('#melFullMax').textContent,'Démarrer MAX');
  assert.equal(qs('#melFullMax').disabled,true);
  assert.equal(qs('#mobileMax').disabled,true);
  runInNewContext(html.slice(start,end)+
    '\nrenderAutonomy({control:{paused:false,max_autonomy:false},runtime_configuration:{engine:"MAX3_ONLY",runtime_enabled:true}});renderAutonomy({control:{paused:false},runtime_configuration:{engine:"MAX3_ONLY",runtime_enabled:true}});',
    {qs,document:{querySelector:()=>null}});
  assert.equal(qs('#melFullMax').disabled,true,'a partial new observation must not inherit launch authority');
});

test('the full-mode historical Council label is not an active consultation', async () => {
  const response = await enhanceFullModeControls(new Response(
    '<!doctype html><html><body><header class="top"></header><section data-panel="chat"><div id="chatlog"></div><div class="composer"><input id="chatInput"><button id="chatSend">Envoyer</button></div></section></body></html>',
    { headers: { 'content-type': 'text/html' } },
  ));
  const html = await response.text();
  const source = html.match(/function explainStatus\(status\)\{[^\n]+/)[0];
  const { runInNewContext } = await import('node:vm');
  assert.match(runInNewContext(source + '\nexplainStatus("COUNCIL_COMPLETE")'), /historique/);
  assert.doesNotMatch(runInNewContext(source + '\nexplainStatus("COUNCIL_COMPLETE")'), /Consultation multi-IA terminée/);
});
