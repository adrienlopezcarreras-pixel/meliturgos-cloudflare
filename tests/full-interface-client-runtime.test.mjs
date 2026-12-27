import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../src/pages/full-interface-v2.js';


test('bundled browser name helper is initialized before any injected chat runtime', async () => {
  const html = await (await onRequestGet()).text();
  const runtime = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(runtime);
  const shim = runtime.indexOf('var __name =');
  const rich = runtime.indexOf('window.melRenderRichText=');
  const stream = runtime.indexOf('async function melChatFetch(');
  assert.ok(shim >= 0 && rich > shim && stream > shim, 'name helper must initialize before browser bundles');
  const initial = runtime.slice(0, runtime.indexOf('\n', shim));
  const execute = new Function(initial + '\nreturn __name(function example() { return 42; }, "example")();');
  assert.equal(execute(), 42, 'bundled function name helper must run in an isolated browser context');
});

test('full interface emits parseable browser runtime and keeps core navigation bindings', async () => {
  const response = await onRequestGet();
  assert.equal(response.status, 200);
  const html = await response.text();
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'inline browser runtime must be present');
  assert.doesNotThrow(() => new Function(match[1]), 'generated browser runtime must parse');
  assert.match(match[1], /qsa\('#nav button\[data-view\]'\)\.forEach/, 'sidebar navigation must be bound');
  assert.match(match[1], /qsa\('\[data-jump\]'\)\.forEach/, 'overview action buttons must be bound');
  assert.match(match[1], /qs\('#shardVaultOut'\)\.textContent='Cibles sélectionnées : '[^\n]*\\nExploration Internet[^\n]*\\n/, 'ShardVault status output newline must remain escaped in browser JS');
});

test('canonical Full chat ships and uses the shared safe rich renderer', async () => {
  const response = await onRequestGet();
  const html = await response.text();
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match);
  assert.match(html, /\.mel-rich-table-wrap/);
  assert.match(match[1], /window\.melRenderRichText=renderRichText/);
  assert.match(match[1], /role==='mel'&&typeof melRenderRichText==='function'/);
  assert.match(match[1], /melRenderRichText\(d,String\(text\?\?''\),metadata\)/);
  assert.match(match[1], /target\.dataset\.richRendered='true'/);
});



test('full interface keeps capabilities while avoiding eager heavy hidden-panel loading', async () => {
  const response = await onRequestGet();
  const html = await response.text();
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match);
  const runtime = match[1];
  assert.match(runtime, /const PANEL_TTL_MS=30000,panelLoadedAt=new Map\(\),getInflight=new Map\(\)/);
  assert.match(runtime, /async function loadCapabilitiesData\(force=false\)/);
  assert.match(runtime, /async function loadRoadmapData\(force=false\)/);
  assert.match(runtime, /async function loadPanel\(name,force=false\)/);
  assert.match(runtime, /lora:\(\)=>loadFreeLoraStatus\(\)/);
  assert.match(runtime, /async function loadDashboardSummary\(refreshHealth=false\)/);
  assert.match(runtime, /dashboard-summary\?refresh='\+\(refreshHealth\?'1':'0'\)/);
  assert.match(runtime, /Promise\.allSettled\(\[loadDashboardSummary\(false\),loadAutonomy\(\)\]\)/);
  assert.match(runtime, /loadDashboardSummary\(true\)/, 'overview must refresh real provider health after fast initial render');
  assert.doesNotMatch(runtime, /async function boot\(\)\{[^}]*loadFreeLoraStatus\(\)/);
  const boot = runtime.match(/async function boot\(\)\{[\s\S]*?\n\}/)?.[0] || '';
  assert.doesNotMatch(boot, /codeCheck\(/, 'code self-check must stay manual for fast boot');
  assert.match(runtime, /document\.createDocumentFragment\(\)/);
  assert.match(html, /content-visibility:auto/);
});


test('full interface exposes free-first Gmail and Yahoo/Ymail plus Microsoft Outlook and OneDrive, excluding paid SharePoint', async () => {
  const response = await onRequestGet();
  const html = await response.text();
  assert.match(html, /data-view="connections"/);
  assert.match(html, /data-panel="connections"/);
  assert.match(html, />Gmail</);
  assert.match(html, />Yahoo \/ Ymail</);
  assert.match(html, /id="gmailConnect"/);
  assert.doesNotMatch(html, /id="yahooUsername"/);
  assert.doesNotMatch(html, /id="yahooAppPassword"/);
  assert.doesNotMatch(html, /id="yahooSave"/);
  assert.doesNotMatch(html, /imap\.mail\.yahoo\.com/);
  assert.doesNotMatch(html, /smtp\.mail\.yahoo\.com/);
  assert.doesNotMatch(html, /id="outlookConnect"/);
  assert.doesNotMatch(html, /id="oneDriveConnect"/);
  assert.doesNotMatch(html, /id="sharePointConnect"/);
  assert.doesNotMatch(html, /id="microsoftAppSave"/);
  assert.match(html, /Pipedream Connect/);
  assert.match(html, /data-pd-connect="microsoft_outlook"/);
  assert.match(html, /data-pd-connect="microsoft_onedrive"/);
  assert.doesNotMatch(html, /sharepoint/i);
  assert.match(html, /data-pd-connect="imap"/);
  assert.match(html, /id="yahooPipedream"/);
  assert.match(html, /Gérer Yahoo\/Ymail via Pipedream/);
  assert.match(html, /initialView=new URLSearchParams\(location\.search\)\.get\('view'\)/);
});


test('full interface keeps optional Vercel backend out of the canonical owner control surface', async () => {
  const response = await onRequestGet();
  const html = await response.text();
  assert.doesNotMatch(html, /vercel/i);
  for (const id of [
    'vercelToken','vercelTeamId','vercelProjectId','vercelProjectName',
    'vercelSave','vercelTest','vercelDeploymentSelect',
    'vercelRedeployPreview','vercelRedeployProduction',
  ]) {
    assert.doesNotMatch(html, new RegExp('id="' + id + '"'));
  }
});


test('capability health UI uses real refreshes instead of presenting startup defaults as final health', async () => {
  const response = await onRequestGet();
  const html = await response.text();
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match);
  const runtime = match[1];
  assert.match(html, /Une santé OK n’est pas une exécution de chaque compétence/);
  assert.match(runtime, /skills:\(\)=>loadSkills\(true\)/);
  assert.doesNotMatch(runtime, /loadChatCapabilities|renderChatCapabilities/, 'the removed chat card must not poll');
  assert.match(runtime, /const data=await loadCapabilitiesData\(force\)/);
  assert.match(runtime, /qs\('#refreshSkills'\)\.onclick=\(\)=>\{panelLoadedAt\.delete\('skills'\);loadSkills\(true\)/, 'manual request still refreshes real health');
  assert.match(runtime, /\/api\/gen2\/capabilities\?refresh=1/);
  assert.match(runtime, /loadDashboardSummary\(true\)/);
});

test('full interface exposes encrypted Pipedream Connect bridge and roadmap app buttons', async () => {
  const response = await onRequestGet();
  const html = await response.text();
  assert.match(html, />Pipedream Connect</);
  assert.match(html, /id="pipedreamProjectId"/);
  assert.match(html, /id="pipedreamClientId"/);
  assert.match(html, /id="pipedreamClientSecret"/);
  assert.match(html, /id="pipedreamEnvironment"/);
  assert.match(html, /id="pipedreamSave"/);
  assert.match(html, /id="pipedreamTest"/);
  assert.match(html, /id="pipedreamPrimaryState"/);
  assert.match(html, /connectionApi\('pipedream','accounts'\)/);
  assert.match(html, /data-pd-connect="microsoft_outlook"/);
  assert.match(html, /data-pd-connect="microsoft_onedrive"/);
  assert.doesNotMatch(html, /sharepoint/i);
  assert.match(html, /data-pd-connect="imap"/);
  assert.match(html, /data-pd-connect="lemlist"/);
  assert.match(html, /data-pd-connect="gmail"/);
  assert.match(html, /data-pd-connect="google_drive"/);
  assert.match(html, /data-pd-connect="google_calendar"/);
  assert.match(html, /data-pd-connect="google_tasks"/);
  assert.match(html, /data-pd-connect="dropbox"/);
  assert.match(html, /connectionApi\('pipedream','link'\)/);
  assert.match(html, /window\.location\.href=d\.connect_link_url/);
  assert.match(html, /Microsoft : /);
  assert.match(html, /COMPTE RELIÉ · IMAP/);
  assert.match(html, /La lecture des messages reste à vérifier/);
  assert.doesNotMatch(html, /DONE_VERIFIED · PIPEDREAM IMAP/);
});

test('LoRA interface no longer exposes the retired Collector workflow and keeps live training/checkpoint state only', async () => {
  const response = await onRequestGet();
  const html = await response.text();
  assert.doesNotMatch(html, /id="freeCollectorState"/);
  assert.doesNotMatch(html, /collector_workflow/);
  assert.doesNotMatch(html, /Collector Kaggle/);
  assert.match(html, /training_workflow/);
  assert.match(html, /checkpoint/);
  assert.match(html, /promotion/);
});


// [ChatGPT-GPT6 / PROFESSOR-CHAT-RESIZE] The real /professor response,
// not a second UI layer, provides the native adjustable conversation pane.
test('Professor chat can be resized vertically without changing chat behavior', async () => {
  const html = await (await onRequestGet()).text();
  assert.match(html, /data-panel="chat"/);
  assert.match(html, /<div class="chatlog" id="chatlog">/);
  assert.match(html, /\[data-panel="chat"\] #chatlog\{[^}]*resize:vertical;overflow:auto/);
  assert.match(html, /chat-resize-hint/);
  assert.match(html, /Glisse le coin inférieur droit/);
  assert.match(html, /id="chatForm"/);
  assert.match(html, /id="chatInput"/);
});

// MEL-UI-AUDIT-02: send, stream, interruption and references keep mode and
// separate result from error in render and record.
test('the chat stream keeps mode and references and distinguishes result, partial error and error', async () => {
  const { JSDOM } = await import('jsdom');
  const { MEL_CHAT_STREAM_SOURCE } = await import('../src/pages/mel-chat-stream.js');
  const dom = new JSDOM('<div id="chatlog"></div>', { url: 'https://mel.example', runScripts: 'outside-only' });
  try {
    dom.window.TextDecoder = TextDecoder;
    dom.window.addMsg = (_who, text) => { const bubble = dom.window.document.createElement('div'); bubble.textContent = text; dom.window.document.getElementById('chatlog').appendChild(bubble); return bubble; };
    dom.window.eval(MEL_CHAT_STREAM_SOURCE);
    const bubble = () => dom.window.document.getElementById('chatlog').lastElementChild;
    const stream = lines => async () => new Response(lines.map(row => JSON.stringify(row)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    const references = [{ url: 'https://example.org/a', title: 'A' }];
    dom.window.fetch = stream([{ type: 'delta', text: 'Bonjour' }, { type: 'done', result: { ok: true, references } }]);
    const ok = await dom.window.melChatFetch({ text: 'salut', mode: 'code' });
    assert.equal(JSON.stringify([ok.outcome, ok.mode, ok.ok]), JSON.stringify(['RESULT', 'code', true]));
    assert.equal(JSON.stringify(ok.references), JSON.stringify(references));
    assert.equal(bubble().dataset.outcome, 'RESULT');
    dom.window.fetch = stream([{ type: 'delta', text: 'Début' }, { type: 'error', code: 'PROVIDER_INTERRUPTED' }]);
    const partial = await dom.window.melChatFetch({ text: 'suite', mode: 'conversation' });
    assert.equal(JSON.stringify([partial.outcome, partial.mode, partial.ok, partial.stream_error]), JSON.stringify(['PARTIAL_ERROR', 'conversation', false, 'PROVIDER_INTERRUPTED']));
    assert.equal(bubble().dataset.outcome, 'PARTIAL_ERROR', 'the render marks the partial error');
    dom.window.fetch = stream([{ type: 'error', code: 'MODEL_UNAVAILABLE' }]);
    await assert.rejects(dom.window.melChatFetch({ text: 'x', mode: 'code' }), /MODEL_UNAVAILABLE/, 'an error without text is never rendered as a result');
  } finally { dom.window.close(); }
});

test('MEL-UI-AUDIT-02: the browser recipe checks each chat journey and the render marks errors', async () => {
  const { chatJourneyReceipt, CHAT_JOURNEY_STEPS } = await import('../scripts/ui-production-audit.mjs');
  const { CHAT_RICH_RENDERER_CSS } = await import('../src/pages/chat-rich-renderer.js');
  const ref = { url: 'https://example.org/a' };
  const good = CHAT_JOURNEY_STEPS.map(step => ({ step, requested_mode: 'code', mode: 'code', sent_references: [ref], references: [ref], outcome: step === 'interrupt' ? 'PARTIAL_ERROR' : 'RESULT', failed: step === 'interrupt', archived_outcome: step === 'interrupt' ? 'PARTIAL_ERROR' : 'RESULT' }));
  const ok = chatJourneyReceipt(good);
  assert.equal(ok.pass, 5);
  assert.equal(ok.fail, 0);
  const bad = chatJourneyReceipt([{ step: 'send', requested_mode: 'code', mode: 'conversation', sent_references: [ref], references: [], outcome: 'RESULT', failed: true, archived_outcome: 'ERROR' }]);
  assert.deepEqual(bad.steps[0].problems, ['MODE_LOST', 'REFERENCE_LOST', 'ERROR_RENDERED_AS_RESULT', 'ARCHIVE_OUTCOME_MISMATCH']);
  assert.equal(bad.blocked, 4, 'unobserved journeys are BLOCKED, never PASS');
  assert.match(CHAT_RICH_RENDERER_CSS, /data-outcome="ERROR"/);
  assert.match(CHAT_RICH_RENDERER_CSS, /data-outcome="PARTIAL_ERROR"/);
});

test('actual Professor envelope preserves mode and distinguishes an HTTP success from the result of the action',async t=>{
 const {JSDOM}=await import('jsdom');
 const {MEL_CHAT_STREAM_SOURCE}=await import('../src/pages/mel-chat-stream.js');
 const dom=new JSDOM('<div id="chatlog"></div>',{url:'https://mel.example',runScripts:'outside-only'});
 t.after(()=>dom.window.close());
 const w=dom.window,log=w.document.querySelector('#chatlog');
 w.TextDecoder=TextDecoder;
 w.addMsg=()=>log.appendChild(w.document.createElement('div'));
 w.eval(MEL_CHAT_STREAM_SOURCE);
 const refs=[{url:'https://example.org/ref'}];
 const body={text:'status',intent_context:{surface:'mel-full',role:'developer',requested_mode:'code'}};
 let requests=0;
 for(const format of ['stream','json']){
  for(const [record,expected] of [
   [{ok:true},'RESULT'],
   [{ok:false},'ERROR'],
   [{ok:true,response_truncated:true},'PARTIAL_ERROR'],
   [{ok:true,outcome:'ERROR'},'ERROR'],
   [{ok:true,operation_ok:false},'ERROR'],
   [{ok:true,stream_error:'STREAM_INTERRUPTED'},'PARTIAL_ERROR'],
  ]){
   const data={...record,references:refs,text:'Document'};
   w.fetch=async()=>{
    requests++;
    return format==='json'?Response.json(data):new Response(JSON.stringify({type:'done',result:data})+'\n',
      {headers:{'content-type':'application/x-ndjson'}});
   };
   const reply=await w.melChatFetch(body);
   assert.equal(reply.mode,'code');
   assert.equal(reply.outcome,expected);
   assert.equal(reply.ok,expected==='RESULT');
   assert.equal(reply.references[0].url,refs[0].url);
   if(format==='stream'){
    assert.equal(log.lastElementChild.dataset.outcome,expected);
    assert.equal(log.lastElementChild.dataset.mode,'code');
   }
  }
 }
 assert.equal(requests,12);
});

test('a stream that reaches the output limit retains the received text and marks the bubble incomplete',async t=>{
 const {JSDOM}=await import('jsdom');
 const {MEL_CHAT_STREAM_SOURCE}=await import('../src/pages/mel-chat-stream.js');
 const dom=new JSDOM('<div id="chatlog"></div>',{url:'https://mel.example',runScripts:'outside-only'});
 t.after(()=>dom.window.close());
 const w=dom.window,log=w.document.querySelector('#chatlog');
 w.TextDecoder=TextDecoder;
 w.addMsg=()=>log.appendChild(w.document.createElement('div'));
 w.eval(MEL_CHAT_STREAM_SOURCE);
 w.fetch=async()=>new Response('{"type":"delta","text":"Début"}\n{"type":"done","truncated":true,"archived":false}\n',
  {headers:{'content-type':'application/x-ndjson'}});
 const reply=await w.melChatFetch({text:'aide',intent_context:{surface:'mel-normal'}});
 assert.equal(reply.outcome,'PARTIAL_ERROR');
 assert.equal(reply.ok,false);
 assert.equal(reply.text,'Début');
 assert.equal(reply.response_truncated,true);
 assert.equal(reply.archive_saved,false);
 assert.equal(log.lastElementChild.dataset.outcome,'PARTIAL_ERROR');
 assert.match(log.querySelector('[role=alert]').textContent,/incomplète/i);
});

test('a chat audit cannot pass absent, conflicting or malformed evidence',async()=>{
 const {chatJourneyReceipt}=await import('../scripts/ui-production-audit.mjs');
 const row={step:'resume',requested_mode:'code',mode:'code',sent_references:[],references:[],failed:false,
   outcome:'RESULT',archived_outcome:'RESULT'};
 const observed=values=>chatJourneyReceipt(values).steps.find(s=>s.step==='resume');
 assert.equal(observed([row]).status,'PASS');
 for(const key of ['archived_outcome','requested_mode','mode','failed','sent_references','references']){
  const copy={...row};delete copy[key];
  assert.notEqual(observed([copy]).status,'PASS',key);
 }
 assert.equal(observed([row,{...row,failed:true}]).status,'FAIL');
 assert.equal(observed([{...row,sent_references:[null],references:[null]}]).status,'FAIL');
 assert.equal(observed([{...row,references:{}}]).status,'FAIL');
});
