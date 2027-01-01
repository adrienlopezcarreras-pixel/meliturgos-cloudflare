import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { onRequestGet } from '../src/pages/full-interface-v2.js';
import { OBJECTIVE_PANEL_SOURCE } from '../src/pages/objective-panel-runtime.js';
import { PROFESSOR_ACTIVITY_SOURCE } from '../src/pages/professor-activity-runtime.js';

const html=await (await onRequestGet()).text();
const next=()=>new Promise(resolve=>setImmediate(resolve));
const goal='mel-goal-'+'a'.repeat(32);
const makePlan=(chat,version=1)=>({id:'obj-'+chat,conversation_id:chat,title:'Plan '+chat,updated_at:version,
  steps:[{id:'s1',state:'doing',label:'Étape initiale'}]});
const response=(plan,status=200,code)=>({ok:status===200,json:async()=>({ok:status===200,plan,code})});

function browser(t,fetch=async()=>response(null),{legacyObjective=false}={}) {
  const dom=new JSDOM(html,{url:'https://mel.example/professor?view=chat',runScripts:'outside-only',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const w=dom.window;
  const messages=[];
  Object.assign(w,{fetch,conversationId:'alpha',qs:s=>w.document.querySelector(s),melChatRole:'code',
    chatActiveController:null,addMsg:(_,text)=>messages.push(text),esc:s=>String(s??'').replaceAll('<','&lt;')});
  w.qs('[data-panel="chat"]').classList.add('active');
  assert.equal(w.qs('#objectivePanel,#objectiveShow,#objectiveActivity,#objectiveMax'),null);
  if(legacyObjective){
    // Isolate retained objective mutation/CAS semantics from the retired UI.
    const host=w.document.createElement('div');
    host.innerHTML='<aside id="objectivePanel"><h2 id="objectiveTitle"></h2><ol id="objectiveSteps"></ol><p id="objectiveNotice"></p><form id="objectiveAdd"><input id="objectiveNewStep"><button id="objectiveAddSubmit" type="submit">Ajouter</button></form></aside>';
    w.document.body.append(host);
  }
  w.qs('#melCodeLivePanel').hidden=false;
  w.qs('#melCodeLivePanel').classList.remove('is-collapsed');
  const code=html.slice(html.indexOf('const melGoalPolls=new Set();'),html.indexOf('function melCodeCancelAuto('));
  const plan=html.slice(html.indexOf('function melCodePlanMarkup('),html.indexOf('function setMelChatRole(role)'));
  w.eval(PROFESSOR_ACTIVITY_SOURCE+'\n'+code+'\n'+plan+'\n'+OBJECTIVE_PANEL_SOURCE+'\nObject.assign(window,{activity:melActivity});');
  w.melMountCodeActivity(w.qs('#melCodeLivePanel'),w.qs('#melCodeLiveDrag'));
  return {w,messages};
}

test('Code keeps the matched historical goal in the archive only',t=>{
  const {w}=browser(t);
  const slot={reserved:true,executing:true,mission_id:'job',roadmap_id:'A-1',status:'WAITING_TEACHER'};
  const job={id:'job',queue_state:'ACTIVE',requested_by:'mel-autonomy',status:slot.status,roadmap_id:slot.roadmap_id,
    goal:'Vérifier le calcul du planning',max2_stage:'TEACHER',status_text:'Revue en attente.'};
  const read=(changes={})=>w.melDisplayMax({max2:true,control:{paused:false,max_autonomy:true},scheduler_slot:slot,jobs:[job],...changes});
  const firstLines=()=>['#melCodeLiveStatus'].map(id=>w.qs(id).textContent);
  read();
  for(const line of firstLines())assert.doesNotMatch(line,/planning/);
  assert.match(w.qs('#melCodeMax').textContent,/^Archive MAX2 .*Vérifier le calcul du planning/);
  const turn=w.melBeginActivity('question','code');
  read();
  for(const line of firstLines())assert.match(line,/attente du serveur/);
  turn.finish({ok:true,text:'Bonjour'});
  read();
  for(const line of firstLines())assert.equal(line,'Réponse reçue');
  w.melResetActivity();
  for(const line of firstLines())assert.doesNotMatch(line,/Mission autonome|planning/);
  w.melUpdateWorkActivity('cycle','Travail en cours');
  read();
  for(const line of firstLines())assert.equal(line,'Travail en cours');
  w.melResetActivity();
  for(const changes of [{control:{paused:true,max_autonomy:true}},{control:{paused:false,max_autonomy:false}},
    {jobs:[job,job]},{jobs:[{...job,max2_stage:'UNKNOWN'}]},{jobs:[{...job,status:'COMPLETED'}]},{jobs:[{...job,id:'old'}]},
    {jobs:[{...job,requested_by:'owner-chat'}]},{jobs:[{...job,roadmap_id:'other'}]},
    {scheduler_slot:{...slot,reserved:false}},{scheduler_slot:{...slot,executing:false}}]){
    read(changes);
    for(const line of firstLines())assert.doesNotMatch(line,/Mission autonome|planning/);
  }
  read({jobs:[{...job,goal:'Inspecter Bearer sample-value et <img src=x> '+ 'a'.repeat(200)}]});
  for(const line of firstLines()){
    assert.doesNotMatch(line,/Inspecter/);
    const archive=w.qs('#melCodeMax').textContent;
    assert.match(archive,/MASQUÉ/);
    assert.doesNotMatch(archive,/sample-value/);
    assert.ok(archive.slice(archive.indexOf('Inspecter')).length<=90);
    assert.doesNotMatch(line,/sample-value/);
    assert.ok(line.length<=90);
  }
  assert.equal(w.document.querySelectorAll('#melCodeLiveStatus img').length,0);
  w.activity.max='Actualisation de la mission MAX…';
  w.melPaintActivity();
  for(const line of firstLines())assert.doesNotMatch(line,/Mission autonome|Inspecter/);
  w.melDisplayMax(null);
  for(const line of firstLines())assert.doesNotMatch(line,/Mission autonome|Inspecter/);
});

test('isolated retained objective protocol rejects a late read from another tab and keeps typed input on failed edits',async t=>{
  const late=Promise.withResolvers(), requests=[];
  const {w}=browser(t,async (url,options)=>{
    requests.push({url,options});
    if(requests.length===1)return late.promise;
    if(options.method==='POST')return response(null,409,'OBJECTIVE_CHANGED');
    return response(makePlan('beta'));
  },{legacyObjective:true});
  w.conversationId='beta';
  w.switchObjectiveChat();
  await next();
  late.resolve(response(makePlan('alpha')));
  await next();
  assert.equal(w.qs('#objectiveTitle').textContent,'Plan beta');
  assert.match(requests[0].url,/conversation_id=alpha/);
  const input=w.qs('#objectiveNewStep');
  input.value='Livrer le dossier';
  w.qs('#objectiveAddSubmit').click();
  await next();
  assert.deepEqual(JSON.parse(requests[2].options.body),{label:input.value,plan_id:'obj-beta',expected_updated_at:1,conversation_id:'beta'});
  assert.equal(input.value,'Livrer le dossier');
  assert.match(w.qs('#objectiveNotice').textContent,/plan a changé/i);
  assert.equal(w.qs('#objectiveAddSubmit').disabled,false);
  assert.equal(requests.filter(r=>r.options.method==='POST').length,1);
});

test('Code activity tracks events, approval and interrupted answers independently of MAX',async t=>{
  const {w}=browser(t,async()=>response(makePlan('alpha')));
  await next();
  const turn=w.melBeginActivity('first','code');
  turn.progress({id:'tool',status:'running',label:'Vérification du fichier'});
  w.melDisplayMax({control:{paused:true},scheduler_slot:{executing:true},plan:{current:{goal:'old'}}});
  for(const id of ['#melCodeLiveStatus'])assert.match(w.qs(id).textContent,/Vérification du fichier/);
  assert.equal(w.qs('#melCodeMax').textContent,'MAX en pause');
  assert.equal(w.qs('.objective-doing'),null);
  turn.finish({approval_required:true});
  assert.equal(w.qs('#melCodeLiveStatus').textContent,'Confirmation requise');
  const second=w.melBeginActivity('next','assistant');
  turn.progress({id:'tool',label:'obsolete'});
  second.finish(null,true);
  assert.equal(w.qs('#melCodeLiveStatus').textContent,'Réponse interrompue');
  w.melBeginActivity('third','code').finish({text:'ok',ok:true,tool_results:[{status:'FAILED',capability:'reader'}]});
  assert.match(w.qs('#melCodeLiveStatus').textContent,/non aboutie.*reader/);
  assert.equal(w.qs('.objective-doing'),null);
  assert.equal(w.activity.started,0);
});

test('a changing server receipt updates one event, conceals credentials, and cannot overwrite a chat response',async t=>{
  const {w}=browser(t);
  let title='Premier';
  w.jfetch=async()=>({ok:true,plan:{},control:{paused:false,max_autonomy:true},
    scheduler_slot:{executing:true,roadmap_id:'ROW-1'},
    jobs:[{id:'same',updated_at:123,status:'QUEUED',goal:title,extra:{token:'fixture-value'}}]});
  const turn=w.melBeginActivity('chat-id','code');
  await w.melCodeRefreshActivity();
  title='Dernier';
  await w.melCodeRefreshActivity();
  assert.equal(w.qs('#melCodeLiveEvents').children.length,1);
  assert.match(w.qs('#melCodeLiveEvents').textContent,/Dernier/);
  assert.doesNotMatch(w.qs('#melCodeLiveEvents').textContent,/fixture-value/);
  assert.match(w.qs('#melCodeMax').textContent,/MAX en cours.*ROW-1/);
  assert.match(w.qs('#melCodeLiveStatus').textContent,/attente du serveur/);
  const reply={text:'\x60\x60\x60js\nconst demo = "<img>";\n\x60\x60\x60'};
  turn.finish(reply); w.melCodeLiveReceipt(reply);
  assert.match(w.qs('#melCodeLiveEvents').textContent,/Afficher le code reçu/);
  assert.match(w.qs('#melCodeLiveEvents').textContent,/const demo/);
  assert.equal(w.qs('#melCodeLiveEvents img'),null);
  w.jfetch=async()=>{throw Error('private data')};
  await w.melCodeRefreshActivity();
  assert.match(w.qs('#melCodeMax').textContent,/indisponible/);
  assert.doesNotMatch(w.qs('#melCodePlan').textContent,/private data/);
});

test('a confirmed stop reaches Code activity and late activity cannot reverse it',async t=>{
 const {w}=browser(t);
 const late=Promise.withResolvers();
 w.jfetch=()=>late.promise;
 const pending=w.melCodeRefreshActivity();
 w.melSyncMaxActivity({paused:true,max_autonomy:false});
 const check=label=>{
  for(const id of ['#melCodeMax'])assert.equal(w.qs(id).textContent,label);
 };
 check('MAX en pause');
 late.resolve({ok:true,control:{paused:false,max_autonomy:true},scheduler_slot:{executing:true}});
 await pending;
 check('MAX en pause');
 w.melSyncMaxActivity({paused:false,max_autonomy:false});
 check('MAX désactivé');
 w.melSyncMaxActivity(null);
 check('État de MAX indisponible');
});

test('a late error cannot erase a newer MAX observation or release its pending read',async t=>{
 const {w}=browser(t);
 const first=Promise.withResolvers(),second=Promise.withResolvers();
 let reads=0;
 w.jfetch=()=>++reads===1?first.promise:second.promise;
 const pending=w.melCodeRefreshActivity();
 w.melSyncMaxActivity({paused:false,max_autonomy:true});
 first.reject(Error('late'));
 await pending;
 await w.melCodeRefreshActivity();
 assert.equal(reads,2);
 assert.doesNotMatch(w.qs('#melCodeMax').textContent,/indisponible/);
 second.resolve({ok:true,control:{paused:false,max_autonomy:true},scheduler_slot:{executing:false,reserved:false}});
 await next();
 for(const id of ['#melCodeMax'])assert.match(w.qs(id).textContent,/disponible/);
});

test('WORK restores by GET, drains all pages before announcing the cycle, never resubmits the mission',async t=>{
  const {w,messages}=browser(t);
  const reads=[];
  w.jfetch=async (url,options)=>{
    assert.equal(options,undefined);
    assert.ok(url.startsWith('/api/work/goal?id='+goal));
    const offset=Number(new URL(url,w.location).searchParams.get('offset'));
    reads.push(offset);
    return {ok:true,id:goal,offset,complete_cycle:true,blocked:false,node_counts:{COMPLETED:12},status:'DONE_VERIFIED',
      sections:Array.from({length:Math.min(5,12-offset)},(_,i)=>({step:'étape '+(i+offset),text:'partie '+(i+offset)})),
      next_offset:offset<10?offset+5:null};
  };
  w.sessionStorage.setItem(w.melGoalStorageKey(),JSON.stringify(['invalid',goal,goal]));
  w.melResumeGoalReads();await next();
  assert.deepEqual(reads,[0,5,10]);
  assert.equal(messages.length,13);
  assert.match(messages[11],/partie 11/);
  assert.match(messages[12],/Cycle de travail/);
  assert.match(w.qs('#melCodeLiveStatus').textContent,/12\/12.*cycle terminé/);
  assert.equal(w.melSavedGoals().length,0);
});

test('a pending WORK read never injects content into a different conversation',async t=>{
  const {w,messages}=browser(t);
  const gate=Promise.withResolvers();
  w.jfetch=()=>gate.promise;
  const pending=w.followDurableMelGoal(goal);
  w.conversationId='beta';w.switchObjectiveChat();
  gate.resolve({ok:true,id:goal,offset:0,complete_cycle:true,sections:[{step:'old',text:'foreign'}]});
  await pending;
  assert.equal(messages.length,0);
  assert.doesNotMatch(w.qs('#melCodeLiveStatus').textContent,/WORK/);
  assert.equal(w.melSavedGoals().length,0);
  assert.ok(w.sessionStorage.getItem('mel.follow.work.alpha').includes(goal));
});

test('Historical MAX2 observations in Code distinguish a reserved slot from current execution and a changing Teacher wait',async t=>{
  const {w}=browser(t);
  const slot={reserved:true,executing:true,mission_id:'current',roadmap_id:'ROW-1',status:'WAITING_TEACHER'};
  const job={id:'current',roadmap_id:'ROW-1',queue_state:'ACTIVE',requested_by:'mel-autonomy',
    status:'WAITING_TEACHER',updated_at:123,max2_stage:'BLOCKED',status_text:'Teacher attend le PC autorisé.'};
  const a={ok:true,control:{paused:false,max_autonomy:true},max2:{runtime_enabled:true},
    scheduler_slot:slot,jobs:[job],plan:{current:{roadmap_id:'ROW-1',goal:'ancienne description'}}};
  const both=pattern=>{
    const summary=w.qs('#melCodeMax').textContent;
    assert.match(summary,pattern);
    assert.doesNotMatch(summary,/MAX en cours|ancienne description|fixture-value/);
  };
  w.jfetch=async()=>a;
  await w.melCodeRefreshActivity();
  both(/MAX2.*bloqué.*Teacher attend le PC autorisé/);
  job.status_text='Teacher attend des ressources. token=fixture-value';
  await w.melCodeRefreshActivity();
  both(/Teacher attend des ressources/);
  job.max2_stage='TEACHER';job.status_text='En attente de la revue Teacher.';
  await w.melCodeRefreshActivity();
  both(/MAX2.*attente.*revue Teacher/);
  for(const changed of [{id:'other'},{queue_state:'WAITING'},{roadmap_id:'ROW-2'},{status:'FAILED'},
    {requested_by:'owner-chat'},{max2_stage:'UNKNOWN'},{status_text:42}]){
    w.melDisplayMax({...a,jobs:[{...job,...changed}]});
    both(/à confirmer/);
  }
  w.melDisplayMax({...a,jobs:[job,job]});both(/à confirmer/);
  w.melDisplayMax({...a,control:{paused:true,max_autonomy:false}});both(/^MAX en pause$/);
  w.melDisplayMax({...a,control:{paused:false,max_autonomy:false}});both(/^MAX désactivé$/);
  w.melDisplayMax(null);both(/indisponible/);
  w.melDisplayMax(a);both(/revue Teacher/);
});

test('MAX2 code command, plan and package show distinct stages without claiming a delivery',t=>{
  const {w}=browser(t);
  for(const [stage,pattern] of [['GRANT',/attente/],['EVIDENCE',/planification/],['PLAN',/plan/],
    ['INTENT',/préparation/],['RECEIPT',/attente/],['PACKAGE',/préparé/],['REPAIR',/bloqué/]]){
    w.melDisplayMax({control:{max_autonomy:true,paused:false},max2:{runtime_enabled:true},
      scheduler_slot:{reserved:true,executing:true,mission_id:'job',status:'TEACHER_APPROVED'},
      jobs:[{id:'job',requested_by:'mel-autonomy',queue_state:'ACTIVE',status:'TEACHER_APPROVED',
        max2_stage:stage,status_text:'Contrôle local <img>'}]});
    const title=w.qs('#melCodeMax').textContent;
    assert.match(title,pattern);assert.doesNotMatch(title,/livré|terminé|MAX en cours/);
    assert.equal(w.qs('#melCodeMax img'),null);
  }
});

test('Code activity tracks an incident through review, recurrence and loss of evidence without reusing a stale goal',t=>{
 const {w}=browser(t);
 const row={key:'repair-TOOL_WORK_RUN_FAILED-123-0-OPEN',title:'Work',stage:'OPEN'};
 const receipt={ok:true,response_mode:'autonomy-status',core_followup:row.key,text:'diagnostic',
  tool_results:[{capability:'autonomy.status',status:'SUCCEEDED',result:{work:{waiting:3,supervision:{followup:[row]}}}}]};
 const both=expected=>{
  for(const id of ['#melCodeLiveStatus'])assert.match(w.qs(id).textContent,expected);
 };
 w.melBeginActivity('incident','code').finish(receipt);
 both(/Work · incident enregistré/);
 for(const [stage,expected] of [['REVIEW',/plan examiné/],['COMPLETED',/résultat à vérifier/],['UNAVAILABLE',/toujours indisponible/],['CHECKED',/lecture vérifiée/],['OBSERVED',/nouvel appel réussi/],['RETURNED',/récidive/]]){
  w.melUpdateRepairStatus([{...row,key:'repair-TOOL_WORK_RUN_FAILED-123-1-'+stage,stage}]);both(expected);
 }
 w.melUpdateRepairStatus([{...row,key:'repair-TOOL_WORK_RUN_FAILED-1234-0-OPEN'}]);both(/à revérifier/);
 w.melBeginActivity('queue','code').finish({...receipt,core_followup:null,queue_observed:true});
 w.melUpdateRepairStatus([row]);both(/3 missions en attente/);
 w.melResetActivity();w.melUpdateRepairStatus([row]);both(/Aucune demande|En attente/);
});

test('retired MAX2 records never occupy the current Code activity',t=>{
  const {w}=browser(t);
  let now=1000;
  w.Date.now=()=>now;
  const slot={reserved:true,executing:true,mission_id:'active',roadmap_id:'B-2',status:'TEACHER_APPROVED'};
  const job={id:slot.mission_id,queue_state:'ACTIVE',requested_by:'mel-autonomy',status:slot.status,
    roadmap_id:slot.roadmap_id,goal:'Relire le plan',max2_stage:'PLANNING',status_text:'Planification locale.'};
  const refresh=(changes={})=>w.melDisplayMax({max2:true,control:{paused:false,max_autonomy:true},
    scheduler_slot:slot,jobs:[job],...changes});
  const both=pattern=>{
    for(const id of ['#melCodeLiveStatus'])assert.match(w.qs(id).textContent,pattern);
  };
  w.melBeginActivity('read','code').finish({ok:true,text:'Bonjour'});
  now+=9999;
  refresh();
  both(/^Réponse reçue$/);
  now++;
  refresh({jobs:[{...job,id:'stale'}]});
  both(/En attente d’une demande Code/);
  assert.doesNotMatch(w.qs('#melCodeMax').textContent,/Relire le plan/);
  refresh();
  both(/En attente d’une demande Code/);
  assert.match(w.qs('#melCodeMax').textContent,/^Archive MAX2 .*Relire le plan/);
  refresh({control:{paused:true,max_autonomy:false}});
  both(/Aucune demande|En attente/);
  const pending=w.melBeginActivity('next','code');
  now+=60000;
  refresh();
  both(/attente du serveur/);
  pending.finish({ok:true,approval_required:true});
  now+=60000;
  refresh();
  both(/Confirmation requise/);
  w.melBeginActivity('fail','code').finish({ok:false});
  now+=60000;
  refresh();
  both(/Échec de la demande/);
});

test('removed objective view performs no read on page initialization or conversation switch',async t=>{
  const requests=[];
  const {w}=browser(t,async(url,options)=>{requests.push({url,options});return response(null)});
  await next();
  w.conversationId='beta';
  w.switchObjectiveChat();
  await next();
  assert.deepEqual(requests,[]);
  assert.equal(w.qs('#objectivePanel,#objectiveShow,#objectiveActivity,#objectiveMax'),null);
});
