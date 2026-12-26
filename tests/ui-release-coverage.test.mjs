import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseAuditReport, AUDIT_VIEWPORTS } from '../scripts/ui-production-audit.mjs';
import { PANELS } from '../scripts/ui-browser-checks.mjs';

test('release audit requires every expected panel on both viewports and an overview activity receipt', async()=>{
  const sha='a'.repeat(40);
  const clean={focus_restored:true,horizontal_scroll:false,
    controls:[{id:'send',accessible_name:true,focusable:true,disabled:false}]};
  const observations = AUDIT_VIEWPORTS.flatMap(({name:viewport}) =>
    [{path:'/',panel:null}, ...PANELS.map(panel=>({path:'/professor',panel}))].map(page=>({
      ...clean,...page,viewport,loaded:true,navigation_ok:true,keyboard_complete:true,
      ...(page.panel==='overview'?{activity:{status:'PASS',events_checked:2}}:{}),
    })));
  const full = releaseAuditReport(observations, { sha, baseUrl: 'https://mel.example' });
  assert.equal(full.tested_sha, sha);
  assert.equal(full.viewports_complete, true);
  assert.equal(full.conclusive, true);
  const unpinned = releaseAuditReport(observations, { sha: 'main' });
  assert.equal(unpinned.tested_sha, null, 'a branch name is not a tested revision');
  assert.equal(unpinned.conclusive, false);
  assert.equal(releaseAuditReport(observations.filter(r=>r.viewport==='desktop'), { sha }).conclusive, false, 'desktop alone never concludes');
  assert.equal(releaseAuditReport(observations.filter(r=>r.panel!=='terminal'), { sha }).viewports_complete,false, 'matching omissions are not complete');
  assert.equal(releaseAuditReport([clean, {...clean,viewport:'mobile'}], {sha}).conclusive,false);
  const edit=(predicate,change)=>observations.map(r=>predicate(r)?{...r,...change}:r);
  const first=r=>r.path==='/'&&r.viewport==='mobile';
  const overview=r=>r.panel==='overview'&&r.viewport==='mobile';
  for(const field of ['loaded','navigation_ok','keyboard_complete']){
    assert.equal(releaseAuditReport(edit(first,{[field]:undefined}),{sha}).conclusive,false,field);
  }
  assert.equal(releaseAuditReport(edit(first,{path:'/professor',panel:'chat'}),{sha}).conclusive,false,'duplicate page');
  assert.equal(releaseAuditReport(edit(first,{path:'/professor',panel:'unknown'}),{sha}).conclusive,false,'unknown page');
  assert.equal(releaseAuditReport(edit(overview,{activity:undefined}),{sha}).conclusive,false,'missing activity evidence');
  assert.equal(releaseAuditReport(edit(overview,{activity:{status:'BLOCKED',events_checked:0}}),{sha}).conclusive,false);
  assert.equal(releaseAuditReport(edit(overview,{activity:{status:'PASS',events_checked:1}}),{sha}).conclusive,false);
  assert.equal(releaseAuditReport(edit(first,{activity:{status:'PASS',events_checked:2}}),{sha}).conclusive,false,'unexpected activity receipt');
});
