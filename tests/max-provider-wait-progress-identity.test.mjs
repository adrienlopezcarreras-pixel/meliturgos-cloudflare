import test from 'node:test';
import assert from 'node:assert/strict';
import { providerWaitProgressIdentity, providerWaitProofFields, providerWaitBlockReason } from '../src/evolution/autonomy-progress-identity.js';

test('deferred provider wait keeps the persisted mission ID without inventing an executable job', () => {
  const result = providerWaitProgressIdentity(null, {
    job_id: 'mel-autonomy-mel-ui-audit-03-1',
    status: 'DEFERRED_PROVIDER_RETRY_PENDING',
    reason: 'PROVIDER_EXHAUSTED_CONTEXT_REQUIRED',
    retry_after: null,
  });
  assert.deepEqual(result, {
    job_id: 'mel-autonomy-mel-ui-audit-03-1',
    provider_wait_reason: 'PROVIDER_EXHAUSTED_CONTEXT_REQUIRED',
  });
});

test('active job ID takes precedence over the external wait identity', () => {
  assert.deepEqual(providerWaitProgressIdentity({ id: 'current-job' }, {
    job_id: 'stale-job', retry_after: 1795000000000, reason: 'PROVIDER_RETRY_COOLDOWN',
  }), {
    job_id: 'current-job',
    provider_wait_reason: 'PROVIDER_RETRY_COOLDOWN',
    provider_retry_after: 1795000000000,
  });
});

test('preserves only valid bounded provider round metadata', () => {
  const result = providerWaitProgressIdentity(null, {
    job_id: 'blocked-job', phase: 'bridge', attempts: 3, max_attempts: 3,
  });
  assert.deepEqual(result, {
    job_id: 'blocked-job', provider_wait_phase: 'bridge',
    provider_wait_attempts: 3, provider_wait_max_attempts: 3,
  });
  assert.deepEqual(providerWaitProgressIdentity(null, {
    phase: 'owner-stop', attempts: -1, max_attempts: '3',
  }), { job_id: null });
});

test('empty and malformed waits never fabricate IDs, reasons or zero-millisecond retries', () => {
  assert.deepEqual(providerWaitProgressIdentity(null, { retry_after: null, reason: '' }), { job_id: null });
  assert.deepEqual(providerWaitProgressIdentity(null, { job_id: '  ', retry_after: '0' }), { job_id: null });
  assert.deepEqual(providerWaitProgressIdentity(null, { retry_after: Number.POSITIVE_INFINITY }), { job_id: null });
});

test('bootstrap proof retains the actual bounded provider wait without overriding job identity', () => {
  const wait = {
    waiting_external: true, job_id: 'approved-mission', provider_wait_reason: 'ALL_PROVIDERS_FAILED',
    provider_retry_after: 1796212000000, provider_wait_phase: 'implementation',
    provider_wait_attempts: 1, provider_wait_max_attempts: 1,
  };
  assert.deepEqual(providerWaitProofFields(wait), {
    provider_wait_reason: 'ALL_PROVIDERS_FAILED', provider_retry_after: 1796212000000,
    provider_wait_phase: 'implementation', provider_wait_attempts: 1, provider_wait_max_attempts: 1,
  });
  assert.deepEqual(providerWaitProofFields({ ...wait, waiting_external: false }), {});
});

test('bootstrap proof rejects arbitrary provider text and invalid retry instructions', () => {
  assert.deepEqual(providerWaitProofFields({
    waiting_external: true, provider_wait_reason: 'Bearer private-token', provider_retry_after: '1796212000000',
    provider_wait_phase: 'owner-stop', provider_wait_attempts: -1, provider_wait_max_attempts: 0,
    secret: 'private-token',
  }), {});
  assert.deepEqual(providerWaitProofFields({
    waiting_external: true, provider_wait_reason: 'PROVIDER_EXHAUSTED_CONTEXT_REQUIRED',
  }), { provider_wait_reason: 'PROVIDER_EXHAUSTED_CONTEXT_REQUIRED' });
});

test('fresh non-exhausted Council failure is a bounded transport retry with the original reason preserved', () => {
  const progress = { waiting_external: true, job_id: 'existing-mission',
    block_reason: 'COUNCIL_INSUFFICIENT_RESPONSES', provider_wait_reason: 'COUNCIL_INSUFFICIENT_RESPONSES',
    provider_wait_phase: 'council', provider_retry_after: 1796212000000,
    provider_wait_attempts: 1, provider_wait_max_attempts: 3 };
  assert.equal(providerWaitBlockReason(progress), 'DEFERRED_PROVIDER_RETRY_PENDING');
  assert.equal(providerWaitProofFields(progress).provider_wait_reason, progress.block_reason);
  for (const patch of [{waiting_external:false}, {job_id:null}, {provider_wait_phase:'bridge'},
    {provider_retry_after:null}, {provider_wait_attempts:3}, {provider_wait_attempts:0},
    {provider_wait_reason:'COUNCIL_REVIEW_DEADLINE'}, {provider_wait_max_attempts:null},
    {block_reason:'OWNER_STOP'}]) {
    const changed = {...progress,...patch};
    assert.equal(providerWaitBlockReason(changed), changed.block_reason);
  }
  assert.equal(providerWaitBlockReason({ ...progress, block_reason: 'DEFERRED_PROVIDER_RETRY_PENDING' }), 'DEFERRED_PROVIDER_RETRY_PENDING');
});

test('resource admission blockers stay observable without granting retry or execution', () => {
  for (const reason of ['AI_BUDGET_EXHAUSTED', 'AI_DAILY_NEURON_BUDGET_EXHAUSTED', 'LOCAL_COMPUTE_DISABLED']) {
    const progress = { waiting_external: true, job_id: 'held-repair', block_reason: reason, provider_wait_reason: reason };
    assert.deepEqual(providerWaitProofFields(progress), { provider_wait_reason: reason });
    assert.equal(providerWaitBlockReason(progress), reason);
    assert.deepEqual(providerWaitProofFields({ ...progress, waiting_external: false }), {});
  }
});

test('real runtime resource block overrides stale Council retry metadata and cannot dispatch a retry', () => {
  for (const reason of ['AI_BUDGET_EXHAUSTED', 'AI_DAILY_NEURON_BUDGET_EXHAUSTED', 'LOCAL_COMPUTE_DISABLED']) {
    const runtime = {waiting_external:true, job_id:'held-repair', block_reason:reason};
    const stale = {provider_wait_phase:'council', provider_retry_after:1796212000000,
      provider_wait_attempts:1, provider_wait_max_attempts:3};
    for (const progress of [runtime, {...runtime,...stale,provider_wait_reason:reason},
      {...runtime,...stale,provider_wait_reason:'COUNCIL_INSUFFICIENT_RESPONSES'}]) {
      assert.deepEqual(providerWaitProofFields(progress), {provider_wait_reason:reason});
      assert.equal(providerWaitBlockReason(progress),reason);
    }
  }
});
