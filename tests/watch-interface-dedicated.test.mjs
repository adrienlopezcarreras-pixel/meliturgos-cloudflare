import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { onRequestGet as watchPage } from '../src/pages/watch-interface.js';
import { enhanceFullModeControls } from '../src/pages/full-mode-control-enhancer.js';

test('watch owns a dedicated page with a test-all control', async () => {
  const response = await watchPage();
  const html = await response.text();
  assert.match(html, /<title>Veille MEL<\/title>/);
  assert.match(html, /Tester toutes les options de la veille/);
  assert.match(html, /\/api\/mel\/capability-watch\/test-all/);
  assert.match(html, /\/api\/mel\/capability-watch\/run/);
  assert.match(html, /\/api\/mel\/capability-watch\/proposal/);
  assert.match(html, /href="\/professor"/);
  assert.match(html, /Rien n'est injecté dans le chat/);
});

test('Professor exposes only navigation to watch and no watch runtime UI', async () => {
  const source = new Response(`<!doctype html><html><body>
    <header class="top"><h1>Mode complet</h1></header>
    <section data-panel="chat"><div id="chatlog"></div><div class="composer"><input id="chatInput"><button id="chatSend">Envoyer</button></div><div id="chatStatus"></div></section>
  </body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const html = await (await enhanceFullModeControls(source)).text();
  assert.match(html, /href="\/veille"/);
  assert.doesNotMatch(html, /capability-watch\/run/);
  assert.doesNotMatch(html, /capability-watch\/proposal/);
  assert.doesNotMatch(html, /melProposalChatNotice/);
});

test('test-all endpoint hands discoveries to the Mentor through the canonical watch engine', async () => {
  const [ui, runtime, router, preview] = await Promise.all([
    readFile(new URL('../src/ui-entry.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/evaluation/capability-watch-runtime.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/router.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/preview-auth-entry.js', import.meta.url), 'utf8'),
  ]);
  assert.match(ui, /\/api\/mel\/capability-watch\/test-all/);
  assert.doesNotMatch(ui, /allowHandoff:\s*false/);
  assert.match(runtime, /allowHandoff\s*=\s*true/);
  assert.match(runtime, /if \(allowHandoff && \(result\.status === 'RAN' \|\| workItems\.length > 0\)/);
  assert.match(router, /url\.pathname === "\/veille"/);
  assert.match(preview, /'\/veille'/);
});

test('watch runs outlive the request: the server starts them in the background and the page follows them', async () => {
  const [entry, page] = await Promise.all([
    readFile(new URL('../src/ui-entry.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/pages/watch-interface.js', import.meta.url), 'utf8'),
  ]);
  assert.equal((entry.match(/ctx\.waitUntil\(run\.catch/g) || []).length, 2);
  assert.match(entry, /started: true \}, 202\)/);
  assert.match(page, /if\(d\.started===true\)\{[^}]*followRun\(\)/);
  assert.match(page, /Réponse serveur invalide \(HTTP '\+r\.status/);
});

test('the preview watch proof waits for the full result with transport heartbeats instead of a 202 start', async () => {
  const [entry, workflow] = await Promise.all([
    readFile(new URL('../src/ui-entry.js', import.meta.url), 'utf8'),
    readFile(new URL('../.github/workflows/deploy-candidate-preview.yml', import.meta.url), 'utf8'),
  ]);
  assert.match(entry, /const wait = body\?\.wait === true;/);
  assert.match(entry, /if \(!wait && typeof ctx\?\.waitUntil === 'function'\)/);
  assert.match(workflow, /--data '\{"force":true,"wait":true,"heartbeat":true\}'/);
  assert.match(entry, /if \(wait && body\?\.heartbeat === true\)/);
  assert.match(workflow, /if payload\.get\('ok'\) is not True:/);
});

test('watch distinguishes a background start, a deferred decision, and a real Teacher receipt', async () => {
  const html = await (await watchPage()).text();
  const body = html.slice(html.indexOf('function handoffMessage('), html.indexOf('async function testAll('));
  const message = new Function(body + '\nreturn handoffMessage;')();
  assert.match(message({ handoff_deferred: 'ROADMAP_MISSION_AVAILABLE' }), /prioritaire/);
  assert.match(message({ handoff_deferred: 'AUTONOMY_PAUSED' }), /pause/);
  assert.doesNotMatch(message({ handoff: { job_id: 'waiting' } }), /transmise/);
  assert.match(message({ handoff: { job_id: 'active', teacher_request_id: 'receipt' } }), /transmise/);
  assert.doesNotMatch(html, /découvertes (?:sont )?transmises au mentor/);
});

test('watch refresh accepts only verified status, clears stale proposals and coalesces pending reads', async t=>{
  const {JSDOM}=await import('jsdom');
  const html=await (await watchPage()).text();
  const dom=new JSDOM(html,{url:'https://mel.invalid/veille',runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,q=id=>w.document.getElementById(id);
  const runtime=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  // No boot request; invoke the actual page runtime explicitly.
  w.eval(runtime.slice(0,runtime.indexOf("q('#approveAll').onclick="))+ '\nwindow.readWatch=load;');
  const data={ok:true,catalog:{targets:[{id:'one',metadata:{label:'Local target'}}]},state:{run_count:7},discoveries:{items:[{fingerprint:'test',capability_hint:'Local discovery',evidence_status:'SOURCED_OBSERVATION'}]}};
  let calls=0,resolve;
  w.fetch=()=>{calls++;return new Promise(r=>{resolve=r})};
  const a=w.readWatch(),b=w.readWatch();
  assert.equal(a,b);assert.equal(calls,1);assert.equal(q('refresh').disabled,true);assert.equal(q('approveAll').disabled,true);
  resolve(Response.json(data));await a;
  assert.equal(q('runCount').textContent,'7');assert.equal(q('discoveryCount').textContent,'1');assert.equal(q('targets').querySelector('.target strong').textContent,'Local target');assert.equal(q('proposals').querySelectorAll('[data-act]').length,4);
  const p=w.readWatch();assert.equal(q('runCount').textContent,'—');assert.equal(q('proposals').querySelectorAll('[data-act]').length,0);
  resolve(Response.json({ok:false,code:'DB_UNAVAILABLE'},{status:503}));await assert.rejects(p);
  assert.equal(q('approveAll').disabled,true);assert.equal(q('refresh').disabled,false);assert.match(q('actionState').textContent,/Erreur/);
  w.fetch=async()=>Response.json({ok:true,catalog:{targets:[]},state:{run_count:0}});
  await assert.rejects(w.readWatch(),/non vérifié/);assert.equal(q('runCount').textContent,'—');
  w.fetch=async()=>Response.json({...data,discoveries:null});
  await w.readWatch();assert.equal(q('discoveryCount').textContent,'0');assert.equal(q('approveAll').disabled,false);
  w.fetch=async()=>Response.json({...data,discoveries:{}});await w.readWatch();assert.equal(q('discoveryCount').textContent,'0');
});

test('bulk approval reports only exact owner and Teacher receipts, not an unconditional transmission to MAX',async t=>{
  const {JSDOM}=await import('jsdom');
  const html=await (await watchPage()).text(),dom=new JSDOM(html,{url:'https://mel.invalid/veille',runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,q=id=>w.document.getElementById(id);
  const runtime=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  w.eval(runtime.slice(0,runtime.indexOf("q('#approveAll').onclick="))+'\nwindow.readWatch=load;window.bulk=approveAll;');
  const items=['deferred','confirmed','wrong'].map(fingerprint=>({fingerprint}));
  const state={ok:true,catalog:{targets:[]},state:{run_count:0},discoveries:{items}};
  let posts=0;
  w.fetch=async(url,opts)=>{
    if(opts?.method!=='POST')return Response.json(state);
    posts++;
    const {fingerprint}=JSON.parse(opts.body);
    const base={ok:true,fingerprint,action:'APPROVE',owner_decision:{status:'APPROVED'}};
    return Response.json(fingerprint==='deferred'?{...base,handoff_deferred:'AUTONOMY_PAUSED'}:fingerprint==='confirmed'?{...base,handoff:{job_id:'audit',teacher_request_id:'audit-receipt'}}:{...base,fingerprint:'other'});
  };
  await w.bulk();assert.equal(posts,0);
  await w.readWatch();await w.bulk();assert.equal(posts,3);
  assert.match(q('actionState').textContent,/2 approbation\(s\) confirmée\(s\) · 1 transmission\(s\) Teacher confirmée\(s\) · 1 en échec/);
  assert.equal(q('approveAll').disabled,false);
});

test('individual watch decision requires exact fingerprint/action/status and serializes decisions', async t=>{
  const {JSDOM}=await import('jsdom');
  const html=await (await watchPage()).text(),dom=new JSDOM(html,{url:'https://mel.invalid/veille',runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,q=id=>w.document.getElementById(id);
  const runtime=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  w.eval(runtime.slice(0,runtime.indexOf("q('#approveAll').onclick="))+'\nwindow.readWatch=load;window.bulk=approveAll;window.decide=act;');
  const data={ok:true,catalog:{targets:[]},state:{run_count:0},discoveries:{items:[{fingerprint:'fixture'}]}};
  let posts=0,resolve;
  w.fetch=async(url,opts)=>{
    if(opts?.method!=='POST')return Response.json(data);
    posts++;return new Promise(r=>{resolve=r});
  };
  await w.readWatch();
  const button=q('proposals').querySelector('[data-act="APPROVE"]'),other=q('proposals').querySelector('[data-act="DEFER"]');
  const pending=w.decide(button);await w.decide(other);await w.bulk();assert.equal(posts,1);
  resolve(Response.json({ok:true,fingerprint:'different',action:'APPROVE',owner_decision:{status:'APPROVED'}}));await pending;
  assert.match(q('actionState').textContent,/Décision non confirmée/);
  const second=w.decide(button);
  resolve(Response.json({ok:true,fingerprint:'fixture',action:'APPROVE',owner_decision:{status:'APPROVED'},handoff_deferred:'AUTONOMY_PAUSED'}));await second;
  assert.match(q('actionState').textContent,/Décision confirmée.*Autonomie en pause/);
  assert.equal(q('approveAll').disabled,false);
  assert.equal(posts,2);
});
