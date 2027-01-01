import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../src/pages/full-interface-v2.js';
import { controlReceipt, inventoryControls } from '../scripts/ui-production-audit.mjs';
import { measureControls, liveReceipts } from '../scripts/ui-browser-checks.mjs';

test('mission actions require the real POST binding and are never read probes', async () => {
  const html = await (await onRequestGet()).text();
  for (const [id, action, alias] of [
    ['melFullNextMission', 'next-mission', 'nextMission'],
    ['melFullDeleteMission', 'delete-mission', 'deleteMission'],
  ]) {
    const receipt = source => controlReceipt(inventoryControls(source).filter(c => c.id === id));
    assert.deepEqual(receipt(html).controls, [{id, api: ['/api/gen2/autonomy/' + action], status: 'BLOCKED'}]);
    assert.equal(receipt(html.replace(alias + '.onclick=', alias + '.removed=')).fail, 1);
  }
});

test('visible duplicate, synthetic label collision and anonymous input in Chromium',
  { skip: !process.env.CHROME_PATH }, async () => {
    const { chromium } = await import('playwright-core').catch(() => import('playwright'));
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    try {
      const page = await browser.newPage({offline: true});
      await page.setContent(`
        <button id="real" hidden>Invisible</button>
        <button id="real" onclick="window.clicked=true">Premier</button>
        <button id="real">Second</button>
        <button>Libre</button><button id="button-2">Privé</button>
        <input value="private-value">`);
      const measured = await measureControls(page, [
        {id:'real', via:'script', api:[]},
        {id:'button-2', via:'script', api:['/api/write'], mutating:true},
      ]);
      const receipt = liveReceipts({...measured, errors:[]});
      assert.deepEqual(receipt.controls.map(c => c.status), ['BLOCKED','FAIL','BLOCKED','BLOCKED','FAIL']);
      assert.deepEqual(receipt.controls[2].api, []);
      assert.deepEqual(receipt.controls[3].api, ['/api/write']);
      assert.equal(await page.evaluate(() => Boolean(window.clicked)), false);
      assert.doesNotMatch(JSON.stringify(receipt), /private-value|Premier|Privé/);
    } finally { await browser.close(); }
  });
