import test from 'node:test';
import assert from 'node:assert/strict';
import { AutonomousWorkLoop, InMemoryTeacherChannel } from '../src/work/autonomous-work-loop.js';
test('supervisor cycle budget is an integer and never exceeds requested fractional budget',()=>{
 const runner={run(){},submitTeacherReply(){}}; const store={load(){}};
 const make=maxCycles=>new AutonomousWorkLoop({runner,store,teacherChannel:new InMemoryTeacherChannel(),maxCycles});
 assert.equal(make(2.9).maxCycles,2); assert.equal(make(100).maxCycles,32); assert.equal(make(-1).maxCycles,1);
});test('local supervisor exceeds cloud cycle ceiling and honors stop',async()=>{
 let count=0; const dag={status:'RUNNING',nodes:[]};
 const runner={async run(){count++;return {...dag,status:count===40?'COMPLETED':'RUNNING'}},submitTeacherReply(){}};
 const store={async load(){return dag}};
 const loop=new AutonomousWorkLoop({runner,store,teacherChannel:new InMemoryTeacherChannel(),local:true});
 assert.equal((await loop.run()).status,'COMPLETED'); assert.equal(count,40);
 const stopped=new AutonomousWorkLoop({runner,store,teacherChannel:new InMemoryTeacherChannel(),local:true,assertActive(){throw new Error('STOP')}});
 await assert.rejects(stopped.run(),/STOP/); assert.equal(count,40);
});
test('local stop during teacher polling prevents applying reply',async()=>{
 let stopped=false; let applied=0;
 const dag={status:'WAITING',nodes:[{id:'n',status:'WAITING_TEACHER',teacher_request:{request_id:'r'}}]};
 const runner={async run(){return dag},async submitTeacherReply(){applied++}};
 const channel={async publishRequest(){},async getReply(){stopped=true;return {request_id:'r'}}};
 const loop=new AutonomousWorkLoop({runner,store:{async load(){return dag}},teacherChannel:channel,local:true,assertActive(){if(stopped)throw new Error('STOP')}});
 await assert.rejects(loop.run(),/STOP/); assert.equal(applied,0);
});
