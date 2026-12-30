import test from 'node:test';
import assert from 'node:assert/strict';
import { directNavigationReceipt } from '../scripts/ui-browser-checks.mjs';

test('local direct navigation proves only the unique clicked inventory control with read-only observed traffic', () => {
  const direct = { index: 1, tag: 'BUTTON', view: 'overview', directNav: true };
  const secondary = { index: 2, tag: 'BUTTON', view: 'overview', directNav: false };
  const base = { controls: [direct, secondary], view: 'overview', directClicked: true, active: 'overview',
    traffic: [{ operation_class: 'HTTP_READ' }, { operation_class: 'SKILL_LIST_READ' }] };
  const receipt = directNavigationReceipt(base);
  assert.equal(receipt.control, direct);
  assert.equal(receipt.passed, true);
  assert.equal(receipt.commandRisk, 0);
  assert.equal(receipt.registryReads, 1);
  for (const change of [
    { directClicked: false }, { active: 'chat' }, { controls: [secondary] },
    { controls: [direct, { ...direct, index: 3 }] }, { traffic: undefined },
    { traffic: [{ operation_class: 'COMMAND_OR_UNKNOWN' }] }, { traffic: [{}] },
    { traffic: [{ operation_class: 'FUTURE_UNKNOWN_CLASS' }] }, { directClicked: 'yes' },
  ]) assert.equal(directNavigationReceipt({ ...base, ...change }).passed, false, JSON.stringify(change));
  assert.equal(directNavigationReceipt({ ...base, traffic: [] }).passed, true);
});
