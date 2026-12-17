import test from 'node:test';
import assert from 'node:assert/strict';
import { launchSubstantialMelTask } from '../src/work/mel-general-kickoff.js';
test('operational plan rejects a task with an unplanned capability', async () => {
 const bus={describe:()=>({enabled:true,health:'HEALTHY',risk:'LOW'}),execute:async id=>{if(id==='work.status')throw Object.assign(Error('missing'),{code:'WORK_DAG_NOT_FOUND'});if(id==='work.plan.generate')return {plan:{steps:[{capability:'safe.read'}]},nodes:[{kind:'TASK',payload:{capability:'other.write'}}]};throw Error('unexpected '+id);}};
 const result=await launchSubstantialMelTask({bus,text:'Execute PowerShell pour afficher la version.',conversationId:'core-binding',context:{}});
 assert.equal(result.code,'MEL_OPERATIONAL_PLAN_NODE_MISMATCH');
});