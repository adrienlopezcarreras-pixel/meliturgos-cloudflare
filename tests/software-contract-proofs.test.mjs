import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCapabilityBus } from '../src/capabilities/default-bus.js';
import { SOFTWARE_CONTRACT_PROOFS } from '../src/roadmap/software-contract-proofs.js';
import { ROADMAP_PROOF_SOURCES, classifyRoadmapItem } from '../src/roadmap/roadmap-truth.js';

test('the registered software proofs run without a model and can become live journal evidence', async () => {
  const calls = [];
  const bus = createDefaultCapabilityBus({
    env: {},
    audit: async event => { if (event.status === 'SUCCEEDED') calls.push(event.capability); },
  });
  for (const proof of SOFTWARE_CONTRACT_PROOFS) {
    const output = await bus.execute(proof.id, {}, { owner: 'test' });
    assert.equal(output.ok, true, proof.id);
    assert.deepEqual(ROADMAP_PROOF_SOURCES[proof.roadmapId], { capabilities: [proof.id] });
  }
  assert.equal(calls.length, SOFTWARE_CONTRACT_PROOFS.length);
  const evidence = {
    capabilities: new Map(SOFTWARE_CONTRACT_PROOFS.map(proof => [proof.id, { ok: 1, ko: 0, last_ok: Date.now(), last_ko: null, error: null }])),
    computer: new Map(),
    delivered: new Map(),
  };
  for (const proof of SOFTWARE_CONTRACT_PROOFS) {
    assert.equal(classifyRoadmapItem(proof.roadmapId, evidence).truth, 'VERIFIED_LIVE', proof.roadmapId);
  }
});

test('AUDIT-04 keeps its simulated writes outside the bound D1 and matches SQLite replay semantics',async t=>{
  const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
  const {storeArchitectureReport,readArchitectureReport}=await import('../src/diagnostics/architecture-audit-store.js');
  const DB=sqliteD1();
  t.after(()=>DB.close());
  const bus=createDefaultCapabilityBus({env:{DB}});
  const report={schema:'mel.architecture-audit/v1',source_files:1,max_lines:1500};
  const a='a'.repeat(40), b='b'.repeat(40);
  for (const [sha,now,expected] of [[a,1000,'STORED'],[a,9000,'ALREADY_STORED'],[b,10000,'STORED'],[a,11000,'ALREADY_STORED']]) {
    const row=await storeArchitectureReport(DB,report,{sha,now});
    assert.equal(row.status,'ARCHITECTURE_REPORT_'+expected);
  }
  const before=await readArchitectureReport(DB);
  assert.equal(before.source_sha,b);
  assert.equal(before.received_at,10000);
  assert.deepEqual(await bus.execute('audit.architecture-report.verify',{}, {owner:'test'}),{ok:true});
  assert.deepEqual(await readArchitectureReport(DB),before);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM mel_architecture_receipts').first('n'),2);
});
