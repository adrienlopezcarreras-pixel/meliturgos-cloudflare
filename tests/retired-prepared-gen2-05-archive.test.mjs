import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

test('delivered GEN2-05 snapshot is preserved as an archive, never as a prepared mission', () => {
  const active = new URL('../prepared/ROADMAP-PROOF-GEN2-05.json', import.meta.url);
  const archive = new URL('../docs/archive/prepared/ROADMAP-PROOF-GEN2-05.json.gz', import.meta.url);
  assert.equal(existsSync(active), false, 'retired prepared package must not be replayable');
  const bytes = gunzipSync(readFileSync(archive));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '620eb10a3123c1b3e2a960eae91f234923f5c4a6d874d6fa680dc308e512b990');
  const snapshot = JSON.parse(bytes.toString('utf8'));
  assert.equal(snapshot.roadmap_id, 'ROADMAP-PROOF-GEN2-05');
  assert.deepEqual(snapshot.changes.map(change => change.path), [
    'src/capabilities/default-bus.js',
    'tests/roadmap-recertification-gen2-05.test.mjs',
  ]);
});
