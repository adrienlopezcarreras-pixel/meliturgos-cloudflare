import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OBJECTIVE_PANEL_SOURCE } from '../src/pages/objective-panel-runtime.js';
import { CHAT_CHANNEL_SOURCE } from '../src/pages/chat-channel-filter.js';
import { MAX2_MANDATE_SOURCE } from '../src/pages/max2-owner-mandate-ui.js';
import { onRequestGet as renderNormal } from '../src/pages/mvp-interface-v3.js';
import { NORMAL_RUNTIME_SOURCE } from '../src/pages/mvp-runtime.js';
import { onRequestGet as renderFull } from '../src/pages/full-interface-v2.js';
import { onRequestGet as renderWatch } from '../src/pages/watch-interface.js';
import { handleShardVaultStatus } from '../src/pages/shardvault-status.js';

function expectAll(source, patterns, label) {
  for (const pattern of patterns) assert.match(source, pattern, label + ' missing ' + pattern);
}

function idButtonIds(html) {
  return [...new Set([...String(html).matchAll(/<button\b[^>]*\bid=["']([^"']+)["']/gi)].map(match => match[1]))];
}

function delegatedButtonAttrs(html) {
  return [...String(html).matchAll(/<button\b([^>]*)>/gi)]
    .map(match => match[1])
    .filter(attrs => !/\bid=["']/.test(attrs))
    .map(attrs => {
      const match = attrs.match(/\b(data-(?:jump|pc-app|pc-key|view|mode|pd-connect|chat-channel))=["'][^"']+["']/);
      return match?.[1] || null;
    });
}

function escapeRe(value) {
  return String(value).replace(/[-/\\^$*+?.()|[\]{}]/g, match => '\\' + match);
}

function assertIdButtonsWired(html, source, label) {
  const ids = idButtonIds(html);
  // Floating objective controls live in the dedicated Professor runtime.
  // Audit that runtime together with the canonical page, not markup alone.
  if (label === 'full interface') source += '\n' + OBJECTIVE_PANEL_SOURCE + '\n' + MAX2_MANDATE_SOURCE;
  const aliases = new Map();
  // Both q('#id') aliases and document.getElementById('id') aliases
  // are real listener bindings. Keep checking the alias for an actual
  // addEventListener/onclick instead of treating lookup as a working control.
  for (const match of String(source).matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*(?:(?:qs|q)\(["']#([^"']+)["']\)|document\.getElementById\(["']([^"']+)["']\))/g)) {
    aliases.set(match[2] || match[3], match[1]);
  }
  for (const id of ids) {
    const escaped = escapeRe(id);
    const direct = new RegExp("(?:qs\\([\"']#" + escaped + "[\"']\\)|q\\([\"']#" + escaped + "[\"']\\)|getElementById\\([\"']" + escaped + "[\"']\\)|\\$\\([\"']" + escaped + "[\"']\\))(?:\\.onclick\\s*=|\\.addEventListener\\()");
    const alias = aliases.get(id);
    const aliasBound = alias ? new RegExp("\\b" + escapeRe(alias) + "\\.(?:onclick\\s*=|addEventListener\\()").test(source) : false;
    const markup=String(html);
    const buttonMatch=new RegExp('<button\\b[^>]*\\bid=["\\\']'+escaped+'["\\\'][^>]*>','i').exec(markup);
    let formId=null;
    if(buttonMatch&&/\btype=["']submit["']/i.test(buttonMatch[0])){
      const before=markup.slice(0,buttonMatch.index);
      const formOpen=before.lastIndexOf('<form');
      const formClose=before.lastIndexOf('</form>');
      if(formOpen>formClose){
        const formTagEnd=markup.indexOf('>',formOpen);
        const formTag=markup.slice(formOpen,formTagEnd+1);
        formId=formTag.match(/\bid=["']([^"']+)["']/i)?.[1]||null;
      }
    }
    const formBound = formId
      ? new RegExp("(?:qs\\([\\\"']#" + escapeRe(formId) + "[\\\"']\\)|q\\([\\\"']#" + escapeRe(formId) + "[\\\"']\\)|getElementById\\([\\\"']" + escapeRe(formId) + "[\\\"']\\))\\.addEventListener\\([\\\"']submit[\\\"']").test(source)
      : false;
    const canonicalChatSubmitBound = id === 'chatSend'
      && /<form\b[^>]*\bid=["']chatForm["'][^>]*>/i.test(markup)
      && /<button\b[^>]*\bid=["']chatSend["'][^>]*\btype=["']submit["'][^>]*>/i.test(markup)
      && source.includes("qs('#chatForm').addEventListener('submit'");
    assert.ok(direct.test(source) || aliasBound || formBound || canonicalChatSubmitBound, label + ' missing handler for #' + id);
  }
  return ids;
}

test('normal page exposes only controls that are wired by the canonical normal runtime', async () => {
  const html = await (await renderNormal()).text();
  const themeButtons = [...html.matchAll(/data-mel-theme-choice="/g)].length;
  assert.equal(themeButtons, 8, 'all 8 theme choices must be rendered');

  expectAll(html, [
    /id="themeTrigger"/,
    /id="melAvatar"[^>]*role="button"/,
    /id="previousMessage"[^>]*role="link"/,
    /id="drop"/,
    /id="fileInput"/,
    /id="send"/,
    /id="full"/,
    /src="\/normal-runtime\.js\?v=10"/,
  ], 'normal UI');

  expectAll(NORMAL_RUNTIME_SOURCE, [
    /themeTrigger\.addEventListener\('click'/,
    /querySelectorAll\('\[data-mel-theme-choice\]'/,
    /b=>b\.addEventListener\('click'/,
    /send\.addEventListener\('click'/,
    /full\.addEventListener\('click'/,
    /previousMessage\.addEventListener\('click'/,
    /avatar\.addEventListener\('click'/,
    /drop\.addEventListener\('click'/,
    /drop\.addEventListener\('keydown'/,
    /fileInput\.addEventListener\('change'/,
    /input\.addEventListener\('keydown'/,
  ], 'normal runtime');
});

test('full-mode canonical controls and navigation all have a click path', async () => {
  const html = await (await renderFull()).text();
  const source = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');

  const ids = [
    'chatCapRefresh','chatSend','resumeLatestChat','refreshSkills','multiRun','workCreate','workRefresh',
    'memoryRefresh','chatgptStatusRefresh','chatgptImport','freeLoraRefresh',
    'codeSelfCheck','diagCaps','diagRoadmap','diagAug',
    'melFullMax','melFullCycle','melFullNextMission','melFullDeleteMission','melFullStop','melFullActivity','desktopActivityClose',
    'melRunBenchmark','melPrepareLora','mobileMoreNav',
  ];
  for (const id of ids) {
    assert.match(html, new RegExp('id="' + id + '"'), 'missing full-mode control ' + id);
  }

  assert.match(source, /qsa\('#nav button\[data-view\]'\)\.forEach\(b=>b\.onclick=/);
  assert.match(source, /qsa\('\[data-jump\]'\)\.forEach\(b=>b\.onclick=/);
  assert.match(source, /href="\/veille"/);
  assert.match(source, /Mettre MEL en pause/);
  assert.match(source, /Passer à la mission suivante/);
  assert.match(source, /\/api\/gen2\/autonomy\/next-mission/);
  assert.match(source, /Supprimer la mission/);
  assert.match(source, /\/api\/gen2\/autonomy\/delete-mission/);
  assert.match(source, /Veille des capacités/);
  assert.match(source, /freeAgenticColab/);
  assert.match(source, /agenticLink\.href=d\.agentic_colab_url/);
  assert.doesNotMatch(source, /mel-full-control-runtime|mel-roadmap-live-refresh-runtime|mel-work-truth-runtime/);
});

test('dedicated watch page owns all watch actions and every top-level button is wired', async () => {
  const html = await (await renderWatch()).text();
  expectAll(html, [
    /id="testAll"/,
    /id="runReal"/,
    /id="refresh"/,
    /q\('#testAll'\)\.onclick=testAll/,
    /q\('#runReal'\)\.onclick=runReal/,
    /q\('#refresh'\)\.onclick=/,
    /\/api\/mel\/capability-watch\/test-all/,
    /\/api\/mel\/capability-watch\/run/,
    /\/api\/mel\/capability-watch\/proposal/,
    /document\.querySelectorAll\('\[data-act\]'\)\.forEach/,
  ], 'watch page');
});

test('learning controls are canonical and LoRA validation is not mislabeled as runtime activation', async () => {
  const entry = await readFile(new URL('../src/professor-live-learning-entry.js', import.meta.url), 'utf8');
  const learning = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');

  expectAll(learning, [
    /id="melRunBenchmark"/,
    /id="melPrepareLora"/,
    /runLearningAction/,
    /learningChip\.addEventListener\('click'/,
    /Poids runtime/,
    /LoRA validé techniquement/,
    /aucun adaptateur actif en runtime/,
  ], 'learning controls');
  expectAll(entry, [
    /\/api\/learning\/benchmark\/run/,
    /\/api\/learning\/lora\/prepare/,
    /requireAuth\(request, env\)/,
  ], 'learning API owner');
  assert.doesNotMatch(entry, /PROFESSOR_LIVE_LEARNING_PATCH|mel-professor-live-learning-runtime/);
  assert.doesNotMatch(learning, /inchangés · LoRA inactif/);
});

test('objective controls reached through getElementById alias count only with real listeners', () => {
  const markup = '<button id="objectiveCollapse" type="button">Réduire</button>';
  assert.deepEqual(assertIdButtonsWired(markup, OBJECTIVE_PANEL_SOURCE, 'objective runtime'), ['objectiveCollapse']);
  assert.throws(() => assertIdButtonsWired(markup,
    "const objectiveCollapse=document.getElementById('objectiveCollapse');",
    'objective runtime'), /missing handler for #objectiveCollapse/,
  'a DOM lookup alone must never certify a working button');
});

test('every canonical id button is automatically inventoried and wired', async () => {
  const fullHtml = await (await renderFull()).text();
  const fullSource = (await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8'))
    + '\n' + (await readFile(new URL('../src/pages/objective-panel-runtime.js', import.meta.url), 'utf8'));
  const fullIds = assertIdButtonsWired(fullHtml, fullSource, 'full interface');
  assert.ok(fullIds.length >= 30, 'full interface button inventory unexpectedly small');

  const watchHtml = await (await renderWatch()).text();
  const watchIds = assertIdButtonsWired(watchHtml, watchHtml, 'watch interface');
  assert.ok(watchIds.length >= 3, 'watch interface inventory unexpectedly small');

  const shardResponse = await handleShardVaultStatus(new Request('https://mel.test/shardvault'), {});
  assert.ok(shardResponse instanceof Response);
  const shardHtml = await shardResponse.text();
  const shardSource = await readFile(new URL('../src/pages/shardvault-status.js', import.meta.url), 'utf8');
  const shardIds = assertIdButtonsWired(shardHtml, shardSource, 'ShardVault interface');
  assert.ok(shardIds.length >= 4, 'ShardVault button inventory unexpectedly small');
});

test('all anonymous canonical buttons use a declared delegated control family', async () => {
  const html = await (await renderFull()).text();
  const source = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
  const delegated = delegatedButtonAttrs(html);
  assert.equal(delegated.every(Boolean), true, 'anonymous button without recognized delegated selector');
  const families = new Set(delegated);
  assert.ok(families.has('data-view'));
  assert.ok(families.has('data-jump'));
  assert.ok(families.has('data-pc-app'));
  assert.ok(families.has('data-pc-key'));
  assert.ok(families.has('data-mode'));
  assert.ok(families.has('data-pd-connect'));
  assert.ok(families.has('data-chat-channel'));
  assert.match(CHAT_CHANNEL_SOURCE, /querySelectorAll\('\[data-chat-channel\]'\)/);
  assert.match(CHAT_CHANNEL_SOURCE, /button\.addEventListener\('click',\(\)=>select\(button\.dataset\.chatChannel\)\)/);
  assert.match(source, /mountChatChannelFilter\(\{log:qs\('#chatlog'\),controls:qs\('#chatChannelFilter'\)/);
  assert.match(source, /qsa\('#nav button\[data-view\]'\)\.forEach\(b=>b\.onclick=/);
  assert.match(source, /qsa\('\[data-jump\]'\)\.forEach\(b=>b\.onclick=/);
  assert.match(source, /qsa\('\[data-pc-app\]'\)\.forEach\(b=>b\.onclick=/);
  assert.match(source, /qsa\('\[data-pc-key\]'\)\.forEach\(b=>b\.onclick=/);
  assert.match(source, /modeTabs\.forEach\(tab=>tab\.onclick=/);
  assert.match(source, /qsa\('\[data-pd-connect\]'\)\.forEach/);
});

test('capabilities view never promotes healthy registration to verified execution', async () => {
  const source = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
  assert.ok(source.includes("function capabilityHealthGood(x)"));
  assert.ok(source.includes("SANTÉ SEULEMENT · "));
  assert.ok(source.includes("exécution non démontrée par ce contrôle."));
  assert.ok(source.includes("santé ≠ preuve d’exécution"));
  assert.ok(!source.includes('100 % OPÉRATIONNEL · '));
  assert.ok(source.includes('Les XP témoignent de la progression'));
  assert.ok(source.includes('Santé OK, non exécutées'));
});

test('MAX2 mandate buttons have explicit wired handlers, not mere DOM lookups',()=>{
  const ids=['melFullMax2Mandate','mobileMax2Mandate','max2MandateRefresh','max2MandateRead','max2MandateSend','max2MandateClose'];
  const html=ids.map(id=>'<button id="'+id+'" type="button">Action</button>').join('');
  assert.deepEqual(assertIdButtonsWired(html,MAX2_MANDATE_SOURCE,'MAX2 runtime'),ids);
  assert.throws(()=>assertIdButtonsWired('<button id="max2MandateSend">Action</button>',"document.getElementById('max2MandateSend');",'MAX2 runtime'),/missing handler/);
});
