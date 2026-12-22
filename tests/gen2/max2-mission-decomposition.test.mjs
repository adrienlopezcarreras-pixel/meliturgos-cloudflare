import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMax2MissionDecomposition, createMax2DecompositionMessages, decodeMax2DecompositionProposal, assessMax2MissionComplexity, proposeMax2MissionDecomposition } from '../../src/evolution/max2-mission-decomposition.js';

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

test('complexity uses distinct structural signals rather than prose length', () => {
  assert.equal(assessMax2MissionComplexity({paths:['a','a','b']}).decompositionRecommended,false);
  assert.deepEqual(assessMax2MissionComplexity({paths:['a','b','c'],objectives:['x','y']}).reasons,
    ['MULTI_FILE_SCOPE','MULTIPLE_OBJECTIVES']);
  assert.throws(() => assessMax2MissionComplexity({paths:'a'}), {code:'MAX2_COMPLEXITY_INPUT_INVALID'});
});
test('explicit objectives produce a deterministic sequential proposal', () => {
  const input = [{goal:'A',acceptance:'Check A'},{goal:'B',acceptance:'Check B'}];
  const result = proposeMax2MissionDecomposition(input);
  assert.deepEqual(result.map(n=>[n.id,n.depends_on]), [['mission-1',[]],['mission-2',['mission-1']]]);
  assert.throws(()=>proposeMax2MissionDecomposition([input[0],input[0]]), {code:'MAX2_DECOMPOSITION_OBJECTIVES_INVALID'});
});
test('local decomposition prompt keeps mission data separate', () => {
  const goal = 'Implement A and B';
  const messages = createMax2DecompositionMessages(goal);
  assert.deepEqual(messages.map(m=>m.role), ['system','user']);
  assert.equal(messages[1].content,goal);
  assert.throws(()=>createMax2DecompositionMessages(' '), {code:'MAX2_DECOMPOSITION_GOAL_INVALID'});
});
test('decoder rejects non-JSON and unauthorized fields before DAG construction', () => {
  const tasks = [task('a'),task('b',['a'])];
  assert.deepEqual(decodeMax2DecompositionProposal(JSON.stringify(tasks)),validateMax2MissionDecomposition(tasks));
  for (const text of ['not JSON',JSON.stringify({tasks}),JSON.stringify([tasks[0],{...tasks[1],grant:true}])])
    assert.throws(()=>decodeMax2DecompositionProposal(text), {code:'MAX2_DECOMPOSITION_RESPONSE_INVALID'});
});
