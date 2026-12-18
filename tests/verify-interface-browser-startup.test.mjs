import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { navigateAuditDocument, objectivePositionRestored } from '../scripts/ui-browser-checks.mjs';
import { BOOTSTRAP_CORRECTIONS } from '../src/learning/bootstrap-corrections.js';
import { validateAgentExperience } from '../src/learning/agent-xp-protocol.js';

const script = readFileSync(new URL('../scripts/verify-interface-browser.mjs', import.meta.url), 'utf8');

test('browser startup detects both an early exit and a spawn failure before timeout', () => {
  assert.match(script, /browser\.on\('error',/);
  assert.match(script, /browser\.on\('exit',/);
  assert.match(script, /CHROMIUM_SPAWN_FAILED/);
  assert.match(script, /CHROMIUM_EARLY_EXIT/);
  assert.match(script, /if\(!port&&browserFailure\)break/);
  assert.match(script, /CHROMIUM_START_TIMEOUT/);
});

test('browser startup provides proof without logging raw stderr or claiming successful browser checks', () => {
  assert.match(script, /browser\.stderr\.resume\(\)/);
  assert.doesNotMatch(script, /console\.(?:log|error)\([^\n]*stderr/);
  assert.match(script, /writeFile\(join\(output,'browser-startup\.json'\),JSON\.stringify\(\{status:'FAILED'/);
  assert.match(script, /throw new Error\(evidence\.code\)/);
  assert.match(script, /status:'STARTED',debug_port_available:true/);
});

function browser(loaders, readiness = [], navigation = {}) {
  const calls = [];
  return {
    calls,
    async send(method, params) {
      calls.push([method, params]);
      if (method !== 'Page.getFrameTree') return navigation;
      const loaderId = loaders.length > 1 ? loaders.shift() : loaders[0];
      return { frameTree: { frame: { loaderId } } };
    },
    async evaluate(expression) {
      assert.equal(expression, 'document.readyState==="complete"');
      assert.ok(readiness.length, 'unexpected document read');
      return readiness.shift();
    },
    async pause() {}
  };
}

test('a reload ignores the complete previous document and waits for the new one to finish', async () => {
  const cdp = browser(['old', 'old', 'new', 'new', 'new'], [false, true]);
  await navigateAuditDocument(cdp);
  assert.deepEqual(cdp.calls.map(([method]) => method), [
    'Page.getFrameTree', 'Page.reload', 'Page.getFrameTree', 'Page.getFrameTree',
    'Page.getFrameTree', 'Page.getFrameTree'
  ]);
});

test('navigation only accepts the requested loader and rejects a switch during observation', async () => {
  const url = 'http://127.0.0.1/professor';
  const cdp = browser(['old', 'intermediate', 'target', 'target'], [true], { loaderId: 'target' });
  await navigateAuditDocument(cdp, url);
  assert.deepEqual(cdp.calls[1], ['Page.navigate', { url }]);
  await assert.rejects(navigateAuditDocument(browser(['old', 'new', 'other'], [true])), /DOCUMENT_CHANGED/);
  await assert.rejects(navigateAuditDocument(browser(['old'], [], { errorText: 'failed' }), url), /NAVIGATION_FAILED/);
});

test('an uncommitted reload cannot validate an already complete page', async () => {
  await assert.rejects(navigateAuditDocument(browser(['old'])), /NAVIGATION_TIMEOUT/);
  await assert.rejects(navigateAuditDocument(browser([undefined])), /LOADER_MISSING/);
});

test('position must match the drag on both axes in storage and on the visible panel', () => {
  const moved = { left: 90, top: 135 };
  const valid = { visible: true, stored: moved, left: 90.25, top: 134.75 };
  assert.equal(objectivePositionRestored(moved, valid), true);
  for (const change of [
    { visible: false }, { top: 131 }, { left: 87 }, { stored: null },
    { stored: { ...moved, top: '135' } }, { stored: { left: 90 } },
    { stored: { ...moved, top: 30 }, top: 30 }
  ]) assert.equal(objectivePositionRestored(moved, { ...valid, ...change }), false);
});

test('the reload check is available once in the learning corpus', () => {
  const lessons = BOOTSTRAP_CORRECTIONS.filter(row => row.id === 'codex-ui-reload-document-20261218');
  assert.equal(lessons.length, 1);
  assert.deepEqual(validateAgentExperience(lessons[0]).issues, []);
  assert.equal(lessons[0].validated, true);
});
