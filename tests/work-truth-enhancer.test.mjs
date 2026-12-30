import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { WORK_TRUTH_PATCH, enhanceWorkTruth } from '../src/pages/work-truth-enhancer.js';

test('Work truth enhancer reads persistent Professor jobs instead of the transient bridge cache', async () => {
  assert.match(WORK_TRUTH_PATCH, /\/api\/professor\/dev\/status/);
  assert.match(WORK_TRUTH_PATCH, /\/api\/professor\/dev\/jobs/);
  assert.doesNotMatch(WORK_TRUTH_PATCH, /fetch\(['"]\/api\/dev-bridge\/jobs/);
  assert.match(WORK_TRUTH_PATCH, /Aucun job persistant actif ou récent/);

  const source = '<!doctype html><body><section data-panel="work"><pre id="workOut"></pre></section></body>';
  const response = await enhanceWorkTruth(new Response(source, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
  const html = await response.text();
  assert.match(html, /mel-work-truth-runtime/);
  assert.match(html, /Cycle d’évolution · état réel/);
});

test('Work phase display does not turn removed Council or a job status into a completed review', async () => {
  for (const job of [
    null,
    { status: 'WAITING_TEACHER', plan_json: { preflight: { stage: 'AI_STATE_OF_PLAY_COMPLETE', council: { removed: true } } } },
    { status: 'COUNCIL_COMPLETE' },
  ]) {
    const tags = Array.from({ length: 5 }, () => ({ textContent: '', className: '' }));
    const otherTag = { textContent: 'COMPANION', className: 'tag good' };
    const otherCard = { querySelectorAll: selector => selector === 'h2' ? [{ textContent: 'Companion Windows' }] : [{ querySelector: () => otherTag }] };
    const phaseCard = { querySelectorAll: selector => selector === 'h2' ? [{ textContent: 'Cycle d’évolution' }] : tags.map(tag => ({ querySelector: () => tag })) };
    const panel = {
      classList: { contains: () => true },
      querySelectorAll: selector => selector === '.card.wide' ? [otherCard, phaseCard] : [],
    };
    const document = {
      readyState: 'complete',
      querySelector: selector => selector === '[data-panel="work"]' ? panel : null,
      getElementById: () => null,
      addEventListener: () => {},
    };
    runInNewContext(WORK_TRUTH_PATCH.replace(/^<script[^>]*>|<\/script>$/g, ''), {
      document,
      window: { addEventListener: () => {} },
      fetch: async url => new Response(JSON.stringify(url.endsWith('/jobs') ? { jobs: job ? [job] : [] } : {})),
      setInterval: () => 1,
      clearInterval: () => {},
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tags[0].textContent, 'RETIRÉ');
    assert.equal(tags[0].className, 'tag warn');
    assert.equal(otherTag.textContent, 'COMPANION');
  }
});
