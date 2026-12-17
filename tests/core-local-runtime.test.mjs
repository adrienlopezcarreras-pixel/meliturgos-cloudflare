import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalWorkRuntime } from '../src/work/local-work-runtime.js';
import { InMemoryTeacherChannel } from '../src/work/autonomous-work-loop.js';
test('local runtime requires explicit stop guard and checkpoint store',()=>{
 assert.throws(()=>createLocalWorkRuntime(),/LOCAL_STOP_GUARD_REQUIRED/);
 assert.throws(()=>createLocalWorkRuntime({assertActive(){}}),/LOCAL_CHECKPOINT_STORE_REQUIRED/);
 const loop=createLocalWorkRuntime({store:{load(){},save(){}},executors:{},teacherChannel:new InMemoryTeacherChannel(),assertActive(){}});
 assert.equal(loop.maxCycles,Infinity);
});