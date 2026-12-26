import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { flattenRoadmap, validateRoadmap } from '../../src/roadmap/master-roadmap.js';
import { roadmapCodeContract, assertRoadmapCodeChanges, isRemovedCouncilRoadmapId } from '../../src/roadmap/roadmap-code-contracts.js';
import { classifyRoadmapItem } from '../../src/roadmap/roadmap-truth.js';
import { refreshRoadmapCodeMissions, roadmapCodeMissionContext } from '../../src/evolution/roadmap-code-missions.js';

const ops=['MEL-COUNCIL-OPS-01','MEL-COUNCIL-OPS-02','MEL-FOUNDER-04'];

test('retired standalone Council registry is absent while independent task-learning diagnostic stays registered', async () => {
  await assert.rejects(access(new URL('../../src/council/model-task-learning.js', import.meta.url)), {code:'ENOENT'});
  const src=await readFile(new URL('../../src/capabilities/default-bus.js',import.meta.url), 'utf8');
  assert.match(src,/id:\s*['"]models\.task-learning\.verify['"]/);
  assert.doesNotMatch(src,/ModelTaskLearningRegistry|council\/model-task-learning/);
});

test('removed Council-only work cannot be scheduled, directly or as a proof recipe', () => {
  const rows=flattenRoadmap();
  assert.deepEqual(validateRoadmap(),{ok:true,issues:[]});
  for (const id of ops) {
    assert.equal(rows.some(row=>row.id===id),false);
    assert.equal(rows.some(row=>row.depends_on.includes(id)),false);
    for(const target of [id,'ROADMAP-PROOF-'+id]){
      assert.equal(isRemovedCouncilRoadmapId(target),true);
      assert.equal(roadmapCodeContract(target),null);
      assert.deepEqual(roadmapCodeMissionContext({id:target}),{});
      assert.throws(()=>assertRoadmapCodeChanges({requested_by:'mel-autonomy',optional_context:{roadmap_id:target}},[]),{code:'ROADMAP_ITEM_RETIRED'});
      assert.equal(classifyRoadmapItem(target,{delivered:new Map([[target,{ok:1,ko:0}]])}).reason,'COUNCIL_RETIRED');
    }
  }
  assert.deepEqual(rows.find(row=>row.id==='MEL-FOUNDER-03').depends_on,['MEL-FOUNDER-02']);
  assert.ok(rows.find(row=>row.id==='MEL-UI-AUDIT-06').depends_on.includes('MEL-FOUNDER-08'));
  assert.ok(rows.find(row=>row.id==='MEL-LORA-CHAT-01').depends_on.includes('MEL-CHAT-07'));
});

test('historical Council jobs are neither restarted nor mutated by roadmap refresh', async () => {
  const jobs=ops.map(id=>({id:'job-'+id,requested_by:'mel-autonomy',status:'QUEUED',
      optional_context:{roadmap_id:id},result_json:{historical_receipt:{id:'receipt-'+id}}}));
  const snapshot=structuredClone(jobs);
  const result=await refreshRoadmapCodeMissions({update(){throw Error('must not mutate historical Council jobs')}},jobs,flattenRoadmap());
  assert.deepEqual(result,[]);
  assert.deepEqual(jobs,snapshot);
});
