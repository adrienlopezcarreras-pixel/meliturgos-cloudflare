import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Headless audit 18/10 (every visible button clicked): these buttons did nothing
// or threw. Each must now act or say why it cannot.
test('control-center buttons never fail silently', async () => {
  const page = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
  assert.match(page, /Écris d’abord la question à soumettre aux IA\./);
  assert.match(page, /Client ID et secret requis/);
  assert.match(page, /const list=Array\.isArray\(computerCache\?\.devices\)\?computerCache\.devices:\[\]/);
  assert.match(page, /qs\('#computerHalt'\)\.onclick=\(\)=>setComputerHalt\(true\)/);
  assert.match(page, /qs\('#computerResume'\)\.onclick=\(\)=>setComputerHalt\(false\)/);
  assert.match(page, /const pc=selectedComputer\(\)\|\|\(halted\?computerStopTarget:null\);\s*if\(!pc\)\{if\(out\)out\.textContent='Aucun ordinateur sélectionné\.'/);
  assert.match(page, /Reprise confirmée côté serveur/);
  assert.match(page, /État physique non confirmé/);
  assert.match(page, /Reprise refusée : HALT non vérifié/);
  const halt = page.slice(page.indexOf('async function setComputerHalt('), page.indexOf("qs('#computerHalt').onclick="));
  assert.match(halt, /d\.computer\?\.id!==pc\.id\|\|d\.computer\?\.halted!==halted/);
  assert.match(halt, /Reprise non confirmée/);
  assert.match(page, /terminal:\['MINI & téléphone'/);
  assert.match(page, /id="pcMode"/);
  assert.match(page, /Companion : connecté/);
  assert.doesNotMatch(page, /Mode PC : vert/);
  assert.match(page, /\.status-stack \.pill\{min-width:11\.6rem;min-height:34px/);
  assert.match(page, /const on=pc\?\.online===true/);
  const nav = page.slice(page.indexOf('<nav class="nav"'), page.indexOf('</nav>'));
  const order = ['data-view="overview"', 'data-view="chat"', 'href="/revenus"', 'data-view="lora"', 'data-view="computer"', 'data-view="terminal"'];
  order.forEach((token, index) => assert.ok(nav.indexOf(token) > (index ? nav.indexOf(order[index - 1]) : -1), token));
});
