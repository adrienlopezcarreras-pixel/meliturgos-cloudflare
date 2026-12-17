import test from 'node:test';
import assert from 'node:assert/strict';
import { findMelWorkReference } from '../src/work/mel-general-kickoff.js';
test('bounded continuation resumes only immediately preceding durable mission',()=>{
 const id='mel-goal-'+'a'.repeat(32);
 const recent=[{role:'assistant',content:'MEL - travail persistant '+id}];
 assert.equal(findMelWorkReference('Continue jusqu\u2019\u00e0 100 %',recent),id);
 assert.equal(findMelWorkReference('Continue jusqu\u2019\u00e0 100 %',[...recent,{role:'assistant',content:'Other topic'}]),null);
 assert.equal(findMelWorkReference('Continue jusqu\u2019\u00e0 100 % et change de mission',recent),null);
});