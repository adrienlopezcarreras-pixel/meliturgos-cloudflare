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
  assert.equal(maxLaunchPresentation(ready,null).disabled,true);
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
