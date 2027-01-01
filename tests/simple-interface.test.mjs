import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');

test('Professor opens direct links and falls back to chat for unknown views', () => {
  const aliases = source.slice(source.indexOf('const titles='), source.indexOf('let roadmapCache='));
  const entry = source.slice(source.indexOf('const initialView='),source.indexOf('void refreshSupplementalQuota();',source.indexOf('const initialView=')));
  const select = new Function('location','show',aliases+entry);
  for(const view of ['work','meeting','development','chat','memory','overview','unknown','constructor','__proto__','']){
    const calls=[];
    select({search:'?view='+view}, name=>calls.push(name));
    assert.deepEqual(calls, [['unknown','constructor','__proto__',''].includes(view)?'chat':view]);
  }
});

test('technical controls (MAX, cycle, pause…) are folded under « Avancé »', () => {
  assert.match(source, /<details class="advanced-controls"><summary>Avancé<\/summary><div class="canonical-autonomy-controls"/);
});
