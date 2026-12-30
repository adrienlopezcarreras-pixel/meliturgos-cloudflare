import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Code activity window shows server evidence with expandable details and live polling', async () => {
  const source = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
  assert.match(source, /function melCodeRefreshActivity\(\)/);
  assert.match(source, /jfetch\('\/api\/gen2\/autonomy\/activity',\{cache:'no-store'\}\)/);
  assert.match(source, /if\(url==='\/api\/gen2\/autonomy\/activity'&&opts\.cache==='no-store'\)return fetchJsonWithTimeout\(url,opts,timeout\)/);
  assert.match(source, /if\(generation!==melActivityReadGeneration\)return/);
  assert.match(source, /data\.timeline/);
  assert.match(source, /data\.jobs/);
  assert.match(source, /data\.workflow_dispatches/);
  assert.match(source, /data\.work_cycles/);
  assert.match(source, /data\.execution_evidence/);
  assert.match(source, /exec-diff-/);
  assert.match(source, /exec-test-/);
  assert.match(source, /document\.createElement\('details'\)/);
  assert.match(source, /melCodeSafeDetail\(event\.detail\)/);
  assert.match(source, /melCodeActivitySeen\.has\(event\.id\)/);
  assert.match(source, /melCodeActivityPolling/);
  assert.match(source, /\[MASQUÉ\]/);
});

test('activity API exposes recorded structured executor evidence without file contents', async () => {
  const source=await readFile(new URL('../src/evolution/autonomy-activity.js', import.meta.url), 'utf8');
  assert.match(source, /function executionEvidence\(job\)/);
  assert.match(source, /execution_evidence:/);
  assert.match(source, /safeExecutionText\(row.stdout, 3000\)/);
  assert.doesNotMatch(source, /content:\s*file\.content/);
});

test('Code activity follows the last visible entry and collapse hides the full plan', async () => {
  const source = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
  assert.match(source, /if\(panel\.scrollHeight!==lastHeight\)\{lastHeight=panel\.scrollHeight;scrollToLatest\(\)\}/);
  assert.match(source, /document\.hidden\|\|panel\.hidden\|\|panel\.classList\.contains\('is-collapsed'\)\)return/);
  assert.match(source, /classList\.contains\('is-collapsed'\)\)return/);
  assert.match(source, /melCodeRefreshActivity\(\)\}/);
  assert.doesNotMatch(source, /MutationObserver/);
  assert.match(source, /panel\.scrollTop=panel\.scrollHeight/);
  assert.match(source, /is-collapsed #melCodePlan/);
  assert.match(source, /aria-expanded/);
});

test('the Code activity panel opens with a compact fixed height and stays resizable', async () => {
  const source = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
  const rule = source.match(/\.mel-code-live-panel\{[^}]*\}/)[0];
  // Owner choice (PR #2573): a compact fixed starting height, not the full viewport.
  const height = Number((rule.match(/;height:(\d+)px/) || [])[1]);
  assert.ok(height > 0 && height <= 330, 'initial height ' + height);
  assert.match(rule, /resize:both/);
  assert.match(rule, /overflow:auto/);
});

import { JSDOM } from 'jsdom';
import { onRequestGet } from '../src/pages/full-interface-v2.js';

async function historyPanel(t,data){
 const html=await (await onRequestGet()).text();
 const dom=new JSDOM(html,{runScripts:'outside-only',pretendToBeVisual:true});
 t.after(()=>dom.window.close());
 const w=dom.window,qs=s=>w.document.querySelector(s);
 Object.assign(w,{qs,melChatRole:'code',melActivity:{work:new Map()},jfetch:async(url,opts)=>{assert.equal(url,'/api/gen2/autonomy/activity');assert.equal(opts?.cache,'no-store');return {ok:true,...data};},
  melDisplayMax(data){w.readFailed=!data;},melCodePlanMarkup:()=>'',melActivityText(){}});
 qs('[data-panel="chat"]').classList.add('active');
 qs('#melCodeLivePanel').hidden=false;
 qs('#melCodeLivePanel').classList.remove('is-collapsed');
 w.eval(html.slice(html.indexOf('function melCodeSafeDetail('),html.indexOf('function melCodeCancelAuto(')));
 await w.melCodeRefreshActivity();
 assert.equal(w.readFailed,false);
 const entries=()=>[...qs('#melCodeLiveEvents').children];
 return {entries,record:event=>w.melCodeLiveRecord(event),refresh:()=>w.melCodeRefreshActivity()};
}
const meta=node=>node.querySelector('.mel-code-live-meta').textContent;

test('activity history distinguishes blocked, waiting and unknown without manufacturing a live run',async t=>{
 const job={id:'fixture',updated_at:1700000000000,status:'BLOCKED',queue_state:'ACTIVE',
  status_text:'Teacher attend le PC autorisé.',token:'fixture-value'};
 const panel=await historyPanel(t,{jobs:[job]});
 const row=panel.entries()[0];
 assert.match(meta(row),/bloqué$/);
 assert.match(row.firstChild.textContent,/Tâche fixture · BLOCKED/);
 assert.match(row.textContent,/Teacher attend le PC/);
 assert.doesNotMatch(row.firstChild.textContent,/WAITING_TEACHER/);
 assert.doesNotMatch(row.textContent,/fixture-value/);
 row.querySelector('details').open=true;
 job.status='WAITING';job.status_text='Commande enregistrée.';
 await panel.refresh();
 assert.equal(panel.entries().length,1);
 assert.ok(row.querySelector('details').open);
 assert.match(meta(row),/en attente$/);
 assert.match(row.textContent,/Commande enregistrée/);
 job.status='UNKNOWN';
 await panel.refresh();
 assert.match(meta(row),/à confirmer$/);
});

test('ledger entries preserve distinct server times and keep the original clock across refreshes',async t=>{
 const same={evolution_id:'e'.repeat(150),stage:'JOB_UPDATED',status:'QUEUED'};
 const at=Date.UTC(2026,1,1,10,25,12);
 const timeline=[{...same,at:at+3000},{...same,at}];
 const panel=await historyPanel(t,{timeline});
 await panel.refresh();
 assert.equal(panel.entries().length,2);
 for(const [i,row] of panel.entries().entries()){
  assert.ok(meta(row).includes(new Date(at+i*3000).toLocaleTimeString('fr-FR')));
  assert.match(meta(row),/en attente$/);
 }
});

test('neither a substring nor a missing step receipt proves success or current execution',async t=>{
 const states={NOT_COMPLETED:'à confirmer',UNVERIFIED:'à confirmer',DONE_VERIFIED:'confirmé',
  FAILED:'échec',WAITING_DEPENDENCY:'en attente',INTERRUPTED:'interrompu',RUNNING:'en cours'};
 const jobs=Object.keys(states).map(status=>({id:status,status}));
 const panel=await historyPanel(t,{jobs,work_cycles:[{state:'BLOCKED_HUMAN'}],
  workflow_dispatches:[{id:1,status:'PENDING'}],cloud_bridge_dispatches:[{job_id:'a',status:'SUCCEEDED'}],
  execution_evidence:[{job_id:'b',steps:[{capability:'read',passed:false}],tests:[{passed:false,exit_code:2}]}]});
 const rows=panel.entries();
 const expect=(prefix,label)=>{
  const row=rows.find(row=>row.dataset.eventKey.startsWith(prefix));
  assert.ok(row,prefix);
  assert.ok(meta(row).endsWith(label),prefix+' '+meta(row));
 };
 for(const [key,label] of Object.entries(states))expect('job-'+key+'-',label);
 expect('work-','bloqué');expect('workflow-','en attente');expect('bridge-','confirmé');
 expect('exec-step-','à confirmer');expect('exec-test-','échec');
});

test('the code history keeps a Teacher-approved plan distinct from runtime execution',async t=>{
 const job={id:'sample',updated_at:1700000000000,status:'TEACHER_APPROVED',queue_state:'ACTIVE',
  status_text:'Planification terminée. Aucun code préparé.'};
 const panel=await historyPanel(t,{jobs:[job]});
 const row=panel.entries()[0];
 assert.match(meta(row),/en attente$/);
 assert.match(row.textContent,/Aucun code préparé/);
 job.status_text='Planification locale · 1/2 réponses enregistrées.';
 await panel.refresh();
 assert.match(meta(row),/en attente$/);
});

test('late MAX history cannot cover the current Code receipt or move an open detail',async t=>{
 const panel=await historyPanel(t,{});
 const emit=(id,at,label=id)=>panel.record({id,at,label,detail:{event:id},status:'done',source:'server',snapshot:true});
 const keys=()=>panel.entries().map(row=>row.dataset.eventKey);
 panel.record({id:'live',label:'Dernière réponse de MEL',detail:'Détail',source:'server',status:'done'});
 emit('past',1700000000000);
 emit('older','2020-05-01T10:00:00Z');
 emit('missing',undefined);
 assert.deepEqual(keys(),['missing','older','past','live']);
 const open=panel.entries()[2];
 open.querySelector('details').open=true;
 emit('past',Date.now()+1000,'Détail mis à jour');
 assert.equal(panel.entries()[2],open);
 assert.equal(open.querySelector('details').open,true);
 open.querySelector('details').open=false;
 emit('past',Date.now()+2000,'Étape suivante');
 assert.deepEqual(keys(),['missing','older','live','past']);
 assert.equal(panel.entries().length,4);
});
