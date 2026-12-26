import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

test('delivered MEL-UI-AUDIT-06 snapshot is preserved exactly and cannot be replayed as a prepared package',()=>{
  const active=new URL('../prepared/MEL-UI-AUDIT-06.json',import.meta.url);
  const archive=new URL('../docs/archive/prepared/MEL-UI-AUDIT-06.json',import.meta.url);
  assert.equal(existsSync(active),false);
  const bytes=readFileSync(archive);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'35f62128bd7d5c0337d8fd0b8d5f7471c92fce1d721e982688f67199a7087ba7');
  const snapshot=JSON.parse(bytes.toString('utf8'));
  assert.equal(snapshot.roadmap_id,'MEL-UI-AUDIT-06');
  assert.deepEqual(snapshot.changes.map(c=>c.path),[
    'src/professor-live-learning-entry.js','src/pages/action-receipt-runtime.js',
    'tests/coordination-cleanup.test.mjs','tests/ui-action-receipts.test.mjs',
  ]);
});
