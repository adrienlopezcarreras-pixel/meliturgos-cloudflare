import assert from 'node:assert/strict';
import test from 'node:test';
import { MEL_IDENTITY, buildMelIdentityPrompt } from '../src/identity/mel-persona.js';

test('MEL keeps a stable feminine identity', () => {
  assert.equal(MEL_IDENTITY.name, 'MEL');
  assert.equal(MEL_IDENTITY.persona, 'feminine');
  const prompt = buildMelIdentityPrompt();
  assert.match(prompt, /Tu es MEL/);
  assert.match(prompt, /persona est féminine/);
  assert.match(prompt, /parles de toi au féminin/);
  assert.match(prompt, /pas une humaine/);
});

test('MEL identity states multi-operational self-development without inventing executed work',async()=>{
 const {MEL_OPERATIONAL_IDENTITY,buildMelIdentityPrompt}=await import('../src/identity/mel-persona.js');
 assert.match(MEL_OPERATIONAL_IDENTITY,/agent IA multi-opérationnel/);
 assert.match(MEL_OPERATIONAL_IDENTITY,/corriger mon code/);
 assert.match(MEL_OPERATIONAL_IDENTITY,/arrêt propriétaire/);
 assert.ok(buildMelIdentityPrompt().includes(MEL_OPERATIONAL_IDENTITY));
});
