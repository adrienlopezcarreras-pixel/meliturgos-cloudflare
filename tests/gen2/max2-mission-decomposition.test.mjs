import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMax2MissionDecomposition } from '../../src/evolution/max2-mission-decomposition.js';

const task = (id, depends_on = []) => ({ id, depends_on, goal: 'Implement '+id, acceptance: 'Verify '+id });
test('accepts a bounded decomposition without mutating its input', () => {
  const input = [task('a'), task('b', ['a'])];
  const before = structuredClone(input);
  const nodes = validateMax2MissionDecomposition(input);
  assert.deepEqual(input, before);
  assert.deepEqual(nodes.map(n => n.depends_on), [[], ['a']]);
  assert.ok(nodes.every(n => n.kind === 'TASK'));
  assert.notEqual(nodes[1].depends_on, input[1].depends_on);
});
test('rejects duplicate IDs, unknown dependencies, self dependencies and cycles', () => {
  for (const [tasks, code] of [
    [[task('a'), task('a')], 'WORK_DAG_NODE_ID_INVALID'],
    [[task('a'), task('b', ['missing'])], 'WORK_DAG_DEPENDENCY_INVALID'],
    [[task('a', ['a']), task('b')], 'WORK_DAG_DEPENDENCY_INVALID'],
    [[task('a', ['b']), task('b', ['a'])], 'WORK_DAG_CYCLE'],
  ]) assert.throws(() => validateMax2MissionDecomposition(tasks), { code });
});
test('rejects malformed, oversized and unverifiable proposals', () => {
  for (const tasks of [
    null, [], [task('a')], Array.from({length:17}, (_,i) => task('n'+i)),
    [task('a'), {...task('b'), acceptance:' '}],
    [task('a'), {...task('b'), goal:'x'.repeat(1001)}],
    [task('a'), task('b', ['a','a'])],
    [task('a'), {...task('b'), depends_on:'a'}],
    [task('a'), task('bad id')],
  ]) assert.throws(() => validateMax2MissionDecomposition(tasks), { code:'MAX2_DECOMPOSITION_INVALID' });
});
