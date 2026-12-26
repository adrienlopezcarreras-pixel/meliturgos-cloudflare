import test from 'node:test';
import assert from 'node:assert/strict';
import { auditEditContract, validAuditReplacement } from '../../src/max3/audit-edit-contracts.js';

// Physical MiMo regression: the initial prompt caused the coder to discard
// the lower bound while correctly adding the upper bound. Keep the AST guard
// unchanged, and make both inclusive boundaries explicit before dispatch.
test('MEL-AUDIT-03 instructs MiMo to preserve the weekly lower bound', () => {
  const contract = auditEditContract('MEL-AUDIT-03');
  assert.match(contract.instruction, /conserve impérativement le filtre actuel/);
  assert.match(contract.instruction, /now - WEEK_MS/);
  assert.match(contract.instruction, /avec && un second critère/);
  assert.match(contract.instruction, /Les deux bornes sont inclusives/);
});
test('MEL-AUDIT-03 rejects the observed physical incomplete proposal', async () => {
  const contract = auditEditContract('MEL-AUDIT-03');
  assert.equal(await validAuditReplacement(contract,
    'const week = events.filter(row => time(row?.created_at) <= now);'), false);
  assert.equal(await validAuditReplacement(contract, contract.before), false);
  assert.equal(await validAuditReplacement(contract,
    'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS && time(row?.created_at) <= now);'), true);
});
