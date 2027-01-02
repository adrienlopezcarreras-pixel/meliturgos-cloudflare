import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { maxLaunchPresentation } from '../src/pages/max-launch-presentation.js';
const source=readFileSync(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');
const api=readFileSync(new URL('../src/evolution/autonomy-api.js',import.meta.url),'utf8');
test('primary controls are ordered MEL then MAX on desktop and mobile',()=>{
  assert.match(source,/<button id="melFullCycle"[^>]*>Démarrer MEL<\/button><button id="melFullMax"[^>]*disabled[^>]*>Lancer MAX<\/button>/);
  assert.match(source,/<button id="mobileStartCycle"[^>]*>Démarrer MEL<\/button><button id="mobileMax"[^>]*disabled[^>]*>Lancer MAX<\/button>/);
});
test('retired panels and their action paths are removed, skills page remains',()=>{
  for(const x of ['id="councilOwner"','id="chatCapabilityHelp"','id="objectiveShow"','id="objectivePanel"','Options expertes MAX2','loadChatCapabilities','function loadCouncil'])assert.ok(!source.includes(x),x);
  assert.ok(source.includes('data-panel="skills"'));
  assert.ok(source.includes('maybeTrackObjective(originalText,turnId)'));
});
test('MAX3 is the only permitted launch target, state unknown and release pause fail closed',()=>{
  const ready={engine:'MAX3_ONLY',runtime_enabled:true,disabled_reason:null};
  const idle={paused:true,max_autonomy:false};
  for(const runtime of [null,{engine:'MAX2_ONLY',runtime_enabled:true},{engine:'MAX2_RETIRED',runtime_enabled:false},{...ready,runtime_enabled:false},{...ready,disabled_reason:'BLOCKED'}])assert.equal(maxLaunchPresentation(runtime,idle).disabled,true);
  assert.equal(maxLaunchPresentation(ready,idle,true).disabled,true);
  for(const control of [null,{}, {paused:false}, {max_autonomy:false}, {paused:'false',max_autonomy:true}]){
    assert.equal(maxLaunchPresentation(ready,control).disabled,true);
  }
  assert.deepEqual(maxLaunchPresentation(ready,idle),{active:false,disabled:false,label:'Lancer MAX',title:'Demander le lancement de MAX ; le serveur contrôle les autorisations.'});
  assert.equal(maxLaunchPresentation({...ready,runtime_enabled:false},{paused:false,max_autonomy:true}).label,'Arrêter MAX');
  assert.match(source,/expected_engine:'MAX3_ONLY'/);
  assert.match(api,/body\.expected_engine!=='MAX3_ONLY'\|\|env\?\.MEL_AUTONOMY_ENGINE!=='MAX3_ONLY'/);
});

test('historic Council notices route to the surviving responsive Activity panel',()=>{
  assert.doesNotMatch(source,/ownerCouncil|Voir le Council|loadCouncil\(/);
  const notices=source.slice(source.indexOf('function showCoreMessages('),source.indexOf('const read=document.createElement',source.indexOf('function showCoreMessages(')));
  assert.match(notices,/open.textContent='Voir l’activité'/);
  assert.match(notices,/if\(missionMobile.matches\)\{\s*show\('overview'\)/);
  assert.match(notices,/if\(panel\?\.hidden\)mobileActivity\?\.click\(\)/);
  assert.match(notices,/else if\(desktopPanel\?\.hidden\)qs\('#melFullActivity'\)\?\.click/);
  assert.doesNotMatch(source,/\.cap-help|\.cap-chip|\.objective-step/);
});
test('unknown cloud quota cannot expose or invoke the extra-day button',()=>{
  assert.match(source,/#neuronAddDay\[hidden\]\{display:none!important\}/);
  assert.match(source,/if\(neuronAdd.hidden\|\|neuronAdd.disabled\)return/);
  assert.match(source,/window.__melBudget=null;chip.className='tag warn';chip.textContent='Quota IA cloud : inconnu';if\(add\)add.hidden=true/);
});

test('capability refresh rejects malformed health data instead of caching an empty success',async()=>{
  const {runInNewContext}=await import('node:vm');
  const begin=source.indexOf('async function loadCapabilitiesData(');
  const end=source.indexOf('function capabilityHealthGood(',begin);
  let payload={ok:true,capabilities:[{id:'sample'}]}, reads=[];
  const context={Date,PANEL_TTL_MS:30000,jfetch:async url=>{reads.push(url);if(payload instanceof Error)throw payload;return payload}};
  const load=runInNewContext('let capabilityCache=null,capabilityCacheAt=0,capabilityRequest=0;'+source.slice(begin,end)+';loadCapabilitiesData',context);
  assert.equal(await load(true),payload);
  assert.equal(reads.length,1);
  payload={ok:true};
  await assert.rejects(load(true),/Réponse des capacités invalide/);
  await assert.rejects(load(false),/Réponse des capacités invalide/);
  assert.equal(reads.length,3,'invalid data must clear the cache');
  payload={ok:true,capabilities:[]};
  assert.equal(await load(false),payload);
  assert.equal(reads.at(-1),'/api/gen2/capabilities?refresh=0');
  payload=Error('network');
  await assert.rejects(load(true),/network/);
  await assert.rejects(load(false),/network/);
});

test('supplemental reads follow visible panels and coalesce concurrent refreshes',async()=>{
  const {runInNewContext}=await import('node:vm');
  const begin=source.indexOf('const supplementalPending=new Map()');
  const end=source.indexOf("qs('.advanced-controls')?.addEventListener('toggle'",begin);
  assert.ok(begin>=0&&end>begin);
  const document={hidden:false},details={open:false,getClientRects:()=>[{}]},neuronAdd={hidden:false,disabled:false};
  const panel={dataset:{panel:'skills'}},calls=[];
  let resolveOwner;
  const ctx={document,neuronAdd,qs:key=>key==='.view.active'?panel:details,
    loadOwnerRequests:()=>{calls.push('owner');return new Promise(resolve=>{resolveOwner=resolve})},
    loadLearningProgress:async()=>{calls.push('learning')},
    loadNeuronBudget:async()=>{calls.push('quota')}};
  const {refreshSupplementalPanel:refreshPanel,refreshSupplementalQuota:refreshQuota}=runInNewContext(
    source.slice(begin,end)+';({refreshSupplementalPanel,refreshSupplementalQuota})',ctx);
  assert.equal(refreshPanel(),undefined);assert.equal(refreshQuota(),undefined);
  panel.dataset.panel='chat';
  const first=refreshPanel();const second=refreshPanel();
  assert.equal(first,second);
  await Promise.resolve();assert.deepEqual(calls,['owner']);
  resolveOwner();await first;
  panel.dataset.panel='overview';
  await refreshPanel();assert.deepEqual(calls,['owner','learning']);
  details.open=true;document.hidden=true;
  assert.equal(refreshQuota(),undefined);assert.equal(refreshPanel(),undefined);
  document.hidden=false;details.getClientRects=()=>[];
  assert.equal(refreshQuota(),undefined);
  details.getClientRects=()=>[{}];neuronAdd.disabled=true;
  assert.equal(refreshQuota(),undefined);
  neuronAdd.disabled=false;
  await refreshQuota();assert.deepEqual(calls,['owner','learning','quota']);assert.equal(neuronAdd.hidden,true);
  details.open=false;
  assert.equal(refreshQuota(),undefined);
  assert.doesNotMatch(source,/setInterval\(load(?:OwnerRequests|NeuronBudget),/);
  assert.match(source,/loadPanel\(target\)\.catch\(\(\)=>\{\}\);\s*void refreshSupplementalPanel\(\)/);
  assert.match(source,/advanced-controls'\)\?\.addEventListener\('toggle'/);
  assert.match(source,/if\(document\.hidden\|\|!qs\('\.advanced-controls'\)\?\.open\)return;neuronAdd.disabled=true/);
});


test('Work prepares a job with only screen references and never shares the screen with Council',async()=>{
  const {runInNewContext}=await import('node:vm');
  const begin=source.indexOf("qs('#workCreate').onclick=async()=>");
  const end=source.indexOf('function setLoraTag(',begin);
  assert.ok(begin>=0&&end>begin);
  const elements={
    '#workCreate':{disabled:false},'#workGoal':{value:'Analyser le document'},'#workGoalFeedback':{},
    '#workComputerInterpretConsent':{checked:true},'#workComputerAnalysis':{style:{}},
    '#workOut':{}
  };
  const calls=[];
  const ctx={qs:key=>{assert.ok(Object.hasOwn(elements,key),'removed or unknown UI control '+key);return elements[key];},
    selectedWorkComputer:()=>({id:'lab-fixture'}),
    workComputerLastView:{computer_id:'lab-fixture',command_id:'capture-id',expires_at:new Date(Date.now()+90000).toISOString()},
    workComputerContextEpoch:0,workComputerContextCurrent:(epoch,id)=>epoch===0&&id==='lab-fixture',
    workComputerInterpretation:null,
    jfetch:async(url,options)=>{
      const body=JSON.parse(options.body);calls.push({url,body});
      if(url==='/api/work/screen-interpretation')return {ok:true,interpretation_id:'interpretation-id',analysis:'visible text',model:'fixture',image_sha256:'fixture'};
      return {ok:true,id:'job-id'};
    }};
  runInNewContext(source.slice(begin,end),ctx);
  elements['#workGoal'].value=' ';let focused=false;elements['#workGoal'].focus=()=>{focused=true};
  await elements['#workCreate'].onclick();
  assert.equal(calls.length,0);assert.equal(focused,true);assert.match(elements['#workGoalFeedback'].textContent,/objectif/);assert.equal(elements['#workCreate'].disabled,false);
  elements['#workGoal'].value='Analyser le document';
  await elements['#workCreate'].onclick();
  assert.equal(elements['#workGoalFeedback'].textContent,'');
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0],{url:'/api/work/screen-interpretation',body:{computer_id:'lab-fixture',command_id:'capture-id',consent:'INTERPRET_SCREEN_WITH_WORKERS_AI',question:'Analyser le document'}});
  assert.deepEqual(calls[1],{url:'/api/work/jobs',body:{goal:'Analyser le document',mode:'prepare',context:{origin:'work-ui',computer:{computer_id:'lab-fixture'},screen_capture:{computer_id:'lab-fixture',command_id:'capture-id'},screen_interpretation:'interpretation-id'}}});
  assert.equal(elements['#workComputerInterpretConsent'].checked,false);
  assert.equal(elements['#workCreate'].disabled,false);
  assert.ok(elements['#workOut'].textContent.includes('"executed": false'));
  assert.doesNotMatch(source,/workComputerShareText|share_screen_interpretation_with_council|<h2>Cycle d’évolution<\/h2>/);
  assert.match(source,/Consultation manuelle de plusieurs modèles, indépendante du développement/);
  assert.match(source,/\/api\/gen2\/augmentio\/fanout/,'independent manual consultation still available');
});

test('Companion indicator and Activity panel share one bounded fresh snapshot; invalid states remain unknown',async()=>{
  const {runInNewContext}=await import('node:vm');
  const begin=source.indexOf('function renderPcMode(pc)');
  const end=source.indexOf('function activityTime(',begin);
  assert.ok(begin>=0&&end>begin);
  const elements={'#pcMode':{classList:{toggle(){}},setAttribute(){}},'#pcModeDot':{},'#pcModeLabel':{}};
  const calls=[];
  let resolve,reject;
  const ctx={qs:key=>elements[key],fetchJsonWithTimeout:(url,opts,deadline)=>{
    calls.push({url,cache:opts.cache,deadline});
    return new Promise((ok,bad)=>{resolve=ok;reject=bad});
  }};
  const {readPcActivitySnapshot:read,refreshPcMode:refresh}=runInNewContext(
    source.slice(begin,end)+';({readPcActivitySnapshot,refreshPcMode})',ctx);
  const indicator=refresh(),panel=read();
  assert.equal(panel,read());assert.equal(calls.length,1);
  assert.deepEqual(calls[0],{url:'/api/gen2/autonomy/activity',cache:'no-store',deadline:12000});
  resolve({ok:true,pc_executor:{online:true}});await indicator;await panel;
  assert.equal(elements['#pcModeLabel'].textContent,'Companion : connecté');
  const invalid=refresh();resolve({ok:true,pc_executor:{online:'false'}});await invalid;
  assert.equal(elements['#pcModeLabel'].textContent,'Companion : vérification en cours');
  const offline=refresh();resolve({ok:true,pc_executor:{online:false}});await offline;
  assert.equal(elements['#pcModeLabel'].textContent,'Companion : hors ligne');
  const failed=refresh();reject(Error('private'));await failed;
  assert.equal(elements['#pcModeLabel'].textContent,'Companion : vérification en cours');
  const malformed=read();resolve({ok:false,pc_executor:{online:true}});
  await assert.rejects(malformed,/ACTIVITY_UNAVAILABLE/);
  assert.equal(elements['#pcModeLabel'].textContent,'Companion : vérification en cours');
  assert.equal(calls.length,5,'a settled read is never a cached permission');
  assert.match(source,/async function loadAutonomy\(\)\{\s*if\(autonomyRefreshFlight\)return autonomyRefreshFlight;\s*void refreshPcMode\(\)/);
  assert.match(source,/async function refreshActivity\(\)[\s\S]*?const d=await readPcActivitySnapshot\(\)/);
  assert.doesNotMatch(source.slice(source.indexOf('async function boot(){'),source.indexOf('function toggleLearningDetails(')),/refreshPcMode\(/);
  assert.doesNotMatch(source,/objectiveVisible|melLastActivityRead/);
});

test('Normal theme disclosure has selected semantics, keyboard dismissal and focus return without a server action',async()=>{
  const {NORMAL_RUNTIME_SOURCE}=await import('../src/pages/mvp-runtime.js');
  const {onRequestGet}=await import('../src/pages/mvp-interface-v3.js');
  const {runInNewContext}=await import('node:vm');
  const html=await (await onRequestGet()).text();
  assert.match(html,/id="themeTrigger"[^>]*aria-controls="themePanelV3"/);
  assert.match(html,/data-mel-theme-choice="classic"[^>]*aria-pressed="true"/);
  const node=()=>{
    const classes=new Set(),attributes={},handlers={};
    return {classes,attributes,handlers,focusCount:0,classList:{
      toggle:(name,on)=>on?classes.add(name):classes.delete(name),contains:name=>classes.has(name),remove:name=>classes.delete(name)
    },setAttribute:(name,value)=>attributes[name]=value,addEventListener:(name,fn)=>handlers[name]=fn,
      focus(){this.focusCount++;}};
  };
  const themeTrigger=node(),themePanel=node(),classic={...node(),dataset:{melThemeChoice:'classic'}},other={...node(),dataset:{melThemeChoice:'guadix'}};
  const storage=new Map(),events={},avatarImage={};
  const document={documentElement:{dataset:{}},addEventListener:(name,fn)=>events[name]=fn};
  const begin=NORMAL_RUNTIME_SOURCE.indexOf('function normalizeTheme('),end=NORMAL_RUNTIME_SOURCE.indexOf('function updateCount(',begin);
  assert.ok(begin>=0&&end>begin);
  runInNewContext(NORMAL_RUNTIME_SOURCE.slice(begin,end),{
    document,themeTrigger,themePanel,themeButtons:[classic,other],THEMES:['classic','guadix'],
    AVATARS:{classic:'classic.webp',guadix:'guadix.webp'},avatarImage,
    localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}
  });
  assert.equal(themeTrigger.focusCount,0,'boot must not steal focus');
  assert.equal(classic.attributes['aria-pressed'],'true');assert.equal(other.attributes['aria-pressed'],'false');
  themeTrigger.handlers.click();assert.equal(themeTrigger.attributes['aria-expanded'],'true');
  other.handlers.click();assert.equal(document.documentElement.dataset.theme,'guadix');
  assert.equal(avatarImage.src,'guadix.webp');assert.equal(storage.get('mel.theme.v4'),'guadix');
  assert.equal(other.attributes['aria-pressed'],'true');assert.equal(classic.attributes['aria-pressed'],'false');
  assert.equal(themeTrigger.attributes['aria-expanded'],'false');assert.equal(themeTrigger.focusCount,1);
  themeTrigger.handlers.click();
  let prevented=0;
  events.keydown({key:'Escape',target:{closest:()=>true},preventDefault:()=>prevented++});
  assert.equal(prevented,1);assert.equal(themeTrigger.attributes['aria-expanded'],'false');assert.equal(themeTrigger.focusCount,2);
  themeTrigger.handlers.click();
  events.click({target:{closest:()=>null}});assert.equal(themeTrigger.attributes['aria-expanded'],'false');assert.equal(themeTrigger.focusCount,2);
});

test('Professor Plus disclosure closes from trigger or menu on Escape; outside click does not steal focus',async()=>{
  const {onRequestGet}=await import('../src/pages/full-interface-v2.js');
  const {runInNewContext}=await import('node:vm');
  const html=await (await onRequestGet()).text(),client=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const handlers={},triggerHandlers={},menuHandlers={},attributes={};
  const menu={hidden:true,addEventListener:(name,fn)=>menuHandlers[name]=fn};
  const trigger={focusCount:0,setAttribute:(name,value)=>attributes[name]=value,
    addEventListener:(name,fn)=>triggerHandlers[name]=fn,focus(){this.focusCount++;}};
  const document={getElementById:id=>id==='mobileMoreMenu'?menu:null,addEventListener:(name,fn)=>handlers[name]=fn};
  const start=client.indexOf("const mobileMoreNav=qs('#mobileMoreNav')"),end=client.indexOf('function stableId(',start);
  assert.ok(start>=0&&end>start);
  runInNewContext(client.slice(start,end),{document,window:{matchMedia:()=>({matches:false})},
    qs:s=>s==='#mobileMoreNav'?trigger:s==='#mobileMoreMenu'?menu:null});
  const press=()=>trigger.onclick();let prevented=0;
  const escape={key:'Escape',preventDefault:()=>prevented++};
  press();assert.equal(menu.hidden,false);assert.equal(attributes['aria-expanded'],'true');
  triggerHandlers.keydown(escape);assert.equal(menu.hidden,true);assert.equal(trigger.focusCount,1);
  press();menuHandlers.keydown(escape);assert.equal(menu.hidden,true);assert.equal(trigger.focusCount,2);
  triggerHandlers.keydown(escape);assert.equal(prevented,2);
  press();handlers.click({target:{closest:()=>true}});assert.equal(menu.hidden,false);
  handlers.click({target:{closest:()=>null}});assert.equal(menu.hidden,true);assert.equal(trigger.focusCount,2);
  assert.equal(attributes['aria-expanded'],'false');
});


test('Code mode displays the exact MiMo pin without restoring the retired Council panel',()=>{
  assert.ok(source.includes('id="melRoleStatus" aria-live="polite">mimo-v2.6:9b-q4_K_M · PC uniquement</small>'));
  assert.doesNotMatch(source,/id="melRoleStatus"[^>]*>qwen/);
  assert.doesNotMatch(source,/id="councilOwner"/);
});

test('navigation marks the current page visibly and semantically, including moved Overview and unified tabs',async()=>{
  const {runInNewContext}=await import('node:vm');
  const start=source.indexOf('function syncNavigationSelection(');
  const end=source.indexOf("qsa('#nav button[data-view]').forEach(b=>b.onclick",start);
  assert.ok(start>=0&&end>start);
  const button=dataset=>({dataset,active:false,attributes:{},
    classList:{toggle(name,on){assert.equal(name,'active');this.owner.active=on;}},
    setAttribute(name,value){this.attributes[name]=value;},removeAttribute(name){delete this.attributes[name];}});
  const buttons=[button({view:'chat'}),button({view:'overview',jump:'overview'}),
    button({view:'multi',jump:'multi',openMode:'meeting'}),button({view:'multi',jump:'multi',openMode:'development'}),
    button({view:'skills',jump:'skills'})];
  for(const b of buttons)b.classList.owner=b;
  const tabs=[button({mode:'meeting'}),button({mode:'development'})];
  for(const b of tabs)b.classList.owner=b;
  tabs[0].attributes['aria-selected']='true';
  const views=['chat','overview','multi','skills'].map(panel=>button({panel}));
  for(const v of views)v.classList.owner=v;
  const title={},subtitle={},heading={},intro={},menu={hidden:false,contains:()=>false};
  const trigger={setAttribute(){}},panels={meeting:{},development:{}};
  const qsa=key=>key==='#nav button[data-view],#mobileMoreMenu [data-jump]'?buttons:
    key==='#melUnifiedTabs [data-mode]'?tabs:key==='.view'?views:[];
  const qs=key=>{
    if(key==='#viewTitle')return title;if(key==='#viewSubtitle')return subtitle;
    if(key==='#multiHeading')return heading;if(key==='#multiIntro')return intro;
    if(key==='#mobileMoreMenu')return menu;if(key==='#mobileMoreNav')return trigger;
    if(key==='#melUnifiedTabs [aria-selected="true"]')return tabs.find(t=>t.attributes['aria-selected']==='true');
    if(key==='.view[data-panel="multi"].active')return views.find(v=>v.dataset.panel==='multi'&&v.active);
    if(key.startsWith('[data-mode-panel='))return panels[key.split('"')[1]];
    if(key.startsWith('.view[data-panel='))return views.find(v=>v.dataset.panel===key.split('"')[1]);
  };
  const ctx={qsa,qs,document:{activeElement:null},titles:Object.fromEntries(views.map(v=>[v.dataset.panel,[v.dataset.panel,'']])),
    legacyPanelAliases:{},surfaceAliases:{meeting:{panel:'multi',mode:'meeting'},development:{panel:'multi',mode:'development'}},
    loadPanel:async()=>{},loadWork:async()=>{},panelLoadedAt:new Map(),refreshSupplementalPanel:()=>{}};
  const {show,setUnifiedMode}=runInNewContext(source.slice(start,end)+';({show,setUnifiedMode})',ctx);
  const current=index=>{buttons.forEach((b,i)=>{assert.equal(b.active,i===index);assert.equal(b.attributes['aria-current'],i===index?'page':undefined);});};
  show('chat');current(0);
  show('overview');current(1);
  delete buttons[1].dataset.jump;show('overview');current(1);
  show('multi');current(2);
  await setUnifiedMode('development');current(3);
  assert.equal(tabs[1].attributes['aria-selected'],'true');
  show('skills');current(4);
  await setUnifiedMode('meeting');current(4); // no stale off-panel tab update may steal the current page
  show('development');current(3);
  show('chat');current(0);
});

// Verify the actual server-rendered markup rather than a parallel fixture.
test('unified mode tabs expose bidirectional accessible names and controlled panels before hydration',async()=>{
  const {onRequestGet}=await import('../src/pages/full-interface-v2.js');
  const html=await (await onRequestGet()).text();
  assert.match(html,/<nav class="nav" id="nav" aria-label="Navigation principale MEL">/);
  for(const [name,mode,selected,tabindex,hidden] of [['Meeting','meeting','true','0',''],['Development','development','false','-1',' hidden']]){
    const tabId='melUnified'+name+'Tab',panelId='melUnified'+name+'Panel';
    const tab=html.match(new RegExp('<button id="'+tabId+'"[^>]*>'))?.[0];
    const panel=html.match(new RegExp('<div id="'+panelId+'"[^>]*>'))?.[0];
    assert.ok(tab&&panel,mode);
    for(const attr of ['data-mode="'+mode+'"','role="tab"','aria-selected="'+selected+'"','aria-controls="'+panelId+'"','tabindex="'+tabindex+'"'])assert.ok(tab.includes(attr),attr);
    for(const attr of ['data-mode-panel="'+mode+'"','role="tabpanel"','aria-labelledby="'+tabId+'"'])assert.ok(panel.includes(attr),attr);
    assert.equal(/\shidden(?=\s|>)/.test(panel),Boolean(hidden));
    for(const id of [tabId,panelId])assert.equal(html.split('id="'+id+'"').length-1,1,id);
  }
});

test('LoRA historical summary never infers success, activation, automatic restart or zero cost from missing proof',async()=>{
 const {runInNewContext}=await import('node:vm');
 const {onRequestGet}=await import('../src/pages/full-interface-v2.js');
 const html=await (await onRequestGet()).text();
 const start=html.indexOf('function renderLoraPlainSummary('),end=html.indexOf('let loraStatusRefreshing=',start);
 assert.ok(start>=0&&end>start);
 const plain={textContent:''};
 const render=runInNewContext(html.slice(start,end)+';renderLoraPlainSummary',{qs:id=>id==='#freeLoraPlain'?plain:null});
 render({trainStatus:'UNKNOWN',loraState:'UNKNOWN'});
 assert.match(plain.textContent,/indisponible/);assert.match(plain.textContent,/Aucun entraînement vérifié/);assert.match(plain.textContent,/Benchmark du checkpoint non prouvé/);
 assert.doesNotMatch(plain.textContent,/s’est bien terminé|peut être activé|gratuit|automatique/i);
 render({trainStatus:'COMPLETED',trainConclusion:'SUCCESS',verifiedTraining:false,benchmarkVerified:false});
 assert.match(plain.textContent,/Workflow GitHub terminé avec succès/);assert.match(plain.textContent,/Aucun entraînement vérifié/);
 render({trainStatus:'COMPLETED',trainConclusion:'FAILURE',verifiedTraining:true,benchmarkVerified:false});
 assert.match(plain.textContent,/non réussi/);assert.match(plain.textContent,/trace antérieure/);assert.match(plain.textContent,/aucun redémarrage présumé/);
 render({trainStatus:'QUEUED',verifiedTraining:false,benchmarkVerified:true,loraState:'ACTIVE'});
 assert.match(plain.textContent,/exécution GPU non prouvée/);assert.match(plain.textContent,/aucune activation n’est autorisée/);assert.match(plain.textContent,/identité doit être rapprochée/);
 render();assert.match(plain.textContent,/indisponible/);assert.doesNotMatch(plain.textContent,/Le runtime signale/);
 assert.match(source,/renderLoraPlainSummary\(\{trainStatus,trainConclusion,verifiedTraining,traceRunning,benchmarkVerified,loraState\}\)/);
 assert.match(source,/catch\(e\)\{\s*renderLoraPlainSummary\(\)/);
});

test('mobile Activity exposes its disclosure state and never refreshes on close',async()=>{
 const tag=source.match(/<button id="mobileActivityAutonomy"[^>]+>/)?.[0];
 assert.match(tag,/aria-controls="mobileActivityPanel"/);
 assert.match(tag,/aria-expanded="false"/);
 const begin=source.indexOf('if(mobileActivity)mobileActivity.onclick=');
 const end=source.indexOf('if(topCycle)',begin);
 assert.ok(begin>=0&&end>begin);
 const panel={hidden:true},states=[],button={setAttribute:(key,value)=>states.push([key,value])};
 let reads=0;
 new Function('mobileActivity','qs','showActivity',source.slice(begin,end))(button,id=>id==='#mobileActivityPanel'?panel:null,async target=>{assert.equal(target,panel);reads++});
 await button.onclick();
 assert.equal(panel.hidden,false);assert.equal(reads,1);
 await button.onclick();
 assert.equal(panel.hidden,true);assert.equal(reads,1);
 assert.deepEqual(states,[['aria-expanded','true'],['aria-expanded','false']]);
 assert.match(source,/<span id="learningChip" role="button" tabindex="0" aria-controls="learningDetails" aria-expanded="false"/);
});

test('desktop mode disclosure dismisses on Escape with focus and outside click without focus theft',async()=>{
 const {runInNewContext}=await import('node:vm');
 const start=source.indexOf('function bindModeDisclosure(doc)');
 const end=source.indexOf('bindModeDisclosure(document);',start);
 assert.ok(start>=0&&end>start);
 let restored=0,prevented=0;
 const handlers={},docHandlers={};
 const inside={};
 const details={open:true,contains:n=>n===inside,addEventListener:(k,fn)=>handlers[k]=fn};
 const summary={closest:()=>details,focus:()=>restored++};
 const doc={getElementById:()=>summary,addEventListener:(k,fn)=>docHandlers[k]=fn};
 runInNewContext(source.slice(start,end)+';bindModeDisclosure(doc)',{doc});
 handlers.keydown({key:'Enter',preventDefault:()=>prevented++});
 assert.equal(details.open,true);
 handlers.keydown({key:'Escape',preventDefault:()=>prevented++});
 assert.equal(details.open,false);assert.equal(restored,1);assert.equal(prevented,1);
 handlers.keydown({key:'Escape',preventDefault:()=>prevented++});
 assert.equal(restored,1);
 details.open=true;docHandlers.click({target:inside});assert.equal(details.open,true);
 docHandlers.click({target:{}});assert.equal(details.open,false);assert.equal(restored,1);
});
