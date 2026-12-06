import test from 'node:test';
import assert from 'node:assert/strict';
import { assessCompanionLeaseRecovery } from '../src/devices/companion-mission-lease-recovery.js';

test('even stopped owner and empty queue cannot authorize release', () => {
  const result = assessCompanionLeaseRecovery({
    lease: { state: 'RELEASING' }, proposals: [], ownerStopped: true
  });
  assert.equal(result.canRelease, false);
  assert.equal(result.canReassign, false);
  assert.deepEqual(result.reasons, ['NATIVE_QUIESCENCE_PROOF_UNAVAILABLE']);
});

test('authorization followed by STOP remains an uncertain native execution', () => {
  const result = assessCompanionLeaseRecovery({
    lease: { state: 'RELEASING' },
    proposals: [{ status: 'REVOKED_AFTER_AUTHORIZATION' }],
    ownerStopped: true
  });
  assert.ok(result.reasons.includes('POSSIBLE_NATIVE_EXECUTION'));
  assert.equal(result.canRelease, false);
});

test('signed device receipt is not independent proof of stopped execution', () => {
  const result = assessCompanionLeaseRecovery({
    lease: { state: 'RELEASING' },
    proposals: [{ status: 'REPORTED_COMPLETED_WINDOW_MATCHED' }],
    ownerStopped: true
  });
  assert.ok(result.reasons.includes('DEVICE_RECEIPT_NOT_NATIVE_PROOF'));
  assert.equal(result.canReassign, false);
});

test('missing snapshot, unknown status, missing STOP fail closed', () => {
  const result = assessCompanionLeaseRecovery({
    lease: { state: 'ACTIVE' },
    proposals: [{ status: 'SOMETHING_ELSE' }, { status: 'PENDING' }]
  });
  assert.ok(result.reasons.includes('OWNER_STOP_NOT_CONFIRMED'));
  assert.ok(result.reasons.includes('UNKNOWN_PROPOSAL_STATUS'));
  assert.ok(result.reasons.includes('OUTSTANDING_PROPOSAL'));
  assert.equal(assessCompanionLeaseRecovery().canRelease, false);
});

test('result is immutable to prevent accidental policy override', () => {
  const result = assessCompanionLeaseRecovery({lease:{state:'ACTIVE'},proposals:[],ownerStopped:true});
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.reasons), true);
  assert.throws(() => { result.canRelease = true; }, TypeError);
});
