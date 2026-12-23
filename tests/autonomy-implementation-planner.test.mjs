import test from 'node:test';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import assert from 'node:assert/strict';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { prepareApprovedImplementationProposal, inspectionGoalTerms } from '../src/evolution/autonomy-implementation-planner.js';
import { standardRegistry } from '../src/models/ModelRegistry.js';
import {max2ContextualTeacherReply,installSyntheticContextPreflight} from './helpers/max2-context-evidence.mjs';

const HEAD_SHA = '1111111111111111111111111111111111111111';
const NEW_HEAD_SHA = '2222222222222222222222222222222222222222';

function fixture({ headSequence = [HEAD_SHA], headUnavailable = false, db = null } = {}) {
  const repository = new D1DevJobRepository(db, { memoryStore: new Map() });
  const aiCalls = [];
  let headReads = 0;
  const env = {
    // All inference here is mocked. Supply model-bound synthetic evidence
    // rather than depending on the npm test runner's Node-only override.
    MEL_WORKERS_AI_ZERO_COST_PROOF_JSON: max2ZeroCostFixture(Date.now(), standardRegistry.list().filter(m => m.provider === 'workers-ai' && m.enabled !== false).map(m => m.model_id || m.id)),
    MEL_GITHUB_REPOSITORY: 'owner/repo',
    MEL_GITHUB_BRANCH: 'candidate/augmentio-core',
    MEL_TEACHER_BRANCH: 'candidate/augmentio-core',
    AI: {
      async run(model) {
        aiCalls.push(model);
        return { response: `FICHIERS: src/evolution/autonomy-runtime.js\nCHANGEMENTS: minimal ${model}\nREUTILISATION: étendre autonomy-runtime.js; ne pas créer de second orchestrateur\nTESTS: node --test\nRISQUES: faibles\nROLLBACK: revert\nCRITERES_DE_FIN: CI verte` };
      },
    },
  };
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('/commits/candidate%2Faugmentio-core')) {
      if (headUnavailable) return new Response('head unavailable', { status: 503 });
      const sha = headSequence[Math.min(headReads, headSequence.length - 1)];
      headReads += 1;
      return Response.json({ sha });
    }
    if (target.startsWith('https://api.github.com/')) return new Response('rate limited', { status: 403 });
    if (target.startsWith('https://raw.githubusercontent.com/')) {
      return new Response('export function candidateRuntime(){ return true; }\n// MEL-WORK-01\n', { status: 200, headers: { etag: 'source-etag' } });
    }
    return new Response('not found', { status: 404 });
  };
  return { repository, env, aiCalls, fetchImpl, getHeadReads: () => headReads };
}

async function approvedJob(repository, { includeCandidateSha = true, candidateBranch = 'candidate/augmentio-core' } = {}) {
  const job = await repository.create({
    id: 'approved-planning-job',
    requested_by: 'mel-autonomy',
    goal: '[MEL-WORK-01] implement resumable work',
    optional_context: { roadmap_id: 'MEL-WORK-01', priority: 'P0' },
  });
  const request = { request_id: 'approved-request', provenance: { source: 'MEL_RUNTIME_CRON' } };
  if (includeCandidateSha) request.candidate = { branch: candidateBranch, sha: HEAD_SHA };
  await repository.update(job.id, {
    status: 'TEACHER_APPROVED',
    plan_json: {
      preflight: {
        council: {
          status: 'COMPLETE', phase: 'STATE_OF_PLAY_BEFORE_DEVELOPMENT',
          responses: [
            { member: 'workers-ai:a', answer: { estimated_cost: 0 } },
            { member: 'workers-ai:b', answer: { estimated_cost: 0 } },
          ],
        },
      },
    },
    result_json: {
      teacher_bridge: {
        status: 'ANSWERED',
        evidence: {
          inspection_files: ['src/evolution/autonomy-runtime.js', 'src/work/work-dag.js'],
          ...(includeCandidateSha ? { candidate_sha: HEAD_SHA } : {}),
        },
        request,
        review: { request_id: 'approved-request', verdict: 'APPROVE_PLAN', development_allowed: true, feedback: 'Keep the diff small.' },
      },
    },
  });
  return repository.get(job.id);
}

test('after Teacher approval MEL independently builds and persists a bounded multi-AI implementation proposal', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  const proposal = await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl });
  assert.equal(proposal.status, 'READY');
  assert.equal(proposal.version, 2);
  assert.equal(proposal.teacher_request_id, 'approved-request');
  assert.equal(proposal.candidate_branch, 'candidate/augmentio-core');
  assert.equal(proposal.candidate_sha, HEAD_SHA);
  assert.ok(proposal.inspected_files.length >= 1);
  assert.ok(proposal.providers_attempted.length >= 2);
  assert.ok(f.aiCalls.length >= 2);
  assert.match(proposal.selected.text, /FICHIERS:/);
  assert.match(proposal.selected.text, /REUTILISATION:/);
  assert.equal(proposal.production_touched, false);
  assert.equal(proposal.candidate_write_performed, false);
  assert.equal(proposal.consolidation.policy, 'SINGLE_CANONICAL_CANDIDATE');
  assert.equal(proposal.consolidation.canonical_branch, 'candidate/augmentio-core');
  assert.equal(proposal.consolidation.alternate_candidate_allowed, false);
  assert.equal(proposal.consolidation.duplicate_module_allowed, false);
  assert.ok(proposal.consolidation.reuse_search.searched_files >= 1);
  assert.ok(f.getHeadReads() >= 2);
  const stored = await f.repository.get(job.id);
  assert.equal(stored.status, 'TEACHER_APPROVED');
  assert.equal(stored.result_json.implementation_proposal.status, 'READY');
  assert.equal(stored.result_json.implementation_proposal.candidate_sha, HEAD_SHA);
});

test('approved implementation proposal is reused only after revalidating the exact Teacher-approved candidate head', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl });
  const calls = f.aiCalls.length;
  const headReads = f.getHeadReads();
  const current = await f.repository.get(job.id);
  const reused = await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job: current, fetchImpl: f.fetchImpl });
  assert.equal(reused.reused, true);
  assert.equal(reused.candidate_sha, HEAD_SHA);
  assert.equal(f.aiCalls.length, calls);
  assert.equal(f.getHeadReads(), headReads + 1);
});

test('planner fails closed when candidate branch advances after Teacher approval', async () => {
  const f = fixture({ headSequence: [HEAD_SHA, HEAD_SHA, NEW_HEAD_SHA] });
  const job = await approvedJob(f.repository);
  const initial = await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl });
  assert.equal(initial.candidate_sha, HEAD_SHA);
  const firstCalls = f.aiCalls.length;

  await assert.rejects(
    async () => prepareApprovedImplementationProposal({
      env: f.env,
      repository: f.repository,
      job: await f.repository.get(job.id),
      fetchImpl: f.fetchImpl,
    }),
    (error) => error?.code === 'TEACHER_APPROVAL_CANDIDATE_SHA_STALE',
  );
  assert.equal(f.aiCalls.length, firstCalls, 'stale Teacher approval must not invoke implementation models');
});

test('persisted READY proposal cannot bypass a revoked or mismatched Teacher approval', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl });
  const current = await f.repository.get(job.id);
  await f.repository.update(job.id, {
    status: 'WAITING_TEACHER',
    result_json: current.result_json,
  });
  const headReads = f.getHeadReads();
  const revokedJob = await f.repository.get(job.id);
  await assert.rejects(
    () => prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job: revokedJob, fetchImpl: f.fetchImpl }),
    (error) => error?.code === 'TEACHER_APPROVAL_REQUIRED',
  );
  assert.equal(f.getHeadReads(), headReads);
});

test('legacy READY proposal without consolidation metadata is regenerated instead of being reused', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  const current = await f.repository.get(job.id);
  await f.repository.update(job.id, {
    result_json: {
      ...current.result_json,
      implementation_proposal: {
        status: 'READY', teacher_request_id: 'approved-request', candidate_branch: 'candidate/augmentio-core', candidate_sha: HEAD_SHA,
        selected: { text: 'stale legacy proposal' }, providers_attempted: ['workers-ai:a', 'workers-ai:b'],
      },
    },
  });
  const refreshed = await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job: await f.repository.get(job.id), fetchImpl: f.fetchImpl });
  assert.notEqual(refreshed.reused, true);
  assert.equal(refreshed.candidate_sha, HEAD_SHA);
  assert.equal(refreshed.consolidation.policy, 'SINGLE_CANONICAL_CANDIDATE');
  assert.ok(f.aiCalls.length >= 2);
});

test('a Gmail goal is replanned when the stored inspection never covered that capability', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  await f.repository.update(job.id, { goal: '[MEL-FOUNDER-01] Prouver une lecture Gmail, Agenda et Drive' });
  const current = await f.repository.get(job.id);
  await f.repository.update(job.id, {
    result_json: {
      ...current.result_json,
      implementation_proposal: {
        status: 'READY',
        teacher_request_id: 'approved-request',
        candidate_branch: 'candidate/augmentio-core',
        candidate_sha: HEAD_SHA,
        providers_attempted: ['workers-ai:a', 'workers-ai:b'],
        consolidation: { policy: 'SINGLE_CANONICAL_CANDIDATE', canonical_branch: 'candidate/augmentio-core' },
        inspection: { goal_terms: [] },
        selected: { provider: 'workers-ai', model: 'old', text: 'FICHIERS: src/roadmap/master-roadmap.js' },
      },
    },
  });
  const refreshed = await prepareApprovedImplementationProposal({
    env: f.env,
    repository: f.repository,
    job: await f.repository.get(job.id),
    fetchImpl: f.fetchImpl,
  });
  assert.notEqual(refreshed.reused, true);
  assert.deepEqual(refreshed.inspection.goal_terms, ['gmail', 'calendar', 'drive']);
});

test('planner continues from the exact Teacher-approved SHA when branch head APIs are temporarily unavailable', async () => {
  const f = fixture({ headUnavailable: true });
  const job = await approvedJob(f.repository);
  const proposal = await prepareApprovedImplementationProposal({
    env: f.env,
    repository: f.repository,
    job,
    fetchImpl: f.fetchImpl,
  });
  assert.equal(proposal.status, 'READY');
  assert.equal(proposal.candidate_sha, HEAD_SHA);
  assert.ok(proposal.inspected_files.length >= 1);
  assert.ok(f.aiCalls.length >= 2);
  assert.equal(f.getHeadReads(), 0);
});

test('planner fails closed if candidate head moves during code inspection', async () => {
  const f = fixture({ headSequence: [HEAD_SHA, NEW_HEAD_SHA] });
  const job = await approvedJob(f.repository);
  await assert.rejects(
    () => prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl }),
    (error) => error?.code === 'CANDIDATE_HEAD_CHANGED_DURING_INSPECTION',
  );
  assert.equal(f.aiCalls.length, 0);
});

test('planner rejects a legacy approval that is not bound to an exact candidate SHA', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository, { includeCandidateSha: false });
  await assert.rejects(
    () => prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl }),
    (error) => error?.code === 'TEACHER_APPROVAL_CANDIDATE_SHA_REQUIRED',
  );
  assert.equal(f.aiCalls.length, 0);
  assert.equal(f.getHeadReads(), 0);
});

test('planner refuses divergent configured candidate branches before reading code or invoking models', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  f.env.MEL_GITHUB_BRANCH = 'candidate/mel-clean-autonomy';
  await assert.rejects(
    () => prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl }),
    (error) => error?.code === 'AUTONOMY_CANDIDATE_BRANCH_DIVERGENCE',
  );
  assert.equal(f.aiCalls.length, 0);
  assert.equal(f.getHeadReads(), 0);
});

test('planner refuses a Teacher approval for another candidate branch', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository, { candidateBranch: 'candidate/other-version' });
  await assert.rejects(
    () => prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl }),
    (error) => error?.code === 'TEACHER_APPROVAL_CANDIDATE_BRANCH_MISMATCH',
  );
  assert.equal(f.aiCalls.length, 0);
  assert.equal(f.getHeadReads(), 0);
});

test('planner selects a lower-ranked quality-compliant candidate when the top answer is incomplete', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  let call = 0;
  f.env.AI.run = async (model) => {
    f.aiCalls.push(model);
    call += 1;
    if (call === 1) {
      return { response: 'FICHIERS: x\nCHANGEMENTS: y\nTESTS: z\nRISQUES: faibles\nROLLBACK: revert\nCRITERES_DE_FIN: CI verte' };
    }
    return { response: 'FICHIERS: src/evolution/autonomy-runtime.js\nCHANGEMENTS: minimal\nREUTILISATION: étendre l’existant\nTESTS: node --test\nRISQUES: faibles\nROLLBACK: revert\nCRITERES_DE_FIN: CI verte' };
  };
  const proposal = await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl });
  assert.equal(proposal.status, 'READY');
  assert.match(proposal.selected.text, /REUTILISATION:/);
  assert.equal(f.aiCalls.length, 2);
});

test('planner runs a bounded repair pass when every initial multi-AI candidate misses the quality contract', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  let call = 0;
  f.env.AI.run = async (model) => {
    f.aiCalls.push(model);
    call += 1;
    if (call <= 2) {
      return { response: 'FICHIERS: x\nCHANGEMENTS: y\nTESTS: z\nRISQUES: faibles\nROLLBACK: revert\nCRITERES_DE_FIN: CI verte' };
    }
    return { response: 'FICHIERS: src/evolution/autonomy-runtime.js\nCHANGEMENTS: minimal\nREUTILISATION: étendre l’existant\nTESTS: node --test\nRISQUES: faibles\nROLLBACK: revert\nCRITERES_DE_FIN: CI verte' };
  };
  const proposal = await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl });
  assert.equal(proposal.status, 'READY');
  assert.equal(proposal.consolidation.quality_repair_attempted, true);
  assert.match(proposal.selected.text, /REUTILISATION:/);
  assert.ok(f.aiCalls.length >= 3);
});

test('planner deterministically completes missing governance sections after bounded AI repair attempts', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  f.env.AI.run = async (model) => {
    f.aiCalls.push(model);
    return { response: 'FICHIERS: x\nCHANGEMENTS: y\nTESTS: z\nRISQUES: faibles\nROLLBACK: revert\nCRITERES_DE_FIN: CI verte' };
  };
  const proposal = await prepareApprovedImplementationProposal({
    env: f.env,
    repository: f.repository,
    job,
    fetchImpl: f.fetchImpl,
  });
  assert.equal(proposal.status, 'READY');
  assert.equal(proposal.consolidation.quality_repair_attempted, true);
  assert.equal(proposal.consolidation.quality_scaffold_applied, true);
  assert.equal(proposal.selected.provider, 'mel');
  assert.equal(proposal.selected.model, 'deterministic-quality-scaffold-v1');
  assert.match(proposal.selected.text, /REUTILISATION:/);
  assert.match(proposal.selected.text, /ROLLBACK:\s*revert/i);
  assert.match(proposal.selected.text, /CRITERES_DE_FIN:\s*CI verte/i);
});

test('planner refuses work without an exact correlated Teacher approval', async () => {
  const f = fixture();
  const job = await f.repository.create({ id: 'not-approved', requested_by: 'mel-autonomy', goal: 'x' });
  await assert.rejects(
    () => prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl }),
    (error) => error?.code === 'TEACHER_APPROVAL_REQUIRED',
  );
});

test('GPT6: Teacher-approved self-audit repair uses source evidence without inventing a roadmap entry', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  const contextual = await f.repository.update(job.id, {
    goal: '[MEL-SELF-AUDIT] Corriger une anomalie détectée automatiquement',
    optional_context: {
      source: 'self-audit-supervisor',
      priority: 'P0',
      roadmap_id: null,
      inspection_queries: ['lora-heartbeat'],
    },
  });
  const proposal = await prepareApprovedImplementationProposal({
    env: f.env, repository: f.repository, job: contextual, fetchImpl: f.fetchImpl,
  });
  assert.equal(proposal.status, 'READY');
  assert.equal(proposal.roadmap_id, null, 'source-based repair must not masquerade as a roadmap item');
  assert.equal(proposal.consolidation.reuse_search.query, 'self-audit-supervisor');
  assert.ok(proposal.inspected_files.some(file => file.path === 'src/diagnostics/self-audit-supervisor.js'));
  assert.equal(proposal.candidate_sha, HEAD_SHA);
  assert.equal(proposal.teacher_request_id, 'approved-request');
  assert.ok(f.aiCalls.length >= 2);
});

test('GPT6: unrelated non-roadmap jobs are still rejected after Teacher approval', async () => {
  const f = fixture();
  const job = await approvedJob(f.repository);
  const unrelated = await f.repository.update(job.id, {
    optional_context: { source: 'ecosystem-watch', roadmap_id: null },
  });
  await assert.rejects(
    () => prepareApprovedImplementationProposal({
      env: f.env, repository: f.repository, job: unrelated, fetchImpl: f.fetchImpl,
    }),
    error => error?.code === 'IMPLEMENTATION_ROADMAP_ID_REQUIRED',
  );
  assert.equal(f.aiCalls.length, 0);
});

test('GPT6: unsupported no-code verdict for FOUNDER lease persistence is repaired into implementation', async () => {
  const f = fixture();
  const bad = 'DECISION: VERIFY_EXISTING\nLIVE_CHECKS: gmail.messages.search, calendar.events.read, drive.files.list\nFICHIERS: src/evolution/autonomy-runtime.js\nCHANGEMENTS: aucun code nécessaire\nREUTILISATION: composants existants\nTESTS: vérification passive\nRISQUES: inconnus\nROLLBACK: aucun\nCRITERES_DE_FIN: preuves réelles';
  const good = 'DECISION: IMPLEMENT\nFICHIERS: src/evolution/autonomy-runtime.js\nCHANGEMENTS: ajouter des tests fonctionnels ciblés pour l’écriture durable et la libération du lease\nREUTILISATION: conserver le runtime existant\nTESTS: node --test tests/autonomy-runtime.test.mjs\nRISQUES: concurrence\nROLLBACK: revert de la branche candidate\nCRITERES_DE_FIN: tests ciblés et CI verts';
  f.env.AI.run = async (model, input) => {
    f.aiCalls.push(model);
    return { response: JSON.stringify(input).includes('OBJECTIVE_BOUND_FUNCTIONAL_PROOF') ? good : bad };
  };
  const job = await approvedJob(f.repository);
  const proposal = await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl });
  assert.equal(proposal.status, 'READY');
  assert.equal(proposal.decision, 'IMPLEMENT');
  assert.equal(proposal.consolidation.quality_repair_attempted, true);
  assert.match(proposal.selected.text, /CHANGEMENTS:/);
  assert.equal((await f.repository.get(job.id)).status, 'TEACHER_APPROVED');
});

test('GPT6: no model can certify unprovable VERIFY_EXISTING as a Bridge-ready plan', async () => {
  const f = fixture();
  const bad = 'DECISION: VERIFY_EXISTING\nLIVE_CHECKS: gmail.messages.search\nFICHIERS: src/evolution/autonomy-runtime.js\nCHANGEMENTS: rien\nREUTILISATION: existant\nTESTS: à faire\nRISQUES: doute\nROLLBACK: aucune\nCRITERES_DE_FIN: plus tard';
  f.env.AI.run = async (model) => { f.aiCalls.push(model); return { response: bad }; };
  const job = await approvedJob(f.repository);
  await assert.rejects(
    () => prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl }),
    error => error?.code === 'IMPLEMENTATION_UNPROVABLE_VERIFY_EXISTING',
  );
  const after = await f.repository.get(job.id);
  assert.equal(after.status, 'TEACHER_APPROVED');
  assert.equal(after.result_json.implementation_proposal, undefined);
});

// CODEX: reproduce a long model call overlapping a real D1 executor result.
test('stale implementation cannot erase a claimed package or resurrect its failed executor result', async () => {
  const db = sqliteD1();
  try {
    const f = fixture({ db });
    const job = await approvedJob(f.repository);
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const run = f.env.AI.run;
    f.env.AI.run = async (...args) => { entered(); await gate; return run(...args); };
    const pending = prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl });
    await started;
    const ready = { ...job.result_json, bridge_preparation: { status: 'READY', teacher_request_id: 'approved-request' } };
    await f.repository.update(job.id, { status: 'CLAIMED', result_json: ready });
    const receipt = { ...ready, dev_bridge: { status: 'FAILED', error: 'REAL_TEST_FAILED', tests: [{ passed: false, exit_code: 1 }] } };
    await f.repository.update(job.id, { status: 'FAILED', result_json: receipt });
    release();
    await assert.rejects(pending, { code: 'JOB_UPDATE_CONFLICT' });
    const persisted = await f.repository.get(job.id);
    assert.equal(persisted.status, 'FAILED');
    assert.deepEqual(persisted.result_json, receipt);
  } finally { db.close(); }
});

test('D1 update rejects a concurrent executor write between read and SQL update', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'race-at-write', goal: 'isolated race proof' });
    const prepare = db.prepare.bind(db);
    let intercept = true;
    db.prepare = sql => {
      const statement = prepare(sql);
      if (sql.startsWith('UPDATE dev_jobs SET ') && sql.includes('COALESCE(result_json') && intercept) {
        const run = statement.run.bind(statement);
        statement.run = async () => {
          intercept = false;
          await prepare('UPDATE dev_jobs SET status=?,result_json=? WHERE id=?')
            .bind('FAILED', JSON.stringify({ dev_bridge: { status: 'FAILED', error: 'EXECUTOR_FAILED' } }), job.id).run();
          return run();
        };
      }
      return statement;
    };
    await assert.rejects(repository.update(job.id, { status: 'CLAIMED', result_json: { diagnostic: 'stale' } }), { code: 'JOB_UPDATE_CONFLICT' });
    const persisted = await repository.get(job.id);
    assert.equal(persisted.status, 'FAILED');
    assert.equal(persisted.result_json.dev_bridge.error, 'EXECUTOR_FAILED');
  } finally { db.close(); }
});

for (const target of ['src/work/work-dag.js', 'src/not-teacher-inspected.js']) {
  test(`CI repair prioritizes its files only inside the renewed Teacher inspection: ${target}`, async () => {
    const f = fixture();
    const job = await approvedJob(f.repository);
    await f.repository.update(job.id, { result_json: { ...job.result_json,
      candidate_ci_failure: { files: [target], base_sha: HEAD_SHA }, dev_bridge: { needs_repair: true },
    } });
    const proposal = await prepareApprovedImplementationProposal({ env: f.env, repository: f.repository,
      job: await f.repository.get(job.id), fetchImpl: f.fetchImpl });
    if (target === 'src/work/work-dag.js') assert.equal(proposal.inspected_files[0].path, target);
    else assert.ok(!proposal.inspected_files.some(file => file.path === target));
  });
}

test('inspection terms follow the roadmap item theme and ignore the manifest status list', () => {
  assert.deepEqual(inspectionGoalTerms({ goal: '[MEL-FOUNDER-07] Prouver une restauration isolée du patrimoine — Restaurer evolution_ledger. | OBJECTIF MEL-FOUNDER-01:IN_PROGRESS gmail audit' }), ['restore', 'ledger']);
  assert.deepEqual(inspectionGoalTerms({ goal: '[MEL-MANIFEST-05] Prouver un audit profond | OBJECTIF drive' }), ['audit']);
});

test('localization ranks repository paths by the roadmap item words, French to English', async () => {
  const { rankGoalPaths } = await import('../src/evolution/autonomy-implementation-planner.js');
  const paths = ['src/backup/restore-service.js', 'src/evolution/autonomy-supervisor.js', 'src/evaluation/ecosystem-watch-catalog.js', 'tests/backup.test.mjs'];
  assert.deepEqual(rankGoalPaths('[MEL-FOUNDER-07] Prouver une restauration isolée | OBJECTIF MEL-MANIFEST-05:PLANNED', paths), ['src/backup/restore-service.js']);
  assert.deepEqual(rankGoalPaths('[MEL-MANIFEST-07] Laisser la veille ouvrir un seul travail supervisé', paths), ['src/evaluation/ecosystem-watch-catalog.js']);
});

// Planning must inspect a pinned, verified snapshot even if another job moves
// the canonical candidate branch. Writes continue to require fresh HEAD.
test('read-only planner binds code inspection to an immutable approved snapshot', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync('src/evolution/autonomy-implementation-planner.js','utf8');
  const collect = source.slice(source.indexOf('async function collectCodeContext('),source.indexOf('async function reusableProposal('));
  assert.match(collect,/snapshotPlanning \? await readApprovedSnapshot\(reader, bridge\) : await readApprovedHead\(reader, bridge\)/);
  assert.match(collect,/snapshotPlanning \? await readApprovedSnapshot\(reader, bridge\) : await readApprovedHead\(reader, bridge/);
  assert.match(source,/snapshot\.remote_verified !== true/);
  assert.match(collect,/MEL_IMMUTABLE_PLANNING_ENABLED === 'true'/);
  assert.match(source,/readApprovedHead\(reader, bridge\)/);
});

test('reusable approved plan retains strict default and opts into verified immutable snapshot', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync('src/evolution/autonomy-implementation-planner.js','utf8');
  const reuse = source.slice(source.indexOf('async function reusableProposal('),source.indexOf('function qualityRepairPrompt('));
  assert.match(reuse,/MEL_IMMUTABLE_PLANNING_ENABLED === 'true'/);
  assert.match(reuse,/await readApprovedSnapshot\(reader, bridge\)/);
  assert.match(reuse,/await readApprovedHead\(reader, bridge\)/);
  assert.match(reuse,/existing\.candidate_sha\)\.toLowerCase\(\) !== approvedSha/);
});

test('a diagnostic written by another tick during the fan-out does not discard the proposal', async () => {
  const db = sqliteD1();
  try {
    const f = fixture({ db });
    const job = await approvedJob(f.repository);
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const run = f.env.AI.run;
    f.env.AI.run = async (...args) => { entered(); await gate; return run(...args); };
    const pending = prepareApprovedImplementationProposal({ env: f.env, repository: f.repository, job, fetchImpl: f.fetchImpl });
    await started;
    const latest = await f.repository.get(job.id);
    await f.repository.update(job.id, { result_json: { ...latest.result_json, runtime_retry: { attempts: 1 } } }, { expected: latest });
    release();
    const proposal = await pending;
    assert.equal(proposal.status, 'READY');
    const persisted = await f.repository.get(job.id);
    assert.equal(persisted.result_json.implementation_proposal.status, 'READY');
    assert.deepEqual(persisted.result_json.runtime_retry, { attempts: 1 });
  } finally { db.close(); }
});


import {runApprovedMax2PlanningTick} from '../src/evolution/autonomy-implementation-planner.js';
import {tryAcquireAutonomyRuntimeLease,releaseAutonomyRuntimeLease} from '../src/evolution/autonomy-runtime-lease.js';
import {withRuntimeNeuronMeter} from '../src/augmentio/neuron-meter-entry.js';
import {installNeuronCutoverSchema,initializeTrackedNeuronMeter} from '../src/augmentio/neuron-cutover.js';
import {readNeuronBudget} from '../src/augmentio/neuron-budget.js';
import {max2ZeroCostFixture} from './helpers/max2-zero-cost-fixture.mjs';

test('MAX2 approved planner prepares, advances and validates its own canonical prompt without legacy fanout',async()=>{
 const db=sqliteD1();
 try{
  const f=fixture({db});
  const branch='candidate/mel-clean-autonomy',workerSha='a'.repeat(40),t=Date.now();
  const job=await approvedJob(f.repository,{candidateBranch:branch});
  await db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)")
    .bind('mel-autonomy-control',t,'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,owner_control_version:1,launch_approved_sha:workerSha})).run();
  assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:'max2-planner-test',now:t})).acquired,true);
  await installNeuronCutoverSchema(db);await initializeTrackedNeuronMeter(db,{workerSha});
  const models=['@cf/openai/gpt-oss-20b','@cf/zai-org/glm-4.7-flash'],calls=[];
  const env=withRuntimeNeuronMeter({...f.env,DB:db,MEL_GITHUB_BRANCH:branch,MEL_TEACHER_BRANCH:branch,MEL_NEURON_METER_MODE:'TRACKED_LEGACY',
   MEL_WORKERS_AI_ZERO_COST_PROOF_JSON:max2ZeroCostFixture(t,models),AI:{run:async(model,payload)=>{
    calls.push({model,payload});
    return {response:'DECISION: IMPLEMENT\nFICHIERS: src/evolution/autonomy-runtime.js\nCHANGEMENTS: correction minimale\nREUTILISATION: conserver le runtime\nTESTS: node --test\nRISQUES: régression\nROLLBACK: revert\nCRITERES_DE_FIN: CI verte',usage:{prompt_tokens:1000,completion_tokens:500,total_tokens:1500}};
   }}},{background:true,buildSha:workerSha,now:()=>t});
  const authority={jobId:job.id,candidateSha:HEAD_SHA,workerSha,ownerControlVersion:1,teacherRequestId:'approved-request',
   leaseOwner:'max2-planner-test',executionPolicy:'METERED_CLOUD',verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true,now:()=>t};
  const fetchImpl=url=>f.fetchImpl(String(url).replace('/commits/candidate%2Fmel-clean-autonomy','/commits/candidate%2Faugmentio-core'));
  const modelSpecs=models.map(model=>({model,outputLimit:512,reservedNeurons:500}));
  const run=(overrides={})=>runApprovedMax2PlanningTick({env,job,authority,modelSpecs,fetchImpl,...overrides});
  assert.equal((await run({env:{...env,MEL_INFERENCE:'local-pc'}})).code,'MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
  assert.equal((await run({authority:{...authority,verifyOwnerCutover:async()=>false}})).code,'MAX2_PLANNING_FENCE_LOST');
  assert.equal(calls.length,0);
  const prepared=await run();assert.equal(prepared.kind,'MAX2_DAG_PREPARED',JSON.stringify(prepared));assert.equal(calls.length,0);
  const first=await run();assert.equal(first.kind,'MAX2_DAG_STEP_PERSISTED',JSON.stringify(first));assert.equal(calls.length,1);
  const second=await run();assert.equal(second.kind,'MAX2_PLANNING_QUALITY_VALIDATED',JSON.stringify(second));
  assert.equal(second.proposalPersisted,false);
  assert.deepEqual(calls.map(c=>c.model),models);
  assert.deepEqual(calls[0].payload.messages,calls[1].payload.messages);
  assert.match(calls[0].payload.messages[0].content,/MEL-WORK-01/);
  const terminal=(await f.repository.get(job.id)).result_json;
  assert.equal(terminal.implementation_proposal,undefined);
  assert.equal((await run()).kind,'MAX2_PLANNING_QUALITY_VALIDATED');
  assert.deepEqual((await f.repository.get(job.id)).result_json,terminal);
  assert.equal(calls.length,2);assert.equal((await readNeuronBudget(db,{now:t})).calls,2);
  // Only an explicitly authorized candidate publication may attach the
  // canonical proposal. The existing read-only entry stays unchanged.
  const published=await run({persistProposal:true});
  assert.equal(published.kind,'MAX2_PLANNING_QUALITY_VALIDATED',JSON.stringify(published));
  assert.equal(published.proposalPersisted,true);
  assert.equal(published.proposal.schema,'mel.approved-implementation-proposal');
  assert.equal(published.proposal.version,2);
  assert.equal(published.proposal.status,'READY');
  assert.equal(published.proposal.teacher_request_id,'approved-request');
  assert.equal(published.proposal.candidate_sha,HEAD_SHA);
  assert.equal(published.proposal.candidate_branch,branch);
  assert.equal(published.proposal.max2_receipt_proof.receipts.length,2);
  assert.equal(published.proposal.production_touched,false);
  assert.equal(published.activationAuthorized,false);
  const saved=(await f.repository.get(job.id)).result_json;
  assert.deepEqual(saved.implementation_proposal,published.proposal);
  assert.deepEqual(saved.work_dag,terminal.work_dag);
  const replay=await run({persistProposal:true});
  assert.equal(replay.proposalPersisted,true,JSON.stringify(replay));
  assert.equal(replay.reused,true);
  assert.deepEqual((await f.repository.get(job.id)).result_json,saved);
  // No prepared contract exists for this fixture; the candidate bridge must
  // wait without calling Mentor or overwriting the validated plan.
  const missing=await prepareApprovedMax2BridgePackage({env,job,authority,fetchImpl});
  assert.equal(missing.code,'MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED',JSON.stringify(missing));
  assert.equal(calls.length,2);
  assert.deepEqual((await f.repository.get(job.id)).result_json,saved);
  // A pre-existing different proposal must never be replaced.
  const current=await f.repository.get(job.id);
  const conflicting={...saved,implementation_proposal:{...saved.implementation_proposal,selected:{...saved.implementation_proposal.selected,text:'other proposal'}}};
  await f.repository.update(job.id,{result_json:conflicting},{expected:current});
  assert.equal((await run({persistProposal:true})).code,'MAX2_EXISTING_PROPOSAL_RECONCILIATION_REQUIRED');
  assert.deepEqual((await f.repository.get(job.id)).result_json,conflicting);
  assert.equal(calls.length,2);
  assert.equal((await readNeuronBudget(db,{now:t})).calls,2);
 }finally{db.close();}
});


import {prepareApprovedBridgePackage,prepareApprovedMax2BridgePackage,runApprovedMax2MissionTick} from '../src/evolution/autonomy-bridge-preparer.js';
test('legacy planner and bridge cannot take over a receipt-backed MAX2 mission', async()=>{
 const f=fixture();
 const job=await approvedJob(f.repository);
 for(const proof of [
   {work_dag:{max2_authority:{schema:'mel.max2.dag-authority/v1'}}},
   {work_dag:{nodes:[{payload:{schema:'mel.max2.receipt-step/v1'}}]}},
   {implementation_proposal:{max2_receipt_proof:{schema:'mel.max2.planning-publication/v1'}}}
 ]){
  await f.repository.update(job.id,{result_json:{...job.result_json,...proof}});
  const before=await f.repository.get(job.id);
  let reads=0;
  const fetchImpl=async()=>{reads++;throw Error('unexpected network');};
  const args={env:f.env,repository:f.repository,job:before,fetchImpl};
  await assert.rejects(prepareApprovedImplementationProposal(args),{code:'MAX2_RECEIPT_RUNTIME_REQUIRED'});
  await assert.rejects(prepareApprovedBridgePackage(args),{code:'MAX2_RECEIPT_RUNTIME_REQUIRED'});
  assert.equal(reads,0);assert.equal(f.aiCalls.length,0);
  assert.deepEqual(await f.repository.get(job.id),before);
 }
});


import {setOwnerMaxAutonomy,setAutonomyControl,getAutonomyControl} from '../src/evolution/autonomy-control.js';
import {readMax2OwnerCutover,verifyMax2BridgeAuthorization} from '../src/evolution/max2-owner-cutover.js';
import {runMax2RuntimeHandoff} from '../src/evolution/max2-runtime-handoff.js';
import {readyJobsFromD1} from '../src/evolution/cloud-bridge-dispatch.js';

for(const [preparedPacket,runtimePilot] of [[true,false],[false,false],[false,true]])test('MAX2 '+(runtimePilot?'owner-authorized runtime pilot':preparedPacket?'candidate prepared':'candidate generated')+' code reaches canonical Bridge without legacy Mentor or replay',async()=>{
 const db=sqliteD1();
 try{
  const {roadmapCodeContract,roadmapContractRevision}=await import('../src/roadmap/roadmap-code-contracts.js');
  const {createHash}=await import('node:crypto');
  const f=fixture({db});
  const branch='candidate/mel-clean-autonomy',workerSha='a'.repeat(40),t=Date.now();
  const roadmap='MEL-AUDIT-07',contract=roadmapCodeContract(roadmap);
  const codePath=contract.code_paths[0],testPath=contract.test_paths[0];
  const initial=await approvedJob(f.repository,{candidateBranch:branch});
  const job=await f.repository.update(initial.id,{goal:'[MEL-AUDIT-07] repair observed outcome and add regression',
   optional_context:{roadmap_id:roadmap,roadmap_contract_revision:roadmapContractRevision(roadmap),priority:'P0'}});
  const models=['@cf/openai/gpt-oss-20b','@cf/zai-org/glm-4.7-flash'],calls=[];
  const modelSpecs=models.map(model=>({model,outputLimit:512,reservedNeurons:500}));
  const implementationSpec=preparedPacket?null:{model:models[0],outputLimit:512,reservedNeurons:500};
  let ownerControlVersion=1;
  if(runtimePilot){
   const launch={enabled:true,paused:false,source:'owner-ui-launch-gate',launch_approved_sha:workerSha,
     launch_approved_at:new Date(t).toISOString(),launch_gate_digest:'d'.repeat(64)};
   const active=await setOwnerMaxAutonomy(db,launch);
   const request={schema:'mel.max2.cutover-request/v1',confirm:true,safetyReviewDigest:'e'.repeat(64),
     jobId:job.id,candidateSha:HEAD_SHA,teacherRequestId:'approved-request',workerSha,
     executionPolicy:'METERED_CLOUD',modelSpecs,implementationSpec,ttlMinutes:60};
   const authorize=(overrides={})=>setOwnerMaxAutonomy(db,{...launch,expected_updated_at:active.updated_at,max2_cutover_request:request,...overrides});
   await assert.rejects(authorize({source:'autonomous-launch-bind'}),{code:'MAX2_CUTOVER_AUTHORITY_REQUIRED'});
   await assert.rejects(authorize({max2_cutover_request:{...request,confirm:false}}),{code:'MAX2_CUTOVER_AUTHORITY_REQUIRED'});
   assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:'previous-tick'})).acquired,true);
   await assert.rejects(authorize(),{code:'AUTONOMY_CONTROL_CHANGED'});
   assert.equal((await getAutonomyControl(db)).max2_cutover,undefined);
   await releaseAutonomyRuntimeLease({db,owner:'previous-tick'});
   const granted=await authorize();
   ownerControlVersion=granted.owner_control_version;
   assert.equal(granted.max2_cutover.jobId,job.id);
   assert.equal((await readMax2OwnerCutover(db,job)).allowed,true);
   assert.equal((await readMax2OwnerCutover(db,job,{now:granted.max2_cutover.expiresAt})).allowed,false);
   assert.equal((await runMax2RuntimeHandoff({env:{DB:db},job})).code,'MAX2_RUNTIME_DISABLED');
  }else{
   await db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)")
    .bind('mel-autonomy-control',t,'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,owner_control_version:1,launch_approved_sha:workerSha})).run();
  }
  assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:'max2-bridge-test'})).acquired,true);
  await installNeuronCutoverSchema(db);await initializeTrackedNeuronMeter(db,{workerSha});
  const base='export function candidateRuntime(){ return true; }\n// MEL-WORK-01\n';
  const baseHash=createHash('sha256').update(base).digest('hex');
  const packet={roadmap_id:roadmap,tests:['test'],changes:[
    {path:codePath,content:base+'\nexport const repaired = true;\n',base_sha256:baseHash},
    {path:testPath,content:base+'\nimport test from "node:test"; import assert from "node:assert/strict"; import { repaired } from "../'+codePath+'"; test("fixture regression",()=>assert.equal(repaired,true));\n',base_sha256:baseHash}
  ]};
  const fetchImpl=url=>{
   const target=String(url);
   if(target.startsWith('https://raw.githubusercontent.com/')&&target.endsWith('/prepared/'+roadmap+'.json'))return Promise.resolve(preparedPacket?Response.json(packet):new Response('missing',{status:404}));
   return f.fetchImpl(target.replace('/commits/candidate%2Fmel-clean-autonomy','/commits/candidate%2Faugmentio-core'));
  };
  const env=withRuntimeNeuronMeter({...f.env,DB:db,MEL_GITHUB_BRANCH:branch,MEL_TEACHER_BRANCH:branch,MEL_NEURON_METER_MODE:'TRACKED_LEGACY',
   ...(runtimePilot?{MEL_MAX2_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:workerSha}:{}),
   MEL_WORKERS_AI_ZERO_COST_PROOF_JSON:max2ZeroCostFixture(t,models),AI:{run:async(model,payload)=>{
    calls.push(model);
    if(payload.messages[0].content.includes('PLAN APPROUVÉ (données de mission)')){
      const answer={summary:'Implement bounded fix',edits:[
       {path:codePath,find:'return true;',replace:'return false;'},
       {path:testPath,find:'',replace:'import test from "node:test"; import assert from "node:assert/strict"; import { candidateRuntime as actual } from "../'+codePath+'"; test("fixture regression",()=>assert.equal(actual(),false));'}
      ],tests:['test']};
      return {response:JSON.stringify(answer),usage:{prompt_tokens:1000,completion_tokens:500,total_tokens:1500}};
    }
    return {response:'DECISION: IMPLEMENT\nFICHIERS: '+codePath+', '+testPath+'\nCHANGEMENTS: correction minimale\nREUTILISATION: conserver le runtime\nTESTS: node --test\nRISQUES: régression\nROLLBACK: revert\nCRITERES_DE_FIN: CI verte',usage:{prompt_tokens:1000,completion_tokens:500,total_tokens:1500}};
   }}},{background:true,buildSha:workerSha,now:()=>t});
  const authority={jobId:job.id,candidateSha:HEAD_SHA,workerSha,ownerControlVersion,teacherRequestId:'approved-request',
   leaseOwner:'max2-bridge-test',executionPolicy:'METERED_CLOUD',verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true,now:()=>t};
  const run=async(overrides={})=>{
   if(runtimePilot){
    await releaseAutonomyRuntimeLease({db,owner:'max2-local-coder'});
    await tryAcquireAutonomyRuntimeLease({db,owner:'max2-local-coder',now:Date.now()});
   }
   if(!runtimePilot)return runApprovedMax2MissionTick({env,job,authority,modelSpecs,implementationSpec,fetchImpl,...overrides});
   const result=await runMax2RuntimeHandoff({env,job:await f.repository.get(job.id),runtimeLeaseOwner:'max2-bridge-test',fetchImpl,...overrides});
   assert.equal(result.handled,true);
   return {...result,package:result.bridgePreparation,activationAuthorized:false};
  };
  if(runtimePilot){
   assert.equal((await run({runtimeLeaseOwner:'wrong-owner'})).code,'MAX2_RUNTIME_AUTHORITY_REQUIRED');
   assert.equal((await run({env:{...env,MEL_INFERENCE:'local-pc'}})).code,'MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
   assert.equal(calls.length,0);
  }
  assert.equal((await run()).kind,'MAX2_DAG_PREPARED');
  assert.equal((await run()).kind,'MAX2_DAG_STEP_PERSISTED');
  let done=await run();
  if(!preparedPacket){
   assert.equal(done.code,'MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED',JSON.stringify(done));
   assert.equal((await run()).kind,'MAX2_IMPLEMENTATION_PREPARED');
   assert.equal(calls.length,2);
   if(runtimePilot)assert.equal((await run({env:{...env,MEL_INFERENCE:'local-pc'}})).code,'MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
   else assert.equal((await run({implementationSpec:{...implementationSpec,outputLimit:513}})).code,'MAX2_IMPLEMENTATION_INTENT_CHANGED');
   done=await run();
  }
  assert.equal(done.kind,'MAX2_BRIDGE_PACKAGE_PREPARED',JSON.stringify(done));
  assert.equal(done.package.status,'READY');assert.equal(done.package.production_deploy_allowed,false);
  assert.equal(done.package.max2_receipt_proof.schema,'mel.max2.bridge-publication/v1');
  assert.equal(done.activationAuthorized,false);assert.equal(done.releaseAuthorized,false);
  assert.deepEqual(calls,preparedPacket?models:[...models,models[0]]);
  const terminal=await f.repository.get(job.id);
  assert.equal((await verifyMax2BridgeAuthorization(db,terminal)).allowed,runtimePilot);
  assert.equal((await readyJobsFromD1(db)).some(row=>row.id===job.id),runtimePilot);
  if(!runtimePilot)assert.equal(await f.repository.claimPrepared(job.id),null,'candidate-only receipt cannot authorize a production claim');
  assert.deepEqual(terminal.files_json.map(x=>x.path),[codePath,testPath]);
  assert.equal(terminal.tests_json[0].command,'test');
  const replay=await run();
  assert.equal(replay.kind,'MAX2_BRIDGE_PACKAGE_PREPARED',JSON.stringify(replay));
  assert.equal(replay.package.reused,true);
  assert.deepEqual(await f.repository.get(job.id),terminal);
  assert.equal((await readNeuronBudget(db,{now:t})).calls,preparedPacket?2:3);
  // A new prepared revision is not silently allowed to replace a published packet.
  if(preparedPacket)packet.changes[0].content+='\n// changed prepared revision';
  else {
   const fresh=await f.repository.get(job.id);
   await f.repository.update(job.id,{files_json:[{...fresh.files_json[0],content:'export const tampered = true;'},...fresh.files_json.slice(1)]},{expected:fresh});
  }
  const changed=await run();
  assert.equal(changed.code,'MAX2_BRIDGE_PACKAGE_RECONCILIATION_REQUIRED',JSON.stringify(changed));
  if(preparedPacket)assert.deepEqual(await f.repository.get(job.id),terminal);
  else assert.equal((await f.repository.get(job.id)).files_json[0].content,'export const tampered = true;');
  assert.deepEqual(calls,preparedPacket?models:[...models,models[0]]);
  if(runtimePilot){
   assert.equal((await verifyMax2BridgeAuthorization(db,await f.repository.get(job.id))).allowed,false);
   assert.equal(await f.repository.claimPrepared(job.id),null);
   const tampered=await f.repository.get(job.id);
   await f.repository.update(job.id,{files_json:terminal.files_json},{expected:tampered});
   const claimed=await f.repository.claimPrepared(job.id);
   assert.equal(claimed?.status,'CLAIMED','exact authorized package must remain claimable');
   await setAutonomyControl(db,{paused:true,source:'owner-ui',reason:'owner-stop'});
   assert.equal((await verifyMax2BridgeAuthorization(db,claimed)).allowed,false,'owner stop revokes precommit authority');
   assert.equal((await run()).kind,'WAIT');
   assert.equal(calls.length,3);
  }
 }finally{db.close();}
});

import {createMax2LocalPlanningMessages,validateMax2LocalModelSpecs} from '../src/evolution/autonomy-implementation-planner.js';
test('local light planner preserves bounded exact mission context and fails instead of truncating',()=>{
 const job={goal:'Fix canonical runtime',optional_context:{roadmap_id:'MEL-WORK-01'},result_json:{}};
 const bridge={review:{feedback:'Keep the exact scope'}};
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:HEAD_SHA,files:[{path:'src/runtime.js',sha:'abc',excerpt:'return false;'}]};
 const msg=createMax2LocalPlanningMessages(job,bridge,code)[0].content;
 assert.ok(msg.includes(job.goal)&&msg.includes(bridge.review.feedback)&&msg.includes(code.files[0].excerpt));
 assert.ok(new TextEncoder().encode(msg).length<=1900);
 assert.throws(()=>createMax2LocalPlanningMessages({...job,goal:'x'.repeat(2000)},bridge,code),{code:'MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE'});
 assert.throws(()=>createMax2LocalPlanningMessages(job,bridge,{...code,branch:'main'}),{code:'MAX2_LOCAL_PLANNING_CONTEXT_REQUIRED'});
});
test('local planning requires two distinct pinned local artifacts without reservations',()=>{
 const a={model:'a:1b',modelDigest:'a'.repeat(64),deviceId:'pc-1',outputLimit:256};
 const b={model:'b:1b',modelDigest:'b'.repeat(64),deviceId:'pc-1',outputLimit:256};
 assert.equal(validateMax2LocalModelSpecs([a,b]),true);
 for(const patch of [{modelDigest:a.modelDigest},{model:'A:1b'},{model:'b:cloud'},{deviceId:'pc-2'},{outputLimit:513},{reservedNeurons:0}]){
  assert.equal(validateMax2LocalModelSpecs([a,{...b,...patch}]),false);
 }
});

for(const [runtimePilot,focused,version,paired,invalidCode,wide,shortProof] of [[false,false],[true,false],[true,true],[true,true,8],[true,false,3],[true,false,4],[true,false,5],[true,true,5,true],[true,true,5,true,true],[true,false,7],[true,false,7,false,true],[true,false,7,false,false,true],[true,false,7,false,false,false,true],[true,false,7,false,true,false,true],
 [true,false,7,false,true,false,'long-fields'],[true,false,7,false,false,false,'guided'],[true,false,7,false,true,false,'mixed'],[true,false,7,false,false,false,'keys'  ]])test(typeof shortProof==='string'?'V7 text recovery '+shortProof:shortProof?'V7 short fields preserve original receipts through '+(invalidCode?'rejection':'package verification'):wide?'V7 transports an accented plan for a registered parent and verifies all four output files':invalidCode&&version===7?'V7 guided proof rejects both incomplete plans, retains receipts and never executes the coder':invalidCode?'MAX2 local validation failure teaches once, never retries the same command or builds a package':'MAX2 LOCAL_ONLY '+(version?'V'+version+' ':'')+(runtimePilot?'owner-fenced runtime':'candidate')+(focused?' exact focus':'')+' generates and publishes a bounded Bridge package using '+(version===8?'one planning and one implementation receipt':'three durable local receipts')+', never cloud',async()=>{
 const db=sqliteD1();
 const preflights=installSyntheticContextPreflight(db);
 try{
  const {roadmapCodeContract,roadmapContractRevision}=await import('../src/roadmap/roadmap-code-contracts.js');
  const {ensureCompanionSovereigntyTables}=await import('../src/portability/companion-sovereignty-executor.js');
  const {evaluateQueuedOptionalComputeClaim}=await import('../src/devices/companion-compute-admission.js');
  const f=fixture({db}),branch='candidate/mel-clean-autonomy',workerSha='a'.repeat(40),t=Date.now();
  const parentId=wide?'MEL-UI-AUDIT-06':'MEL-MEDIA-02';
  const proof=version===7,roadmap=proof?'ROADMAP-PROOF-'+parentId:'MEL-AUDIT-07',contract=roadmapCodeContract(roadmap);
  const codePath=contract.code_paths[0],testPath=contract.test_paths[0];
  const initial=await approvedJob(f.repository,{candidateBranch:branch});
  const {planSha256}=await import('../src/portability/atomic-dispatch.mjs');
  const sourceLine='export function candidateRuntime(){ return true; }';
  const testLine=paired?'import assert from "node:assert/strict"; import { candidateRuntime as actual } from "../'+codePath+'"; assert.equal(typeof actual,"function");':
   version===8?'import test from "node:test"; import assert from "node:assert/strict"; import { candidateRuntime as actual } from "../'+codePath+'"; test("fixture regression",()=>{assert.equal(typeof actual,"function");});':
    'import test from "node:test"; import assert from "node:assert/strict"; import { candidateRuntime as actual } from "../'+codePath+'"; test("fixture regression",()=>assert.equal(actual(),true));';
  const padding=Array.from({length:100},(_,i)=>'// untouched padding '+i).join('\n');
  const sourceFiles={[codePath]:padding+'\n'+sourceLine+'\n// preserve hidden tail\n',
    [testPath]:padding+'\n'+testLine+'\n'};
  const localFocus=focused?{schema:'mel.max2.local-focus/v1',candidateSha:HEAD_SHA,ranges:[
    {path:codePath,startLine:101,endLine:101,excerptSha256:await planSha256(sourceLine)},
    {path:testPath,startLine:101,endLine:101,excerptSha256:await planSha256(testLine)}]}:null;
  const teacher=structuredClone(initial.result_json.teacher_bridge);
  if(version)teacher.request.spec={...teacher.request.spec,local_planning_prompt_version:version};
  if(version===8){
   teacher.request.spec={local_focus:localFocus,local_coder_prompt_version:2,local_planning_prompt_version:8};
   teacher.evidence.inspection_files=[codePath,testPath];
  }
  else if(focused){teacher.request.spec={local_focus:localFocus,...(paired?{local_coder_prompt_version:2,local_planning_prompt_version:5}:{})};teacher.evidence.inspection_files=[codePath,testPath];}
  let proofContext,proofGoal,readProofFile;
  if(proof){
   const {proofRecipeRoadmapItem}=await import('../src/roadmap/proof-recipe-contracts.js');
   const {roadmapCodeMissionContext,roadmapCodeMissionGoal}=await import('../src/evolution/roadmap-code-missions.js');
   const {currentRoadmap}=await import('../src/evolution/autonomy-supervisor.js');
   const item=proofRecipeRoadmapItem(currentRoadmap().find(item=>item.id===parentId));
   proofGoal=roadmapCodeMissionGoal(item);
   const {readFileSync}=await import('node:fs');
   readProofFile=path=>{
    if(!/^(?:src|scripts)\/[A-Za-z0-9._/-]+\.m?js$/.test(path)||path.includes('..'))return null;
    try{return readFileSync(path);}catch{return null;}
   };
   proofContext={...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof};
   Object.assign(teacher.request.spec,{roadmap_id:roadmap,local_proof_transport:'bounded-text-v1',local_proof_questions:['EMPTY','LENGTH']});
   if(typeof shortProof==='string')Object.assign(teacher.request.spec,{
    local_proof_format:'keys-en-v2',local_proof_result:'ok-v1',local_proof_questions:['FORMAT','EMPTY']});
   else if(shortProof)teacher.request.spec.local_proof_format='short-en-v1';
   if(shortProof==='guided')Object.assign(teacher.request.spec,{
    local_proof_format:'keys-en-v3',local_proof_questions:['LENGTH','FORMAT']});
  }
  const job=await f.repository.update(initial.id,{goal:proofGoal??'['+roadmap+'] fix boolean and regression',
   optional_context:{roadmap_id:roadmap,roadmap_contract_revision:roadmapContractRevision(roadmap),priority:'P0',...proofContext},
   ...(focused||version?{result_json:{...initial.result_json,teacher_bridge:teacher}}:{})});
  const adaptiveFixture=runtimePilot&&!focused&&!version;
  const {LOCAL_PC_MODEL,LOCAL_PC_CODER_MODEL}=await import('../src/models/local-pc-model.js');
  const a={model:adaptiveFixture?LOCAL_PC_MODEL:'local-a:1b',modelDigest:'d'.repeat(64),deviceId:'pc-1',outputLimit:512};
  const b={...a,model:adaptiveFixture||version===8?LOCAL_PC_CODER_MODEL:'local-b:1b',modelDigest:'e'.repeat(64)};
  const modelSpecs=[a,b];
  let implementationSpec=a;
  if(version===8){
   implementationSpec=b;
  }
  if(adaptiveFixture){
   const {recommendPinnedAdaptiveModel}=await import('../src/evolution/max2-adaptive-model-selector.js');
   const readiness={ok:true,execution_policy:'LOCAL_ONLY',device_id:'pc-1',profile:'light',
    adaptive_telemetry:{cpu_percent:5,free_ram_mb:8192,active_jobs:0,observed_at:Date.now(),gpu_available:false}};
   const args={readiness,modelSpecs,phase:'IMPLEMENT',messages:[{role:'user',content:job.goal}]};
   assert.equal((await recommendPinnedAdaptiveModel(args)).model,b.model);
   const coderIssueStats=new Map([[a.model,{observations:10,rejections:0}],[b.model,{observations:10,rejections:10}]]);
   const selected=await recommendPinnedAdaptiveModel({...args,coderIssueStats});
   assert.equal(selected.ok,true);
   implementationSpec=modelSpecs.find(s=>s.model===selected.model&&s.modelDigest===selected.modelDigest&&s.deviceId===selected.deviceId);
   assert.deepEqual(implementationSpec,b);
  }
  let ownerControlVersion=1;
  if(runtimePilot){
   const launch={enabled:true,paused:false,source:'owner-ui-launch-gate',launch_approved_sha:workerSha,
     launch_approved_at:new Date(t).toISOString(),launch_gate_digest:'f'.repeat(64)};
   const active=await setOwnerMaxAutonomy(db,launch);
   const request={schema:'mel.max2.cutover-request/v1',confirm:true,safetyReviewDigest:'c'.repeat(64),
     jobId:job.id,candidateSha:HEAD_SHA,teacherRequestId:'approved-request',workerSha,
     executionPolicy:'LOCAL_ONLY',localPublication:true,modelSpecs,implementationSpec,ttlMinutes:60};
   const granted=await setOwnerMaxAutonomy(db,{...launch,expected_updated_at:active.updated_at,max2_cutover_request:request});
   ownerControlVersion=granted.owner_control_version;
   assert.equal(granted.max2_cutover.localPublication,true);
   if(adaptiveFixture)assert.deepEqual(granted.max2_cutover.implementationSpec,implementationSpec);
   // Control CAS timestamps are monotonic and may be one millisecond ahead
   // of the current wall clock. Do not weaken the production grant fence.
   const clockWait=Math.max(0,granted.max2_cutover.approvedAt-Date.now());
   assert.ok(clockWait<=10,'fixture grant timestamp unexpectedly far in future');
   if(clockWait)await new Promise(resolve=>setTimeout(resolve,clockWait+1));
  }else{
   await db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)")
    .bind('mel-autonomy-control',t,'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,owner_control_version:1,launch_approved_sha:workerSha})).run();
  }
  assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:'max2-local-coder'})).acquired,true);
  await ensureCompanionSovereigntyTables(db);
  const metadata={engine_heartbeat_at:t,engine_version:'1.5.45',max2_observed_cpu_guard_contract:'v1',remote_access_enabled:true,local_only_ollama_contract:'v1',
   local_only_model_digest_contract:'v1',local_compute_enabled:true,local_compute_profile:'light',local_compute_gpu_enabled:false,
   local_compute_telemetry:{observed_at:t,cpu_percent:5,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
  await db.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
   .bind('pc-1','fixture','pc','windows','[]','[]',0,t,t,JSON.stringify(metadata)).run();
  let cloudCalls=0;const calls=[];
  const batch=db.batch.bind(db);
  db.batch=async statements=>{
   const out=await batch(statements);
   const rows=(await db.prepare("SELECT * FROM computer_commands WHERE status='PENDING'").all()).results;
   for(const row of rows){
    const plan=JSON.parse(row.plan_json),payload=plan.steps[0].payload;
    assert.equal(evaluateQueuedOptionalComputeClaim({plan,device:{halted:0,metadata},now:Date.now()}).ok,true);
    assert.equal(payload.local_only,true);assert.equal(payload.required_compute_profile,'light');
    assert.equal((await f.repository.get(job.id)).result_json.max2_local_journal.filter(x=>x.commandId===row.id).length,1);
    calls.push(payload.model);
    const expectedPin=modelSpecs.find(spec=>spec.model===payload.model);
    assert.ok(expectedPin,'command must use an approved model');
    assert.equal(payload.model_digest,expectedPin.modelDigest);
    assert.equal(row.device_id,expectedPin.deviceId);
    const isCoder=proof?payload.messages.some(m=>m.content.includes('name.verify')):paired?payload.messages.length===1:
     version===8?payload.schema_mode===undefined&&payload.messages.some(m=>m.content.includes('Fix JavaScript and add a new assertion')):
     payload.messages[0].content.includes('PLAN APPROUVÉ:');
    if(adaptiveFixture&&isCoder){
     assert.equal(payload.model,implementationSpec.model,'adaptive implementation dispatch must retain the grant pin');
     assert.equal(payload.model_digest,implementationSpec.modelDigest);
     assert.equal(row.device_id,implementationSpec.deviceId);
    }
    if(proof&&isCoder){
     assert.deepEqual(payload.messages.map(m=>m.role),wide?['system','user','user']:['system','user']);
     assert.ok(!payload.messages[0].content.includes(proofGoal));
     assert.ok(payload.messages.slice(1).map(m=>m.content).join('\n').startsWith(proofGoal+'\nDECISION: IMPLEMENT'));
     assert.ok(payload.messages.every(m=>Buffer.byteLength(m.content)<=1900));
     assert.ok(payload.messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=2400);
    }
    if(version&&!isCoder){
     assert.deepEqual(payload.messages.map(m=>m.role),['system','user']);
     if(typeof shortProof==='string'){
      assert.doesNotMatch(payload.messages[1].content,/"(?:fix|test|risk)":\s*""/);
      assert.ok(payload.messages[1].content.includes(codePath));
      assert.match(payload.messages[1].content,/live_checks/);
      if(shortProof==='guided')assert.match(payload.messages[1].content,/"fix":null/);
     }else assert.match(payload.messages[proof?1:0].content,shortProof?/"live_checks":""/:/CRITERES_DE_FIN/);
     if(proof)assert.match(payload.messages[0].content,/six fields.*48 characters/);
     assert.equal(payload.temperature,0);
    }
    if(focused){
     assert.ok(!payload.messages[0].content.includes('untouched padding')&&!payload.messages[0].content.includes('preserve hidden tail'));
     if(paired||version===8)assert.ok(payload.messages.at(-1).content.includes(sourceLine)&&payload.messages.at(-1).content.includes(testLine));
     else assert.ok(payload.messages[0].content.includes(isCoder?'EXTRAITS PARTIELS AUTORISÉS':'L101-L101'));
    }
    const text=shortProof==='long-fields'&&!isCoder?JSON.stringify({
      decision:'IMPLEMENT',path:codePath,live_checks:'',fix:payload.model===a.model?'x'.repeat(49):'Valid detail',
      reuse:'Local bus',test:'Missing input rejected',risk:'Timeout',rollback:'Revert change',
      ...(payload.model===a.model?{acceptance:'Cases pass'}:{})
    }):shortProof==='mixed'&&payload.model===b.model&&!isCoder?'not-json':shortProof&&!isCoder?JSON.stringify({
      decision:'IMPLEMENT',live_checks:'',path:codePath,fix:payload.model===a.model?'':invalidCode?'x'.repeat(49):'Detect missing media',
      reuse:'Local bus',test:'Missing input rejected',risk:'False positives',rollback:'Revert change',acceptance:'Both cases pass'
    }):(isCoder&&proof)?JSON.stringify({
      id:'media.fixture.verify',
      handler:"async input=>{if(!env?.MEDIA_FIXTURE)throw Error('MISSING');return {ok:true};}",
      test:`import test from 'node:test';import assert from 'node:assert/strict';import {createDefaultCapabilityBus} from '../src/capabilities/default-bus.js';
test('media.fixture.verify',async()=>{const id='media.fixture.verify';assert.equal((await createDefaultCapabilityBus({env:{MEDIA_FIXTURE:true}}).execute(id,{})).ok,true);await assert.rejects(createDefaultCapabilityBus({env:{}}).execute(id,{}));});`
     }):
     (isCoder&&(paired||version===8))?JSON.stringify({find:'return true;',replace:invalidCode?'return + ;':'return false;',add:'assert.equal(actual(),false);'}):
     isCoder?JSON.stringify({summary:'Fix boolean',edits:[
      {path:codePath,find:'return true;',replace:'return false;'},
      ...(focused?[{path:testPath,find:'actual(),true',replace:'actual(),false'}]:
       [{path:testPath,find:'',replace:'import test from "node:test"; import assert from "node:assert/strict"; import { candidateRuntime as actual } from "../'+codePath+'"; test("fixture regression",()=>assert.equal(actual(),false));'}])
     ],tests:['test']}):
     version===8&&!isCoder?JSON.stringify({DECISION:'IMPLEMENT',FICHIERS:codePath,CHANGEMENTS:'Correct boolean return',
      REUTILISATION:'Keep candidateRuntime',TESTS:'Check false return',RISQUES:'Caller assumes true',
      ROLLBACK:'Restore previous return value',CRITERES_DE_FIN:'Boolean regression passes',LIVE_CHECKS:''}):
     version?(payload.model===a.model&&!(proof&&invalidCode)?'{}':JSON.stringify({
      DECISION:'IMPLEMENT',FICHIERS:proof?codePath:codePath+', '+testPath,CHANGEMENTS:proof&&invalidCode?(payload.model===a.model?'':'x'.repeat(49)):'Correct boolean return',
      REUTILISATION:'Keep candidateRuntime',TESTS:'Check false return',RISQUES:'Caller assumes true',
      ROLLBACK:'Restore previous return value',CRITERES_DE_FIN:'Boolean regression passes',LIVE_CHECKS:'',
      ...(wide?Object.fromEntries(['CHANGEMENTS','REUTILISATION','TESTS','RISQUES','CRITERES_DE_FIN']
        .map((key,i)=>[key,'case '+i+' '+'é'.repeat(41)])):{})
     })):
     'DECISION: IMPLEMENT\nFICHIERS: '+codePath+', '+testPath+'\nCHANGEMENTS: correction minimale\nREUTILISATION: conserver le runtime\nTESTS: node --test\nRISQUES: régression\nROLLBACK: revert\nCRITERES_DE_FIN: CI verte';
    const result={outputs:[max2ContextualTeacherReply(payload,text)]};
    await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',claimed_at=created_at,result_json=?,finished_at=? WHERE id=?")
     .bind(JSON.stringify(result),Date.now(),row.id).run();
   }
   return out;
  };
  const fetchImpl=url=>{
   const target=String(url);
   if(proof&&target.includes('/commits/'+HEAD_SHA))return Promise.resolve(Response.json({sha:HEAD_SHA}));
   if(proof&&target.includes('/contents/')){
    const path=decodeURIComponent(new URL(target).pathname.split('/contents/')[1]);
    const bytes=readProofFile(path);
    return Promise.resolve(bytes?Response.json({type:'file',path,sha:'a'.repeat(40),size:bytes.length,encoding:'base64',content:bytes.toString('base64')}):new Response('absent',{status:404}));
   }
   if(proof&&target.startsWith('https://raw.githubusercontent.com/')){
    const bytes=readProofFile(target.split('/'+HEAD_SHA+'/').at(-1));
    return Promise.resolve(bytes?new Response(bytes):new Response('absent',{status:404}));
   }
   if(target.startsWith('https://raw.githubusercontent.com/')&&target.endsWith('/prepared/'+roadmap+'.json'))return Promise.resolve(new Response('missing',{status:404}));
   if(focused&&target.startsWith('https://raw.githubusercontent.com/')){
    const path=Object.keys(sourceFiles).find(p=>target.endsWith('/'+p));
    if(path)return Promise.resolve(new Response(sourceFiles[path],{status:200,headers:{etag:'source-etag'}}));
   }
   return f.fetchImpl(target.replace('/commits/candidate%2Fmel-clean-autonomy','/commits/candidate%2Faugmentio-core'));
  };
  const env={...f.env,DB:db,MEL_GITHUB_BRANCH:branch,MEL_TEACHER_BRANCH:branch,MEL_INFERENCE:'local-pc',
   MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_PUBLICATION_ENABLED:'true',MEL_MAX2_CONTEXT_PRODUCTION_PROVIDER:'true',MEL_DEPLOYED_GIT_SHA:workerSha,
   AI:{run:async()=>{cloudCalls++;throw Error('UNEXPECTED_CLOUD_CALL');}}};
  const authority={jobId:job.id,candidateSha:HEAD_SHA,workerSha,ownerControlVersion,teacherRequestId:'approved-request',
   leaseOwner:'max2-local-coder',executionPolicy:'LOCAL_ONLY',localPublication:true,modelSpecs,implementationSpec,
   verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true};
  const {createMax2ProductionContextPreflight}=await import('../src/evolution/max2-context-production-provider.js');
  const contextPreflight=createMax2ProductionContextPreflight({env,authority});
  const run=async(overrides={})=>{
   if(!runtimePilot)return runApprovedMax2MissionTick({env,job,authority,modelSpecs,implementationSpec,fetchImpl,contextPreflight,...overrides});
   const result=await runMax2RuntimeHandoff({env,job:await f.repository.get(job.id),runtimeLeaseOwner:'max2-local-coder',fetchImpl,...overrides});
   assert.equal(result.handled,true);return {...result,package:result.bridgePreparation};
  };
  if(runtimePilot){
   assert.equal((await run({env:{...env,MEL_MAX2_LOCAL_PUBLICATION_ENABLED:'false'}})).code,'MAX2_LOCAL_PUBLICATION_DISABLED');
   assert.equal(calls.length,0);
  }
  let done;
  for(let i=0;i<8;i++){done=await run();if(done.kind==='MAX2_BRIDGE_PACKAGE_PREPARED')break;
   if(invalidCode&&proof&&done.code===(shortProof==='long-fields'?'MAX2_INCIDENT_PLAN_FORMAT_AND_LENGTH':shortProof==='mixed'?'MAX2_INCIDENT_PLAN_FORMAT_AND_EMPTY':'MAX2_INCIDENT_PLAN_LENGTH_AND_EMPTY')){
    assert.equal((await run()).code,done.code);
    const rejected=await f.repository.get(job.id);
    assert.equal(rejected.result_json.max2_local_journal.length,2);
    assert.equal(rejected.result_json.implementation_proposal,undefined);
    assert.equal(rejected.result_json.bridge_preparation,undefined);
    assert.deepEqual(calls,version===8?[a.model]:[a.model,b.model]);assert.equal(cloudCalls,0);
    return;
   }
   if(invalidCode&&done.code==='MENTOR_CODE_SYNTAX_INVALID')break;
   assert.ok(done.kind!=='WAIT'||done.code==='MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED',JSON.stringify(done));}
  assert.ok(!(proof&&invalidCode),'rejected plans must stop before coding');
  if(paired){
   const {previousCoderFeedback}=await import('../src/learning/max2-coder-feedback.js');
   const nextJob={...job,id:'next-independent-job'};
   const issue=await previousCoderFeedback(db,nextJob);
   const rows=()=>db.prepare("SELECT * FROM mentor_lessons WHERE kind='MAX2_CODER_OBSERVATION'").all();
   const lessons=(await rows()).results;
   assert.equal(lessons.length,1);
   const data=JSON.parse(lessons[0].evidence_json);
   assert.equal(data.validation.validated,false);
   assert.ok(!JSON.stringify(lessons).includes('candidateRuntime'));
   assert.equal(await previousCoderFeedback(db,job),null);
   if(invalidCode){
    assert.equal(done.kind,'WAIT');
    assert.equal(done.code,'MENTOR_CODE_SYNTAX_INVALID');
    assert.equal(issue,'SYNTAX');
    assert.equal((await run()).code,done.code);
    assert.equal((await rows()).results.length,1);
    assert.equal((await f.repository.get(job.id)).result_json.bridge_preparation,undefined);
    assert.deepEqual(calls,version===8?[implementationSpec.model,implementationSpec.model]:
      adaptiveFixture?[a.model,b.model,b.model]:[a.model,b.model,a.model]);assert.equal(cloudCalls,0);
    return;
   }
   assert.equal(issue,null);
   assert.equal(data.issue,'PARSED');
  }
  assert.equal(done.kind,'MAX2_BRIDGE_PACKAGE_PREPARED',JSON.stringify(done));
  assert.deepEqual(calls,version===8?[implementationSpec.model,implementationSpec.model]:
    adaptiveFixture?[a.model,b.model,b.model]:[a.model,b.model,a.model]);assert.equal(cloudCalls,0);
  assert.equal(preflights.size,calls.length);
  const terminal=await f.repository.get(job.id),p=terminal.result_json.implementation_proposal;
  assert.deepEqual(p.providers_attempted,[]);assert.equal(p.models_attempted.length,version===8?1:2);
  assert.equal(p.max2_receipt_proof.executionPolicy,'LOCAL_ONLY');
  if(version){
   assert.equal(p.selected.model,version===8?implementationSpec.model:b.model);
   assert.match(p.selected.text,/^DECISION: IMPLEMENT\n/);
   const id=p.max2_receipt_proof.receipts[version===8?0:1].commandId;
   const raw=await db.prepare('SELECT result_json FROM computer_commands WHERE id=?').bind(id).first();
   assert.equal(await planSha256(raw.result_json),p.max2_receipt_proof.receipts[version===8?0:1].resultDigest);
   const stored=JSON.parse(JSON.parse(raw.result_json).outputs[0].text);
   if(shortProof){
    assert.equal(stored.rollback,'Revert change');
    assert.equal(Object.hasOwn(stored,'ROLLBACK'),false);
    assert.ok(p.selected.text.includes('ROLLBACK: Revert change'));
   }else assert.equal(stored.ROLLBACK,'Restore previous return value');
   // Even harmless whitespace is a change to the original receipt.
   const update='UPDATE computer_commands SET result_json=? WHERE id=?';
   await db.prepare(update).bind(raw.result_json+' ',id).run();
   assert.equal((await verifyMax2BridgeAuthorization(db,terminal)).code,'MAX2_LOCAL_PLANNING_RECEIPT_INVALID');
   await db.prepare(update).bind(raw.result_json,id).run();
  }
  if(focused){
   assert.deepEqual(p.max2_local_focus,localFocus);
   assert.equal(terminal.files_json.find(x=>x.path===codePath).content,sourceFiles[codePath].replace('return true;','return false;'));
   const expectedTest=paired?sourceFiles[testPath].replace(testLine,testLine+'\nassert.equal(actual(),false);'):
    version===8?sourceFiles[testPath].replace('assert.equal(typeof actual,"function");','assert.equal(typeof actual,"function");\nassert.equal(actual(),false);'):
     sourceFiles[testPath].replace('actual(),true','actual(),false');
   assert.equal(terminal.files_json.find(x=>x.path===testPath).content,expectedTest);
  }
  assert.equal(terminal.result_json.max2_provider_journal,undefined);
  assert.equal(terminal.result_json.max2_local_journal.length,version===8?2:3);
  if(adaptiveFixture){
   const receipt=terminal.result_json.max2_local_journal[version===8?1:2];
   assert.equal(receipt.deviceId,implementationSpec.deviceId);
   assert.match(receipt.operationId,/^local-[a-f0-9]{64}$/);
   const command=await db.prepare('SELECT device_id,plan_json,result_json FROM computer_commands WHERE id=?').bind(receipt.commandId).first();
   assert.equal(command.device_id,implementationSpec.deviceId);
   const payload=JSON.parse(command.plan_json).steps[0].payload;
   const output=JSON.parse(command.result_json).outputs[0];
   assert.equal(payload.model,implementationSpec.model);
   assert.equal(payload.model_digest,implementationSpec.modelDigest);
   assert.equal(output.model,implementationSpec.model);
   assert.equal(output.model_digest,implementationSpec.modelDigest);
   const requestDigest=await planSha256(JSON.stringify({model:implementationSpec.model,modelDigest:implementationSpec.modelDigest,
    messages:payload.messages.map(m=>({role:m.role,content:m.content})),max_tokens:payload.max_tokens}));
   const identity={jobId:job.id,nodeId:'max2-implement-1',candidateSha:HEAD_SHA,ownerControlVersion,phase:'IMPLEMENT',policy:'LOCAL_ONLY',
    workerSha,teacherRequestId:'approved-request',deviceId:implementationSpec.deviceId,model:implementationSpec.model,
    modelDigest:implementationSpec.modelDigest,requestDigest};
   assert.equal(receipt.operationId,'local-'+await planSha256(JSON.stringify(identity)));
   for(const changed of [{...identity,model:a.model},{...identity,modelDigest:a.modelDigest},{...identity,deviceId:'pc-2'}]){
    assert.notEqual(receipt.operationId,'local-'+await planSha256(JSON.stringify(changed)));
   }
   assert.equal(terminal.result_json.bridge_preparation.mentor.provenance.model,implementationSpec.model);
   assert.equal(terminal.result_json.bridge_preparation.mentor.provenance.modelDigest,implementationSpec.modelDigest);
  }
  assert.equal(terminal.result_json.bridge_preparation.mentor.provenance.executionPolicy,'LOCAL_ONLY');
  assert.equal(terminal.result_json.bridge_preparation.production_deploy_allowed,false);
  const auth=await verifyMax2BridgeAuthorization(db,terminal);
  assert.equal(auth.allowed,false);
  if(runtimePilot){
   assert.equal(auth.code,'MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED',JSON.stringify(auth));
   assert.equal(auth.localProofVerified,true);
  }
  if(adaptiveFixture){
   const {recommendPinnedAdaptiveModel}=await import('../src/evolution/max2-adaptive-model-selector.js');
   const fresh=await recommendPinnedAdaptiveModel({phase:'IMPLEMENT',modelSpecs,
    readiness:{ok:true,execution_policy:'LOCAL_ONLY',device_id:'pc-1',profile:'light',
     adaptive_telemetry:{cpu_percent:5,free_ram_mb:8192,active_jobs:0,observed_at:Date.now(),gpu_available:false}}});
   assert.equal(fresh.model,b.model);
   assert.equal(fresh.model,implementationSpec.model);
   // A renewed recommendation must not replace the already journaled grant.
   const before=structuredClone(terminal.result_json.max2_local_journal);
   const resumed=await run();
   assert.equal(resumed.kind,'MAX2_BRIDGE_PACKAGE_PREPARED');
   assert.equal(resumed.package.reused,true);
   const after=await f.repository.get(job.id);
   assert.deepEqual(after.result_json.max2_local_journal,before);
   assert.equal(after.result_json.bridge_preparation.mentor.provenance.model,implementationSpec.model);
   assert.equal(after.result_json.bridge_preparation.mentor.provenance.modelDigest,implementationSpec.modelDigest);
   assert.equal(calls.length,3);
  }
  const replay=await run();assert.equal(replay.kind,'MAX2_BRIDGE_PACKAGE_PREPARED',JSON.stringify(replay));
  assert.equal(replay.package.reused,true);assert.deepEqual(await f.repository.get(job.id),terminal);
  assert.equal(calls.length,version===8?2:3);assert.equal(cloudCalls,0);
  if(runtimePilot){
   assert.equal(await f.repository.claimPrepared(job.id),null);
   for(const [index,entry] of terminal.result_json.max2_local_journal.entries()){
    await db.prepare('UPDATE computer_commands SET claimed_at=NULL WHERE id=?').bind(entry.commandId).run();
    const missing=await verifyMax2BridgeAuthorization(db,terminal);
    assert.equal(missing.code,index===(version===8?1:2)?'MAX2_LOCAL_IMPLEMENTATION_RECEIPT_INVALID':'MAX2_LOCAL_PLANNING_RECEIPT_INVALID');
    assert.equal(missing.localProofVerified,undefined);
    await db.prepare('UPDATE computer_commands SET claimed_at=created_at WHERE id=?').bind(entry.commandId).run();
   }
   assert.equal((await verifyMax2BridgeAuthorization(db,terminal)).localProofVerified,true);
   const receipt=terminal.result_json.max2_local_journal[version===8?1:2];
   const row=await db.prepare('SELECT result_json FROM computer_commands WHERE id=?').bind(receipt.commandId).first();
   if(adaptiveFixture){
    for(const patch of [{model:a.model},{model_digest:a.modelDigest}]){
     const altered=JSON.parse(row.result_json);
     Object.assign(altered.outputs[0],patch);
     await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(JSON.stringify(altered),receipt.commandId).run();
     const rejected=await verifyMax2BridgeAuthorization(db,terminal);
     assert.equal(rejected.code,'MAX2_LOCAL_IMPLEMENTATION_RECEIPT_INVALID');
     assert.equal(rejected.localProofVerified,undefined);
     assert.equal(await f.repository.claimPrepared(job.id),null);
     await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(row.result_json,receipt.commandId).run();
     assert.equal((await verifyMax2BridgeAuthorization(db,terminal)).localProofVerified,true);
    }
   }
   const changed=JSON.parse(row.result_json);changed.outputs[0].text+=' tampered';
   await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(JSON.stringify(changed),receipt.commandId).run();
   assert.equal((await verifyMax2BridgeAuthorization(db,terminal)).code,'MAX2_LOCAL_IMPLEMENTATION_RECEIPT_INVALID');
   assert.equal(await f.repository.claimPrepared(job.id),null);
   await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(row.result_json,receipt.commandId).run();
   assert.equal((await verifyMax2BridgeAuthorization(db,terminal)).localProofVerified,true);
   if(proof){
    assert.deepEqual(terminal.files_json.map(f=>f.path),wide?[...contract.code_paths,testPath]:[codePath,contract.code_paths[1],testPath]);
    if(wide){
     const {inspectLocalPackageReceipts}=await import('../scripts/read-max2-cutover-evidence.mjs');
     const select=async(sql,params)=>{
      assert.match(sql,/^SELECT /);
      assert.doesNotMatch(sql,/;|\b(?:UPDATE|INSERT|DELETE|REPLACE|DROP|ALTER|PRAGMA)\b/i);
      return (await db.prepare(sql).bind(...params).all()).results;
     };
     const row={...terminal};
     for(const key of ['result_json','files_json','tests_json'])row[key]=JSON.stringify(row[key]);
     const check=(reader=select,sha=workerSha)=>inspectLocalPackageReceipts(reader,row,sha);
     assert.deepEqual(await check(),{state:'RECEIPTS_MATCH',receipt_count:3,release_authorized:false,live_qualified:false});
     assert.equal((await check(select,'d'.repeat(40))).state,'UNVERIFIED');
     const damaged=await check(async(sql,params)=>{
      const rows=await select(sql,params);
      if(sql.includes('computer_commands'))rows[0].result_json+=' ';
      return rows;
     });
     assert.equal(damaged.reason,'MAX2_LOCAL_PLANNING_RECEIPT_INVALID');
     assert.equal((await check(async()=>[])).state,'UNVERIFIED');
     assert.deepEqual(await check(async()=>{throw Error('PRIVATE')}),{state:'UNVERIFIED',release_authorized:false,live_qualified:false});
     await assert.rejects(check(async()=>{throw Error('CUTOVER_READ_ONLY_UNPROVEN')}),/CUTOVER_READ_ONLY_UNPROVEN/);
    }
    if(wide)assert.ok(terminal.files_json[2].content.includes('"MEL-UI-AUDIT-06": { capabilities: ["media.fixture.verify"] }'));
    assert.ok(terminal.files_json[1].content.includes('"'+parentId+'": "media.fixture.verify"'));
    assert.deepEqual(calls,[a.model,b.model,a.model]);
    assert.equal(cloudCalls,0);
    return; // the following CI repair fixture uses an existing two-file target
   }
   const {inspectMax2RepairEvidence}=await import('../src/evolution/max2-repair-evidence.js');
   const failedSha='b'.repeat(40);
   const executedTests=[{name:'test',command:'test',passed:false,executed:true,error:'Regression failed'}];
   assert.deepEqual(terminal.result_json.bridge_preparation.max2_receipt_proof.requestedTests,terminal.tests_json);
   const failed=await f.repository.update(job.id,{status:'REPAIR_REQUIRED',tests_json:executedTests,result_json:{...terminal.result_json,
     candidate_ci_failure:{run_id:42,failed_candidate_sha:failedSha,candidate_sha:failedSha,base_sha:HEAD_SHA,
      teacher_request_id:'approved-request',files:[codePath,testPath],observed_at:new Date().toISOString()}}},{expected:terminal});
   const evidence=await inspectMax2RepairEvidence(failed);
   assert.equal(evidence.kind,'MAX2_REPAIR_REVIEW_EVIDENCE_READY',JSON.stringify(evidence));
   assert.equal(evidence.executionPolicy,'LOCAL_ONLY');assert.equal(evidence.proposedReviewSha,failedSha);
   assert.equal(evidence.source,'CANDIDATE_CI_FAILURE');assert.equal(evidence.newOwnerGrantRequired,true);
   assert.equal(evidence.authorizationGranted,false);assert.equal(evidence.freshExternalFailureVerified,false);
   assert.match(evidence.repairEvidenceDigest,/^[a-f0-9]{64}$/);
   assert.deepEqual(await inspectMax2RepairEvidence(failed),evidence);
   const {verifyMax2RepairCandidateFailure}=await import('../src/evolution/max2-repair-evidence.js');
   const repairRepo='adrienlopezcarreras-pixel/meliturgos-cloudflare';
   const repairEnv={MEL_GITHUB_REPOSITORY:repairRepo,MEL_GITHUB_BRANCH:branch,MEL_GITHUB_TOKEN:'fixture-token-not-real'};
   let readCount=0;
   const repairFetch=(patch={},head=failedSha,jobsPatch={},latestPatch={})=>{
    let runReads=0;
    return async(url,init)=>{
     readCount++;assert.equal(init.redirect,'manual');
     const u=String(url);
     if(u.endsWith('/actions/runs/42'))return Response.json({id:42,name:'full-candidate-ci',head_branch:branch,head_sha:failedSha,
      status:'completed',conclusion:'failure',run_attempt:2,repository:{full_name:repairRepo},head_repository:{full_name:repairRepo},...patch,...(++runReads>1?latestPatch:{})});
     if(u.endsWith('/actions/runs/42/attempts/2/jobs?per_page=100'))return Response.json({total_count:1,jobs:[{
      id:431,run_id:42,run_attempt:2,head_sha:failedSha,status:'completed',conclusion:'failure',name:'Linux regression',
      steps:[{number:4,name:'Run tests',conclusion:'failure'}]}],...jobsPatch});
     if(u.endsWith('/git/ref/heads/candidate/mel-clean-autonomy'))return Response.json({object:{sha:head}});
     if(u.endsWith('/commits/candidate%2Fmel-clean-autonomy'))return Response.json({sha:head});
     if(u.includes('/contents/')&&u.endsWith('?ref='+failedSha))return Response.json({type:'file',content:'ZXhwb3J0IGNvbnN0IGZpeHR1cmUgPSB0cnVlOw==',encoding:'base64',sha:'c'.repeat(40)});
     throw Error('unexpected network read');
    };};
   const verifyFailure=(patch={},head=failedSha,jobsPatch={},latestPatch={})=>verifyMax2RepairCandidateFailure({job:failed,env:repairEnv,fetchImpl:repairFetch(patch,head,jobsPatch,latestPatch)});
   const freshProof=await verifyFailure();
   assert.equal(freshProof.kind,'MAX2_REPAIR_EXTERNAL_FAILURE_VERIFIED',JSON.stringify(freshProof));
   assert.equal(freshProof.freshExternalFailureVerified,true);assert.equal(freshProof.authorizationGranted,false);
   assert.match(freshProof.externalDigest,/^[a-f0-9]{64}$/);assert.equal(readCount,4);
   assert.equal(freshProof.external.runAttempt,2);
   assert.deepEqual(freshProof.external.diagnostics,[{jobId:431,name:'Linux regression',conclusion:'failure',steps:[{number:4,name:'Run tests',conclusion:'failure'}]}]);
   assert.equal((await verifyFailure({},failedSha,{total_count:2})).code,'MAX2_REPAIR_CI_JOBS_UNVERIFIED');
   assert.equal((await verifyFailure({run_attempt:undefined})).code,'MAX2_REPAIR_CI_RUN_MISMATCH');
   assert.equal((await verifyFailure({},failedSha,{}, {run_attempt:3,status:'in_progress',conclusion:null})).code,'MAX2_REPAIR_CI_ATTEMPT_CHANGED');
   const wrongAttempt={id:431,run_id:42,run_attempt:1,head_sha:failedSha,status:'completed',conclusion:'failure',name:'Linux regression'};
   assert.equal((await verifyFailure({},failedSha,{jobs:[wrongAttempt]})).code,'MAX2_REPAIR_CI_JOBS_UNVERIFIED');
   assert.equal((await verifyFailure({conclusion:'success'})).code,'MAX2_REPAIR_CI_RUN_MISMATCH');
   assert.equal((await verifyFailure({head_sha:HEAD_SHA})).code,'MAX2_REPAIR_CI_RUN_MISMATCH');
   assert.equal((await verifyFailure({},HEAD_SHA)).code,'MAX2_REPAIR_CANDIDATE_STALE');
   const {prepareMax2RepairReviewDraft}=await import('../src/evolution/max2-repair-evidence.js');
   const council={status:'DEGRADED',degraded:true,degraded_reason:'NOT_ENOUGH_ZERO_COST_PROVIDERS',
    phase:'STATE_OF_PLAY_BEFORE_DEVELOPMENT',teacher_required:true,council_ready_for_teacher:true,development_allowed:false,
    providers_attempted:[],providers_succeeded:[],responses:[],context:{target_sha:failedSha,job_id:job.id,repair_evidence_digest:evidence.repairEvidenceDigest}};
   const draft=(c=council)=>prepareMax2RepairReviewDraft({job:failed,env:repairEnv,council:c,fetchImpl:repairFetch()});
   const review=await draft();
   assert.equal(review.kind,'MAX2_REPAIR_TEACHER_DRAFT_READY',JSON.stringify(review));
   assert.equal(review.request.target_sha,failedSha);
   assert.equal(review.request.provenance.revision_of,'approved-request');
   assert.equal(review.request.spec.repair_evidence_digest,evidence.repairEvidenceDigest);
   assert.deepEqual(review.request.inspection.evidence.map(x=>x.path),[codePath,testPath]);
   assert.equal(review.reviewQueued,false);assert.equal(review.authorizationGranted,false);
   const again=await draft();
   assert.deepEqual(again.request,review.request);
   assert.deepEqual(again.handoff,review.handoff);
   const {planSha256:focusHash}=await import('../src/portability/atomic-dispatch.mjs');
   const repairFocus={schema:'mel.max2.local-focus/v1',candidateSha:failedSha,ranges:await Promise.all([codePath,testPath].map(async path=>({path,startLine:1,endLine:1,excerptSha256:await focusHash('export const fixture = true;')})))};
   const focusedDraft=await prepareMax2RepairReviewDraft({job:failed,env:repairEnv,council,localFocus:repairFocus,fetchImpl:repairFetch()});
   assert.equal(focusedDraft.kind,'MAX2_REPAIR_TEACHER_DRAFT_READY',JSON.stringify(focusedDraft));
   assert.deepEqual(focusedDraft.request.spec.local_focus,repairFocus);
   assert.notEqual(focusedDraft.request.request_id,review.request.request_id);
   const invalidFocus=structuredClone(repairFocus);invalidFocus.ranges[0].excerptSha256='f'.repeat(64);
   assert.equal((await prepareMax2RepairReviewDraft({job:failed,env:repairEnv,council,localFocus:invalidFocus,fetchImpl:repairFetch()})).code,'MAX2_LOCAL_FOCUS_EXCERPT_MISMATCH');
   assert.match(review.request.request_id,/^max2-repair-[a-f0-9]{64}$/);
   const {inspectMax2RepairReviewAnswer}=await import('../src/evolution/max2-repair-evidence.js');
   const reply={request_id:review.request.request_id,target_sha:failedSha,packet_digest:review.handoff.integrity.digest,
    verdict:'APPROVE_PLAN',feedback:'Correct the exact regression'};
   const answer=(patch={})=>inspectMax2RepairReviewAnswer({job:failed,env:repairEnv,council,handoff:review.handoff,reply,fetchImpl:repairFetch(),...patch});
   const matched=await answer();
   assert.equal(matched.kind,'MAX2_REPAIR_REVIEW_ANSWER_MATCHED',JSON.stringify(matched));
   assert.equal(matched.teacherAuthenticationVerified,false);assert.equal(matched.authorizationGranted,false);
   assert.match(matched.reviewAnswerDigest,/^[a-f0-9]{64}$/);
   const {authenticateMax2RepairReviewAnswer}=await import('../src/evolution/max2-repair-evidence.js');
   const {planSha256}=await import('../src/portability/atomic-dispatch.mjs');
   const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
   const pub=await crypto.subtle.exportKey('jwk',keys.publicKey);
   const kid=await planSha256(JSON.stringify({crv:'P-256',kty:'EC',x:pub.x,y:pub.y}));
   const signed={schema:'mel.max2.repair-teacher-attestation/v1',keyId:kid,reviewAnswerDigest:matched.reviewAnswerDigest};
   const bytes=new TextEncoder().encode(JSON.stringify(signed));
   const signature=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,bytes)).toString('base64url');
   const attestation={...signed,signature};
   const trustedEnv={...repairEnv,MEL_MAX2_REPAIR_TEACHER_PUBLIC_KEY_JWK:JSON.stringify(pub)};
   const authenticate=(patch={})=>authenticateMax2RepairReviewAnswer({job:failed,env:trustedEnv,council,handoff:review.handoff,
     reply,attestation,fetchImpl:repairFetch(),...patch});
   const authenticated=await authenticate();
   assert.equal(authenticated.kind,'MAX2_REPAIR_TEACHER_AUTHENTICATED',JSON.stringify(authenticated));
   assert.equal(authenticated.teacherAuthenticationVerified,true);
   assert.equal(authenticated.authorizationGranted,false);assert.equal(authenticated.reviewQueued,false);
   assert.equal((await authenticate({env:repairEnv})).code,'MAX2_REPAIR_TEACHER_TRUST_KEY_REQUIRED');
   assert.equal((await authenticate({reply:{...reply,feedback:'Altered signed feedback'}})).code,'MAX2_REPAIR_TEACHER_SIGNED_ANSWER_MISMATCH');
   assert.equal((await authenticate({attestation:{...attestation,keyId:'a'.repeat(64)}})).code,'MAX2_REPAIR_TEACHER_ATTESTATION_INVALID');
   const broken=Buffer.from(signature,'base64url');broken[0]^=1;
   assert.equal((await authenticate({attestation:{...attestation,signature:broken.toString('base64url')}})).code,'MAX2_REPAIR_TEACHER_SIGNATURE_INVALID');
   assert.equal((await authenticate({attestation:{...attestation,publicKey:pub}})).code,'MAX2_REPAIR_TEACHER_ATTESTATION_INVALID');
   const wrongKeys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
   const wrongPub=await crypto.subtle.exportKey('jwk',wrongKeys.publicKey);
   assert.equal((await authenticate({env:{...repairEnv,MEL_MAX2_REPAIR_TEACHER_PUBLIC_KEY_JWK:JSON.stringify(wrongPub)}})).code,'MAX2_REPAIR_TEACHER_ATTESTATION_INVALID');
   assert.deepEqual(await f.repository.get(job.id),failed);

   assert.equal((await answer({reply:{...reply,target_sha:HEAD_SHA}})).code,'TEACHER_REVIEW_TARGET_SHA_MISMATCH');
   assert.equal((await answer({reply:{...reply,packet_digest:'f'.repeat(64)}})).code,'TEACHER_REVIEW_PACKET_DIGEST_MISMATCH');
   assert.equal((await answer({reply:{...reply,verdict:'REJECT'}})).code,'MAX2_REPAIR_TEACHER_REVIEW_NOT_APPROVED');
   const altered=structuredClone(review.handoff);altered.request.objective+=' changed';
   assert.equal((await answer({handoff:altered})).code,'TEACHER_HANDOFF_INTEGRITY_MISMATCH');
   assert.deepEqual(await f.repository.get(job.id),failed);
   const {prepareMax2RepairRevision,stageMax2RepairRevision}=await import('../src/evolution/max2-repair-revision.js');
   const revise=()=>prepareMax2RepairRevision({job:failed,env:trustedEnv,council,handoff:review.handoff,reply,attestation,fetchImpl:repairFetch()});
   const revision=await revise();
   assert.equal(revision.kind,'MAX2_REPAIR_REVISION_PREPARED',JSON.stringify(revision));
   assert.equal(revision.marker.attempt,1);assert.equal(revision.marker.executionPolicy,'LOCAL_ONLY');
   assert.deepEqual((await revise()),revision);
   assert.deepEqual(revision.result_json.max2_repair_archive[0].snapshot.result_json,failed.result_json);
   assert.deepEqual(revision.result_json.max2_repair_archive[0].snapshot.files_json,failed.files_json);
   assert.equal(revision.result_json.max2_local_journal,undefined);
   assert.equal(revision.result_json.teacher_bridge.review.feedback,matched.evidence.feedback);
   assert.equal(revision.authorizationGranted,false);
   const stageArgs={env:{...trustedEnv,DB:db,MEL_MAX2_REPAIR_STAGING_ENABLED:'true'},jobId:job.id,
    confirmation:{confirm:true,revisionDigest:revision.marker.revisionDigest,ownerControlVersion},
    council,handoff:review.handoff,reply,attestation,fetchImpl:repairFetch()};
   assert.equal((await stageMax2RepairRevision(stageArgs)).code,'MAX2_REPAIR_STAGE_STOP_REQUIRED');
   assert.deepEqual(await f.repository.get(job.id),failed);
   assert.equal((await draft({...council,providers_attempted:['workers-ai:test']})).code,'MAX2_REPAIR_LOCAL_COUNCIL_CONTRACT_REQUIRED');
   assert.equal((await draft({...council,context:{...council.context,target_sha:HEAD_SHA}})).code,'MAX2_REPAIR_FRESH_COUNCIL_REQUIRED');

   const badRequest=structuredClone(failed);
   badRequest.result_json.bridge_preparation.max2_receipt_proof.requestedTests[0].name='test:smoke';
   badRequest.result_json.bridge_preparation.max2_receipt_proof.requestedTests[0].command='test:smoke';
   assert.equal((await inspectMax2RepairEvidence(badRequest)).code,'MAX2_REPAIR_PRIOR_PACKAGE_UNVERIFIED');
   const tampered={...failed,files_json:[{...failed.files_json[0],content:'altered'},...failed.files_json.slice(1)]};
   assert.equal((await inspectMax2RepairEvidence(tampered)).code,'MAX2_REPAIR_PRIOR_PACKAGE_UNVERIFIED');
   const repairWait=await run();
   assert.equal(repairWait.code,'MAX2_REPAIR_REAUTHORIZATION_REQUIRED');
   assert.deepEqual(repairWait.repairEvidence,evidence);
   assert.deepEqual(await f.repository.get(job.id),failed);
   assert.equal(calls.length,version===8?2:3);assert.equal(cloudCalls,0);
   const stop=await setAutonomyControl(db,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
   assert.equal((await run()).kind,'WAIT');
   const stagedArgs={...stageArgs,confirmation:{...stageArgs.confirmation,ownerControlVersion:stop.owner_control_version}};
   // A technical pause without an actual owner STOP is not sufficient.
   const stopRow=await db.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first();
   const technical=JSON.parse(stopRow.metadata_json);delete technical.owner_stopped;
   await db.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?').bind(JSON.stringify(technical),'mel-autonomy-control').run();
   assert.equal((await stageMax2RepairRevision(stagedArgs)).code,'MAX2_REPAIR_STAGE_STOP_REQUIRED');
   await db.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?').bind(stopRow.metadata_json,'mel-autonomy-control').run();
   assert.equal((await stageMax2RepairRevision(stagedArgs)).code,'MAX2_REPAIR_STAGE_CAS_CONFLICT');
   await db.prepare("DELETE FROM dev_bridge_state WHERE bridge_id='runtime-lease:autonomy-heartbeat'").run();
   assert.equal((await stageMax2RepairRevision({...stagedArgs,confirmation:{...stagedArgs.confirmation,revisionDigest:'a'.repeat(64)}})).code,'MAX2_REPAIR_STAGE_CONFIRMATION_MISMATCH');
   const {maybeHandleAutonomyApi}=await import('../src/evolution/autonomy-api.js');
   const ownerEnv={...stagedArgs.env,MELITURGOS_USER:'fixture-owner',MELITURGOS_PASSWORD:'fixture-password-not-real'};
   let scheduled=0;
   const ownerApi=(body,headers={},envOverride=ownerEnv,method='POST')=>maybeHandleAutonomyApi(new Request('https://fixture.example/api/gen2/autonomy/max2-repair',{
    method,headers:{'content-type':'application/json',...headers},...(method==='POST'?{body:JSON.stringify(body)}:{})}),
    envOverride,{fetchImpl:repairFetch(),waitUntil:()=>{scheduled++;},prepareLaunch:async()=>{throw Error('UNEXPECTED_LAUNCH');}});
   const input={jobId:job.id,council,handoff:review.handoff,reply,attestation};
   const authHeaders={authorization:'Bearer fixture-password-not-real'};
   assert.equal((await ownerApi({...input,action:'preview'})).status,401);
   assert.equal((await ownerApi({...input,action:'preview'},authHeaders,{...ownerEnv,MEL_MAX2_REPAIR_STAGING_ENABLED:'false'})).status,409);
   assert.equal((await ownerApi(input,authHeaders,ownerEnv,'GET')).status,405);
   const drafted=await (await ownerApi({jobId:job.id,council,action:'draft'},authHeaders)).json();
   assert.equal(drafted.kind,'MAX2_REPAIR_TEACHER_DRAFT_READY');
   assert.deepEqual(drafted.handoff,review.handoff);
   const preview=await (await ownerApi({...input,action:'preview'},authHeaders)).json();
   assert.equal(preview.kind,'MAX2_REPAIR_REVISION_PREPARED',JSON.stringify(preview));
   assert.deepEqual(preview.marker,revision.marker);assert.equal(preview.ownerStopObserved,true);
   assert.equal(preview.result_json,undefined);assert.equal(preview.ownerControlVersion,stop.owner_control_version);
   assert.deepEqual(await f.repository.get(job.id),failed);
   const staged=await (await ownerApi({...input,action:'stage',confirmation:stagedArgs.confirmation},authHeaders)).json();
   assert.equal(staged.kind,'MAX2_REPAIR_REVISION_STAGED',JSON.stringify(staged));
   assert.equal(scheduled,0);
   const next=await f.repository.get(job.id);
   assert.equal(next.status,'TEACHER_APPROVED');
   assert.deepEqual(next.files_json,[]);assert.deepEqual(next.result_json,revision.result_json);
   assert.equal((await verifyMax2BridgeAuthorization(db,next)).allowed,false);
   assert.equal((await run()).kind,'WAIT');
   assert.equal((await stageMax2RepairRevision(stagedArgs)).code,'MAX2_REPAIR_STAGE_SOURCE_REQUIRED');
   assert.equal((await (await import('../src/evolution/autonomy-control.js')).getAutonomyControl(db)).paused,true);
   const {canAuthorizeMax2RepairPilot,canAuthorizeMax2Pilot,readMax2OwnerCutover,normalizeMax2CutoverRequest}=await import('../src/evolution/max2-owner-cutover.js');
   const repairRequest={schema:'mel.max2.cutover-request/v1',confirm:true,safetyReviewDigest:'c'.repeat(64),
    jobId:job.id,candidateSha:failedSha,teacherRequestId:revision.marker.teacherRequestId,workerSha,executionPolicy:'LOCAL_ONLY',
    localPublication:true,repairRevisionDigest:revision.marker.revisionDigest,modelSpecs,implementationSpec,ttlMinutes:60};
   assert.equal(await canAuthorizeMax2RepairPilot(next,repairRequest),true);
   const {max2RepairScope,assertMax2RepairSourceBytes}=await import('../src/evolution/max2-repair-scope.js');
   const repairScope=max2RepairScope(next);
   assert.deepEqual(repairScope.files.map(f=>f.path),[codePath,testPath]);
   const focusedScopeJob=structuredClone(next);focusedScopeJob.result_json.teacher_bridge.request.spec.local_focus=repairFocus;
   assert.deepEqual(max2RepairScope(focusedScopeJob).localFocus,repairFocus);
   assert.equal(await canAuthorizeMax2RepairPilot(focusedScopeJob,repairRequest),false);
   const reviewedSource=repairScope.files.map(f=>({path:f.path,content:'export const fixture = true;'}));
   assert.equal(await assertMax2RepairSourceBytes(repairScope,reviewedSource),true);
   await assert.rejects(assertMax2RepairSourceBytes(repairScope,[...reviewedSource,{path:'src/extra.js',content:'x'}]),{code:'MAX2_REPAIR_SOURCE_SCOPE_CHANGED'});
   await assert.rejects(assertMax2RepairSourceBytes(repairScope,[{...reviewedSource[0],content:'export const fixture = false;'},reviewedSource[1]]),{code:'MAX2_REPAIR_SOURCE_SCOPE_CHANGED'});
   assert.equal(canAuthorizeMax2Pilot(next,repairRequest),false);
   const {assertMax2RepairPackageNovelty}=await import('../src/evolution/max2-repair-package-guard.js');
   const originalFiles=next.result_json.max2_repair_archive[0].snapshot.files_json;
   await assert.rejects(assertMax2RepairPackageNovelty(next,originalFiles),{code:'MAX2_REPAIR_REJECTED_CODE_REPLAY'});
   const reordered=originalFiles.map(f=>({...f,reason:'different reason',content:f.path===testPath?f.content+'\\n// new test only':f.content})).reverse();
   await assert.rejects(assertMax2RepairPackageNovelty(next,reordered),{code:'MAX2_REPAIR_REJECTED_CODE_REPLAY'});
   assert.equal(await assertMax2RepairPackageNovelty(next,originalFiles.map(f=>({...f,content:f.path===codePath?f.content+'\\n// changed code':f.content}))),true);
   await assert.rejects(prepareApprovedImplementationProposal({env,repository:f.repository,job:next,fetchImpl}),{code:'MAX2_RECEIPT_RUNTIME_REQUIRED'});
   const {prepareApprovedBridgePackage}=await import('../src/evolution/autonomy-bridge-preparer.js');
   await assert.rejects(prepareApprovedBridgePackage({env,repository:f.repository,job:next,fetchImpl}),{code:'MAX2_RECEIPT_RUNTIME_REQUIRED'});

   assert.equal(await canAuthorizeMax2RepairPilot(next,{...repairRequest,repairRevisionDigest:'f'.repeat(64)}),false);
   const alteredArchive=structuredClone(next);alteredArchive.result_json.max2_repair_archive[0].snapshot.goal+=' altered';
   assert.equal(await canAuthorizeMax2RepairPilot(alteredArchive,repairRequest),false);
   const alteredFeedback=structuredClone(next);alteredFeedback.result_json.teacher_bridge.review.feedback+=' altered';
   assert.equal(await canAuthorizeMax2RepairPilot(alteredFeedback,repairRequest),false);
   assert.equal(normalizeMax2CutoverRequest({...repairRequest,executionPolicy:'METERED_CLOUD'}),null);
   // Explicit owner launch and the repair grant share one CAS; no ungranted
   // intermediate running state is required.
   const launch={enabled:true,paused:false,source:'owner-ui-launch-gate',launch_approved_sha:workerSha,
    launch_approved_at:new Date().toISOString(),launch_gate_digest:'f'.repeat(64)};
   const granted=await setOwnerMaxAutonomy(db,{...launch,expected_updated_at:stop.updated_at,max2_cutover_request:repairRequest});
   assert.equal(granted.max2_cutover.repairRevisionDigest,revision.marker.revisionDigest);
   assert.equal((await readMax2OwnerCutover(db,next)).allowed,true);
   assert.equal((await readMax2OwnerCutover(db,alteredArchive)).allowed,false);
   const blocked=await runMax2RuntimeHandoff({env,job:next,runtimeLeaseOwner:'fixture-repair',fetchImpl});
   assert.equal(blocked.code,'MAX2_REPAIR_RUNTIME_DISABLED');
   await setAutonomyControl(db,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
   assert.equal((await readMax2OwnerCutover(db,next)).allowed,false);
   assert.equal(calls.length,version===8?2:3);assert.equal(cloudCalls,0);
  }
 }finally{db.close();}
});

test('oversized ordinary local planning retains exact mission and marked Unicode prefixes',()=>{
 const job={goal:'Fix canonical runtime with regression tests',optional_context:{roadmap_id:'MEL-WORK-01'},result_json:{}};
 const bridge={review:{feedback:'Keep the exact scope and test the failure.'}};
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:HEAD_SHA,files:Array.from({length:5},(_,i)=>({path:'src/file'+i+'.js',sha:String(i+1).repeat(40),excerpt:('file'+i+' r\u00e9sum\u00e9 \u{1f600} '+String(i)+'\n').repeat(180)}))};
 const original=structuredClone(code);const msg=createMax2LocalPlanningMessages(job,bridge,code)[0].content;
 assert.ok(new TextEncoder().encode(msg).length<=1900);assert.ok(msg.includes(job.goal)&&msg.includes(bridge.review.feedback)&&msg.includes(HEAD_SHA));
 for(const f of code.files){assert.ok(msg.includes(f.path+' @ '+f.sha));assert.ok(msg.includes(f.excerpt.slice(0,10)));}
 assert.equal(msg.split('[Excerpt shortened; remainder omitted]').length-1,5);assert.ok(!msg.includes('\uFFFD'));assert.deepEqual(code,original);
 for(const scoped of [{...code,local_focus:{}},{...code,repair_scope:{}},{...code,files:code.files.map(f=>({...f,startLine:1,endLine:180}))}])assert.throws(()=>createMax2LocalPlanningMessages(job,bridge,scoped),{code:'MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE'});
 assert.throws(()=>createMax2LocalPlanningMessages({...job,goal:'x'.repeat(2000)},bridge,code),{code:'MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE'});
});


test('local proof-recipe overflow retains exact objective and explicit partial source evidence',async()=>{
 const {proofRecipeRoadmapItem}=await import('../src/roadmap/proof-recipe-contracts.js');
 const {roadmapCodeMissionGoal}=await import('../src/evolution/roadmap-code-missions.js');
 const item=proofRecipeRoadmapItem({id:'MEL-AUG-01',title:'.augmentio fan-out parallel',priority:'P0'});
 assert.ok(item);
 const job={goal:roadmapCodeMissionGoal(item),optional_context:{roadmap_id:item.id},result_json:{}};
 const bridge={review:{feedback:'Exercise the real behavior and negative cases.'}};
 const files=[...item.code_paths,...item.test_paths,'src/evolution/autonomy-runtime.js'].map((path,i)=>({path,sha:String(i+1).repeat(40),excerpt:('source'+i+' exact code prefix \u{1f600}\n').repeat(170)}));
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:HEAD_SHA,files};
 const original=structuredClone(code);
 const msg=createMax2LocalPlanningMessages(job,bridge,code)[0].content;
 assert.ok(new TextEncoder().encode(msg).length<=1900);
 assert.ok(msg.includes(job.goal)&&msg.includes(bridge.review.feedback)&&msg.includes(HEAD_SHA)&&msg.includes(item.id));
 assert.ok(msg.includes(files[0].path+' @ '+files[0].sha));
 assert.ok(msg.includes(files[0].excerpt.slice(0,6)));
 for(const section of ['FICHIERS:','CHANGEMENTS:','REUTILISATION:','TESTS:','RISQUES:','ROLLBACK:','CRITERES_DE_FIN:','LIVE_CHECKS:'])assert.ok(msg.includes(section),section);
 assert.deepEqual(code,original);
 assert.ok(!msg.includes('\uFFFD'));
 for(const scoped of [{...code,local_focus:{}},{...code,repair_scope:{}},{...code,files:files.map(f=>({...f,startLine:1,endLine:170}))}])assert.throws(()=>createMax2LocalPlanningMessages(job,bridge,scoped),{code:'MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE'});
});
test('compact overflow marks omitted source rows and keeps mandatory restrictions',()=>{
 const job={goal:'Exact objective '+ 'a'.repeat(1000),optional_context:{roadmap_id:'TEST-LONG'},result_json:{verify_existing_rejection:{repair_required:true}}};
 const bridge={review:{feedback:'Retain the complete objective and tests.'}};
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:HEAD_SHA,files:Array.from({length:5},(_,i)=>({path:'src/'+String(i)+'-'+('long-path-'.repeat(8))+'.js',sha:String(i+1).repeat(40),excerpt:'const actual = true;\n'.repeat(120)}))};
 const msg=createMax2LocalPlanningMessages(job,bridge,code)[0].content;
 assert.ok(new TextEncoder().encode(msg).length<=1900);
 assert.ok(msg.includes(job.goal)&&msg.includes(bridge.review.feedback)&&msg.includes(HEAD_SHA));
 assert.match(msg,/other inspected files omitted from prompt/);
 assert.match(msg,/VERIFY_EXISTING forbidden: previous proof rejected/);
 assert.ok(msg.includes(code.files[0].path+' @ '+code.files[0].sha));
 assert.throws(()=>createMax2LocalPlanningMessages({...job,goal:'x'.repeat(2000)},bridge,code),{code:'MAX2_LOCAL_PLANNING_CONTEXT_TOO_LARGE'});
});

test('local planner V2 bounds the requested output without rebinding legacy receipts',()=>{
 const job={goal:'Fix canonical runtime',optional_context:{roadmap_id:'TEST-PLAN-V2'},result_json:{}};
 const legacy={review:{feedback:'Keep exact scope'}};
 const bridge={...legacy,request:{spec:{local_planning_prompt_version:2}}};
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:HEAD_SHA,files:[{path:'src/runtime.js',sha:'a'.repeat(40),excerpt:'return false;'}]};
 const previous=createMax2LocalPlanningMessages(job,legacy,code)[0].content;
 assert.match(previous,/Choisis DECISION:/);assert.doesNotMatch(previous,/max 120 words/);
 for(const [j,k] of [[job,code],[{...job,goal:'Exact objective '+ 'a'.repeat(900)},{...code,files:Array.from({length:5},(_,i)=>({path:'src/'+i+'-'+('long-path-'.repeat(8))+'.js',sha:String(i+1).repeat(40),excerpt:'const actual = true;\n'.repeat(120)}))}]]){
  const before=structuredClone(k);const msg=createMax2LocalPlanningMessages(j,bridge,k)[0].content;
  assert.ok(new TextEncoder().encode(msg).length<=1900);
  assert.match(msg,/max 120 words/);assert.match(msg,/No prose or code/);
  for(const s of ['DECISION:','FICHIERS:','CHANGEMENTS:','REUTILISATION:','TESTS:','RISQUES:','ROLLBACK:','CRITERES_DE_FIN:','LIVE_CHECKS:',j.goal,legacy.review.feedback,HEAD_SHA,k.files[0].path])assert.ok(msg.includes(s),s);
  assert.deepEqual(k,before);
 }
 assert.equal(createMax2LocalPlanningMessages(job,legacy,code)[0].content,previous);
 assert.throws(()=>createMax2LocalPlanningMessages(job,{...legacy,request:{spec:{local_planning_prompt_version:6}}},code),{code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
});
