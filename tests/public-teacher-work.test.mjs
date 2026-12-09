import test from 'node:test';
import assert from 'node:assert/strict';
import { safeInternalWorkPackage, redactPlanText } from '../src/teachers/public-teacher-api.js';

const CANDIDATE_SHA = '1111111111111111111111111111111111111111';

function approvedJob(overrides = {}) {
  return {
    id: 'internal-job-1',
    requested_by: 'mel-autonomy',
    status: 'TEACHER_APPROVED',
    created_at: 1,
    optional_context: { roadmap_id: 'GEN2-17', priority: 'P0' },
    result_json: {
      teacher_bridge: {
        status: 'ANSWERED',
        request: { request_id: 'req-1' },
        review: { request_id: 'req-1', verdict: 'APPROVE_PLAN', development_allowed: true },
      },
      implementation_proposal: {
        status: 'READY',
        teacher_request_id: 'req-1',
        candidate_branch: 'candidate/augmentio-core',
        candidate_sha: CANDIDATE_SHA,
        created_at: '2026-09-10T05:00:00Z',
        inspected_files: [{ path: 'src/example.js', sha: 'abc123' }],
        providers_attempted: ['workers-ai:a', 'workers-ai:b'],
        selected: { model: 'workers-ai:a', text: 'Apply the smallest bounded candidate diff.' },
      },
    },
    ...overrides,
  };
}

test('public work package never exposes owner-chat jobs even when they look approved', () => {
  const job = approvedJob({ requested_by: 'owner-chat' });
  assert.equal(safeInternalWorkPackage([job]), null);
});

test('public work package requires exact Teacher request correlation', () => {
  const job = approvedJob();
  job.result_json.implementation_proposal.teacher_request_id = 'different-request';
  assert.equal(safeInternalWorkPackage([job]), null);
});

test('public work package refuses any non-candidate implementation branch', () => {
  const job = approvedJob();
  job.result_json.implementation_proposal.candidate_branch = 'mel-current';
  assert.equal(safeInternalWorkPackage([job]), null);
});

test('public work package refuses proposals without an exact 40-character candidate sha', () => {
  const missing = approvedJob();
  delete missing.result_json.implementation_proposal.candidate_sha;
  assert.equal(safeInternalWorkPackage([missing]), null);

  const invalid = approvedJob();
  invalid.result_json.implementation_proposal.candidate_sha = 'abc123';
  assert.equal(safeInternalWorkPackage([invalid]), null);
});

test('valid internal roadmap work is bounded, secret-redacted and pinned to an exact candidate sha', () => {
  const job = approvedJob();
  job.result_json.implementation_proposal.selected.text = 'Use token=supersecretvalue only as an example; never deploy production.';
  const work = safeInternalWorkPackage([job]);
  assert.ok(work);
  assert.equal(work.kind, 'MEL_INTERNAL_WORK_PACKAGE');
  assert.equal(work.job_id, 'internal-job-1');
  assert.equal(work.request_id, 'req-1');
  assert.equal(work.roadmap_id, 'GEN2-17');
  assert.equal(work.candidate_branch, 'candidate/augmentio-core');
  assert.equal(work.candidate_sha, CANDIDATE_SHA);
  assert.equal(work.production_deploy_allowed, false);
  assert.equal(work.providers_attempted, 2);
  assert.equal(work.inspected_files.length, 1);
  assert.equal(work.plan.includes('supersecretvalue'), false);
  assert.equal(work.plan.includes('[REDACTED]'), true);
});

test('plan redactor bounds output even when the model returns an oversized proposal', () => {
  const text = `prefix ${'x'.repeat(20000)} password=anothersecretvalue`;
  const redacted = redactPlanText(text);
  assert.ok(redacted.length <= 12000);
});

test('receipt-backed MAX2 plans never enter legacy public work even with valid Teacher approval',()=>{
 for(const marker of [
   {work_dag:{max2_authority:{schema:'mel.max2.dag-authority/v1'}}},
   {max2_local_journal:[{operationId:'local-proof'}]},
   {max2_provider_journal:[{receiptId:'provider-proof'}]},
   {bridge_preparation:{max2_receipt_proof:{schema:'mel.max2.bridge-publication/v1'}}}
 ]){
  const job=approvedJob();
  Object.assign(job.result_json,marker);
  assert.equal(safeInternalWorkPackage([job]),null);
 }
 const marked=approvedJob();
 marked.result_json.implementation_proposal.max2_receipt_proof={schema:'mel.max2.planning-publication/v1'};
 assert.equal(safeInternalWorkPackage([marked]),null);
});

test('MAX2_ONLY public Teacher surfaces never advertise legacy internal work packages',async()=>{
  const {maybeHandlePublicTeacherBridge}=await import('../src/teachers/public-teacher-api.js');
  const job=approvedJob();
  const env={MEL_AUTONOMY_ENGINE:'MAX2_ONLY'};
  const repository={list:async()=>[job]};
  for(const path of ['work','status','bridge.txt']){
    const response=await maybeHandlePublicTeacherBridge(new Request('https://mel.test/api/teacher/'+path),env,{repository});
    const body=JSON.parse(await response.text());
    if(path==='status')assert.equal(body.internal_work_package_ready,false);
    else{assert.equal(body.work,null);assert.equal(body.work_available,false);}
    assert.equal(body.mutation_allowed,false);
  }
  assert.ok(safeInternalWorkPackage([job]));
});
