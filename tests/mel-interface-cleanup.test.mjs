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
  assert.ok(source.includes('maybeTrackObjective(originalText)'));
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
    '#workCreate':{disabled:false},'#workGoal':{value:'Analyser le document'},
    '#workComputerInterpretConsent':{checked:true},'#workComputerAnalysis':{style:{}},
    '#workOut':{}
  };
  const calls=[];
  const ctx={qs:key=>{assert.ok(Object.hasOwn(elements,key),'removed or unknown UI control '+key);return elements[key];},
    selectedWorkComputer:()=>({id:'lab-fixture'}),
    workComputerLastView:{computer_id:'lab-fixture',command_id:'capture-id'},
    workComputerInterpretation:null,
    jfetch:async(url,options)=>{
      const body=JSON.parse(options.body);calls.push({url,body});
      if(url==='/api/work/screen-interpretation')return {ok:true,interpretation_id:'interpretation-id',analysis:'visible text',model:'fixture',image_sha256:'fixture'};
      return {ok:true,id:'job-id'};
    }};
  runInNewContext(source.slice(begin,end),ctx);
  await elements['#workCreate'].onclick();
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
