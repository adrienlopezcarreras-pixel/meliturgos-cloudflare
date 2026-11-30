import { assertOwnerLogin } from './owner-release-cli-auth.mjs';

export const OWNER_RELEASE_REPOSITORY = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
export const OWNER_RELEASE_WORKFLOW = 'deploy-cloudflare-release.yml';

function fail(code) { throw Object.assign(new Error(code), { code }); }

export function createGhOwnerReleaseAdapters({ runGh }) {
  if (typeof runGh !== 'function') fail('RELEASE_GH_TRANSPORT_REQUIRED');

  async function verifyPointer(branch, sha) {
    const actual = runGh(['api', \`repos/\${OWNER_RELEASE_REPOSITORY}/git/ref/heads/\${branch}\`, '--jq', '.object.sha']);
    if (actual !== sha) return false;
    const status = runGh(['api', \`repos/\${OWNER_RELEASE_REPOSITORY}/compare/\${sha}...main\`, '--jq', '.status']);
    return status === 'identical' || status === 'ahead';
  }

  async function authenticateOwner({ decision, assertion, plan }) {
    if (!['approve', 'revoke', 'submit'].includes(decision) ||
        typeof assertion !== 'string' || assertion !== plan?.fingerprint?.slice(0, 12)) return false;
    const login = runGh(['api', 'user', '--jq', '.login']);
    assertOwnerLogin(login);
    return true;
  }

  async function dispatch({ plan, ref, inputs }) {
    if (!plan || ref !== 'main' || !inputs || inputs.owner_release_plan_id !== plan.id ||
        inputs.release_branch !== plan.branch || inputs.expected_sha !== plan.sha ||
        inputs.approval !== 'DEPLOY_APPROVED' || inputs.autonomous_release !== false ||
        inputs.companion_desktop_release !== true) fail('RELEASE_DISPATCH_INPUT_MISMATCH');

    const fields = {
      owner_release_plan_id: plan.id,
      release_branch: plan.branch,
      expected_sha: plan.sha,
      approval: inputs.approval,
      autonomous_release: String(inputs.autonomous_release),
      companion_mcp_status_only: String(inputs.companion_mcp_status_only),
      companion_desktop_release: String(inputs.companion_desktop_release),
      full_r2_backup: String(inputs.full_r2_backup),
      owner_max_autorelease: String(inputs.owner_max_autorelease),
      owner_start_after_verified_release: String(inputs.owner_start_after_verified_release),
      expected_owner_control_version: String(inputs.expected_owner_control_version ?? '')
    };
    const args = ['api', '--method', 'POST',
      \`repos/\${OWNER_RELEASE_REPOSITORY}/actions/workflows/\${OWNER_RELEASE_WORKFLOW}/dispatches\`,
      '-f', \`ref=\${ref}\`];
    for (const [key, value] of Object.entries(fields)) args.push('-f', \`inputs[\${key}]=\${value}\`);
    runGh(args);
    return { accepted: true };
  }

  async function findRun() {
    const raw = runGh(['api',
      \`repos/\${OWNER_RELEASE_REPOSITORY}/actions/workflows/\${OWNER_RELEASE_WORKFLOW}/runs?branch=main&event=workflow_dispatch&per_page=100\`,
      '--jq', '.workflow_runs']);
    let runs;
    try { runs = JSON.parse(raw); } catch { fail('RELEASE_GH_RUN_LIST_INVALID'); }
    if (!Array.isArray(runs)) fail('RELEASE_GH_RUN_LIST_INVALID');
    return runs;
  }

  return Object.freeze({ verifyPointer, authenticateOwner, dispatch, findRun });
}
