import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkQualificationApproval, checkQualificationPolicy } from '../scripts/ci/max3-qualification-signing-preflight.mjs';

const owner = 'adrienlopezcarreras-pixel';
const repo = `${owner}/meliturgos-cloudflare`;
const source = 'a'.repeat(40);
const root = 'b'.repeat(40);
const valid = () => [
  {
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
    GITHUB_ACTOR: owner, GITHUB_REPOSITORY_OWNER: owner, GITHUB_REPOSITORY: repo,
    GITHUB_SHA: root, SOURCE_SHA: source, VERSION: '2.3.25', APPROVED_SIGNER: 'C'.repeat(40), GITHUB_RUN_ATTEMPT: '1',
  },
  { protected: true, commit: { sha: root } },
  { state: 'open', head: { sha: source, repo: { full_name: repo } } },
  {
    can_admins_bypass: false,
    deployment_branch_policy: { custom_branch_policies: true, protected_branches: false },
    protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: owner } }] }],
  },
  { total_count: 1, branch_policies: [{ name: 'main', type: 'branch' }] },
];

test('qualification signing requires owner, exact PR head, protected main and owner-reviewed environment', () => {
  assert.doesNotThrow(() => checkQualificationPolicy(...valid()));
  for (const mutate of [
    args => { args[0].GITHUB_ACTOR = 'other'; },
    args => { args[0].GITHUB_REF = 'refs/heads/feature'; },
    args => { args[0].GITHUB_RUN_ATTEMPT = '2'; },
    args => { args[0].SOURCE_SHA = 'bad'; },
    args => { args[0].APPROVED_SIGNER = 'c'.repeat(40); },
    args => { args[1].protected = false; },
    args => { args[1].commit.sha = source; },
    args => { args[2].head.sha = root; },
    args => { args[2].head.repo.full_name = 'other/repo'; },
    args => { args[3].protection_rules = []; },
    args => { args[3].can_admins_bypass = true; },
    args => { args[3].protection_rules[0].reviewers.push({ type: 'User', reviewer: { login: 'other' } }); },
    args => { args[3].deployment_branch_policy.custom_branch_policies = false; },
    args => { args[4].branch_policies[0].name = '*'; },
    args => { args[4].branch_policies[0].type = 'tag'; },
  ]) {
    const args = valid();
    mutate(args);
    assert.throws(() => checkQualificationPolicy(...args), /QUALIFICATION_/);
  }
});

test('signing requires an actual owner approval for the current environment', () => {
  const environment = { id: 123 };
  const approval = { state: 'approved', user: { login: owner }, environments: [{ id: 123, name: 'max3-qualification-signing' }] };
  assert.doesNotThrow(() => checkQualificationApproval(environment, [approval]));
  for (const invalid of [
    [], [{ ...approval, state: 'rejected' }], [{ ...approval, user: { login: 'other' } }],
    [{ ...approval, environments: [{ id: 124, name: 'max3-qualification-signing' }] }],
    [approval, approval],
  ]) assert.throws(() => checkQualificationApproval(environment, invalid), /QUALIFICATION_/);
});

test('qualification workflow gates the certificate and verifies the artifact without publication', () => {
  const workflow = readFileSync('.github/workflows/max3-qualification-signing.yml', 'utf8');
  assert.match(workflow, /environment: max3-qualification-signing/);
  assert.match(workflow, /QUALIFICATION_SOURCE_CHANGED/);
  assert.match(workflow, /QUALIFICATION_SIGNING_SCRIPTS_NOT_TRUSTED/);
  assert.match(workflow, /verify-windows-release\.ps1/);
  assert.match(workflow, /QUALIFICATION_EMBEDDED_ENGINE_MISMATCH/);
  assert.match(workflow, /actions\/upload-artifact@/);
  assert.doesNotMatch(workflow, /gh release|wrangler deploy|contents:\s*write/);
  assert.equal((workflow.match(/secrets\.MAX3_QUALIFICATION_PFX_/g) || []).length, 2);
});
