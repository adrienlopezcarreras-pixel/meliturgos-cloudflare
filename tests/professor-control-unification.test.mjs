import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('Professor exposes one canonical manual cycle control', async () => {
  const [controls, learning, ui] = await Promise.all([
    read('src/pages/full-mode-control-enhancer.js'),
    read('src/learning-entry.js'),
    read('src/ui-entry.js'),
  ]);
  assert.match(controls, /id="melFullCycle"/);
  assert.match(controls, /\/api\/gen2\/autonomy\/tick/);
  assert.match(controls, /maximum\?'MAX':'NORMAL SUPERVISÉ'/);
  assert.doesNotMatch(controls,/melFullMax|\/api\/gen2\/autonomy\/max/);
  assert.match(controls, /melFullCycle[\s\S]*melFullStop[\s\S]*melFullActivity/);
  const page = await read('src/pages/full-interface-v2.js');
  assert.doesNotMatch(page, /id="melStartCycleTop"/);
  assert.doesNotMatch(page, /id="autonomyTick"/);
  assert.doesNotMatch(page, /id="autonomyToggle"/);
  assert.doesNotMatch(learning, /id="melLiveTick"/);
  assert.doesNotMatch(ui, /id="melResolvePassive"/);
  assert.doesNotMatch(learning, /melRecallMvp|Rappeler la dernière conversation/);
  assert.doesNotMatch(learning, /melLiveNav|Visualisation live|melLiveLog/);
  assert.doesNotMatch(learning, /setInterval\([^\n]*4000/);
});

test('IA and Development unification preserves the Work panel runtime', async () => {
  const page = await read('src/pages/full-interface-v2.js');
  assert.match(page, /id="melUnifiedTabs"/);
  assert.match(page, /data-mode-panel="development" hidden/);
  assert.doesNotMatch(page, /data-panel="work"/);
  assert.doesNotMatch(page, /mel-control-center-runtime|dev\.appendChild\(work\)/);
  assert.match(page, /if\(development\)\{await loadWork\(\)/);
});
test('Professor visible controls are wired to real route implementations', async () => {
  const [page, controls, autonomy, dev, index] = await Promise.all([
    read('src/pages/full-interface-v2.js'),
    read('src/pages/full-mode-control-enhancer.js'),
    read('src/evolution/autonomy-api.js'),
    read('src/dev/runtime-api.js'),
    read('src/index.js'),
  ]);
  assert.match(page, /<form class="composer" id="chatForm">/);
  assert.match(page, /<button class="primary" id="chatSend" type="submit">Envoyer<\/button>/);
  assert.match(page, /qs\('#chatForm'\)\.addEventListener\('submit',e=>\{e\.preventDefault\(\);sendChat\(\)\}\)/);
  for (const id of ['refreshSkills','multiRun','workCreate','workRefresh','memoryRefresh','chatgptImport','codeSelfCheck','diagCaps','diagRoadmap','diagAug']) {
    assert.match(page, new RegExp("(?:qs\\('#"+id+"'\\)|getElementById\\('"+id+"'\\))\\.onclick"));
  }
  for (const id of ['melFullCycle','melFullStop','melFullActivity','melFullActivityClose','melFullActivityRefresh']) {
    assert.match(controls, new RegExp("getElementById\\('"+id+"'\\)\\.onclick"));
  }
  assert.doesNotMatch(controls,/melFullMax|\/api\/gen2\/autonomy\/max/);
  for (const route of ['/api/gen2/autonomy/state','/api/gen2/autonomy/tick','/api/gen2/autonomy/pause','/api/gen2/autonomy/resume']) assert.ok(autonomy.includes(route), route);
  for (const route of ['/api/professor/dev/status','/api/professor/dev/jobs']) assert.ok(dev.includes(route), route);
  for (const route of ['/api/work/health','/api/work/jobs','/api/memory/status','/api/gen2/import/chatgpt-archive']) assert.ok(index.includes(route), route);
});
