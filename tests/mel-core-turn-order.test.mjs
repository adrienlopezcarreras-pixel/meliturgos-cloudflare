import test from 'node:test';
import assert from 'node:assert/strict';
import {ownerForbidsExecution,isDiscussionOnlyRequest,isNonExecutableTurn} from '../src/evolution/turn-intent.js';

test('a later prohibition is not erased by an intermediate positive order',()=>{
  for(const phrase of [
    'Ne modifie rien ; puis corrige le test ; ne lance aucune mission.',
    'Sans créer de mission, explique le code ; puis lance le test ; sans modifier le dépôt.',
    'Ne lance rien ; puis corrige le test ; ne lance rien.',
  ]){
    assert.equal(ownerForbidsExecution(phrase),true,phrase);
    assert.equal(isNonExecutableTurn(phrase),true,phrase);
  }
});
test('a separate final explicit order still overrides an earlier veto',()=>{
  assert.equal(ownerForbidsExecution('Ne lance rien ; puis corrige le test.'),false);
  assert.equal(ownerForbidsExecution('Ne lance rien ; puis corrige le test ; ne lance rien ; puis corrige le fichier.'),false);
});
test('explicit separate orders following a discussion are recognized with normal spacing',()=>{
  for(const phrase of [
    'Donne-moi ton avis puis corrige le test.',
    'Discutons de ce module, ensuite modifie le test.',
    'Donne-moi ton avis et ensuite corrige le test.',
  ]){
    assert.equal(isDiscussionOnlyRequest(phrase),false,phrase);
    assert.equal(isNonExecutableTurn(phrase),false,phrase);
  }
  assert.equal(isDiscussionOnlyRequest('Donne-moi ton avis sur le test.'),true);
  assert.equal(isNonExecutableTurn('Donne-moi ton avis puis corrige le test ; ne lance rien.'),true);
});
