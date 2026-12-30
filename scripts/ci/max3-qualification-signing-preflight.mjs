import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repo = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const owner = 'adrienlopezcarreras-pixel';
const reject = code => { throw new Error(code); };

export function checkQualificationPolicy(env, main, pr, environment, policies) {
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main' ||
      env.GITHUB_REPOSITORY !== repo || env.GITHUB_REPOSITORY_OWNER !== owner || env.GITHUB_ACTOR !== owner ||
      env.GITHUB_RUN_ATTEMPT !== '1')
    reject('QUALIFICATION_OWNER_MAIN_REQUIRED');
  if (!/^[0-9a-f]{40}$/.test(env.SOURCE_SHA || '') || !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA || '') ||
      !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(env.VERSION || '') || !/^[0-9A-F]{40}$/.test(env.APPROVED_SIGNER || ''))
    reject('QUALIFICATION_INPUT_INVALID');
  if (main?.protected !== true || main?.commit?.sha !== env.GITHUB_SHA) reject('QUALIFICATION_MAIN_UNTRUSTED');
  if (pr?.state !== 'open' || pr?.head?.sha !== env.SOURCE_SHA || pr?.head?.repo?.full_name !== repo)
    reject('QUALIFICATION_SOURCE_UNTRUSTED');
  const policy = environment?.deployment_branch_policy;
  const reviewer = environment?.protection_rules?.some(rule =>
    rule.type === 'required_reviewers' && rule.reviewers?.length === 1 &&
    rule.reviewers[0].type === 'User' && rule.reviewers[0].reviewer?.login === owner);
  if (environment?.can_admins_bypass !== false || policy?.custom_branch_policies !== true ||
      policy?.protected_branches !== false || !reviewer)
    reject('QUALIFICATION_ENVIRONMENT_UNPROTECTED');
  if (policies?.total_count !== 1 || policies?.branch_policies?.length !== 1 ||
      policies.branch_policies[0].name !== 'main' || policies.branch_policies[0].type !== 'branch')
    reject('QUALIFICATION_ENVIRONMENT_BRANCH_UNTRUSTED');
}

export function checkQualificationApproval(environment, approvals) {
  if (!Number.isSafeInteger(environment?.id) || !Array.isArray(approvals))
    reject('QUALIFICATION_APPROVAL_INVALID');
  const matching = approvals.filter(item => item.environments?.some(entry =>
    entry.id === environment.id && entry.name === 'max3-qualification-signing'));
  if (matching.length !== 1 || matching[0].state !== 'approved' || matching[0].user?.login !== owner)
    reject('QUALIFICATION_OWNER_APPROVAL_REQUIRED');
}

async function main() {
  const token = process.env.GH_TOKEN;
  if (!token) reject('QUALIFICATION_TOKEN_MISSING');
  const urls = [
    `repos/${repo}/branches/main`,
    `repos/${repo}/pulls/4401`,
    `repos/${repo}/environments/max3-qualification-signing`,
    `repos/${repo}/environments/max3-qualification-signing/deployment-branch-policies`,
  ];
  async function get(url) {
    const response = await fetch(`https://api.github.com/${url}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    if (!response.ok) reject(`QUALIFICATION_GITHUB_API_${response.status}`);
    return response.json();
  }
  const values = await Promise.all(urls.map(get));
  checkQualificationPolicy(process.env, ...values);
  if (process.env.REQUIRE_OWNER_APPROVAL === '1') {
    if (!/^[0-9]+$/.test(process.env.GITHUB_RUN_ID || '')) reject('QUALIFICATION_RUN_INVALID');
    const approvals = await get(`repos/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}/approvals`);
    checkQualificationApproval(values[2], approvals);
  }
  console.log('QUALIFICATION_PREFLIGHT_OK');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
