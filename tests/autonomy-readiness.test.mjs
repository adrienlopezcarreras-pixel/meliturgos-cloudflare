import test from 'node:test';
import assert from 'node:assert/strict';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { getAutonomyReadiness } from '../src/evolution/autonomy-readiness.js';

function council(costB = 0, { sameProvider = false, missingProof = false, wrongPolicy = false, missingRole = false, missingSynthesis = false } = {}) {
  const respondingB = sameProvider ? 'workers-ai:a' : 'workers-ai:b';
  const provenance = id => ({
    provider_id:id,provider:'workers-ai',model:id,verified:true,added_cost:0,
    source:'fixture-verified-free-account',
    authorization:{
      approved:true,policy:wrongPolicy?'UNKNOWN':'MEL_ZERO_EURO_V1',
      authority:'fixture-owner',adapter_id:id,provider:'workers-ai',model:id,
    },
  });
  return {
    status: 'COMPLETE',
    phase: 'STATE_OF_PLAY_BEFORE_DEVELOPMENT',
    budget_policy:'ZERO_ADDED_COST_FAIL_CLOSED',
    responses: [
      { member: 'architecture-role', answer: { role:'ARCHITECTURE_REUSE', provider_id:'workers-ai:a', estimated_cost: 0, content: 'a' } },
      { member: 'security-role', answer: { role:'SECURITY_GOVERNANCE', provider_id:respondingB, estimated_cost: costB, content: 'b' } },
      { member: 'tests-role', answer: { role:'TESTS_EVIDENCE', provider_id:'workers-ai:a', estimated_cost: 0, content: 'tests' } },
      ...(!missingRole?[{ member: 'product-role', answer: { role:'PRODUCT_INTEGRATION', provider_id:respondingB, estimated_cost: 0, content:'product' } }]:[]),
    ],
    providers_succeeded: [...new Set(['workers-ai:a',respondingB])],
    zero_cost_provenance: missingProof ? [] : [...new Set(['workers-ai:a',respondingB])].map(provenance),
    required_roles_succeeded: missingRole
      ? ['ARCHITECTURE_REUSE','SECURITY_GOVERNANCE','TESTS_EVIDENCE']
      : ['ARCHITECTURE_REUSE','SECURITY_GOVERNANCE','TESTS_EVIDENCE','PRODUCT_INTEGRATION'],
    required_roles_missing: missingRole ? ['PRODUCT_INTEGRATION'] : [],
    all_required_roles_satisfied: !missingRole,
    critique_provenance:{all_required_roles_present:!missingRole},
    synthesis: missingSynthesis
      ? {status:'DEGRADED',coordinator:'MEL',text:''}
      : {status:'COMPLETE',coordinator:'MEL',text:'Fixture independent critique synthesis'},
  };
}

function workDagProof(targetJobId = 'ready-job') {
  return {
    status: 'VERIFIED',
    version: 4,
    target_job_id: targetJobId,
    runtime_fanout_cache_hit: false,
    schema: 'mel.autonomy-proof/work-dag-resume',
    proof_dag_status: 'COMPLETED',
    attempts_after_recovery: 2,
    candidate_branch_isolated: true,
    destructive_effects: false,
    production_touched: false,
    zero_added_cost_policy: 'ENFORCED_BY_AUGMENTIO_GOVERNOR',
    proof_dag_audit_events: ['WORK_NODE_RECOVERED_FOR_RETRY', 'WORK_DAG_COMPLETED'],
    verified_at: '2026-09-10T05:00:00Z',
    recovered_interrupted_node: true,
    providers_attempted: 2,
    provider_model_identities: [
      { provider: 'workers-ai', model: 'model-a' },
      { provider: 'workers-ai', model: 'model-b' },
    ],
    successful_candidates: 2,
    zero_added_cost_policy: 'ENFORCED_BY_AUGMENTIO_GOVERNOR',
  };
}

async function completeEvidenceRepository({ secondCost = 0, includeImplementation = true, requestedBy = 'mel-autonomy', sameProvider = false, missingProof = false, wrongPolicy = false, missingRole = false, missingSynthesis = false } = {}) {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const job = await repository.create({
    id: 'ready-job',
    requested_by: requestedBy,
    goal: 'prove autonomy',
    optional_context: { roadmap_id: 'MEL-WORK-01' },
  });
  await repository.update(job.id, {
    status: 'COMPLETED',
    candidate_branch: 'candidate/augmentio-core',
    plan_json: { preflight: { council: council(secondCost, { sameProvider, missingProof, wrongPolicy, missingRole, missingSynthesis }) } },
    result_json: {
      autonomy_proofs: { work_dag_resume: workDagProof() },
      teacher_bridge: {
        status: 'ANSWERED',
        reviewed_at: '2026-09-10T05:01:00Z',
        request: {
          request_id: 'runtime-request-1',
          candidate: {
            branch: 'candidate/augmentio-core',
            sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          },
          provenance: { source: 'MEL_RUNTIME_CRON' },
        },
        review: {
          request_id: 'runtime-request-1',
          verdict: 'APPROVE_PLAN',
          development_allowed: true,
        },
      },
      implementation_proposal: includeImplementation ? {
        status: 'READY',
        teacher_request_id: 'runtime-request-1',
        candidate_branch: 'candidate/augmentio-core',
        candidate_sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        created_at: '2026-09-10T05:01:30Z',
        inspected_files: [{ path: 'src/evolution/autonomy-runtime.js', sha: 'source' }],
        providers_attempted: ['workers-ai:a', 'workers-ai:b'],
        selected: { model: 'a', provider: 'workers-ai', text: 'bounded plan' },
        production_touched: false,
        candidate_write_performed: false,
      } : null,
      autonomy_completion: {
        status: 'VERIFIED',
        request_id: 'runtime-request-1',
        candidate_sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        candidate_branch: 'candidate/augmentio-core',
        completed_at: '2026-09-10T05:02:00Z',
        ci: {
          verified: true,
          workflow: 'full-candidate-ci',
          run_id: 4242,
          head_sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          head_branch: 'candidate/augmentio-core',
          conclusion: 'success',
        },
      },
    },
  });
  return repository;
}

test('readiness is fail-closed when runtime evidence is absent', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const state = await getAutonomyReadiness({ repository });
  assert.equal(state.self_development_ready, false);
  assert.equal(state.status, 'BUILDING_AUTONOMY');
  assert.equal(state.version, 4);
  assert.deepEqual(state.gates, {
    runtime_work_dag_resume: false,
    runtime_teacher_round_trip: false,
    mel_multi_ai_implementation_plan: false,
    ci_verified_candidate_completion: false,
    coherent_single_job_loop: false,
  });
  assert.ok(state.blockers.includes('GENERAL_WORK_DAG_RESUME_NOT_VERIFIED'));
  assert.ok(state.blockers.includes('COHERENT_SINGLE_JOB_AUTONOMOUS_LOOP_NOT_PROVEN'));
});

test('a correlated autonomous loop proves readiness without Council', async () => {
  const repository = await completeEvidenceRepository();
  await repository.update('ready-job', { plan_json: {} });
  const state = await getAutonomyReadiness({ repository });
  assert.equal(state.self_development_ready, true);
  assert.equal(state.status, 'SELF_DEVELOPMENT_READY');
  assert.deepEqual(state.blockers, []);
  assert.equal('live_council_zero_cost' in state.gates, false);
  assert.equal(state.gates.runtime_work_dag_resume, true);
  assert.equal(state.gates.runtime_teacher_round_trip, true);
  assert.equal(state.gates.mel_multi_ai_implementation_plan, true);
  assert.equal(state.gates.ci_verified_candidate_completion, true);
  assert.equal(state.gates.coherent_single_job_loop, true);
  assert.equal(state.evidence.runtime_teacher_round_trip.request_id, 'runtime-request-1');
  assert.equal(state.evidence.mel_multi_ai_implementation_plan.request_id, 'runtime-request-1');
  assert.equal(state.evidence.ci_verified_candidate_completion.ci_run_id, 4242);
  assert.equal(state.evidence.coherent_single_job_loop.job_id, 'ready-job');
  assert.equal(state.evidence.coherent_single_job_loop.requested_by, 'mel-autonomy');
  assert.equal(state.evidence.coherent_single_job_loop.implementation_base_sha, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(state.evidence.coherent_single_job_loop.candidate_sha, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(state.evidence.coherent_single_job_loop.full_loop_correlated, true);
});

test('owner-chat loop can prove capabilities but cannot prove independent self-development', async () => {
  const repository = await completeEvidenceRepository({ requestedBy: 'owner-chat' });
  const state = await getAutonomyReadiness({ repository });
  assert.equal(state.gates.runtime_work_dag_resume, true);
  assert.equal(state.gates.runtime_teacher_round_trip, true);
  assert.equal(state.gates.mel_multi_ai_implementation_plan, true);
  assert.equal(state.gates.ci_verified_candidate_completion, true);
  assert.equal(state.gates.coherent_single_job_loop, false);
  assert.equal(state.self_development_ready, false);
  assert.ok(state.blockers.includes('COHERENT_SINGLE_JOB_AUTONOMOUS_LOOP_NOT_PROVEN'));
});

test('proofs spread across different jobs cannot falsely declare self-development ready', async () => {
  const repository = await completeEvidenceRepository();
  const readyJob = await repository.get('ready-job');
  await repository.update('ready-job', {
    result_json: { ...readyJob.result_json, autonomy_proofs: {} },
  });
  const split = await repository.create({
    id: 'split-work-proof',
    requested_by: 'mel-autonomy',
    goal: 'only prove work resume',
    optional_context: { roadmap_id: 'MEL-WORK-02' },
  });
  await repository.update(split.id, {
    status: 'COMPLETED',
    result_json: { autonomy_proofs: { work_dag_resume: workDagProof(split.id) } },
  });

  const state = await getAutonomyReadiness({ repository });
  assert.equal(state.gates.runtime_work_dag_resume, true);
  assert.equal(state.gates.runtime_teacher_round_trip, true);
  assert.equal(state.gates.mel_multi_ai_implementation_plan, true);
  assert.equal(state.gates.ci_verified_candidate_completion, true);
  assert.equal(state.gates.coherent_single_job_loop, false);
  assert.equal(state.self_development_ready, false);
  assert.ok(state.blockers.includes('COHERENT_SINGLE_JOB_AUTONOMOUS_LOOP_NOT_PROVEN'));
});

test('CI completion alone cannot substitute for MEL doing the approved implementation planning work', async () => {
  const repository = await completeEvidenceRepository({ includeImplementation: false });
  const state = await getAutonomyReadiness({ repository });
  assert.equal(state.self_development_ready, false);
  assert.equal(state.gates.mel_multi_ai_implementation_plan, false);
  assert.equal(state.gates.ci_verified_candidate_completion, false, 'completion is correlated to the implementation proposal too');
  assert.equal(state.gates.coherent_single_job_loop, false);
  assert.ok(state.blockers.includes('MEL_APPROVED_IMPLEMENTATION_PLAN_NOT_PROVEN'));
});

test('historical Council data cannot substitute for missing independent runtime evidence', async () => {
  for (const options of [{}, {secondCost: null}, {sameProvider:true}, {missingProof:true}, {wrongPolicy:true}, {missingRole:true}, {missingSynthesis:true}]) {
    const repository = await completeEvidenceRepository(options);
    const job = await repository.get('ready-job');
    await repository.update(job.id, { result_json: { ...job.result_json, autonomy_proofs: {} } });
    const state = await getAutonomyReadiness({ repository });
    assert.equal(state.gates.runtime_work_dag_resume, false);
    assert.equal(state.gates.coherent_single_job_loop, false);
    assert.equal(state.self_development_ready, false);
    assert.ok(state.blockers.includes('GENERAL_WORK_DAG_RESUME_NOT_VERIFIED'));
  }
});

test('Council cannot replace missing zero-cost Work DAG governance', async () => {
  for (const policy of [undefined, 'SELF_REPORTED']) {
    const repository = await completeEvidenceRepository();
    const job = await repository.get('ready-job');
    const result = structuredClone(job.result_json);
    result.autonomy_proofs.work_dag_resume.zero_added_cost_policy = policy;
    await repository.update(job.id, { result_json: result });
    const state = await getAutonomyReadiness({ repository });
    assert.equal(state.gates.runtime_work_dag_resume, false);
    assert.equal(state.gates.coherent_single_job_loop, false);
    assert.equal(state.self_development_ready, false);
  }
});

test('autonomous readiness rejects mismatched CI identity even when VERIFIED is asserted', async () => {
  const tamperCases = [
    completion => { completion.ci.head_sha = 'c'.repeat(40); },
    completion => { completion.ci.head_branch = 'candidate/different'; },
    completion => { completion.candidate_sha = 'c'.repeat(40); },
    completion => { completion.candidate_branch = 'candidate/different'; },
    completion => { completion.ci.run_id = 0; },
    completion => { completion.ci.run_id = '4242'; },
    completion => { delete completion.ci.head_sha; },
    completion => { delete completion.ci.head_branch; },
    completion => { delete completion.candidate_sha; },
    completion => { delete completion.candidate_branch; },
    completion => { completion.ci.run_id = Number.MAX_SAFE_INTEGER + 1; },
  ];
  for (const mutate of tamperCases) {
    const repository = await completeEvidenceRepository();
    const job = await repository.get('ready-job');
    const result = structuredClone(job.result_json);
    mutate(result.autonomy_completion);
    await repository.update('ready-job', { result_json: result });
    const readiness = await getAutonomyReadiness({ repository });
    assert.equal(readiness.gates.ci_verified_candidate_completion, false);
    assert.equal(readiness.gates.coherent_single_job_loop, false);
    assert.equal(readiness.self_development_ready, false);
    assert.ok(readiness.blockers.includes('CI_VERIFIED_AUTONOMOUS_COMPLETION_NOT_PROVEN'));
  }
});

test('failed, cancelled and nonterminal jobs cannot certify autonomous completion', async () => {
  for (const status of ['FAILED', 'CANCELLED', 'QUEUED', 'CLAIMED', 'READY_FOR_REVIEW']) {
    const repository = await completeEvidenceRepository();
    await repository.update('ready-job', { status });
    const state = await getAutonomyReadiness({ repository });
    assert.equal(state.gates.ci_verified_candidate_completion, false, status);
    assert.equal(state.gates.coherent_single_job_loop, false, status);
    assert.equal(state.self_development_ready, false, status);
    assert.ok(state.blockers.includes('CI_VERIFIED_AUTONOMOUS_COMPLETION_NOT_PROVEN'), status);
  }
});

test('committed job with all independent evidence may prove readiness', async () => {
  const repository = await completeEvidenceRepository();
  await repository.update('ready-job', { status: 'COMMITTED' });
  const state = await getAutonomyReadiness({ repository });
  assert.equal(state.gates.ci_verified_candidate_completion, true);
  assert.equal(state.self_development_ready, true);
});

test('work DAG evidence rejects NaN, infinite, fractional and impossible provider totals', async () => {
  const variants = [
    { providers_attempted: 'not-a-number' },
    { providers_attempted: '2' },
    { providers_attempted: Infinity },
    { providers_attempted: 2.5 },
    { providers_attempted: 1 },
    { successful_candidates: 0 },
    { successful_candidates: '1' },
    { successful_candidates: NaN },
    { successful_candidates: Infinity },
    { successful_candidates: 3 },
    { successful_candidates: 1.2 },
  ];
  for (const values of variants) {
    const repository = await completeEvidenceRepository();
    const job = await repository.get('ready-job');
    const result = structuredClone(job.result_json);
    Object.assign(result.autonomy_proofs.work_dag_resume, values);
    await repository.update('ready-job', { result_json: result });
    const readiness = await getAutonomyReadiness({ repository });
    assert.equal(readiness.gates.runtime_work_dag_resume, false, JSON.stringify(values));
    assert.equal(readiness.gates.coherent_single_job_loop, false, JSON.stringify(values));
    assert.equal(readiness.self_development_ready, false, JSON.stringify(values));
  }
});

test('MEL autonomy readiness rejects Work DAG proof owned by a different job', async () => {
  const repository = await completeEvidenceRepository();
  const job = await repository.get('ready-job');
  const result = structuredClone(job.result_json);
  result.autonomy_proofs.work_dag_resume.target_job_id = 'another-autonomy-job';
  await repository.update(job.id, { result_json: result });
  const state = await getAutonomyReadiness({ repository });
  assert.equal(state.gates.runtime_work_dag_resume, false);
  assert.equal(state.gates.coherent_single_job_loop, false);
  assert.equal(state.self_development_ready, false);

  result.autonomy_proofs.work_dag_resume.target_job_id = job.id;
  await repository.update(job.id, { result_json: result });
  const valid = await getAutonomyReadiness({ repository });
  assert.equal(valid.gates.runtime_work_dag_resume, true);
  assert.equal(valid.gates.coherent_single_job_loop, true);
  assert.equal(valid.self_development_ready, true);
});

test('retired Council responses do not affect independent autonomy proofs', async () => {
  for (const content of ['', ' \t ', null]) {
    const repository = await completeEvidenceRepository();
    const job = await repository.get('ready-job');
    const plan = structuredClone(job.plan_json);
    plan.preflight.council.responses[1].answer.content = content;
    // Leave status, provider IDs, budget provenance and success lists forged
    // as COMPLETE to prove they cannot substitute for the missing AI response.
    await repository.update(job.id, { plan_json: plan });
    const readiness = await getAutonomyReadiness({ repository });
    assert.equal(readiness.gates.coherent_single_job_loop, true, String(content));
    assert.equal(readiness.self_development_ready, true, String(content));
    assert.equal('live_council_zero_cost' in readiness.evidence, false);
  }
});

test('duplicate planning provider attempts cannot prove autonomous implementation readiness', async () => {
  for (const attempts of [
    ['workers-ai:a', 'workers-ai:a'],
    ['workers-ai:a', ''],
    ['workers-ai:a', ' workers-ai:b '],
  ]) {
    const repository = await completeEvidenceRepository();
    const job = await repository.get('ready-job');
    const result = structuredClone(job.result_json);
    result.implementation_proposal.providers_attempted = attempts;
    await repository.update(job.id, { result_json: result });
    const state = await getAutonomyReadiness({ repository });
    assert.equal(state.gates.mel_multi_ai_implementation_plan, false, JSON.stringify(attempts));
    assert.equal(state.gates.coherent_single_job_loop, false, JSON.stringify(attempts));
    assert.equal(state.self_development_ready, false, JSON.stringify(attempts));
  }
});

test('MEL self-development readiness cannot reuse legacy or cached multi-AI evidence', async () => {
  for (const changes of [{ version: 3 }, { runtime_fanout_cache_hit: true },
    { runtime_fanout_cache_hit: undefined }]) {
    const repository = await completeEvidenceRepository();
    const job = await repository.get('ready-job');
    const result = structuredClone(job.result_json);
    Object.assign(result.autonomy_proofs.work_dag_resume, changes);
    await repository.update(job.id, { result_json: result });
    const state = await getAutonomyReadiness({ repository });
    assert.equal(state.gates.runtime_work_dag_resume, false, JSON.stringify(changes));
    assert.equal(state.self_development_ready, false, JSON.stringify(changes));
  }
});


test('implementation readiness requires exact Teacher-approved candidate SHA and branch', async () => {
  for (const change of [
    result => { result.implementation_proposal.candidate_sha = ''; },
    result => { result.implementation_proposal.candidate_sha = 'not-a-sha'; },
    result => { result.implementation_proposal.candidate_sha = 'cccccccccccccccccccccccccccccccccccccccc'; },
    result => { result.teacher_bridge.request.candidate.sha = 'cccccccccccccccccccccccccccccccccccccccc'; },
    result => { result.teacher_bridge.request.candidate.branch = 'candidate/unapproved'; },
    result => { delete result.teacher_bridge.request.candidate; },
    result => { result.teacher_bridge.review.request_id = 'different-request'; },
  ]) {
    const repository = await completeEvidenceRepository();
    const job = await repository.get('ready-job');
    const result = structuredClone(job.result_json);
    change(result);
    await repository.update(job.id, { result_json: result });
    const readiness = await getAutonomyReadiness({ repository });
    assert.equal(readiness.gates.mel_multi_ai_implementation_plan, false);
    assert.equal(readiness.gates.coherent_single_job_loop, false);
    assert.equal(readiness.self_development_ready, false);
  }
});

test('implementation readiness rejects a candidate branch different from the owning job', async () => {
  const repository = await completeEvidenceRepository();
  await repository.update('ready-job', { candidate_branch: 'candidate/another-branch' });
  const readiness = await getAutonomyReadiness({ repository });
  assert.equal(readiness.gates.mel_multi_ai_implementation_plan, false);
  assert.equal(readiness.self_development_ready, false);
});

test('autonomous completion gate cannot use another candidate branch even if CI proof agrees with itself', async () => {
  for (const change of [
    job => { job.candidate_branch = 'candidate/different-job-branch'; },
    job => { job.result_json.implementation_proposal.candidate_branch = 'candidate/unapproved'; },
    job => {
      job.result_json.autonomy_completion.candidate_branch = 'candidate/different';
      job.result_json.autonomy_completion.ci.head_branch = 'candidate/different';
    },
  ]) {
    const repository = await completeEvidenceRepository();
    const job = await repository.get('ready-job');
    const changed = structuredClone(job);
    change(changed);
    await repository.update(job.id, {
      candidate_branch: changed.candidate_branch,
      result_json: changed.result_json,
    });
    const readiness = await getAutonomyReadiness({ repository });
    assert.equal(readiness.gates.ci_verified_candidate_completion, false);
    assert.equal(readiness.gates.coherent_single_job_loop, false);
    assert.equal(readiness.self_development_ready, false);
  }
});

test('a revoked or uncorrelated Teacher review cannot certify verified CI completion', async () => {
  for (const change of [
    bridge => { bridge.status = 'PENDING'; },
    bridge => { bridge.review.request_id = 'another-Teacher-review'; },
    bridge => { bridge.review.verdict = 'REJECT'; bridge.review.development_allowed = false; },
    bridge => { bridge.review.development_allowed = false; },
  ]) {
    const repository = await completeEvidenceRepository();
    const job = await repository.get('ready-job');
    const result = structuredClone(job.result_json);
    change(result.teacher_bridge);
    await repository.update(job.id, { result_json: result });
    const readiness = await getAutonomyReadiness({ repository });
    assert.equal(readiness.gates.ci_verified_candidate_completion, false);
    assert.equal(readiness.gates.coherent_single_job_loop, false);
    assert.equal(readiness.self_development_ready, false);
  }
});

// MEL-MANIFEST-01: computed priority ledger.
test('manifest priorities are computed from proofs, business indicators stay report data and absent hardware stays external', async () => {
  const { manifest01FoundationPrerequisites, MANIFEST_01_FOUNDATION } = await import('../src/roadmap/manifest-01-acceptance.js');
  const roadmap = MANIFEST_01_FOUNDATION.map(row => ({ id: row.roadmap_id, status: 'PLANNED',
    ...(row.priority === 4 ? { external_acceptance: { status: 'BLOCKED_HUMAN' } } : {}) }));
  const indicators = ['revenu', 'clients', 'missions', 'disponibilité', 'satisfaction', 'sixième'].map((id, value) => ({ id, value }));
  const report = manifest01FoundationPrerequisites(roadmap, {
    verifiedIds: ['MEL-FOUNDER-01', 'MEL-FOUNDER-04', 'MEL-FOUNDER-06'], businessIndicators: indicators });
  assert.deepEqual(report.priorities.map(row => row.roadmap_id), MANIFEST_01_FOUNDATION.map(row => row.roadmap_id), 'only active founder priorities');
  assert.equal(report.required_count, 4);
  assert.equal(report.blocking_required_count, 3);
  assert.ok(!report.priorities.some(row=>row.roadmap_id==='MEL-FOUNDER-04'));
  assert.equal(report.business_indicators.length, 5);
  assert.ok(report.business_indicators.every(row => row.kind === 'REPORT_DATA'));
  assert.ok(!report.priorities.some(row => indicators.some(indicator => indicator.id === row.roadmap_id)), 'an indicator is never a priority');
  const byId = Object.fromEntries(report.priorities.map(row => [row.roadmap_id, row]));
  assert.equal(byId['MEL-FOUNDER-01'].verified, true, 'computed from the accepted receipt');
  assert.equal(byId['MEL-FOUNDER-02'].verified, false);
  assert.equal(byId['MEL-FOUNDER-06'].verified, false, 'a software receipt never certifies absent hardware');
  assert.equal(byId['MEL-FOUNDER-06'].reason, 'PHYSICAL_DEVICE_PROOF_REQUIRED');
  assert.equal(byId['MEL-FOUNDER-06'].blocking, false);
  assert.deepEqual(report.blocking_pending.map(row => row.roadmap_id), ['MEL-FOUNDER-02', 'MEL-FOUNDER-03']);
});

test('missing, duplicate or regressed priorities cannot be closed by an older receipt',async()=>{
  const {manifest01FoundationPrerequisites:report,MANIFEST_01_FOUNDATION:rows}=await import('../src/roadmap/manifest-01-acceptance.js');
  const verifiedIds=rows.map(r=>r.roadmap_id);
  const items=verifiedIds.map(id=>({id,status:'DONE_VERIFIED',external_acceptance:{status:'DONE_VERIFIED'}}));
  for(const changed of [items.slice(1),[...items,items[0]],...['REGRESSED','BLOCKED_EXTERNAL','BLOCKED_HUMAN','UNMEASURED'].map(status=>[{...items[0],status},...items.slice(1)])]){
    const summary=report(changed,{verifiedIds});
    assert.equal(summary.all_verified,false);
    assert.equal(summary.ready,false);
    assert.equal(summary.verified_count,3);
    assert.equal(summary.priorities[0].acceptance_source,null);
  }
  assert.equal(report(items,{verifiedIds}).priorities.at(-1).acceptance_source,'EXTERNAL_ACCEPTANCE');
});
