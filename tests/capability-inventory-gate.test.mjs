import test from 'node:test';
import assert from 'node:assert/strict';
import { createGen2Runtime } from '../src/core/orchestrator/gen2-runtime.js';
import { validateCapabilityInventory } from '../src/diagnostics/capability-inventory-gate.js';

test('all registered MEL capabilities receive a complete structural validation row', () => {
  const runtime = createGen2Runtime({ env: {} });
  const registered = runtime.bus.list();
  const result = validateCapabilityInventory(runtime.bus);
  assert.ok(registered.length > 0);
  assert.equal(result.total, registered.length);
  assert.equal(result.inspected, registered.length);
  assert.equal(result.structural_ok, true, JSON.stringify(result.capabilities.filter(x=>!x.contract_valid)));
  assert.equal(result.contracts_invalid, 0);
  assert.equal(result.unimplemented, 0);
  assert.equal(result.partial, 0);
  assert.deepEqual(result.capabilities.map(row=>row.id).sort(),
    registered.map(row=>row.id).sort());
  assert.ok(result.capabilities.every(row => row.contract_valid && row.handler_registered));
  assert.ok(result.capabilities.every(row => row.next && row.status && row.risk));
  assert.ok(result.capabilities.every(row => row.runtime_verified === false
    && row.execution_performed === false));
  assert.equal(result.all_validated, false, 'a registered handler is not a live execution proof');
  assert.equal(result.runtime_verified, 0);
});

test('static audit is zero-inference and never invokes, health-refreshes or enables a skill', () => {
  let invoked = 0;
  const fake = {
    list: () => [{id:'healthy-but-untested',risk:'LOW',enabled:true,health:'HEALTHY'},
      {id:'offline-provider',risk:'HIGH',enabled:true,health:'UNAVAILABLE'},
      {id:'explicitly-disabled',risk:'MEDIUM',enabled:false,health:'HEALTHY'}],
    contract: () => ({valid:true,handler_registered:true}),
    execute: () => {invoked++;throw Error('MUST_NOT_RUN');},
    refreshHealth: () => {invoked++;throw Error('MUST_NOT_PROBE');},
    enable: () => {invoked++;throw Error('MUST_NOT_ENABLE');},
  };
  const result = validateCapabilityInventory(fake);
  assert.equal(invoked, 0);
  assert.equal(result.capabilities.find(row=>row.id==='healthy-but-untested').status,
    'CONTRACT_VERIFIED_RUNTIME_UNPROVEN');
  assert.equal(result.capabilities.find(row=>row.id==='offline-provider').status,
    'BLOCKED_EXTERNAL');
  assert.equal(result.capabilities.find(row=>row.id==='explicitly-disabled').status,
    'DISABLED');
  assert.equal(result.contracts_valid, 3);
  assert.equal(result.structural_ok, true);
});

test('duplicate, missing handlers and stub capabilities are never certified', () => {
  const fake = {
    list: () => [
      {id:'same',enabled:true,health:'HEALTHY',risk:'LOW'},
      {id:'same',enabled:true,health:'HEALTHY',risk:'LOW'},
      {id:'stub',enabled:true,health:'HEALTHY',risk:'LOW',implementation_status:'STUB'},
      {id:'partial',enabled:true,health:'HEALTHY',risk:'LOW',implementation_status:'PARTIAL'},
      {id:'unhandled',enabled:true,health:'HEALTHY',risk:'LOW'},
    ],
    contract: id => ({valid:id!=='unhandled',handler_registered:id!=='unhandled'}),
  };
  const result=validateCapabilityInventory(fake);
  assert.equal(result.total, 5);
  assert.equal(result.contracts_invalid, 2);
  assert.equal(result.unimplemented, 1);
  assert.equal(result.partial, 1);
  assert.equal(result.capabilities.find(row=>row.id==='partial').status, 'PARTIAL_IMPLEMENTATION');
  assert.equal(result.capabilities.find(row=>row.id==='partial').next, 'COMPLETE_IMPLEMENTATION_AND_RUN_TESTS');
  assert.equal(result.structural_ok, false);
  assert.equal(result.all_validated, false);
  assert.ok(result.capabilities.some(row=>row.status==='INVALID_CONTRACT'));
  assert.ok(result.capabilities.some(row=>row.status==='NOT_IMPLEMENTED'));
});

test('invalid registry implementation does not become an invented successful audit', () => {
  assert.throws(() => validateCapabilityInventory({list:()=>[]}),
    {code:'CAPABILITY_BUS_CONTRACT_REQUIRED'});
});


test('owner access audit reports effective permissions and connected apps without exposing provider secrets', async () => {
  const env = {
    MELITURGOS_USER: 'owner',
    MEL_OWNER_PERSONAL_AGENT: 'true',
    CAPABILITY_PERMISSIONS: 'browser.control',
    MEL_GITHUB_REPOSITORY: 'owner/repo',
    MEL_GITHUB_TOKEN: 'github-private-token-fixture',
    CLOUDFLARE_API_TOKEN: 'cloudflare-private-token-fixture',
    CLOUDFLARE_ACCOUNT_ID: 'account-fixture',
    MEL_CLOUDFLARE_SCRIPT: 'script-fixture',
    GOOGLE_OAUTH_CLIENT_ID: 'google-client-fixture',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-secret-fixture',
  };
  const pipedreamCalls = [];
  const platformCalls = [];
  const accessAuditFetchImpl = async (url, init = {}) => {
    platformCalls.push({ url: String(url), method: init.method, authorization: init.headers?.authorization });
    assert.equal(init.method, 'GET');
    if (String(url) === 'https://api.github.com/user') return Response.json({ login: 'owner' });
    if (String(url) === 'https://api.github.com/repos/owner/repo') {
      return Response.json({ permissions: { pull: true, push: true, admin: true } });
    }
    if (String(url) === 'https://api.cloudflare.com/client/v4/user/tokens/verify') {
      return Response.json({ success: true, result: { status: 'active' } });
    }
    if (String(url) === 'https://api.cloudflare.com/client/v4/accounts/account-fixture') {
      return Response.json({ success: true, result: { id: 'account-fixture' } });
    }
    if (String(url) === 'https://api.cloudflare.com/client/v4/accounts/account-fixture/workers/scripts') {
      return Response.json({ success: true, result: [] });
    }
    throw new Error('unexpected platform probe target');
  };
  const pipedreamRuntime = {
    async status(owner, options) {
      pipedreamCalls.push({ owner, options });
      return {
        configured: true,
        environment: 'production',
        connected_apps: ['google_drive', 'microsoft_onedrive'],
        healthy_account_count: 2,
      };
    },
  };
  const bus = createGen2Runtime({ env, pipedreamRuntime, accessAuditFetchImpl }).bus;
  const result = await bus.execute('access.audit', { probe_pipedream: true, probe_platform_access: true }, {
    owner: 'owner', permissions: [], requestId: 'owner-access-audit-test',
  });
  assert.equal(result.schema, 'mel.access.audit/v1');
  assert.equal(result.owner_configured, true);
  assert.equal(result.permission_policy.personal_agent_owner_enabled, true);
  assert.equal(result.permission_policy.explicit_environment_permission_count, 1);
  assert.deepEqual(result.permission_policy.explicit_environment_permissions, ['browser.control']);
  assert.equal(result.permission_policy.owner_policy_added_permission_count, 20);
  assert.ok(result.permission_policy.owner_policy_added_permissions.includes('google.gmail.read'));
  assert.ok(result.permission_policy.effective_permissions.includes('google.gmail.read'));
  assert.ok(result.permission_policy.effective_permissions.includes('microsoft.files.delete'));
  assert.ok(result.permission_policy.effective_permissions.includes('browser.control'));
  assert.equal(result.platform_access.github_token_configured, true);
  assert.equal(result.platform_access.cloudflare_token_configured, true);
  assert.equal(result.platform_access.probed, true);
  assert.equal(result.platform_access.github_live.status, 'AUTHENTICATED_REPOSITORY_ACCESS');
  assert.equal(result.platform_access.github_live.repository_push_permission, true);
  assert.equal(result.platform_access.github_live.write_permission_verified, true);
  assert.equal(result.platform_access.cloudflare_live.status, 'ACTIVE_ACCOUNT_ACCESS');
  assert.equal(result.platform_access.cloudflare_live.token_active, true);
  assert.equal(result.platform_access.cloudflare_live.account_access, true);
  assert.equal(result.platform_access.cloudflare_live.worker_scripts_read, true);
  assert.equal(result.platform_access.cloudflare_live.write_permission_verified, false);
  assert.equal(platformCalls.length, 5);
  assert.equal(result.oauth_app_configuration.google, true);
  assert.equal(result.mcp_bridge.capability_scope_feature_enabled, false);
  assert.equal(result.mcp_bridge.resource_url_configured, false);
  assert.equal(result.mcp_bridge.companion_powershell_scope_feature_enabled, false);
  assert.deepEqual(result.pipedream.connected_apps, ['google_drive', 'microsoft_onedrive']);
  assert.equal(result.pipedream.healthy_account_count, 2);
  assert.equal(pipedreamCalls.length, 1);
  assert.equal(pipedreamCalls[0].owner, 'owner');
  const serialized = JSON.stringify(result);
  for (const secret of [
    'github-private-token-fixture', 'cloudflare-private-token-fixture',
    'google-secret-fixture', 'google-client-fixture',
  ]) assert.equal(serialized.includes(secret), false, 'access audit must never disclose configured secrets');
});

test('owner access audit can produce a no-network snapshot and labels OAuth as unprobed', async () => {
  let calls = 0;
  const pipedreamRuntime = { async status() { calls += 1; throw new Error('must not probe'); } };
  const accessAuditFetchImpl = async () => { calls += 1; throw new Error('platform probes must remain disabled'); };
  const bus = createGen2Runtime({
    env: { MELITURGOS_USER: 'owner', MEL_OWNER_PERSONAL_AGENT: 'true' },
    pipedreamRuntime,
    accessAuditFetchImpl,
  }).bus;
  const result = await bus.execute('access.audit', { probe_pipedream: false, probe_platform_access: false }, {
    owner: 'owner', permissions: [], requestId: 'owner-access-audit-no-network',
  });
  assert.equal(calls, 0);
  assert.equal(result.pipedream.probed, false);
  assert.equal(result.pipedream.status, 'NOT_PROBED_BY_REQUEST');
  assert.equal(result.platform_access.probed, false);
  assert.equal(result.platform_access.github_live.status, 'NOT_PROBED_BY_REQUEST');
  assert.equal(result.platform_access.cloudflare_live.status, 'NOT_PROBED_BY_REQUEST');
  assert.equal(calls, 0, 'disabled external probes must produce no provider requests');
  assert.equal(result.capability_bus.health_is_live_probe, false);
  assert.ok(result.oauth_connections.every(row => row.status === 'DB_UNAVAILABLE'));
});
