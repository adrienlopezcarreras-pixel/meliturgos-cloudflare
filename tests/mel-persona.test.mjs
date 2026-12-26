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
 assert.doesNotMatch(MEL_OPERATIONAL_IDENTITY,/\bMAX2\b/i);
 assert.match(MEL_OPERATIONAL_IDENTITY,/consultation externe est manuelle et facultative/);
 assert.match(MEL_OPERATIONAL_IDENTITY,/seul codeur local autorisé est mimo-v2\.6:9b-q4_K_M/);
 assert.ok(buildMelIdentityPrompt().includes(MEL_OPERATIONAL_IDENTITY));
});

test('identity and operating manual describe only manual consultation without approval authority',async()=>{
 const {buildMelIdentityPrompt}=await import('../src/identity/mel-persona.js');
 const {MEL_OPERATING_MANUAL}=await import('../src/identity/mel-operating-manual.js');
 const prompt=buildMelIdentityPrompt();
 const manual=JSON.stringify(MEL_OPERATING_MANUAL);
 assert.doesNotMatch(prompt+' '+manual,/\bCouncil\b/i);
 assert.match(prompt,/jamais une autorisation ni une preuve de release/);
 assert.match(manual,/un avis ne constitue pas une autorisation/);
});
