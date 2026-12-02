import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createGhOwnerReleaseAdapters,
  OWNER_RELEASE_REPOSITORY,
  OWNER_RELEASE_WORKFLOW
} from '../src/evolution/companion-owner-release-gh.mjs';
import { OWNER_GITHUB_LOGIN } from '../src/evolution/owner-release-cli-auth.mjs';

const plan = {
  id: '12345678-1234-1234-1234-123456789abc',
  branch: 'release/test',
  sha: 'a'.repeat(40),
  fingerprint: 'b'.repeat(64)
};
const inputs = {
  owner_release_plan_id: plan.id,
  release_branch: plan.branch,
  expected_sha: plan.sha,
  approval: 'DEPLOY_APPROVED',
  autonomous_release: false,
  companion_desktop_release: true,
  companion_mcp_status_only: false,
  full_r2_backup: false,
  owner_max_autorelease: false,
  owner_start_after_verified_release: false,
  expected_owner_control_version: ''
};

test('GitHub pointer adapter verifies exact ref and canonical main ancestry', async () => {
  const calls = [];
  const gh = createGhOwnerReleaseAdapters({runGh(args) {
    calls.push(args);
    return calls.length === 1 ? plan.sha : 'ahead';
  }});
  assert.equal(await gh.verifyPointer(plan.branch, plan.sha), true);
  assert.deepEqual(calls[0], ['api', `repos/${OWNER_RELEASE_REPOSITORY}/git/ref/heads/${plan.branch}`, '--jq', '.object.sha']);
  assert.deepEqual(calls[1], ['api', `repos/${OWNER_RELEASE_REPOSITORY}/compare/${plan.sha}...main`, '--jq', '.status']);
});

test('GitHub owner adapter requires exact owner login and typed plan fingerprint', async () => {
  const calls = [];
  const gh = createGhOwnerReleaseAdapters({runGh(args) {
    calls.push(args);
    return OWNER_GITHUB_LOGIN;
  }});
  assert.equal(await gh.authenticateOwner({decision:'approve',assertion:plan.fingerprint.slice(0,12),plan}), true);
  assert.equal(await gh.authenticateOwner({decision:'preflight',assertion:plan.fingerprint.slice(0,12),plan}), true);
  assert.equal(calls.length, 2);
  await assert.rejects(createGhOwnerReleaseAdapters({runGh:()=> 'someone-else'}).authenticateOwner({
    decision:'approve',assertion:plan.fingerprint.slice(0,12),plan
  }), /GITHUB_OWNER_IDENTITY_MISMATCH/);
  assert.equal(await gh.authenticateOwner({decision:'approve',assertion:'wrong',plan}), false);
});

test('dispatch transmits the plan correlation ID and every production boolean explicitly', async () => {
  let captured;
  const gh = createGhOwnerReleaseAdapters({runGh(args) { captured=args; return ''; }});
  assert.deepEqual(await gh.dispatch({plan,ref:'main',inputs}), {accepted:true});
  assert.equal(captured[0], 'api');
  assert.equal(captured[1], '--method');
  assert.equal(captured[2], 'POST');
  assert.ok(captured.includes(`repos/${OWNER_RELEASE_REPOSITORY}/actions/workflows/${OWNER_RELEASE_WORKFLOW}/dispatches`));
  for (const [key,value] of Object.entries({
    ref:'main',
    owner_release_plan_id:plan.id,
    release_branch:plan.branch,
    expected_sha:plan.sha,
    approval:'DEPLOY_APPROVED',
    autonomous_release:'false',
    companion_mcp_status_only:'false',
    companion_desktop_release:'true',
    full_r2_backup:'false',
    owner_max_autorelease:'false',
    owner_start_after_verified_release:'false',
    expected_owner_control_version:''
  })) assert.ok(captured.includes(key==='ref' ? 'ref=main' : `inputs[${key}]=${value}`));
});

test('dispatch rejects altered candidate or autonomous mode before GitHub call', async () => {
  let calls=0;
  const gh=createGhOwnerReleaseAdapters({runGh(){calls++;return '';}});
  await assert.rejects(gh.dispatch({plan,ref:'main',inputs:{...inputs,expected_sha:'c'.repeat(40)}}),/RELEASE_DISPATCH_INPUT_MISMATCH/);
  await assert.rejects(gh.dispatch({plan,ref:'main',inputs:{...inputs,autonomous_release:true}}),/RELEASE_DISPATCH_INPUT_MISMATCH/);
  assert.equal(calls,0);
});

test('run discovery parses GitHub workflow run metadata and rejects malformed responses', async () => {
  const runs=[{id:42,event:'workflow_dispatch',display_title:'MEL owner test'}];
  const gh=createGhOwnerReleaseAdapters({runGh(args) {
    assert.deepEqual(args.slice(-2), ['--jq','.workflow_runs']);
    return JSON.stringify(runs);
  }});
  assert.deepEqual(await gh.findRun(),runs);
  const malformed=createGhOwnerReleaseAdapters({runGh:()=>'{not json'});
  await assert.rejects(malformed.findRun(),/RELEASE_GH_RUN_LIST_INVALID/);
});


test('release workflow accepts plan correlation input and publishes the exact expected run title', () => {
  const workflow = readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /run-name:/);
  assert.match(workflow, /owner_release_plan_id:/);
  assert.match(workflow, /inputs\.owner_release_plan_id/);
  assert.match(workflow, /MEL owner \{0\} \{1\} \{2\}/);
  assert.match(workflow, /expected_owner_control_version:/);
});
