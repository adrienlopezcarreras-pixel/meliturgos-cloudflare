import test from 'node:test';
import assert from 'node:assert/strict';
import { isExplicitChatGPTConsultRequest } from '../src/evolution/turn-intent.js';

test('adverbs and explicit refusal of a consultation veto dispatch',()=>{
  for (const phrase of [
    'Ne demande surtout pas à ChatGPT.',
    'Ne consulte absolument jamais ChatGPT.',
    'N’interroge vraiment plus ChatGPT.',
    'Je ne veux pas que tu demandes à ChatGPT.',
    'Je ne souhaite vraiment pas que tu consultes ChatGPT.',
    'Ne demande à ChatGPT aucun avis.',
  ]) assert.equal(isExplicitChatGPTConsultRequest(phrase),false,phrase);
});
test('affirmative consultation remains available without a prohibition',()=>{
  for (const phrase of [
    'Demande à ChatGPT comment structurer ce test.',
    'Consulte ChatGPT pour un avis.',
    'Je veux que tu demandes à ChatGPT.',
    'Demande simplement à ChatGPT de répondre.',
  ]) assert.equal(isExplicitChatGPTConsultRequest(phrase),true,phrase);
  assert.equal(isExplicitChatGPTConsultRequest('Ne demande pas à ChatGPT, réponds seul.'),false);
  assert.equal(isExplicitChatGPTConsultRequest('Sans consulter ChatGPT, réponds seul.'),false);
});
