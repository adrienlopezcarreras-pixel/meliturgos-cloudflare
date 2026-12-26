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
  for (const id of ['melFullMax', 'max2LaunchFeedback', 'melFullMax2Mandate', 'max2MandateDialog']) {
    assert.equal(document.getElementById(id), null, id + ' must not be rendered');
  }
  assert.doesNotMatch(html, /Lancer MAX2|Mandat local Teacher MAX2|Options expertes MAX2/);
  assert.doesNotMatch(html, /mountMax2Mandate|MAX2_MANDATE/);
});

test('MEL core and Companion entry points remain available without MAX launch APIs', async () => {
  const html = await (await onRequestGet()).text();
  assert.match(html, /id="melFullCycle"/);
  assert.match(html, /id="melFullStop"/);
  assert.match(html, /id="mobileStartCycle"/);
  assert.match(html, /id="mobilePauseAutonomy"/);
  assert.match(html, /id="pcMode"/);
  assert.match(html, /id="chatForm"/);
  assert.doesNotMatch(html, /\/api\/gen2\/autonomy\/max(?:["'?])/);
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

test('MAX3 runtime state stays generic, disabled states stay blocked, and no launch control exists', async()=>{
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
  assert.doesNotMatch(html,/melFullMax|\/api\/gen2\/autonomy\/max/);
});
