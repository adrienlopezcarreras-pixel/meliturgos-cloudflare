import {createMax2ApprovedPathExists} from './max2-approved-path-existence.js';
import {rememberCoderResult} from '../learning/max2-coder-feedback.js';
import {isMax2ReceiptMission} from './max2-owner-cutover.js';
import {assertMax2RepairPackageNovelty} from './max2-repair-package-guard.js';
import { isCouncilRejectedPackage } from './council-rejected-package.js';
import { assertRoadmapCodeChanges, roadmapCodeContract } from '../roadmap/roadmap-code-contracts.js';
import { createGitHubCodeReader } from '../capabilities/github-code-capabilities.js';
import { assertMentorCodeContract } from '../learning/mentor-code-contract.js';
import { createMentorEngine,createMax2MentorRequest,createMax2LocalMentorRequest,validateMax2MentorResponse } from '../learning/mentor-engine.js';

const SHA40 = /^[0-9a-f]{40}$/i;
const MAX_FILES = 8;
// Complete file: Mentor edits are applied on it; only the prompt is excerpted.
const MAX_SOURCE = 200_000;
const ALLOWED_TESTS = new Set(['test', 'test:mel', 'test:integration', 'test:acceptance', 'test:smoke', 'test:mvp', 'test:routes']);

// Pure reconstruction of the reviewed v1 coder prompt.
export function max2CoderProductionMessages(messages,request,productionContract){
 if(productionContract!==undefined&&productionContract!==1)return null;
 if(productionContract!==1||request.proofTarget||request.promptVersion!==2)return messages;
 const guided=messages.map(m=>m.role==='user'?{...m,content:'Use the approved plan. Check exact find text, scoped replacement and a regression assertion with expected result before returning JSON.\n'+m.content}:m);
 const bytes=list=>list.reduce((total,m)=>total+new TextEncoder().encode(m.content).length,0);
 if(bytes(guided)<=1900)return guided;
 // Preserve all reviewed evidence. A smaller fixed instruction can fit
 // where the full teaching instruction would unnecessarily block a job.
 const compact=messages.map(m=>m.role==='user'?{...m,content:'Check exact edit and regression result. JSON only.\n'+m.content}:m);
 return bytes(compact)<=1900?compact:null;
}

function requireTeacherApproved(job) {
  const bridge = job?.result_json?.teacher_bridge;
  const review = bridge?.review;
  if (String(job?.status || '').toUpperCase() !== 'TEACHER_APPROVED') {
    throw Object.assign(new Error('TEACHER_APPROVAL_REQUIRED'), { code: 'TEACHER_APPROVAL_REQUIRED' });
  }
  if (bridge?.status !== 'ANSWERED' || review?.verdict !== 'APPROVE_PLAN' || review?.development_allowed !== true) {
    throw Object.assign(new Error('TEACHER_APPROVAL_REQUIRED'), { code: 'TEACHER_APPROVAL_REQUIRED' });
  }
  if (!bridge?.request?.request_id || bridge.request.request_id !== review.request_id) {
    throw Object.assign(new Error('TEACHER_APPROVAL_CORRELATION_INVALID'), { code: 'TEACHER_APPROVAL_CORRELATION_INVALID' });
  }
  return bridge;
}

function requireImplementationProposal(job, teacher) {
  const proposal = job?.result_json?.implementation_proposal;
  if (proposal?.status !== 'READY') {
    throw Object.assign(new Error('IMPLEMENTATION_PROPOSAL_REQUIRED'), { code: 'IMPLEMENTATION_PROPOSAL_REQUIRED' });
  }
  if (proposal.teacher_request_id !== teacher.request.request_id) {
    throw Object.assign(new Error('IMPLEMENTATION_PROPOSAL_CORRELATION_INVALID'), { code: 'IMPLEMENTATION_PROPOSAL_CORRELATION_INVALID' });
  }
  if (!String(proposal.candidate_branch || '').startsWith('candidate/') || !SHA40.test(String(proposal.candidate_sha || ''))) {
    throw Object.assign(new Error('IMPLEMENTATION_CANDIDATE_INVALID'), { code: 'IMPLEMENTATION_CANDIDATE_INVALID' });
  }
  return proposal;
}

function codeConfig(env = {}, proposal) {
  const repository = String(env.MEL_GITHUB_REPOSITORY || 'adrienlopezcarreras-pixel/meliturgos-cloudflare');
  const branch = String(proposal?.candidate_branch || env.MEL_TEACHER_BRANCH || 'candidate/mel-clean-autonomy');
  if (!branch.startsWith('candidate/')) throw Object.assign(new Error('BRIDGE_PREPARATION_BRANCH_NOT_CANDIDATE'), { code: 'BRIDGE_PREPARATION_BRANCH_NOT_CANDIDATE' });
  if (env.MEL_TEACHER_BRANCH && String(env.MEL_TEACHER_BRANCH) !== branch) {
    throw Object.assign(new Error('BRIDGE_PREPARATION_BRANCH_MISMATCH'), { code: 'BRIDGE_PREPARATION_BRANCH_MISMATCH' });
  }
  return { repository, branch };
}

export function uniquePaths(proposal) {
  const out = [];
  // The roadmap contract's files come first: the coder may only edit files it
  // was shown. 30/10: FOUNDER-07's planner inspected neighbours but not
  // src/backup/restore-service.js, so every edit of it was refused.
  const contract = roadmapCodeContract(String(proposal?.roadmap_id || ''));
  const contractRows = contract ? [...contract.code_paths, ...contract.test_paths].map(path => ({ path })) : [];
  for (const row of [...contractRows, ...(Array.isArray(proposal?.inspected_files) ? proposal.inspected_files : [])]) {
    const value = String(row?.path || '').trim();
    if (!value || out.includes(value)) continue;
    out.push(value);
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

async function inspectSources(env, proposal, { fetchImpl = fetch } = {}) {
  const { repository, branch } = codeConfig(env, proposal);
  const approvedSha = String(proposal.candidate_sha || '').toLowerCase();
  const reader = createGitHubCodeReader({
    repository,
    branch,
    token: String(env?.MEL_GITHUB_TOKEN || ''),
    pinnedSha: approvedSha,
    fetchImpl,
  });
  // Immutable source inspection is read-only. If GitHub's commit API is
  // rate limited, retain the original strict mutable-head validation.
  async function inspectionHead() {
    if (env?.MEL_IMMUTABLE_PLANNING_ENABLED !== 'true') return reader.head();
    try {
      return await reader.approvedSnapshot();
    } catch (error) {
      if (error?.code !== 'CODE_APPROVED_SNAPSHOT_UNAVAILABLE') throw error;
      return reader.head();
    }
  }
  let headBefore;
  try {
    headBefore = await inspectionHead();
  } catch (error) {
    if (error?.code === 'CODE_HEAD_PIN_MISMATCH') {
      throw Object.assign(new Error('BRIDGE_PREPARATION_CANDIDATE_STALE'), {
        code: 'BRIDGE_PREPARATION_CANDIDATE_STALE',
        expected_sha: approvedSha,
        observed_sha: String(error?.observed_sha || '').toLowerCase() || null,
      });
    }
    throw error;
  }
  if (!SHA40.test(String(headBefore?.sha || '')) || String(headBefore.sha).toLowerCase() !== approvedSha) {
    throw Object.assign(new Error('BRIDGE_PREPARATION_CANDIDATE_STALE'), {
      code: 'BRIDGE_PREPARATION_CANDIDATE_STALE',
      expected_sha: approvedSha,
      observed_sha: SHA40.test(String(headBefore?.sha || '')) ? String(headBefore.sha).toLowerCase() : null,
    });
  }

  const files = [];
  const contract = roadmapCodeContract(String(proposal?.roadmap_id || ''));
  const repairScope=proposal.max2_repair_scope;
  for (const path of repairScope?repairScope.files.map(f=>f.path):uniquePaths(proposal)) {
    try {
      const source = await reader.read(path);
      const content = String(source.content || '');
      if (content.length > MAX_SOURCE) {if(repairScope)throw Object.assign(Error('MAX2_REPAIR_SOURCE_SCOPE_CHANGED'),{code:'MAX2_REPAIR_SOURCE_SCOPE_CHANGED'});continue;}
      files.push({ path: source.path, content });
    } catch (error) {
      if(repairScope)throw Object.assign(Error('MAX2_REPAIR_SOURCE_SCOPE_CHANGED'),{code:'MAX2_REPAIR_SOURCE_SCOPE_CHANGED'});
      // A new contract test is a known, empty creation target only after an
      // immutable 404. A timeout/503 never authorizes overwriting unknown code.
      if (contract?.test_paths.includes(path)) {
        if (Number(error?.status) === 404 &&
            (!String(proposal.roadmap_id||'').startsWith('ROADMAP-PROOF-')||!await createMax2ApprovedPathExists({repository,branch,pinnedSha:approvedSha,token:String(env?.MEL_GITHUB_TOKEN||''),fetchImpl})(path)))
          files.push({ path, content: '', absent_at_candidate: true });
        else throw Object.assign(new Error('BRIDGE_PREPARATION_TEST_CONTEXT_UNAVAILABLE'), {code:'BRIDGE_PREPARATION_TEST_CONTEXT_UNAVAILABLE'});
      }
    }
  }
  if(repairScope){const {assertMax2RepairSourceBytes}=await import('./max2-repair-scope.js');await assertMax2RepairSourceBytes(repairScope,files);}
  if (!files.length) throw Object.assign(new Error('BRIDGE_PREPARATION_SOURCE_REQUIRED'), { code: 'BRIDGE_PREPARATION_SOURCE_REQUIRED' });

  let headAfter;
  try {
    headAfter = await inspectionHead();
  } catch (error) {
    if (error?.code === 'CODE_HEAD_PIN_MISMATCH') {
      throw Object.assign(new Error('CANDIDATE_HEAD_CHANGED_DURING_INSPECTION'), {
        code: 'CANDIDATE_HEAD_CHANGED_DURING_INSPECTION',
        expected_sha: approvedSha,
        observed_sha: String(error?.observed_sha || '').toLowerCase() || null,
      });
    }
    throw error;
  }
  if (String(headAfter?.sha || '').toLowerCase() !== String(headBefore.sha).toLowerCase()) {
    throw Object.assign(new Error('CANDIDATE_HEAD_CHANGED_DURING_INSPECTION'), {
      code: 'CANDIDATE_HEAD_CHANGED_DURING_INSPECTION',
      expected_sha: approvedSha,
      observed_sha: SHA40.test(String(headAfter?.sha || '')) ? String(headAfter.sha).toLowerCase() : null,
    });
  }
  return { repository, branch, candidate_sha: headAfter.sha, files };
}

function normalizeTests(tests = []) {
  // A model-selected smoke cannot stand in for preservation of existing behavior.
  const values = ['test'];
  for (const name of Array.isArray(tests) ? tests : []) {
    const value = String(name || '');
    if (!ALLOWED_TESTS.has(value) || values.includes(value)) continue;
    values.push(value);
    if (values.length >= 4) break;
  }
  if (!values.length) values.push('test:smoke');
  return values.map((name) => ({ name, command: name, passed: false }));
}

function repairMarker(job) {
  const bridge = job?.result_json?.dev_bridge;
  if (bridge?.needs_repair !== true) return '';
  // A failure received before the current Teacher approval belongs to a plan
  // replaced after a candidate SHA change: repairing it targets files the new
  // plan never inspected (MENTOR_UNINSPECTED_PATH). It stays in result_json.
  const failedAt = Date.parse(String(bridge.received_at || ''));
  const approvedAt = Date.parse(String(job?.result_json?.teacher_bridge?.reviewed_at || ''));
  if (SHA40.test(String(job?.result_json?.candidate_ci_failure?.base_sha || ''))) return String(bridge.received_at || '');
  if (Number.isFinite(failedAt) && Number.isFinite(approvedAt) && failedAt < approvedAt) return '';
  return String(bridge.received_at || '');
}

export function reusablePackage(job, proposal) {
  const existing = job?.result_json?.bridge_preparation;
  if (existing?.status !== 'READY') return null;
  if (existing.teacher_request_id !== proposal.teacher_request_id) return null;
  if (existing.candidate_branch !== proposal.candidate_branch) return null;
  if (String(existing.candidate_sha || '').toLowerCase() !== String(proposal.candidate_sha || '').toLowerCase()) return null;
  if (!Array.isArray(job.files_json) || !job.files_json.length) return null;
  if (!Array.isArray(job.tests_json) || !job.tests_json.length) return null;
  const marker = repairMarker(job);
  if (marker && existing.repair_for_received_at !== marker) return null;
  return { ...existing, reused: true };
}

/**
 * Converts an approved, already-inspected multi-AI implementation plan into a
 * bounded structured package that the local Dev Bridge can actually apply.
 * It never commits or deploys production. All generated paths are revalidated
 * by MentorEngine and later again by LocalDevBridge. A failed bridge test may
 * trigger a repair proposal for the same approved goal, but never expands the
 * Teacher-approved scope or bypasses the release gate.
 */
export async function prepareApprovedBridgePackage(options = {}) {
  return prepareBridgePackageInternal(options);
}

async function prepareBridgePackageInternal({
  env,
  repository,
  job,
  fetchImpl = fetch,
  mentorEngine = null,
} = {}, max2 = null) {
  if (!repository || !job) throw Object.assign(new Error('BRIDGE_PREPARATION_INPUT_REQUIRED'), { code: 'BRIDGE_PREPARATION_INPUT_REQUIRED' });
  let current = await repository.get(job.id);
  if (!current) throw Object.assign(new Error('JOB_NOT_FOUND'), { code: 'JOB_NOT_FOUND' });
  // A receipt-backed MAX2 mission must never be regenerated by MAX1.
  // Leave the canonical checkpoint and all receipts intact.
  if (!max2 && isMax2ReceiptMission(current)) {
    throw Object.assign(new Error('MAX2_RECEIPT_RUNTIME_REQUIRED'), { code: 'MAX2_RECEIPT_RUNTIME_REQUIRED' });
  }

  // The runtime passes the persisted claim snapshot. Never spend another
  // Mentor round under a successor claim if our invocation started late.
  const expectedAttemptId = job.result_json?.bridge_preparation_attempt?.attempt_id;
  if (expectedAttemptId != null && current.result_json?.bridge_preparation_attempt?.attempt_id !== expectedAttemptId) {
    throw Object.assign(new Error('BRIDGE_PREPARATION_ATTEMPT_SUPERSEDED'), { code: 'BRIDGE_PREPARATION_ATTEMPT_SUPERSEDED' });
  }
  if (max2 && !await max2.verify(current)) throw Object.assign(new Error('MAX2_BRIDGE_FENCE_LOST'), {code:'MAX2_BRIDGE_FENCE_LOST'});
  const teacher = requireTeacherApproved(current);
  const implementation = requireImplementationProposal(current, teacher);
  const code = await inspectSources(env, implementation, { fetchImpl });
  const repairRevision=Boolean(current.result_json?.max2_repair_revision);
  const cachedPrepared = current.result_json?.bridge_preparation?.mentor?.provenance;
  const revalidatePrepared = cachedPrepared?.source === 'prepared-package' && !max2?.generated;
  const reused = reusablePackage(current, implementation);
  const checkPreparedSource = !repairRevision && !max2?.generated && (revalidatePrepared || Boolean(reused));
  // A prepared packet can change on main without changing the approved plan.
  // It may also first appear after a model proposal was cached. Prefer a valid
  // authorized packet; absence of an optional packet keeps the model cache.
  // A known prepared source still requires a successful revision read.
  const checkedPrepared = checkPreparedSource
    ? await preparedMissionPackage(env, code, current, code.files, fetchImpl, { required: revalidatePrepared })
    : null;
  const preparedRevisionMatches = revalidatePrepared
    ? Boolean(checkedPrepared && checkedPrepared.proposal.provenance.package_sha256 === cachedPrepared.package_sha256)
    : !checkedPrepared;
  if (max2 && !max2.generated && reused && (cachedPrepared?.source !== 'prepared-package' || !preparedRevisionMatches || !checkedPrepared ||
      checkedPrepared.all_already_applied || current.result_json.bridge_preparation?.max2_receipt_proof?.planDigest !== max2.planDigest ||
      current.result_json.bridge_preparation?.max2_receipt_proof?.packageDigest !== checkedPrepared.proposal.provenance.package_sha256 ||
      JSON.stringify(current.files_json) !== JSON.stringify(checkedPrepared.proposal.changes.map(change=>({
        path:String(change.path||''),content:String(change.content||''),reason:String(change.reason||'').slice(0,1200)}))) ||
      JSON.stringify(current.tests_json) !== JSON.stringify(normalizeTests(checkedPrepared.proposal.tests))))
    throw Object.assign(new Error('MAX2_BRIDGE_PACKAGE_RECONCILIATION_REQUIRED'), {code:'MAX2_BRIDGE_PACKAGE_RECONCILIATION_REQUIRED'});
  if (max2?.generated && reused) {
    const expected=max2.generated.proposal;
    if(cachedPrepared?.source!=='max2-receipt-code'||current.result_json.bridge_preparation?.max2_receipt_proof?.planDigest!==max2.planDigest||
       current.result_json.bridge_preparation?.max2_receipt_proof?.packageDigest!==expected.provenance.package_sha256||
       JSON.stringify(current.files_json)!==JSON.stringify(expected.changes.map(change=>({path:change.path,content:change.content,reason:String(change.reason||'').slice(0,1200)})))||
       JSON.stringify(current.tests_json)!==JSON.stringify(normalizeTests(expected.tests))||await isCouncilRejectedPackage(current,current.files_json)||!await max2.verify(current))
      throw Object.assign(Error('MAX2_BRIDGE_PACKAGE_RECONCILIATION_REQUIRED'),{code:'MAX2_BRIDGE_PACKAGE_RECONCILIATION_REQUIRED'});
    assertRoadmapCodeChanges(current,current.files_json);
    await assertMax2RepairPackageNovelty(current,current.files_json);
    return reused;
  }
  if (reused && !checkedPrepared?.all_already_applied && preparedRevisionMatches && !(await isCouncilRejectedPackage(current, current.files_json))) {
    // An approved package that never touched both a contract file and its
    // regression used to throw on every tick, so the coder was never called
    // again (UI-AUDIT-06). Fall through and let the next round add the missing file.
    let contractOk = true;
    try { assertRoadmapCodeChanges(current, current.files_json); }
    catch (error) {
      if (!['ROADMAP_CODE_AND_REGRESSION_REQUIRED', 'ROADMAP_CODE_SCOPE_VIOLATION', 'ROADMAP_CODE_CONTRACT_STALE'].includes(error?.code)) throw error;
      contractOk = false;
    }
    if (contractOk) {
      for (const file of current.files_json) {
        const inspected = code.files.find(source => source.path === file.path);
        if (!inspected) throw Object.assign(new Error('MENTOR_UNINSPECTED_PATH'), { code: 'MENTOR_UNINSPECTED_PATH' });
        assertMentorCodeContract(file.path, inspected.content, file.content);
      }
      // Packages made before mandatory full regression must be rebuilt once.
      if (current.tests_json.some(test => test.command === 'test')) {
        if (max2 && !await max2.verify(current)) throw Object.assign(new Error('MAX2_BRIDGE_FENCE_LOST'), {code:'MAX2_BRIDGE_FENCE_LOST'});
        return reused;
      }
    }
  }
  const engine = max2 ? null : (mentorEngine || createMentorEngine(env));
  const repairFor = repairMarker(current);
  const mode = repairFor ? 'repair' : 'implement';
  const repairReferences = [];
  const failure = current.result_json?.candidate_ci_failure;
  if (repairFor && SHA40.test(String(failure?.base_sha || ''))) {
    const referenceReader = createGitHubCodeReader({ repository: code.repository, branch: code.branch,
      token: String(env?.MEL_GITHUB_TOKEN || ''), pinnedSha: failure.base_sha, fetchImpl });
    for (const file of code.files) {
      const reference = await referenceReader.read(file.path);
      if (reference.content.length > MAX_SOURCE) throw Object.assign(new Error('MENTOR_SOURCE_TOO_LARGE'), { code: 'MENTOR_SOURCE_TOO_LARGE' });
      repairReferences.push({ path: reference.path, content: reference.content });
    }
  }
  const reader = createGitHubCodeReader({ ...code, token: String(env?.MEL_GITHUB_TOKEN || ''), pinnedSha: code.candidate_sha, fetchImpl });
  // Only a confirmed 404 counts as missing; a network error must not block code.
  const pathExists = async (path) => {
    try { await reader.read(path); return true; } catch (error) { return Number(error?.status) !== 404; }
  };
  // A repair must see the regression tests its change broke, even outside the
  // contract (read-only: allowedPaths still refuses edits). 31/10: MANIFEST-08
  // spent 8 repairs blind on assistant-connected-routing it could not read.
  const inspectedFiles = [...code.files];
  if (repairFor) {
    const failing = new Set();
    for (const test of current?.result_json?.dev_bridge?.tests || [])
      for (const m of String(test?.error || '').matchAll(/✗ (tests\/[\w./-]+\.test\.mjs)/g)) failing.add(m[1]);
    for (const path of [...failing].slice(0, 2)) {
      if (inspectedFiles.some(file => file.path === path)) continue;
      try { const file = await reader.read(path); if (file.content.length <= MAX_SOURCE) inspectedFiles.push({ path: file.path, content: file.content }); } catch { /* best effort */ }
    }
  }
  // Owner decision 31/10: missions are implemented ahead of time and stored in
  // prepared/<ROADMAP-ID>.json on main. MAX applies that package instead of
  // calling the coder models, then the usual bridge, full CI, Council review
  // and acceptance receipt apply unchanged. A package whose base file hash no
  // longer matches the candidate is skipped (never overwrite newer work).
  // A mission already in repair also takes its prepared package once; when the
  // last package applied was the prepared one and it failed, the coders repair.
  // A revised package (new content hash) is applied again; the same package
  // that already failed is not, and the coders repair instead.
  const lastPrepared = current?.result_json?.bridge_preparation?.mentor?.provenance;
  const candidatePackage = (max2?.generated || (max2&&repairRevision)) ? null : checkPreparedSource ? checkedPrepared
    : await preparedMissionPackage(env, code, current, inspectedFiles, fetchImpl);
  const prepared = candidatePackage?.all_already_applied ? null : repairFor && lastPrepared?.source === 'prepared-package'
    && lastPrepared?.package_sha256 === candidatePackage?.proposal?.provenance?.package_sha256 ? null : candidatePackage;
  // A checkpoint is deliberately not a READY package. Bind it to the exact
  // approved plan, repair context and contract revision; all final gates still run.
  const checkpointKey = await sha256Hex(JSON.stringify({
    job: current.id, goal: current.goal, teacher: teacher.request.request_id,
    branch: code.branch, sha: code.candidate_sha, repairFor,
    revision: current.optional_context?.roadmap_contract_revision || null,
    history: current.result_json?.mentor_attempt_history || [],
    rejection: current.result_json?.council_review || null,
    failure: current.result_json?.candidate_ci_failure || null,
  }));
  const saved = current.result_json?.mentor_proposal_checkpoint;
  const resumed = saved?.key === checkpointKey && saved?.mentor?.proposal?.changes?.length ? saved.mentor : null;
  if (max2 && ((!prepared && !max2.generated) || resumed || current.result_json?.bridge_preparation))
    throw Object.assign(new Error('MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED'), {code:'MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED'});
  const mentor = max2?.generated || prepared || resumed || await engine.propose({
    env,
    jobId: current.id,
    goal: current.goal,
    inspectedFiles,
    // A Council rejection is a failure the repair must see: 31/10 AUDIT-06 was
    // rejected for an unimported standardRegistry while its tests were green,
    // and the repair only received those passing tests.
    previousAttempts: repairFor
      ? [...(current?.result_json?.dev_bridge?.tests || []),
        ...(current?.result_json?.council_review?.decision === 'REJECTED' && current.result_json.council_review.objections?.length
          ? [{ name: 'council-review', command: 'council', passed: false, exit_code: 1,
            error: ('COUNCIL_REJECTED: ' + current.result_json.council_review.objections.join(' | ')).slice(0, 1800) }]
          : [])]
      : current?.result_json?.mentor_attempt_history || [],
    mode,
    repairReferences,
    pathExists,
    // Production implementations must ship a test the Council can check.
    requireTest: true,
    // Rounds already lost on this mission: repairs that failed their tests,
    // or proposal attempts MEL refused. Two lost rounds call the large coder.
    // A roadmap contract names the only editable files.
    allowedPaths: (() => { const c = roadmapCodeContract(String(current?.optional_context?.roadmap_id || '')); return c ? [...c.code_paths, ...c.test_paths] : null; })(),
    failedRounds: repairFor
      ? Number(current?.result_json?.repair_cycle?.attempts || 0)
      // A round where every coder timed out is not counted in the history (our
      // pipeline, not the model), but repeating the same timing-out small model
      // only burns neurons (31/10 CHAT-01): the next round calls the large one.
      : (current?.result_json?.mentor_attempt_history || []).length
        + ((current?.result_json?.bridge_preparation_diagnostic?.mentor_failure_codes || []).length
          && (current.result_json.bridge_preparation_diagnostic.mentor_failure_codes || []).every(row => /TIMEOUT/.test(String(row?.code || ''))) ? 2 : 0),
  });
  const proposal = mentor?.proposal;
  if (!proposal || !Array.isArray(proposal.changes) || !proposal.changes.length) {
    throw Object.assign(new Error('BRIDGE_PREPARATION_CHANGES_REQUIRED'), { code: 'BRIDGE_PREPARATION_CHANGES_REQUIRED' });
  }

  const files = proposal.changes.slice(0, 10).map((change) => ({
    path: String(change.path || ''),
    content: String(change.content || ''),
    reason: String(change.reason || '').slice(0, 1200),
  }));
  if (await isCouncilRejectedPackage(current, files)) {
    throw Object.assign(new Error('MENTOR_NO_VALID_CODE_PROPOSAL'), {
      code:'MENTOR_NO_VALID_CODE_PROPOSAL',
      failures:[{stage:'council-replay',error:'COUNCIL_REJECTED_PACKAGE_REPLAY'}],
    });
  }
  assertRoadmapCodeChanges(current, files);
  if (max2) {
    for (const file of files) {
      const inspected = inspectedFiles.find(source => source.path === file.path);
      if (!inspected) throw Object.assign(new Error('MENTOR_UNINSPECTED_PATH'), {code:'MENTOR_UNINSPECTED_PATH'});
      assertMentorCodeContract(file.path, inspected.content, file.content);
    }
  }
  // Store a bounded model result before the final network check. Never publish
  // it as a bridge package until the existing candidate-head fence succeeds.
  if (!max2 && !prepared && !resumed && current.result_json?.bridge_preparation_attempt?.attempt_id) {
    const checkpoint = { key: checkpointKey, mentor };
    if (JSON.stringify(checkpoint).length <= 200_000) {
      current = await repository.update(current.id, {
        result_json: { ...current.result_json, mentor_proposal_checkpoint: checkpoint },
      }, { expected: current });
    }
  }
  try {
    await reader.head();
  } catch (error) {
    if (error?.code !== 'CODE_HEAD_PIN_MISMATCH') throw error;
    // The branch may advance while Mentor is generating. Treat that as
    // stale approval, not a failed code proposal to repeat on the same pin.
    throw Object.assign(new Error('BRIDGE_PREPARATION_CANDIDATE_STALE'), {
      code: 'BRIDGE_PREPARATION_CANDIDATE_STALE',
      expected_sha: code.candidate_sha,
      observed_sha: String(error.observed_sha || '').toLowerCase() || null,
    });
  }

  if(max2)await assertMax2RepairPackageNovelty(current,files);
  const tests = normalizeTests(proposal.tests);
  const bridgePreparation = {
    status: 'READY',
    schema: 'mel.dev-bridge-package',
    version: 1,
    created_at: new Date().toISOString(),
    teacher_request_id: teacher.request.request_id,
    candidate_branch: code.branch,
    candidate_sha: code.candidate_sha,
    source_files: code.files.map((file) => file.path),
    files: files.map((file) => file.path),
    tests: tests.map((test) => test.name),
    repair_for_received_at: repairFor || null,
    mentor: {
      confidence: Number(proposal.confidence || 0),
      provenance: proposal.provenance || null,
      council: mentor.council || null,
      mode: mentor.mode || mode,
    },
    production_deploy_allowed: false,
    human_release_approval_required: true,
  };
  if (max2) {
    bridgePreparation.max2_receipt_proof={schema:'mel.max2.bridge-publication/v1',planDigest:max2.planDigest,packageDigest:proposal.provenance.package_sha256,
      publicationDigest:await sha256Hex(JSON.stringify({files,tests})),requestedTests:structuredClone(tests)};
    if (!await max2.verify(current)) throw Object.assign(new Error('MAX2_BRIDGE_FENCE_LOST'), {code:'MAX2_BRIDGE_FENCE_LOST'});
  }
  const result = current.result_json && typeof current.result_json === 'object' ? { ...current.result_json } : {};
  delete result.mentor_proposal_checkpoint;
  result.bridge_preparation = bridgePreparation;
  if (repairFor && result.dev_bridge) {
    result.dev_bridge = { ...result.dev_bridge, repair_package_created_at: bridgePreparation.created_at };
  }
  const patch = {
    summary: String(proposal.summary || '').slice(0, 4000),
    risks: Array.isArray(proposal.risks) ? proposal.risks.slice(0, 8) : [],
    lessons: Array.isArray(proposal.lessons) ? proposal.lessons.slice(0, 8) : [],
    source: 'MentorEngine',
    mode,
  };
  const updated = await repository.update(current.id, {
    files_json: files,
    tests_json: tests,
    patch_json: patch,
    result_json: result,
  }, { expected: current });
  if (max2 && (JSON.stringify(updated?.result_json?.bridge_preparation)!==JSON.stringify(bridgePreparation)||!await max2.verify(updated)))
    throw Object.assign(new Error('MAX2_BRIDGE_PUBLICATION_UNCONFIRMED'), {code:'MAX2_BRIDGE_PUBLICATION_UNCONFIRMED'});
  return updated.result_json.bridge_preparation;
}


async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function preparedMissionPackage(env, code, job, inspectedFiles = [], fetchImpl = fetch, { required = false } = {}) {
  const roadmapId = String(job?.optional_context?.roadmap_id || '');
  const contract = roadmapCodeContract(roadmapId);
  // A proof recipe has its own contract and package. Never substitute the
  // parent's package, whose code and regression establish different behavior.
  if (!contract || !/^(?:ROADMAP-PROOF-)?(?:MEL|GEN2)-[A-Z0-9-]+$/.test(roadmapId)) return null;
  let pkg;
  try {
    const mainReader = createGitHubCodeReader({ repository: code.repository, branch: 'main', token: String(env?.MEL_GITHUB_TOKEN || ''), fetchImpl });
    pkg = JSON.parse((await mainReader.read(`prepared/${roadmapId}.json`)).content);
  } catch (error) {
    if (required) throw Object.assign(new Error('CODE_READ_FAILED'), { code: 'CODE_READ_FAILED', status: Number(error?.status) || 503 });
    return null;
  }
  if (pkg?.roadmap_id !== roadmapId || !Array.isArray(pkg.changes) || !pkg.changes.length) return null;
  if (await isCouncilRejectedPackage(job, pkg.changes)) return null;
  const reader = createGitHubCodeReader({ ...code, token: String(env?.MEL_GITHUB_TOKEN || ''), pinnedSha: code.candidate_sha, fetchImpl });
  const changes = [];
  let allAlreadyApplied = true;
  for (const change of pkg.changes.slice(0, 10)) {
    const path = String(change?.path || '');
    if (![...contract.code_paths, ...contract.test_paths].includes(path)) return null;
    let base = '';
    try { base = (inspectedFiles.find(file => file.path === path) || await reader.read(path)).content; } catch (error) { if (Number(error?.status) !== 404) return null; }
    // A file whose candidate content ALREADY equals the package's target is in
    // the desired state, not a drift. Refusing it made a partially applied
    // package unusable for ever, and the mission fell back to the Mentor at
    // every tick (01/11: FOUNDER-08 looped three hours because its test file
    // was already on the candidate). A file drifted to anything ELSE is still
    // refused: the guard is kept, only the already-done case is allowed.
    const applied = base === String(change.content || '');
    allAlreadyApplied &&= applied;
    if (!applied && String(change.base_sha256 || '') !== (base ? await sha256Hex(base) : 'new')) return null;
    changes.push({ path, content: String(change.content || ''), reason: String(change.reason || 'Paquet préparé') });
  }
  return { mode: 'prepared', all_already_applied: allAlreadyApplied, council: null, proposal: {
    changes, tests: Array.isArray(pkg.tests) ? pkg.tests : ['test'],
    summary: String(pkg.summary || ''), confidence: 1,
    provenance: { source: 'prepared-package', path: `prepared/${roadmapId}.json`, package_sha256: await sha256Hex(JSON.stringify(pkg.changes)) },
    risks: [], lessons: [],
  } };
}

export { normalizeTests, repairMarker };


// Candidate handoff: reuse the existing deterministic prepared-package route,
// not the legacy Mentor fallback. All original planning receipts must still
// match the published proposal. No production dispatch or release here.
export async function prepareApprovedMax2BridgePackage({env,job,authority,fetchImpl=fetch,implementationSpec=null,contextPreflight=null}={}){
 const fail=code=>({kind:'WAIT',code,activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false});
 try{
  if(!env?.DB?.prepare||!job?.id||authority?.jobId!==job.id)return fail('MAX2_BRIDGE_AUTHORITY_REQUIRED');
  const {D1DevJobRepository}=await import('../dev/d1-dev-job-repository.js');
  const {createMax2CanonicalFence}=await import('./max2-canonical-fence.js');
  const {inspectApprovedMax2PlanningEvidence}=await import('./autonomy-implementation-planner.js');
  const repository=new D1DevJobRepository(env.DB);
  const fence=createMax2CanonicalFence({db:env.DB,repository,leaseOwner:authority.leaseOwner,operation:authority,
    verifyOwnerCutover:authority.verifyOwnerCutover,verifyRuntimeFence:authority.verifyRuntimeFence,
    signal:authority.signal,now:authority.now||Date.now});
  if(!await fence())return fail('MAX2_BRIDGE_FENCE_LOST');
  const observed=await inspectApprovedMax2PlanningEvidence({env,job,authority,fetchImpl,persistProposal:true,existingOnly:true});
  if(observed.kind!=='MAX2_PLANNING_QUALITY_VALIDATED'||observed.reused!==true||observed.proposalPersisted!==true)
    return observed.kind==='WAIT'?observed:fail('MAX2_PUBLISHED_PLAN_REQUIRED');
  const current=await repository.get(job.id);
  if(current?.result_json?.implementation_proposal?.status!=='READY'||!await fence())
    return fail('MAX2_BRIDGE_PLAN_REQUIRED');
  const plan=JSON.stringify(observed.proposal);
  const planDigest=await sha256Hex(plan);
  const verify=async snapshot=>{
   if(!snapshot||JSON.stringify(snapshot.result_json?.implementation_proposal)!==plan||
      snapshot.result_json?.work_dag?.integrity_sha256!==observed.proposal.max2_receipt_proof?.dagDigest||
      !await fence())return false;
   const fresh=await repository.get(job.id);
   return fresh?.updated_at===snapshot.updated_at&&JSON.stringify(fresh.result_json)===JSON.stringify(snapshot.result_json)&&
    JSON.stringify(fresh.files_json)===JSON.stringify(snapshot.files_json)&&JSON.stringify(fresh.tests_json)===JSON.stringify(snapshot.tests_json);
  };
  if(!await verify(current))return fail('MAX2_BRIDGE_FENCE_LOST');
  const options={env,repository,job:current,fetchImpl};
  const success=packageValue=>({kind:'MAX2_BRIDGE_PACKAGE_PREPARED',package:packageValue,activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false});
  // Prefer existing deterministic packets until a generated operation has
  // been durably selected. Once selected, never switch sources or models.
  if(!current.result_json.max2_implementation_intent&&!current.result_json.max2_repair_revision){
   try{return success(await prepareBridgePackageInternal(options,{verify,planDigest}));}
   catch(error){if(error?.code!=='MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED'||!implementationSpec)throw error;}
  }
  if(!implementationSpec)return fail(current.result_json.max2_repair_revision?'MAX2_PREPARED_BRIDGE_PACKAGE_REQUIRED':'MAX2_IMPLEMENTATION_SPEC_REQUIRED');
  const generated=await generateMax2Implementation({env,repository,current,authority,implementationSpec,fetchImpl,verify,planDigest,contextPreflight});
  if(generated.kind!=='MAX2_IMPLEMENTATION_RESULT_VALIDATED')return generated;
  // Recheck the original planning proof after the provider's durable journal
  // write. No generated package may rely on a stale or altered plan receipt.
  const checked=await inspectApprovedMax2PlanningEvidence({env,job,authority,fetchImpl,persistProposal:true,existingOnly:true});
  if(checked.kind!=='MAX2_PLANNING_QUALITY_VALIDATED'||checked.reused!==true||JSON.stringify(checked.proposal)!==plan)
    return fail('MAX2_BRIDGE_PLAN_REQUIRED');
  const latest=await repository.get(job.id);
  if(!await verify(latest)||JSON.stringify(latest.result_json.max2_implementation_intent)!==JSON.stringify(generated.intent))
    return fail('MAX2_BRIDGE_FENCE_LOST');
  return success(await prepareBridgePackageInternal({...options,job:latest,fetchImpl},{verify,planDigest,generated:generated.mentor}));
 }catch(error){return fail(typeof error?.code==='string'&&/^[A-Z0-9_]{1,120}$/.test(error.code)?error.code:'MAX2_BRIDGE_PREPARATION_UNCONFIRMED');}
}


// Single candidate tick across planning and prepared-only Bridge. The
// scheduler, dispatch, claim, CI and release remain the existing MEL paths.
// This is deliberately not registered as a production entry point.
export async function runApprovedMax2MissionTick({env,job,authority,modelSpecs,implementationSpec=null,fetchImpl=fetch,contextPreflight=null}={}){
 const fail=code=>({kind:'WAIT',code,activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false});
 try{
  const {runApprovedMax2PlanningTick}=await import('./autonomy-implementation-planner.js');
  const plan=await runApprovedMax2PlanningTick({env,job,authority,modelSpecs,fetchImpl,persistProposal:true,contextPreflight});
  if(plan.kind!=='MAX2_PLANNING_QUALITY_VALIDATED'||plan.proposalPersisted!==true)return plan;
  // Verification-only decisions must not turn into a code package.
  if(plan.proposal?.status==='VERIFY_EXISTING')return fail('MAX2_EXISTING_IMPLEMENTATION_EVIDENCE_REQUIRED');
  if(plan.proposal?.status!=='READY')return fail('MAX2_PUBLISHED_PLAN_REQUIRED');
  return prepareApprovedMax2BridgePackage({env,job,authority,fetchImpl,implementationSpec:plan.reused===true?implementationSpec:null,contextPreflight});
 }catch(error){return fail(typeof error?.code==='string'&&/^[A-Z0-9_]{1,120}$/.test(error.code)?error.code:'MAX2_MISSION_TICK_UNCONFIRMED');}
}


// Initial implementation only. Repair rounds and rejected Council packages
// require a separately qualified transition rather than replaying a coder.
async function generateMax2Implementation({env,repository,current,authority,implementationSpec:providedSpec,fetchImpl,verify,planDigest,contextPreflight}){
 const wait=code=>({kind:'WAIT',code,activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false});
 const {isMax2LocalOnly}=await import('./max2-local-only-policy.js');
 const local=authority.executionPolicy==='LOCAL_ONLY';
 let spec=providedSpec;
 if(local){
  const {isMax2LocalModelSpec}=await import('./max2-owner-cutover.js');
  if(authority.localPublication!==true||!isMax2LocalModelSpec(spec)||
     JSON.stringify(spec)!==JSON.stringify(authority.implementationSpec)||
     current.result_json.implementation_proposal?.max2_receipt_proof?.executionPolicy!=='LOCAL_ONLY'||
     !Array.isArray(authority.modelSpecs)||authority.modelSpecs.some(s=>s.deviceId!==spec.deviceId))
    return wait('MAX2_CODE_LOCAL_PROOF_REQUIRED');
 }else if(authority.executionPolicy!=='METERED_CLOUD'||isMax2LocalOnly(env,current.result_json.work_dag))return wait('MAX2_CODE_LOCAL_PROOF_REQUIRED');
 if(repairMarker(current)||current.result_json.candidate_ci_failure||current.result_json.mentor_attempt_history?.length||
    current.result_json.council_review?.decision==='REJECTED'||current.result_json.mentor_proposal_checkpoint||
    current.result_json.bridge_preparation_attempt)return wait('MAX2_IMPLEMENTATION_RECONCILIATION_REQUIRED');
 const existing=current.result_json.max2_implementation_intent;
 if(current.result_json.bridge_preparation&&(!existing||current.result_json.bridge_preparation.mentor?.provenance?.source!=='max2-receipt-code'))
   return wait('MAX2_EXISTING_MISSION_RECONCILIATION_REQUIRED');
 const incident=current.optional_context?.source==='error-ledger';
 const incidentContract=async job=>local&&incident&&
  (await import('./core-repair.js')).verifiedIncidentContract(env.DB,job);
 const contract=incident?await incidentContract(current):roadmapCodeContract(String(current.optional_context?.roadmap_id||''));
 if(!contract||(incident?
    (current.result_json.teacher_bridge?.request?.spec?.local_coder_prompt_version!==2||
     current.result_json.teacher_bridge.request.spec.local_planning_prompt_version!==6||
     !current.result_json.implementation_proposal.max2_local_focus||current.result_json.max2_repair_revision):
    (current.optional_context?.roadmap_contract_revision!==(await import('../roadmap/roadmap-code-contracts.js')).roadmapContractRevision(current.optional_context.roadmap_id))))
   return wait('MAX2_IMPLEMENTATION_CONTRACT_REQUIRED');
 const {max2RepairScope}=await import('./max2-repair-scope.js');
 const repairScope=max2RepairScope(current);
 if(repairScope&&(!local||JSON.stringify(repairScope)!==JSON.stringify(current.result_json.implementation_proposal?.max2_repair_scope)))
  return wait('MAX2_REPAIR_SIGNED_SCOPE_INVALID');
 const allowedPaths=repairScope?repairScope.files.map(f=>f.path):[...contract.code_paths,...contract.test_paths];
 const code=await inspectSources(env,current.result_json.implementation_proposal,{fetchImpl});
 if(code.candidate_sha!==authority.candidateSha||code.branch!=='candidate/mel-clean-autonomy')return wait('MAX2_IMPLEMENTATION_CONTEXT_MISMATCH');
 let inspectedFiles=code.files,visibleFiles;
 if(local){
  const {normalizeMax2LocalFocus,inspectMax2LocalFocus}=await import('./max2-local-focus.js');
  const teacher=current.result_json.teacher_bridge,proposal=current.result_json.implementation_proposal;
  const focus=normalizeMax2LocalFocus(teacher.request?.spec?.local_focus,{allowedPaths,
   inspectedPaths:teacher.evidence?.inspection_files,candidateSha:authority.candidateSha});
  if(JSON.stringify(focus)!==JSON.stringify(proposal.max2_local_focus??null))return wait('MAX2_LOCAL_FOCUS_CHANGED');
  if(focus){
   visibleFiles=await inspectMax2LocalFocus(focus,code.files);
   inspectedFiles=code.files.filter(f=>visibleFiles.some(v=>v.path===f.path));
  }
 }
 const request=(local?createMax2LocalMentorRequest:createMax2MentorRequest)({goal:current.goal,approvedPlan:current.result_json.implementation_proposal.selected.text,
   inspectedFiles,allowedPaths,...(visibleFiles?{visibleFiles}:{}),
   ...(local?{promptVersion:current.result_json.teacher_bridge.request?.spec?.local_coder_prompt_version,
    planningVersion:current.result_json.teacher_bridge.request?.spec?.local_planning_prompt_version,
    proofResult:current.result_json.teacher_bridge.request?.spec?.local_proof_result,
    feedback:current.result_json.teacher_bridge.request?.spec?.local_coder_feedback}:{})});
 const format=local&&request.proofTarget&&current.result_json.teacher_bridge.request.spec.local_proof_code;
 const compact=format
  ?await import('../learning/max2-compact-proof.js'):null;
 const messages=compact?compact.compactProofMessages(request,current.goal,current.result_json.implementation_proposal.selected.text,format):
  local&&request.proofTarget&&request.messages?request.messages:[{role:'user',content:request.prompt}];
 const productionContract=local?current.result_json.teacher_bridge.request?.spec?.local_teacher_contract_version:undefined;
 if(productionContract!==undefined&&productionContract!==1)return wait('MAX2_IMPLEMENTATION_CONTRACT_REQUIRED');
 // Bind guidance to the persisted review, not the current environment.
 // Keep proof-only transports unchanged and never truncate inspected evidence.
 const guidedMessages=max2CoderProductionMessages(messages,request,productionContract);
 if(!guidedMessages)return wait('MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE');
 const inputs={messages:guidedMessages,max_tokens:spec.outputLimit};
 const args={...authority,nodeId:'max2-implement-1',jobRevision:current.updated_at,model:spec.model,inputs};
 let operation,runStep;
 if(local){
  const {createMax2LocalOperation,runMax2LocalCandidateStep}=await import('./max2-local-step.js');
  operation=await createMax2LocalOperation({...args,policy:'LOCAL_ONLY',phase:'IMPLEMENT',deviceId:spec.deviceId,modelDigest:spec.modelDigest});
  runStep=runMax2LocalCandidateStep;
 }else{
  const {createMax2ProviderOperation}=await import('./max2-provider-journal.js');
  const {runMax2CandidateProviderStep}=await import('./max2-provider-step.js');
  operation=await createMax2ProviderOperation({...args,reservedNeurons:spec.reservedNeurons});
  runStep=runMax2CandidateProviderStep;
 }
 const intent={schema:'mel.max2.implementation-intent/v1',planDigest,requestDigest:operation.requestDigest,
   receiptId:local?operation.operationId:operation.receiptId,nodeId:operation.nodeId,model:operation.model,outputLimit:spec.outputLimit,
   ...(local?{executionPolicy:'LOCAL_ONLY',deviceId:spec.deviceId,modelDigest:spec.modelDigest}:{reservedNeurons:operation.reservedNeurons})};
 if(!await verify(current))return wait('MAX2_BRIDGE_FENCE_LOST');
 if(!existing){
  if(current.result_json.max2_provider_journal?.some(r=>r.nodeId===operation.nodeId)||
     current.result_json.max2_local_journal?.some(r=>r.nodeId===operation.nodeId))return wait('MAX2_IMPLEMENTATION_RECONCILIATION_REQUIRED');
  await repository.update(current.id,{result_json:{...current.result_json,max2_implementation_intent:intent}},{expected:current});
  const persisted=await repository.get(current.id);
  if(JSON.stringify(persisted?.result_json?.max2_implementation_intent)!==JSON.stringify(intent)||!await verify(persisted))
   return wait('MAX2_IMPLEMENTATION_PREPARATION_UNCONFIRMED');
  return {kind:'MAX2_IMPLEMENTATION_PREPARED',activationAuthorized:false,releaseAuthorized:false,cloudFallbackAllowed:false};
 }
 if(JSON.stringify(existing)!==JSON.stringify(intent))return wait('MAX2_IMPLEMENTATION_INTENT_CHANGED');
 const verifyRuntimeFence=async()=>{
  if(await authority.verifyRuntimeFence(operation)!==true)return false;
  const fresh=await repository.get(current.id);
  if(incident&&JSON.stringify(await incidentContract(fresh))!==JSON.stringify(contract))return false;
  return JSON.stringify(fresh?.result_json?.max2_implementation_intent)===JSON.stringify(intent)&&await verify(fresh);
 };
 const result=await runStep({...authority,env,repository,operation,inputs,
   verifyRuntimeFence,observeOnly:Boolean(current.result_json.bridge_preparation),...(local?{contextPreflight}:{})});
 if(result.kind!==(local?'MAX2_LOCAL_RESULT_OBSERVED':'MAX2_PROVIDER_RESULT_OBSERVED'))return result;
 if(local&&(result.modelDigest!==spec.modelDigest||result.operationId!==intent.receiptId))return wait('MAX2_CODE_LOCAL_PROOF_REQUIRED');
 // Only the authoritative, pinned contents endpoint may prove absence.
 // Transient failures leave the existing receipt intact and fail closed.
 const pathExists=createMax2ApprovedPathExists({...code,indexImports:local&&Boolean(request.proofTarget),token:String(env?.MEL_GITHUB_TOKEN||''),pinnedSha:code.candidate_sha,fetchImpl});
 const observe=async error=>{
  if(!local||request.promptVersion!==2||current.result_json.bridge_preparation)return;
  // Learning is best-effort. Losing the observation must never turn an
  // invalid proposal into a package or replay a local command.
  await rememberCoderResult({db:env.DB,job:current,operation,result,error,verify:verifyRuntimeFence}).catch(()=>false);
 };
 let proposal;
 try{
  const raw=compact?compact.expandProofFixture(result.text,request,format):result.text;
  proposal=await validateMax2MentorResponse({raw,request,pathExists,provenance:{
   source:'max2-receipt-code',model:operation.model,receiptId:local?result.operationId:result.receiptId,resultDigest:result.resultDigest,
   ...(local?{executionPolicy:'LOCAL_ONLY',modelDigest:result.modelDigest,commandId:result.commandId}:{})}});
  if(incident){
   const reviewed=new Set(request.visible.map(f=>f.path));
   if(proposal.changes.some(f=>!reviewed.has(f.path))||
      !contract.code_paths.some(path=>proposal.changes.some(f=>f.path===path))||
      !contract.test_paths.some(path=>proposal.changes.some(f=>f.path===path)))
     throw Object.assign(Error('MAX2_INCIDENT_SCOPE_INVALID'),{code:'MAX2_INCIDENT_SCOPE_INVALID'});
  }else assertRoadmapCodeChanges(current,proposal.changes);
 }catch(error){
  await observe(error);
  throw error;
 }
 await observe();
 proposal.provenance.package_sha256=await sha256Hex(JSON.stringify({changes:proposal.changes,tests:proposal.tests}));
 if(!await verifyRuntimeFence())return wait('MAX2_BRIDGE_FENCE_LOST');
 return {kind:'MAX2_IMPLEMENTATION_RESULT_VALIDATED',intent,mentor:{mode:'implement',council:null,proposal}};
}

