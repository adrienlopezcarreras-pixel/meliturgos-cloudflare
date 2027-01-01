import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { flattenRoadmap, roadmapSummary, getRoadmapPayload, validateRoadmap } from '../src/roadmap/master-roadmap.js';
import { onRequestGet as renderFullMode } from '../src/pages/full-interface-v2.js';

test('master roadmap is comprehensive, unique and internally consistent', () => {
  const rows = flattenRoadmap();
  const ids = new Set(rows.map(x => x.id));
  assert.ok(rows.length >= 90, `expected comprehensive roadmap, got ${rows.length}`);
  assert.equal(ids.size, rows.length, 'roadmap item ids must be unique');
  for (const id of [
    'GEN2-01','GEN2-56','GEN2-63','MEL-CODE-01','MEL-AUG-01','MEL-COUNCIL-01',
    'MEL-EVOL-01','MEL-WORK-01','MEL-VOICE-01','MEL-AVATAR-02','GEN2-27','GEN2-28',
    'MEL-SEC-04','MEL-RES-01','MEL-REL-03'
  ]) assert.ok(ids.has(id), `missing roadmap item ${id}`);

  // These old entries duplicated canonical deliverables and must not return.
  assert.equal(ids.has('MEL-UI-04'), false, 'Mode complet must have one canonical roadmap item');
  assert.equal(ids.has('MEL-EVAL-02'), false, 'pre-release canary must have one canonical roadmap item');

  const validation = validateRoadmap();
  assert.equal(validation.ok, true, JSON.stringify(validation.issues));
  assert.deepEqual(validation.issues, []);

  const summary = roadmapSummary();
  assert.equal(summary.total, rows.length);
  assert.ok(summary.percent_complete >= 0 && summary.percent_complete <= 100);
  const payload = getRoadmapPayload();
  assert.equal(payload.ok, true);
  assert.equal(payload.validation.ok, true);
});

test('canonical control center exposes one Work, roadmap, diagnostics, multi-AI and rollback path', async () => {
  const response = await renderFullMode({});
  const page = await response.text();
  const router = await readFile(new URL('../src/router.js', import.meta.url), 'utf8');
  assert.match(page, /Mode complet/);
  assert.match(page, /IA & Développement/);
  assert.match(page, /Work/);
  assert.match(page, /Feuille de route/);
  assert.match(page, /Diagnostic/);
  assert.match(page, /id="melUnifiedTabs"/);
  assert.match(page, /data-mode-panel="development" hidden/);
  assert.match(page, /\/api\/gen2\/roadmap/);
  assert.match(page, /<option value="DONE_VERIFIED">Terminé selon le registre<\/option>/);
  assert.doesNotMatch(page, /<option value="DONE">/);
  assert.doesNotMatch(page, /\['ONLINE','HEALTHY','DONE','DONE_VERIFIED'\]/);
  assert.match(page, /<span class="muted">Terminé selon le registre<\/span><strong id="rmDone">/);
  assert.match(page, /\/api\/gen2\/code\/self-check/);
  assert.doesNotMatch(page, /Ouvrir l’ancien Professeur|href="\/professor-legacy"/);
  assert.match(router, /handleFullModeV2/);
  assert.match(router, /url\.pathname === "\/professor"/);
  assert.match(router, /\/professor-legacy/); // compatibility redirect only
});

test('roadmap keeps proof counters separate from declared status across refresh and fallback',async()=>{
  const {runInNewContext}=await import('node:vm');
  const source=await readFile(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');
  const nodes={};
  const qs=k=>nodes[k]??={style:{},previousElementSibling:{},nextElementSibling:{}};
  const context={qs};
  runInNewContext(source.slice(source.indexOf('function finiteMetric('),source.indexOf('function renderCapabilityOverview(')),context);
  const summary={total:170,complete:133,percent_complete:78,by_status:{DONE_VERIFIED:133,IN_PROGRESS:17,PLANNED:20}};
  const truth={available:true,total:170,window_days:7,computed_at:'2027-01-01T21:24:27Z',counts:{VERIFIED_LIVE:99},items:{a:{truth:'BROKEN'}}};
  assert.equal(context.renderRoadmapSummary({summary,truth}),true);
  assert.equal(qs('#rmDone').textContent,'99');
  assert.equal(qs('#rmPercent').textContent,'58%');
  assert.equal(qs('#rmActive').textContent,'17');
  assert.equal(context.matchesRoadmapStatus({id:'a',status:'DONE_VERIFIED'},'proof:missing',truth),true);
  assert.equal(context.matchesRoadmapStatus({id:'a'},'proof:VERIFIED_LIVE',truth),false);
  assert.equal(context.matchesRoadmapStatus({id:'a'},'proof:missing',null),false);
  context.renderRoadmapSummary({summary});
  assert.equal(qs('#rmDone').textContent,'133');
  assert.match(qs('#rmDone').previousElementSibling.textContent,/registre/);
  assert.match(qs('#roadPercent').nextElementSibling.textContent,/registre/);
  context.renderRoadmapSummary(null);
  assert.equal(qs('#rmActive').textContent,'—');
  assert.equal(qs('#rmDone').textContent,'—');
});
