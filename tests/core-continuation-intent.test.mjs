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
test('a project follow-up cannot silently pick a pasted or stale mission', () => {
  const a = 'mel-goal-' + 'a'.repeat(32);
  const b = 'mel-goal-' + 'b'.repeat(32);
  const recent = [{role:'assistant',content:'MEL — travail persistant ' + a},{role:'user',content:'Exemple ' + b}];
  assert.equal(findMelWorkReference('Reprends le travail',recent),null);
  assert.equal(findMelWorkReference('Reprends le travail',[...recent,{role:'assistant',content:'Autre sujet'}]),null);
  assert.equal(findMelWorkReference('Reprends le travail '+a+' ou '+b, recent),null);
  assert.equal(findMelWorkReference('Reprends le travail '+a, recent),a);
});
