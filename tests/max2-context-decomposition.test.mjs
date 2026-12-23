import test from 'node:test';
import assert from 'node:assert/strict';
import {partitionMax2ApprovedTasks as partition} from '../src/evolution/max2-context-decomposition.js';
import {routeMax2ContextOverflow as routeOverflow} from '../src/evolution/max2-context-decomposition.js';
const limits={contextTokens:4096,promptTokens:1000,outputTokens:512,overheadTokens:128,promptBytes:400,transportLimitBytes:2400};
const task=(id,dependsOn=[],promptTokens=1400,promptBytes=1100)=>({id,dependsOn,promptTokens,promptBytes});

test('partition respects dependencies and both independent budgets',()=>{
  const tasks=[task('c',['a','b']),task('a'),task('b')];
  const before=JSON.stringify(tasks);
  const result=partition(tasks,limits);
  assert.equal(result.kind,'PARTITIONED');
  assert.deepEqual(result.batches.map(b=>b.taskIds),[['a'],['b'],['c']]);
  assert.ok(result.batches.every(b=>b.promptTokens<=3456&&b.promptBytes<=2400));
  assert.equal(JSON.stringify(tasks),before);
});

test('independent small tasks share a batch',()=>{
  assert.deepEqual(partition([task('a',[],200,200),task('b',[],200,200)],limits).batches[0].taskIds,['a','b']);
});

test('cycles, unknown dependencies and duplicate IDs are refused',()=>{
  assert.equal(partition([task('a',['b']),task('b',['a'])],limits).code,'MAX2_TASK_DEPENDENCY_CYCLE');
  assert.equal(partition([task('a',['missing'])],limits).code,'MAX2_TASK_DEPENDENCIES_INVALID');
  assert.equal(partition([task('a'),task('a')],limits).code,'MAX2_TASK_DEPENDENCIES_INVALID');
});

test('oversized atomic tasks cannot silently disappear or truncate evidence',()=>{
  const result=partition([task('a',[],100,100),task('b',['a'],5000,100)],limits);
  assert.deepEqual(result,{kind:'WAIT',code:'MAX2_ATOMIC_TASK_REQUIRES_REVIEW',batches:[]});
});

test('unknown measurements do not authorize a batch',()=>{
  assert.equal(partition([task('a')],{}).kind,'WAIT');
  assert.equal(partition([task('a',[],NaN)],limits).kind,'WAIT');
});

test('C17 routes overflow to bounded decomposition instead of identical retry',()=>{
  assert.equal(routeOverflow({budget:{code:'MAX2_ROADMAP_PLAN_CONTEXT'},partitionedTaskCount:2}).kind,'DECOMPOSE');
  assert.equal(routeOverflow({budget:{code:'MAX2_ROADMAP_PLAN_CONTEXT'},partitionedTaskCount:1}).code,'MAX2_CONTEXT_DECOMPOSITION_REQUIRED');
  assert.equal(routeOverflow({budget:{code:'MAX2_ROADMAP_PLAN_CONTEXT'},partitionedTaskCount:2,repeated:true}).code,'MAX2_CONTEXT_DECOMPOSITION_REPEAT_FORBIDDEN');
});
