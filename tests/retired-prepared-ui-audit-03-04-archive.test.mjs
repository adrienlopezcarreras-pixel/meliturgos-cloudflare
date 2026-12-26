import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);
for (const [id, digest] of [
  ['03', 'e252bb788c106240c8cb0f4a8e1ceb513ddbf4e1589594dc6a185de3dc7b21c1'],
  ['04', '93bef0c7d06a139651957a9be270f0440f0c75d4cb36ee3db8783690c2827d0e'],
]) {
  test('retired UI audit '+id+' has one canonical archive with the MAX2-corrected snapshot', () => {
    const name = 'MEL-UI-AUDIT-'+id+'.json';
    const archived = readFileSync(new URL('docs/archive/prepared/council-retirement/'+name, root));
    assert.equal(createHash('sha256').update(archived).digest('hex'), digest);
    assert.equal(JSON.parse(archived).roadmap_id, name.slice(0,-5));
    assert.equal(existsSync(new URL('prepared/'+name, root)), false);
    assert.equal(existsSync(new URL('docs/archive/prepared/'+name, root)), false);
  });
}
