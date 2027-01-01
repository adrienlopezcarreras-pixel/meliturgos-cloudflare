import { cloudBranches } from './cloud-runner.js';

const repository = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const exact = sha => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha);
const positive = n => Number.isSafeInteger(n) && n > 0;
const successful = (run, workflow, sha) =>
  positive(run?.id) && run.repository?.full_name === repository &&
  run.path === '.github/workflows/' + workflow + '.yml' && run.head_sha === sha &&
  run.status === 'completed' && run.conclusion === 'success';

// Offline reconciliation of independently collected observations. This never
// grants approval or changes a roadmap status. The release bootstrap drill
// only proves the ledger, not the mission. Missing observations stay pending.
export function inspectCloudDelivery(input = {}) {
  const { receipt, report, run, patch, pr, prDiff, mergedDiff, ci, release, evidence } = input || {};
  const result = (stage, missing) => ({ stage, missing, delivered: stage === 'PRODUCTION_VERIFIED' });
  if (!exact(report?.sha) || typeof report.id !== 'string' || !/^MEL-[A-Z0-9-]+$/.test(report.id) ||
      !successful(run, 'max3-cloud', report.sha) || String(run.id) !== report.run ||
      !(run.event === 'workflow_dispatch' && cloudBranches.includes(run.head_branch) ||
        run.event === 'schedule' && run.head_branch === 'main') ||
      receipt?.sha !== report.sha || receipt.id !== report.id || receipt.run_id !== run.id ||
      receipt.status !== report.outcome || !['TESTED','PROPOSAL_TESTED'].includes(report.outcome) ||
      !Array.isArray(report.tests) || !report.tests.length || !report.tests.every(t=>typeof t==='string' && t.trim()))
    return result('UNCONFIRMED','MATCHING_RECEIPT');
  if (report.outcome === 'TESTED') return result('TESTED','PROPOSAL');
  if (typeof patch !== 'string' || !patch.startsWith('diff --git ') || !/^@@ /m.test(patch) ||
      !positive(pr?.number) || pr.base?.repo?.full_name !== repository ||
      pr.head?.repo?.full_name !== repository || pr.base.ref !== 'main' ||
      pr.base.sha !== report.sha || !exact(pr.head.sha) || pr.head.sha === report.sha || prDiff !== patch)
    return result('PROPOSAL_TESTED','MATCHING_PULL_REQUEST');
  const sha = pr.merge_commit_sha;
  if (pr.merged !== true || !exact(sha) || sha === report.sha || mergedDiff !== patch)
    return result('PULL_REQUEST','VERIFIED_MERGE');
  if (ci?.id === run.id || !successful(ci,'full-candidate-ci',sha) || ci.head_branch !== 'candidate/mel-clean-autonomy')
    return result('MERGED','EXACT_CANDIDATE_CI');
  if (!successful(release,'deploy-cloudflare-release',sha) || release.head_branch !== 'main' ||
      release.event !== 'workflow_dispatch' || release.id === ci.id || release.id === run.id)
    return result('CI_PASSED','EXACT_RELEASE');
  if (evidence?.stage !== 'PRODUCTION_VERIFIED' || evidence.status !== 'DONE_VERIFIED' ||
      typeof evidence.actor !== 'string' || !evidence.actor.trim() || evidence.actor === 'release-bootstrap' || evidence.source_sha !== sha ||
      evidence.evidence?.roadmap_id !== report.id || evidence.evidence.run_id !== run.id ||
      evidence.evidence.release_run_id !== release.id || evidence.evidence.pr_number !== pr.number ||
      evidence.evidence.real_test_passed !== true)
    return result('RELEASE_RUN_SUCCEEDED','MISSION_PRODUCTION_PROOF');
  return result('PRODUCTION_VERIFIED',null);
}
