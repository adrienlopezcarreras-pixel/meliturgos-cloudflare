import test from 'node:test';
import assert from 'node:assert/strict';
import { AutonomousWorkLoop, InMemoryTeacherChannel } from '../src/work/autonomous-work-loop.js';
test('supervisor cycle budget is an integer and never exceeds requested fractional budget',()=>{
 const runner={run(){},submitTeacherReply(){}}; const store={load(){}};
 const make=maxCycles=>new AutonomousWorkLoop({runner,store,teacherChannel:new InMemoryTeacherChannel(),maxCycles});
 assert.equal(make(2.9).maxCycles,2); assert.equal(make(100).maxCycles,32); assert.equal(make(-1).maxCycles,1);
});