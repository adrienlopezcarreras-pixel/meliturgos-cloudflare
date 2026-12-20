import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyTask } from '../src/models/ModelRouter.js';
import { applyCapabilityExecutionEvidence, codeAccessTruth } from '../src/api/native-chat.js';

test('French technical questions stay distinct from greetings', () => {
  for (const q of ['Comment va fonctionner MAX ?', 'Comment vas-tu résoudre cette erreur ?', 'Comment va-t-on reprendre ?', 'Pourquoi le heartbeat échoue ?'])
    assert.equal(classifyTask(q), 'reasoning', q);
  for (const q of ['Comment vas-tu aujourd’hui ?', 'Comment allez-vous ?', 'Comment ça va ?', 'show my list'])
    assert.equal(classifyTask(q), 'conversation', q);
  assert.equal(classifyTask('Écris une fonction Python'), 'coding');
});

test('current reader health and execution evidence remain independent', () => {
  const rows = ['code.read','code.search'].map(id => ({ id, health:'DEGRADED', status:'PARTIEL' }));
  const runtime = { bus: { describe(id) { assert.equal(id,'code.read'); return { health:'HEALTHY' }; } } };
  const result = { capability:'code.read', status:'SUCCEEDED' };
  const updated = applyCapabilityExecutionEvidence(rows, [result], runtime);
  assert.equal(updated[0].health,'HEALTHY');
  assert.equal(updated[0].status,'EXISTANT_ET_TESTE');
  assert.equal(updated[1],rows[1]);
  assert.equal(rows[0].health,'DEGRADED');
  const failed = applyCapabilityExecutionEvidence(rows,[result,{...result,status:'FAILED'}],runtime);
  assert.equal(codeAccessTruth(failed.slice(0,1)).available,false);
  assert.equal(failed[0].status,'EXISTANT_MAIS_ECHEC_RUNTIME');
});

test('repository metadata is visible but cannot establish content access', () => {
  const access = codeAccessTruth([{id:'github.repository.read',status:'EXISTANT_ET_TESTE'}, {id:'code.read',health:'UNAVAILABLE'}]);
  assert.equal(access.capabilities.length,2);
  assert.equal(access.available,false);
});
