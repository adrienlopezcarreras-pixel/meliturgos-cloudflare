import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);
const archive = 'docs/archive/prepared/council-retirement/';
const digests = {
  'MEL-UI-AUDIT-03': [
    '07344be0802e34883399fc0ef7b9b250477dcaed56282fd37a4e31e1cc74362b',
    'e252bb788c106240c8cb0f4a8e1ceb513ddbf4e1589594dc6a185de3dc7b21c1',
  ],
  'MEL-UI-AUDIT-04': [
    '040a00b42aae9788b2c4b268d0ae36e91c8b4891b426ed48847660f147c599e5',
    '93bef0c7d06a139651957a9be270f0440f0c75d4cb36ee3db8783690c2827d0e',
  ],
};
for (const [id, expected] of Object.entries(digests)) {
  test(id + ': original and UI snapshot retained byte-for-byte, neither replayable', () => {
    const paths = [archive + id + '.json', archive + 'ui-branch-snapshots/' + id + '.json'];
    const snapshots = paths.map((path, i) => {
      const bytes = readFileSync(new URL(path, root));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), expected[i]);
      const pkg = JSON.parse(bytes.toString('utf8'));
      assert.equal(pkg.roadmap_id, id);
      return pkg;
    });
    assert.notDeepEqual(snapshots[0], snapshots[1]);
    assert.deepEqual(snapshots[0].changes.map(c => c.path), snapshots[1].changes.map(c => c.path));
    assert.equal(existsSync(new URL('prepared/' + id + '.json', root)), false);
  });
}
