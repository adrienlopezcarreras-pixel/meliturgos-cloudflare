import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX2_CANONICAL_JOB_ID,
  isMax2CanonicalJobId,
} from '../src/evolution/max2-canonical-mission.js';

test('MAX2 canonical mission accepts only the exact configured string identifier', () => {
  assert.equal(isMax2CanonicalJobId(MAX2_CANONICAL_JOB_ID), true);
  assert.equal(isMax2CanonicalJobId('mel-autonomy-roadmap-proof-mel-mem-07-e1796999434456-11'), false);
  assert.equal(isMax2CanonicalJobId(''), false);
  assert.equal(isMax2CanonicalJobId(' ' + MAX2_CANONICAL_JOB_ID), false);
  assert.equal(isMax2CanonicalJobId(null), false);
  assert.equal(isMax2CanonicalJobId(undefined), false);
  assert.equal(isMax2CanonicalJobId(14), false);
  assert.equal(isMax2CanonicalJobId({ toString: () => MAX2_CANONICAL_JOB_ID }), false);
  assert.equal(isMax2CanonicalJobId(new String(MAX2_CANONICAL_JOB_ID)), false);
});
