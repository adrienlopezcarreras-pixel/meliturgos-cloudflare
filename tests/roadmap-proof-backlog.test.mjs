import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRoadmapProofBacklog } from '../scripts/roadmap-proof-backlog.mjs';

test('proof backlog includes only declared done items without registered proof sources', () => {
  const items = [
    { id: 'A', title: 'Unproven', status: 'DONE_VERIFIED' },
    { id: 'B', title: 'Mapped', status: 'DONE_VERIFIED' },
    { id: 'C', title: 'Incomplete', status: 'IN_PROGRESS' },
  ];
  const result = buildRoadmapProofBacklog(items, { B: { capabilities: ['code.read'] } });
  assert.deepEqual(result.items.map(item => item.id), ['A']);
  assert.equal(result.remaining_count, 1);
  assert.equal(result.items[0].proof_status, 'DECLARED');
  assert.equal(result.schema, 'mel.roadmap-proof-backlog/v1');
});

test('backlog never turns a mapping or a declaration into verified evidence', () => {
  const items = [{ id: 'A', status: 'DONE_VERIFIED' }];
  const result = buildRoadmapProofBacklog(items, {});
  assert.equal(result.items[0].proof_status, 'DECLARED');
  assert.equal('verified_live' in result, false);
});

// Explicit baseline. Every proof-source change must deliberately update this
// expected set, so a previously removed item cannot silently return while the
// old <= 42 count still passes.
test('unproven DONE_VERIFIED IDs match the reviewed proof baseline exactly', () => {
  const expected = [];
  const actual = buildRoadmapProofBacklog().items.map(item => item.id);
  assert.deepEqual([...actual].sort(), [...expected].sort(),
    'Review the evidence and update the explicit baseline when proof coverage changes');
});


test('retired Council proof objectives remain visible as historical but are not scheduled for recertification',()=>{
  const result=buildRoadmapProofBacklog();
  assert.deepEqual(result.retired.map(item=>item.id).sort(),['GEN2-05','MEL-COUNCIL-01','MEL-COUNCIL-02']);
  assert.ok(result.retired.every(item=>item.proof_status==='UNPROVEN'&&item.reason==='COUNCIL_RETIRED'));
  assert.ok(result.retired.every(item=>!result.items.some(active=>active.id===item.id)));
});
