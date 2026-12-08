import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMax2RuntimeCandidateAdmission } from '../../src/evolution/max2-runtime-candidate-admission.js';

const sha = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const evidence = () => ({
  ok: true, schema: 'mel.max2.cutover-readonly.v1',
  proof_source: 'live-cloudflare-and-d1-readonly', rows_written: 0,
  activation_authorized: false, deployed_sha: sha, cloudflare_version_id: 'v1',
  owner_control: { paused: false, max_autonomy: true, pause_class: 'RUNNING',
    control_version: 2, owner_control_version: 3, launch_approved_sha: sha },
  runtime_state: { lease: { state: 'ACTIVE' }, maintenance: { state: 'CLEAR' },
    checkpoint: { state: 'DONE' }, budget: { state: 'OBSERVED', runtime_cap_verified: true,
      cap_context: 'BACKGROUND', cap_source: 'WORKER_VERSION_DEFAULT',
      worker_version_id: 'v1', effective_daily_cap: 9000, background_share: .6,
      effective_cap: 5400, neurons: 200, day: '2026-12-05' } },
  active_mission: { id: 'mission-1', status: 'TEACHER_APPROVED',
    candidate_branch_is_canonical: true, updated_at: 1,
    handoff_payload_digest: digest, handoff_contract: { state: 'SHAPE_VALIDATED',
      lab_only: true, production_readiness: false,
      candidate_branch: 'candidate/mel-clean-autonomy', candidate_sha: sha,
      file_count: 1, test_count: 1 } }, blockers: []
});
const DB = { prepare() {} };
const metered = { __melNeuronBudget: true, __melTrackedCutover: true, run: async () => ({}) };

test('candidate admission validates evidence and the existing shared meter without dispatch', () => {
  const result = evaluateMax2RuntimeCandidateAdmission({ DB, AI: metered }, evidence());
  assert.equal(result.kind, 'MAX2_CANDIDATE_ADMISSION_VALIDATED');
  assert.equal(result.jobId, 'mission-1');
  assert.equal(result.providerInvocationAllowed, false);
  assert.equal(result.activationAuthorized, false);
  assert.equal(result.productionReadiness, false);
});

test('rejects raw cloud even with eligible evidence', () => {
  const result = evaluateMax2RuntimeCandidateAdmission({ DB, AI: { run() {} } }, evidence());
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_RUNTIME_CLOUD_METER_UNVERIFIED');
});

test('rejects owner stop even with metered cloud', () => {
  const stopped = evidence();
  stopped.owner_control.paused = true;
  const result = evaluateMax2RuntimeCandidateAdmission({ DB, AI: metered }, stopped);
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_PREFLIGHT_OWNER_CONTROL_BLOCKED');
});

test('rejects missing blocker proof instead of assuming no blockers', () => {
  const unknown = evidence();
  delete unknown.blockers;
  const result = evaluateMax2RuntimeCandidateAdmission({ DB, AI: metered }, unknown);
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_PREFLIGHT_BLOCKER_PROOF_MISSING');
  assert.equal(result.providerInvocationAllowed, false);
});

test('accepts a local PC route only when its separate cloud binding is tracked and metered', () => {
  const local = { __melLocalPc: true, run: async () => ({}) };
  const admitted = evaluateMax2RuntimeCandidateAdmission({ DB, AI: local, MEL_CLOUD_AI: metered }, evidence());
  assert.equal(admitted.kind, 'MAX2_CANDIDATE_ADMISSION_VALIDATED');
  assert.equal(admitted.providerInvocationAllowed, false);
  assert.equal(admitted.activationAuthorized, false);
  const untracked = { __melNeuronBudget: true, run: async () => ({}) };
  const denied = evaluateMax2RuntimeCandidateAdmission({ DB, AI: local, MEL_CLOUD_AI: untracked }, evidence());
  assert.equal(denied.kind, 'WAIT');
  assert.equal(denied.code, 'MAX2_RUNTIME_CLOUD_METER_UNVERIFIED');
});

test('rejects a divergent cloud binding even if the primary AI binding is metered', () => {
  const result = evaluateMax2RuntimeCandidateAdmission({
    DB, AI: metered, MEL_CLOUD_AI: { __melNeuronBudget: true, __melTrackedCutover: true, run: async () => ({}) },
  }, evidence());
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_RUNTIME_CLOUD_BINDING_DIVERGED');
  assert.equal(result.productionReadiness, false);
});
