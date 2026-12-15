import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isConfiguredGitHubOAuthClientId } from '../src/companion-auth/github-client-id.js';

const config = JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc', import.meta.url), 'utf8'));
const melConfig = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const source = readFileSync(new URL('../src/companion-auth/index.js', import.meta.url), 'utf8');

test('OAuth authorization Worker remains a separate deployment', () => {
  assert.equal(config.name, 'mel-companion-auth');
  assert.equal(config.vars.MEL_CAPABILITY_MCP_ENABLED, 'false', 'MEL capability MCP consent is disabled by default');
  assert.equal(config.main, 'src/companion-auth/index.js');
  assert.ok(config.compatibility_flags.includes('global_fetch_strictly_public'));
  assert.ok(config.kv_namespaces.some(kv => kv.binding === 'OAUTH_KV'));
});

test('OAuth bootstrap does not silently authorize remote control', () => {
  assert.match(source, /url\.pathname === '\/authorize'/);
  assert.match(source, /status:\s*503/);
  assert.doesNotMatch(source, /grantApproved|autoApprove|skipConsent/);
});

test('auth Worker KV binding remains an explicit deployment prerequisite', () => {
  const kv = config.kv_namespaces.find(x => x.binding === 'OAUTH_KV');
  assert.equal(kv.id, 'REPLACE_WITH_NEW_KV_NAMESPACE_ID');
});


test('authorization route requires consent and verified GitHub owner before issuing grants', () => {
  assert.match(source, /api\.describeConsent\(authRequest\)/);
  assert.match(source, /api\.beginConsent\(authRequest\)/);
  assert.match(source, /api\.denyConsent\(request,/);
  assert.match(source, /api\.approveConsent\(request,/);
  assert.match(source, /api\.beginUpstream\(request,/);
  assert.match(source, /api\.finishUpstream\(request\)/);
  assert.match(source, /verifyGitHubOwner\(token, this\.env\)/);
  assert.match(source, /if \(!owner\) \{/);
  assert.match(source, /api\.completeAuthorization\(/);
});

test('upstream GitHub refusal returns OAuth access_denied through validated original request', () => {
  assert.match(source, /api\.finishUpstream\(request\)/);
  assert.match(source, /authorizationErrorRedirect\(original, 'access_denied'\)/);
  assert.match(source, /headers\.set\('Location', authorizationErrorRedirect/);
});

test('unverified GitHub account returns an OAuth denial instead of issuing a grant', () => {
  assert.match(source, /if \(!owner\) \{/);
  assert.match(source, /headers\.set\('Location', authorizationErrorRedirect\(original, 'access_denied'\)\)/);
  assert.match(source, /if \(!owner\)[\s\S]*?return new Response\(null, \{ status: 302, headers \}\)/);
});

test('OAuth approval uses the browser-bound request scopes and requires status', () => {
  assert.ok(source.includes("api.approveConsent(request, String(form.get('handle') || ''), { remember })"));
  assert.ok(source.includes("approved.request.scope.includes('companion:status')"));
  assert.doesNotMatch(source, /form\.getAll\('scope'\)/);
});

test('GitHub callback verifies upstream state and owner before completing MCP authorization', () => {
  const finish = source.indexOf('api.finishUpstream(request)');
  const exchange = source.indexOf('exchangeGitHubCode(url.searchParams.get(\'code\'), data?.codeVerifier, this.env)');
  const ownerCheck = source.indexOf('verifyGitHubOwner(token, this.env)');
  const grant = source.indexOf('api.completeAuthorization(');
  assert.ok(finish >= 0);
  assert.match(source, /request: original, data, headers/);
  assert.ok(exchange > finish);
  assert.ok(ownerCheck > exchange);
  assert.ok(grant > ownerCheck);
  assert.match(source, /authorizationErrorRedirect\(original, 'access_denied'\)/);
});

test('authorization Worker pins owner identity and callback but remains disabled', () => {
  const vars = config.vars;
  assert.equal(vars.GITHUB_OAUTH_ENABLED, 'false');
  assert.equal(vars.GITHUB_OAUTH_CLIENT_ID, 'REPLACE_WITH_GITHUB_OAUTH_CLIENT_ID');
  assert.equal(isConfiguredGitHubOAuthClientId(vars.GITHUB_OAUTH_CLIENT_ID), false);
  assert.equal(vars.GITHUB_OWNER_USER_ID, '325292704');
  assert.equal(vars.GITHUB_OAUTH_REDIRECT_URI,
    'https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback');
  assert.equal(Object.hasOwn(vars, 'GITHUB_OAUTH_CLIENT_SECRET'), false);
});

test('deployment preflight checks private binding, matching OAuth identities and disabled flags', () => {
  const preflight = readFileSync(new URL('../scripts/check-companion-auth-deploy.mjs', import.meta.url), 'utf8');
  assert.match(preflight, /AUTH_SERVER/);
  assert.match(preflight, /MCP_RESOURCE_URL/);
  assert.match(preflight, /MCP_OAUTH_ISSUER/);
  assert.match(preflight, /MCP_OAUTH_OWNER_SUB/);
  assert.match(preflight, /COMPANION_MCP_HTTP_ENABLED === 'true'/);
  assert.match(preflight, /previewVars\.COMPANION_MCP_HTTP_ENABLED !== 'false'/);
  assert.match(preflight, /previewVars\.COMPANION_SIGNED_PROPOSALS_ENABLED !== 'false'/);
  assert.match(preflight, /Preview AUTH_SERVER Service Binding/);
  assert.doesNotMatch(preflight, /vars\.COMPANION_SIGNED_PROPOSALS_ENABLED === 'true'/);
  assert.match(preflight, /GITHUB_OAUTH_CLIENT_SECRET/);
  assert.match(preflight, /GITHUB_OAUTH_CLIENT_ID/);
});

test('GitHub OAuth client ID guard is enforced at every authorization boundary', () => {
  const helper = readFileSync(new URL('../src/companion-auth/github-client-id.js', import.meta.url), 'utf8');
  const ready = readFileSync(new URL('../src/companion-auth/github-ready.js', import.meta.url), 'utf8');
  const authorize = readFileSync(new URL('../src/companion-auth/github-authorize.js', import.meta.url), 'utf8');
  const exchange = readFileSync(new URL('../src/companion-auth/github-exchange.js', import.meta.url), 'utf8');
  const preflight = readFileSync(new URL('../scripts/check-companion-auth-deploy.mjs', import.meta.url), 'utf8');
  const workflow = readFileSync(new URL('../.github/workflows/companion-auth-bootstrap-ci.yml', import.meta.url), 'utf8');
  assert.match(helper, /!value\.startsWith\('REPLACE_WITH_'\)/);
  assert.match(ready, /isConfiguredGitHubOAuthClientId\(env\?\.GITHUB_OAUTH_CLIENT_ID\)/);
  assert.match(authorize, /isConfiguredGitHubOAuthClientId\(id\)/);
  assert.match(exchange, /isConfiguredGitHubOAuthClientId\(clientId\)/);
  assert.match(preflight, /isConfiguredGitHubOAuthClientId\(config\.vars\?\.GITHUB_OAUTH_CLIENT_ID\)/);
  assert.match(workflow, /tests\/companion-auth-github-client-id\.test\.mjs/);
  const pushPaths = JSON.parse(readFileSync(new URL('../scripts/ci/main-qualification-paths.json', import.meta.url), 'utf8')).linux;
  const pullPaths = readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml', import.meta.url), 'utf8').split('  workflow_dispatch:')[0];
  assert.ok(pushPaths.includes('tests/companion-auth-github-client-id.test.mjs'));
  assert.match(pullPaths, /tests\/companion-auth-github-client-id\.test\.mjs/);
});

test('OAuth authorization server advertises Companion capabilities and refresh scope separately', () => {
  assert.match(source, /const baseScopes = \['companion:status', 'companion:control', 'offline_access'\]/);
  assert.match(source, /const oauth = new OAuthAuthorizationServer\(\{[\s\S]*?scopesSupported: baseScopes/);
  assert.match(source, /const legacyCapabilityOAuth = new OAuthAuthorizationServer/);
  assert.match(source, /scopesSupported: \[\.\.\.baseScopes, MEL_CAPABILITY_MCP_LEGACY_SCOPE\]/);
  assert.match(source, /const capabilityOAuth = new OAuthAuthorizationServer\(\{ issuer, resources: capabilityResources/);
  assert.match(source, /scopesSupported: \[\.\.\.baseScopes, MEL_CAPABILITY_MCP_SCOPE\]/);
  assert.match(source, /const powerShellCapabilityOAuth = new OAuthAuthorizationServer/);
});

test('OAuth callbacks and redirect responses are never cacheable', () => {
  assert.match(source, /headers\.set\('Cache-Control', 'no-store'\)/);
  assert.match(source, /upstream\.headers\.set\('Cache-Control', 'no-store'\)/);
  assert.match(source, /denied\.headers\.set\('Cache-Control', 'no-store'\)/);
});

test('GitHub upstream authorization binds its PKCE verifier to Cloudflare state', () => {
  const pair = source.indexOf('createGitHubPkcePair()');
  const begin = source.indexOf('api.beginUpstream(request, {');
  const beginEnd = source.indexOf('const destination = githubAuthorizationUrl(', begin);
  assert.ok(pair >= 0);
  assert.ok(begin > pair);
  assert.ok(beginEnd > begin);
  assert.match(source.slice(begin, beginEnd), /data: \{ codeVerifier: pkce\.verifier, previousGrantId \}/);
  assert.match(source, /exchangeGitHubCode\(url\.searchParams\.get\('code'\), data\?\.codeVerifier, this\.env\)/);
  assert.match(source, /githubAuthorizationUrl\(upstream\.state, pkce\.challenge, env\)/);
});

test('GitHub owner mismatch denial is explicitly non-cacheable', () => {
  const start = source.indexOf('if (!owner) {');
  const end = source.indexOf('\n        }', start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  assert.match(block, /authorizationErrorRedirect\(original, 'access_denied'\)/);
  assert.match(block, /headers\.set\('Cache-Control', 'no-store'\)/);
});

test('OAuth client secret is a required Cloudflare secret and never a committed variable', () => {
  assert.ok(config.secrets?.required?.includes('GITHUB_OAUTH_CLIENT_SECRET'));
  assert.equal(Object.hasOwn(config.vars || {}, 'GITHUB_OAUTH_CLIENT_SECRET'), false);
});

test('new OAuth MCP entrypoint stays disabled without changing the existing native production proposal policy', () => {
  assert.equal(melConfig.vars.COMPANION_MCP_HTTP_ENABLED, 'true');
  assert.equal(melConfig.vars.COMPANION_MCP_DESKTOP_ENABLED, 'false');
  assert.equal(melConfig.vars.COMPANION_SIGNED_PROPOSALS_ENABLED, 'true');
  assert.equal(melConfig.env.preview.vars.COMPANION_MCP_HTTP_ENABLED, 'false');
  assert.equal(melConfig.env.preview.vars.COMPANION_SIGNED_PROPOSALS_ENABLED, 'false');
  assert.ok(melConfig.services.some(item => item.binding === 'AUTH_SERVER' && item.service === 'mel-companion-auth'));
  assert.ok(melConfig.env.preview.services.some(item => item.binding === 'AUTH_SERVER' && item.service === 'mel-companion-auth'));
});

test('PowerShell and both CapabilityBus OAuth scopes remain separate and require fresh consent', () => {
  assert.match(source, /scopesSupported: \[\.\.\.baseScopes, POWERSHELL_SCOPE\]/);
  assert.match(source, /const powerShellEnabled = env\?\.COMPANION_MCP_POWERSHELL_ENABLED === 'true'/);
  assert.match(source, /return powerShellEnabled \? powerShellOAuth : oauth/);
  assert.match(source, /legacyCapabilityEnabled = env\?\.MEL_CAPABILITY_MCP_ENABLED === 'true'/);
  assert.match(source, /capabilityEnabled = env\?\.MEL_CAPABILITY_MCP_OAUTH_ENABLED === 'true'/);
  assert.match(source, /if \(legacyCapabilityEnabled && powerShellEnabled\) return legacyCapabilityPowerShellOAuth/);
  assert.match(source, /MEL_CAPABILITY_MCP_LEGACY_SCOPE = 'mel:capabilities'/);
  assert.match(source, /MEL_CAPABILITY_MCP_SCOPE = 'mel:capabilities:full'/);
  assert.match(source, /!legacyCapabilityScopeRequested && !capabilityScopeRequested && url\.searchParams\.get\('prompt'\) !== 'consent'/);
  assert.match(source, /powerShellAuthorizationAllowed\(this\.env, authRequest\)/);
  assert.match(source, /powerShellAuthorizationAllowed\(this\.env, approved\.request\)/);
  assert.match(source, /powerShellAuthorizationAllowed\(this\.env, original\)/);
  assert.equal(config.vars.COMPANION_MCP_POWERSHELL_ENABLED, undefined);
  assert.equal(melConfig.vars.COMPANION_MCP_POWERSHELL_ENABLED, undefined);
});

test('Preview authorization explicitly disables the legacy and full CapabilityBus OAuth scopes', () => {
  const previewAuth = JSON.parse(readFileSync(new URL('../wrangler.companion-auth-preview.jsonc', import.meta.url), 'utf8'));
  assert.equal(previewAuth.vars.MEL_CAPABILITY_MCP_ENABLED, 'false');
  assert.equal(previewAuth.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED, 'false');
  assert.equal(previewAuth.vars.GITHUB_OAUTH_ENABLED, 'false');
  assert.equal(previewAuth.vars.COMPANION_MCP_POWERSHELL_ENABLED, 'false');
});


test('PowerShell discovery gate distinguishes disabled, staged and enabled deployments', async () => {
  const {checkPowerShellDiscovery} = await import('../scripts/check-companion-powershell-discovery.mjs');
  const issuer = melConfig.vars.MCP_OAUTH_ISSUER;
  const resource = melConfig.vars.MCP_RESOURCE_URL;
  const auth = {issuer,scopes_supported:['companion:status','companion:control','offline_access']};
  const metadata = {resource,authorization_servers:[issuer],scopes_supported:['companion:status','companion:control']};
  const enabled = d => ({...d,scopes_supported:[...d.scopes_supported,'companion:powershell']});
  assert.equal(checkPowerShellDiscovery(auth,metadata,'disabled').ok,true);
  assert.equal(checkPowerShellDiscovery(enabled(auth),metadata,'auth-only').ok,true);
  assert.equal(checkPowerShellDiscovery(enabled(auth),enabled(metadata),'enabled').ok,true);
  assert.equal(checkPowerShellDiscovery(auth,enabled(metadata),'enabled').ok,false);
  assert.equal(checkPowerShellDiscovery(enabled(auth),metadata,'enabled').ok,false);
  assert.equal(checkPowerShellDiscovery(enabled(auth),enabled(metadata),'disabled').ok,false);
  assert.equal(checkPowerShellDiscovery(auth,metadata,'enabled').ok,false);
  assert.equal(checkPowerShellDiscovery({...auth,issuer:'https://wrong.test'},metadata).ok,false);
  assert.equal(checkPowerShellDiscovery(auth,{...metadata,resource:'https://wrong.test/mcp'}).ok,false);
  assert.equal(checkPowerShellDiscovery(auth,{...metadata,authorization_servers:[issuer,'https://wrong.test']}).ok,false);
  assert.equal(checkPowerShellDiscovery(auth,{...metadata,scopes_supported:['companion:control']}).ok,false);
  assert.throws(()=>checkPowerShellDiscovery(auth,metadata,'unknown'),/INVALID_EXPECTED_MODE/);
});

test('PowerShell discovery gate performs only bounded unauthenticated metadata GETs and fails on HTTP errors', async () => {
  const {inspectPowerShellDiscovery} = await import('../scripts/check-companion-powershell-discovery.mjs');
  const issuer = melConfig.vars.MCP_OAUTH_ISSUER;
  const resource = melConfig.vars.MCP_RESOURCE_URL;
  const calls = [];
  const fetcher = async (url,options) => {
    calls.push(url);
    assert.equal(options.redirect,'error');
    assert.equal(options.method,undefined);
    assert.deepEqual(options.headers,{accept:'application/json'});
    assert.ok(options.signal instanceof AbortSignal);
    return {ok:true,json:async()=>url.startsWith(issuer)
      ? {issuer,scopes_supported:['companion:status']}
      : {resource,authorization_servers:[issuer],scopes_supported:['companion:status']}};
  };
  assert.equal((await inspectPowerShellDiscovery('disabled',fetcher)).ok,true);
  assert.deepEqual(calls.sort(),[issuer+'/.well-known/oauth-authorization-server',new URL(resource).origin+'/.well-known/oauth-protected-resource/mcp'].sort());
  await assert.rejects(inspectPowerShellDiscovery('disabled',async()=>({ok:false})),/DISCOVERY_HTTP_ERROR/);
});


test('code-only auth refresh retains live OAuth client and KV, never secret contents or PowerShell activation', async () => {
  const {prepareAuthRefreshConfig} = await import('../scripts/prepare-companion-auth-release.mjs');
  const binding=(name,text)=>({name,type:'plain_text',text});
  const settings={success:true,result:{compatibility_date:config.compatibility_date,compatibility_flags:config.compatibility_flags,bindings:[
    binding('GITHUB_OAUTH_ENABLED','true'),binding('GITHUB_OWNER_USER_ID',config.vars.GITHUB_OWNER_USER_ID),
    binding('GITHUB_OAUTH_REDIRECT_URI',config.vars.GITHUB_OAUTH_REDIRECT_URI),binding('GITHUB_OAUTH_CLIENT_ID','fixture-client-id'),
    {name:'OAUTH_KV',type:'kv_namespace',namespace_id:'1234567890abcdef1234567890abcdef'},
    {name:'GITHUB_OAUTH_CLIENT_SECRET',type:'secret_text',text:'fixture-secret-never-copy'},
    binding('COMPANION_MCP_HTTP_ENABLED','true'),binding('COMPANION_MCP_DESKTOP_ENABLED','false'),
    binding('UNRELATED','fixture-secret-never-copy')
  ]}};
  const out=prepareAuthRefreshConfig(config,settings);
  assert.equal(out.keep_vars,true);
  assert.equal(out.vars.GITHUB_OAUTH_ENABLED,'true');
  assert.equal(out.vars.GITHUB_OAUTH_CLIENT_ID,'fixture-client-id');
  assert.equal(out.vars.COMPANION_MCP_POWERSHELL_ENABLED,'false');
  assert.equal(out.kv_namespaces[0].id,'1234567890abcdef1234567890abcdef');
  assert.doesNotMatch(JSON.stringify(out),/fixture-secret-never-copy|REPLACE_WITH_/);
  assert.equal(out.vars.COMPANION_MCP_HTTP_ENABLED,'true');
  assert.equal(out.vars.COMPANION_MCP_DESKTOP_ENABLED,'false');
  assert.equal(out.vars.UNRELATED,undefined);
  const mutate=fn=>{const s=structuredClone(settings);fn(s.result.bindings,s.result);return s;};
  for (const [change,error] of [
    [b=>b.find(x=>x.name==='COMPANION_MCP_HTTP_ENABLED').text='1','AUTH_EXISTING_SWITCH_INVALID'],
    [b=>b.push(binding('COMPANION_MCP_POWERSHELL_ENABLED','true')), 'AUTH_POWERSHELL_ALREADY_ENABLED'],
    [b=>b.push({name:'OTHER_KV',type:'kv_namespace',namespace_id:'1'.repeat(32)}), 'AUTH_UNEXPECTED_RESOURCE_BINDING'],
    [b=>b.push(binding('GITHUB_OAUTH_CLIENT_ID','second-id')), 'AUTH_BINDINGS_INVALID'],
    [b=>b.find(x=>x.name==='GITHUB_OWNER_USER_ID').text='wrong', 'AUTH_OWNER_OR_CALLBACK_MISMATCH'],
    [b=>b.find(x=>x.name==='GITHUB_OAUTH_CLIENT_ID').text='REPLACE_WITH_CLIENT', 'AUTH_CLIENT_ID_INVALID'],
    [b=>b.find(x=>x.name==='OAUTH_KV').namespace_id='0'.repeat(32), 'AUTH_KV_INVALID'],
    [b=>b.splice(b.findIndex(x=>x.name==='GITHUB_OAUTH_CLIENT_SECRET'),1), 'AUTH_SECRET_MISSING'],
    [(b,r)=>r.compatibility_date='1900-01-01', 'AUTH_COMPATIBILITY_MISMATCH']
  ]) assert.throws(()=>prepareAuthRefreshConfig(config,mutate(change)),new RegExp(error));
});


test('canonical owner auth preflight stays isolated and never uploads artifacts', () => {
  const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
  const start=workflow.indexOf('\n  companion-auth-refresh-preflight:\n');
  const end=workflow.indexOf('\n  backup-recovery:\n',start);
  assert.ok(start>=0&&end>start);
  const job=workflow.slice(start,end);
  assert.match(workflow,/deploy:\n    if: [^\n]+&& !\(github\.event_name == 'workflow_dispatch' && inputs\.companion_auth_refresh\)/);
  assert.match(job,/test "\$APPROVAL" = "DEPLOY_APPROVED"/);
  assert.match(job,/test "\$TRIGGERING_ACTOR" = "\$REPO_OWNER"/);
  assert.match(job,/test "\$EXPECTED_SHA" = "\$GITHUB_SHA"/);
  assert.match(job,/test -z "\$OWNER_PLAN"/);
  assert.match(job,/node scripts\/prepare-companion-auth-release\.mjs/);
  assert.match(job,/wrangler deploy --dry-run --config \.companion-auth-release\.json/);
  assert.equal((job.match(/wrangler deploy/g)||[]).length,1);
  assert.doesNotMatch(job,/--secrets-file|wrangler rollback|actions\/upload-artifact/);
  assert.match(job,/if: always\(\)\n        run: rm -f \.companion-auth-release\.json/);
});


test('OAuth refresh uses the same pinned checkout action as canonical deploy', () => {
  const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
  const canonical=workflow.split('\n  deploy:\n')[1].split('\n  post-release-health:')[0];
  const refresh=workflow.split('\n  companion-auth-refresh-preflight:\n')[1].split('\n  backup-recovery:')[0];
  const pin = text => text.match(/uses: actions\/checkout@([a-f0-9]{40})(?:\s|$)/)?.[1];
  assert.ok(pin(canonical));
  assert.equal(pin(refresh),pin(canonical));
});


test('OAuth version promotion verifies candidate and never rolls back unrelated production', async () => {
  const {publishAuthRefresh,uploadedAuthVersion}=await import('../scripts/publish-companion-auth-release.mjs');
  const previous='11111111-1111-1111-1111-111111111111',candidate='22222222-2222-2222-2222-222222222222',
    other='33333333-3333-3333-3333-333333333333';
  const config={vars:{COMPANION_MCP_POWERSHELL_ENABLED:'false'}};
  const receipt=JSON.stringify({type:'version-upload',worker_name:'mel-companion-auth',version_id:candidate});
  assert.equal(uploadedAuthVersion(receipt),candidate);
  assert.throws(()=>uploadedAuthVersion(receipt+'\n'+receipt),/AUTH_UPLOAD_RECEIPT_INVALID/);
  assert.throws(()=>uploadedAuthVersion(receipt.replace('mel-companion-auth','meliturgos')),/AUTH_UPLOAD_RECEIPT_INVALID/);
  const fixture=(mode)=>{
    let current=previous;const actions=[];
    return {actions,run:()=>publishAuthRefresh({
      inspect:async()=>({previousVersion:current,config}),
      discovery:async()=>({ok:true}),
      upload:async()=>{actions.push('upload');if(mode==='drift')current=other;return candidate;},
      inspectCandidate:async()=>mode==='candidate-drift'?{vars:{COMPANION_MCP_POWERSHELL_ENABLED:'true'}}:config,
      activate:async id=>{actions.push('activate:'+id);if(mode==='not-applied')throw Error('rejected');current=id;if(mode==='lost-receipt')throw Error('transport');},
      active:async()=>current,
      verify:async id=>{actions.push('verify:'+id);if(id===candidate&&mode==='concurrent'){current=other;throw Error('drift');}
        if(id===candidate&&mode==='bad-proof')throw Error('proof');assert.equal(current,id);},
      restore:async id=>{actions.push('restore:'+id);current=id;}
    })};
  };
  const ok=fixture('ok');assert.equal((await ok.run()).candidate,candidate);
  assert.deepEqual(ok.actions,['upload','activate:'+candidate,'verify:'+candidate]);
  for(const mode of ['bad-proof','lost-receipt']){
    const f=fixture(mode);await assert.rejects(f.run(),/AUTH_PROMOTION_FAILED_ROLLBACK_VERIFIED/);
    assert.deepEqual(f.actions.slice(-2),['restore:'+previous,'verify:'+previous]);
  }
  for(const [mode,error] of [['candidate-drift','AUTH_CANDIDATE_SETTINGS_MISMATCH'],['drift','AUTH_REFRESH_BASELINE_CHANGED'],['concurrent','AUTH_CONCURRENT_DEPLOYMENT_MANUAL_REVIEW'],['not-applied','AUTH_PROMOTION_NOT_APPLIED']]){
    const f=fixture(mode);await assert.rejects(f.run(),new RegExp(error));assert.ok(!f.actions.some(x=>x.startsWith('restore:')));
    if(mode==='drift')assert.deepEqual(f.actions,['upload']);
  }
});

test('OAuth publication mode is opt-in, mutually exclusive, separately approved and isolated', () => {
  const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
  const job=workflow.split('\n  companion-auth-refresh-preflight:\n')[1].split('\n  backup-recovery:')[0];
  assert.match(workflow,/companion_auth_publish:\n[^\n]+\n\s+required: false\n\s+default: false/);
  assert.match(workflow,/&& !\(github\.event_name == 'workflow_dispatch' && inputs\.companion_auth_publish\)/);
  assert.match(job,/test "\$AUTH_PREPARE" = "false"/);
  assert.match(job,/test "\$APPROVAL" = "AUTH_REFRESH_APPROVED"/);
  assert.match(job,/if: inputs\.companion_auth_publish/);
  assert.match(job,/run: node scripts\/publish-companion-auth-release\.mjs/);
  assert.match(job,/test "\$EXPECTED_SHA" = "\$GITHUB_SHA"/);
});


test('issuer-only PowerShell staging preserves baseline bindings and restores disabled mode on proof failure', async () => {
  const {publishAuthRefresh}=await import('../scripts/publish-companion-auth-release.mjs');
  const previous='11111111-1111-1111-1111-111111111111',candidate='22222222-2222-2222-2222-222222222222';
  const original={vars:{GITHUB_OAUTH_ENABLED:'true',COMPANION_MCP_POWERSHELL_ENABLED:'false'},kv_namespaces:[{binding:'OAUTH_KV',id:'existing'}]};
  const enabled={...original,vars:{...original.vars,COMPANION_MCP_POWERSHELL_ENABLED:'true'}};
  for(const shouldFail of [false,true]){
    let live=previous;const actions=[];
    const result=publishAuthRefresh({
      stagePowerShell:true,inspect:async()=>({previousVersion:live,config:original}),
      discovery:async()=>({ok:true}),
      upload:async conf=>{assert.deepEqual(conf,enabled);assert.equal(original.vars.COMPANION_MCP_POWERSHELL_ENABLED,'false');return candidate;},
      inspectCandidate:async id=>{assert.equal(id,candidate);return enabled;},
      activate:async id=>{live=id;},
      active:async()=>live,
      verify:async(id,conf)=>{
        actions.push([id,conf.vars.COMPANION_MCP_POWERSHELL_ENABLED]);
        assert.equal(live,id);assert.deepEqual(conf,id===candidate?enabled:original);
        if(id===candidate&&shouldFail)throw Error('scope proof failed');
      },
      restore:async id=>{live=id;}
    });
    if(shouldFail){await assert.rejects(result,/AUTH_PROMOTION_FAILED_ROLLBACK_VERIFIED/);assert.deepEqual(actions,[[candidate,'true'],[previous,'false']]);assert.equal(live,previous);}
    else{assert.equal((await result).candidate,candidate);assert.deepEqual(actions,[[candidate,'true']]);}
  }
});
test('enabled issuer settings require an explicit exact flag and keep the same existing bindings',async()=>{
  const {prepareAuthRefreshConfig}=await import('../scripts/prepare-companion-auth-release.mjs');
  const binding=(name,text)=>({name,type:'plain_text',text});
  const settings={success:true,result:{compatibility_date:config.compatibility_date,compatibility_flags:config.compatibility_flags,bindings:[
    binding('GITHUB_OAUTH_ENABLED','true'),binding('GITHUB_OWNER_USER_ID',config.vars.GITHUB_OWNER_USER_ID),
    binding('GITHUB_OAUTH_REDIRECT_URI',config.vars.GITHUB_OAUTH_REDIRECT_URI),binding('GITHUB_OAUTH_CLIENT_ID','fixture-client-id'),
    {name:'OAUTH_KV',type:'kv_namespace',namespace_id:'1234567890abcdef1234567890abcdef'},
    {name:'GITHUB_OAUTH_CLIENT_SECRET',type:'secret_text'},binding('COMPANION_MCP_POWERSHELL_ENABLED','true')
  ]}};
  assert.throws(()=>prepareAuthRefreshConfig(config,settings),/AUTH_POWERSHELL_ALREADY_ENABLED/);
  const out=prepareAuthRefreshConfig(config,settings,{expectedPowerShell:true});
  assert.equal(out.vars.COMPANION_MCP_POWERSHELL_ENABLED,'true');
  assert.equal(out.kv_namespaces[0].id,'1234567890abcdef1234567890abcdef');
  for(const value of ['false','TRUE','',undefined]){
    const modified=structuredClone(settings);
    modified.result.bindings.at(-1).text=value;
    assert.throws(()=>prepareAuthRefreshConfig(config,modified,{expectedPowerShell:true}),/AUTH_POWERSHELL_NOT_ENABLED|AUTH_REQUIRED_VARIABLE_MISSING/);
  }
});
test('issuer staging discovery rejects disappearing desktop scope or early resource exposure',async()=>{
  const {checkPowerShellDiscovery}=await import('../scripts/check-companion-powershell-discovery.mjs');
  const issuer=melConfig.vars.MCP_OAUTH_ISSUER, resource=melConfig.vars.MCP_RESOURCE_URL;
  const auth={issuer,scopes_supported:['companion:status','companion:control','companion:powershell']};
  const rp={resource,authorization_servers:[issuer],scopes_supported:['companion:status','companion:control']};
  const opts={requireDesktop:true};
  assert.equal(checkPowerShellDiscovery(auth,rp,'auth-only',opts).ok,true);
  assert.ok(checkPowerShellDiscovery(auth,{...rp,scopes_supported:['companion:status']},'auth-only',opts).errors.includes('RESOURCE_DESKTOP_SCOPE_MISSING'));
  assert.ok(checkPowerShellDiscovery(auth,{...rp,scopes_supported:[...rp.scopes_supported,'companion:powershell']},'auth-only',opts).errors.includes('RESOURCE_POWERSHELL_SCOPE_MISMATCH'));
});
test('issuer-only stage uses a distinct approval, exact SHA and no generic resource release',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
  const job=workflow.split('\n  companion-auth-refresh-preflight:\n')[1].split('\n  backup-recovery:')[0];
  assert.match(workflow,/companion_auth_scope_stage:\n[^\n]+\n\s+required: false\n\s+default: false/);
  assert.match(workflow,/&& !\(github\.event_name == 'workflow_dispatch' && inputs\.companion_auth_scope_stage\)/);
  assert.match(job,/if \[ "\$AUTH_SCOPE_STAGE" = "true" \]; then\n\s+test "\$AUTH_PREPARE" = "false"\n\s+test "\$AUTH_PUBLISH" = "false"\n\s+test "\$APPROVAL" = "AUTH_POWERSHELL_SCOPE_APPROVED"/);
  assert.match(job,/test "\$EXPECTED_SHA" = "\$GITHUB_SHA"/);
  assert.match(job,/AUTH_SCOPE_STAGE: \$\{\{ inputs\.companion_auth_scope_stage \}\}/);
});


test('issuer staging refuses promotion when public resource discovery drifts during upload', async()=>{
  const {publishAuthRefresh}=await import('../scripts/publish-companion-auth-release.mjs');
  const previous='11111111-1111-1111-1111-111111111111',candidate='22222222-2222-2222-2222-222222222222';
  const config={vars:{COMPANION_MCP_POWERSHELL_ENABLED:'false'}};
  const calls=[];let drift=false;
  await assert.rejects(publishAuthRefresh({
    stagePowerShell:true,inspect:async()=>({previousVersion:previous,config}),
    discovery:async()=>{calls.push('discovery');return {ok:!drift};},
    upload:async()=>{calls.push('upload');drift=true;return candidate;},
    inspectCandidate:async()=>({vars:{COMPANION_MCP_POWERSHELL_ENABLED:'true'}}),
    activate:async()=>calls.push('activate'),active:async()=>previous,
    verify:async()=>calls.push('verify'),restore:async()=>calls.push('restore')
  }),/AUTH_STAGE_DISCOVERY_CHANGED/);
  assert.deepEqual(calls,['discovery','upload','discovery']);
});


test('resource-stage preflight checks explicit identities, exact private service binding and disabled resource scope',async()=>{
  const {verifyResourceStageSettings}=await import('../scripts/check-companion-resource-stage.mjs');
  const ids={expectedSubject:'github%3A325292704',expectedActor:'fixture-actor',expectedOwner:'fixture-owner'};
  const plain=(name,text)=>({name,type:'plain_text',text});
  const settings={success:true,result:{bindings:[
    plain('MCP_RESOURCE_URL','https://meliturgos.adrien-lopezcarreras.workers.dev/mcp'),
    plain('MCP_OAUTH_ISSUER','https://mel-companion-auth.adrien-lopezcarreras.workers.dev'),
    plain('MCP_OAUTH_VALIDATION_MODE','service-binding'),
    plain('MCP_OAUTH_OWNER_SUB',ids.expectedSubject),
    plain('MELITURGOS_USER',ids.expectedActor),plain('MEL_PERMISSION_OWNER_ID',ids.expectedOwner),
    plain('COMPANION_MCP_HTTP_ENABLED','true'),plain('COMPANION_MCP_DESKTOP_ENABLED','true'),
    {name:'AUTH_SERVER',type:'service',service:'mel-companion-auth',environment:'production'},
    {name:'UNRELATED_SECRET',type:'secret_text',text:'not-for-output'}
  ]}};
  const check=(name,value)=>{const copy=structuredClone(settings);const b=copy.result.bindings.find(b=>b.name===name);if(b)Object.assign(b,value);else copy.result.bindings.push({name,...value});return copy;};
  for(const [flag,subject,broker,code] of [
    ['True',false,false,'RESOURCE_POWERSHELL_FLAG_INVALID'],
    ['true',false,false,'RESOURCE_POWERSHELL_BOTH_MAPPINGS_MISSING'],
    ['true',true,false,'RESOURCE_POWERSHELL_BROKER_MISSING'],
    ['true',false,true,'RESOURCE_POWERSHELL_SUBJECT_MISSING'],
    ['true',true,true,'RESOURCE_POWERSHELL_NOT_DISABLED'],
    ['true','wrong',true,'RESOURCE_EXISTING_MAPPING_CONFLICT']
  ]){
    const partial=check('COMPANION_MCP_POWERSHELL_ENABLED',{type:'plain_text',text:flag});
    if(subject)partial.result.bindings.push(plain('MCP_OAUTH_POWERSHELL_OWNER_SUB',subject===true?ids.expectedSubject:'private-fixture'));
    if(broker)partial.result.bindings.push(plain('MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',ids.expectedOwner));
    assert.throws(()=>verifyResourceStageSettings(partial,ids),{message:code,code});
  }
  assert.deepEqual(verifyResourceStageSettings(settings,ids),{resource_configuration_verified:true,resource_scope_enabled:false});
  assert.doesNotMatch(JSON.stringify(verifyResourceStageSettings(settings,ids)),/not-for-output|fixture-owner/);
  for(const [name,value,error] of [
    ['AUTH_SERVER',{service:'wrong'},'RESOURCE_AUTH_BINDING_MISMATCH'],
    ['AUTH_SERVER',{environment:'preview'},'RESOURCE_AUTH_BINDING_MISMATCH'],
    ['MCP_OAUTH_OWNER_SUB',{text:'other'},'RESOURCE_OWNER_MISMATCH'],
    ['MEL_PERMISSION_OWNER_ID',{text:'other'},'RESOURCE_OWNER_MISMATCH'],
    ['MCP_OAUTH_VALIDATION_MODE',{text:'introspection'},'RESOURCE_OAUTH_CONFIGURATION_MISMATCH'],
    ['COMPANION_MCP_DESKTOP_ENABLED',{text:'false'},'RESOURCE_EXISTING_ACCESS_NOT_PRESERVED'],
    ['COMPANION_MCP_POWERSHELL_ENABLED',{type:'plain_text',text:'true'},'RESOURCE_POWERSHELL_BOTH_MAPPINGS_MISSING'],
    ['MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',{type:'plain_text',text:'other'},'RESOURCE_EXISTING_MAPPING_CONFLICT'],
    ['MCP_OAUTH_POWERSHELL_OWNER_SUB',{type:'plain_text',text:'other'},'RESOURCE_EXISTING_MAPPING_CONFLICT']
  ])assert.throws(()=>verifyResourceStageSettings(check(name,value),ids),new RegExp(error));
  const duplicate=structuredClone(settings);
  duplicate.result.bindings.push(duplicate.result.bindings[0]);
  assert.throws(()=>verifyResourceStageSettings(duplicate,ids),/RESOURCE_BINDINGS_INVALID/);
  assert.throws(()=>verifyResourceStageSettings(settings,{...ids,expectedOwner:undefined}),/RESOURCE_EXPECTED_IDENTITY_INVALID/);
});
test('resource-stage preflight refuses malformed inputs before any network call',async()=>{
  const {inspectResourceStage}=await import('../scripts/check-companion-resource-stage.mjs');
  let calls=0;
  await assert.rejects(inspectResourceStage({expectedSha:'main',fetchImpl:async()=>{calls++;throw Error('unexpected network');}}),/RESOURCE_PREFLIGHT_INPUT_INVALID/);
  assert.equal(calls,0);
});


test('resource preflight correlates both live versions, exact SHA and issuer-only discovery with GET requests',async()=>{
  const {inspectResourceStage,observeCanonicalResourceStage}=await import('../scripts/check-companion-resource-stage.mjs');
  const sha='a'.repeat(40),resVersion='11111111-1111-1111-1111-111111111111',authVersion='22222222-2222-2222-2222-222222222222';
  const subject='github%3A'+config.vars.GITHUB_OWNER_USER_ID,actor='fixture-actor',owner='fixture-owner';
  const resource=melConfig.vars.MCP_RESOURCE_URL,issuer=melConfig.vars.MCP_OAUTH_ISSUER;
  const plain=(name,text)=>({name,type:'plain_text',text});
  const authSettings={success:true,result:{compatibility_date:config.compatibility_date,compatibility_flags:config.compatibility_flags,bindings:[
    plain('GITHUB_OAUTH_ENABLED','true'),plain('GITHUB_OWNER_USER_ID',config.vars.GITHUB_OWNER_USER_ID),
    plain('GITHUB_OAUTH_REDIRECT_URI',config.vars.GITHUB_OAUTH_REDIRECT_URI),plain('GITHUB_OAUTH_CLIENT_ID','fixture-client-id'),
    {name:'OAUTH_KV',type:'kv_namespace',namespace_id:'1234567890abcdef1234567890abcdef'},
    {name:'GITHUB_OAUTH_CLIENT_SECRET',type:'secret_text'},plain('COMPANION_MCP_POWERSHELL_ENABLED','true')
  ]}};
  const initialSettings={success:true,result:{bindings:[
    plain('MCP_RESOURCE_URL',resource),plain('MCP_OAUTH_ISSUER',issuer),plain('MCP_OAUTH_VALIDATION_MODE','service-binding'),
    plain('MCP_OAUTH_OWNER_SUB',subject),plain('MELITURGOS_USER',actor),plain('MEL_PERMISSION_OWNER_ID',owner),
    plain('COMPANION_MCP_HTTP_ENABLED','true'),plain('COMPANION_MCP_DESKTOP_ENABLED','true'),
    {name:'AUTH_SERVER',type:'service',service:'mel-companion-auth',environment:'production'}
  ]}};
  const deployment=version_id=>({success:true,result:{deployments:[{versions:[{version_id,percentage:100}]}]}});
  const candidateVersion='33333333-3333-3333-3333-333333333333';
  const run=async (mode,candidate,prepareCandidate=false,canonical=false)=>{
    const omitted=mode==='missing-assets'?'assets':mode==='missing-objects'?'durable_object_namespace':null;
    const resourceSettings=structuredClone(initialSettings);
    if(omitted)resourceSettings.result.bindings.push({name:'STATEFUL',type:omitted});
    let authReads=0;let requests=0;let latestReads=0;
    const fetchImpl=async(url,options)=>{
      requests++;assert.ok(!options.method||options.method==='GET');assert.equal(options.redirect,'error');
      assert.ok(options.signal instanceof AbortSignal);
      if(url.startsWith('https://api.cloudflare.com/')){
        assert.equal(new Headers(options.headers).get('authorization'),'Bearer fixture-token');
        if(url.endsWith('/mel-companion-auth/deployments')){
          authReads++;return Response.json(deployment(mode==='drift'&&authReads>=3?resVersion:authVersion));
        }
        if(url.includes('/mel-companion-auth/versions/'))return Response.json({success:true,result:{id:url.split('/').at(-1),resources:{bindings:authSettings.result.bindings,script_runtime:{compatibility_date:config.compatibility_date,compatibility_flags:config.compatibility_flags}}}});
        if(url.endsWith('/meliturgos/deployments'))return Response.json(deployment(resVersion));
        if(url.endsWith('/workers/workers/meliturgos/versions/latest')){
          latestReads++;
          return Response.json({success:true,result:{id:mode==='latest-not-serving'||(mode==='latest-drift'&&latestReads>1)?candidateVersion:resVersion}});
        }
        if(url.includes('/workers/workers/meliturgos/versions/')&&url.endsWith('?include=modules')){
          const id=new URL(url).pathname.split('/').at(-1);
          if(mode==='modules-unavailable')return new Response('',{status:403});
          return Response.json({success:true,result:{id,bindings:mode==='stateful-missing'?undefined:resourceSettings.result.bindings.filter(b=>b.name!=='STATEFUL'),main_module:'index.js',...(mode==='preparation-assets'?{assets:{config:{}},migration_tag:'fixture-migration'}:{}),modules:[
            {name:'index.js',content_type:'application/javascript+module',content_base64:(mode==='large-module'?Buffer.alloc(4*1024*1024,65):Buffer.from(mode==='modules-changed'&&id===candidateVersion?'different code':'fixture code')).toString('base64')}
          ]}});
        }
        if(url.endsWith('/meliturgos/versions/'+candidateVersion)){
          const bindings=structuredClone(resourceSettings.result.bindings);
          bindings.push(plain('COMPANION_MCP_POWERSHELL_ENABLED','true'),plain('MCP_OAUTH_POWERSHELL_OWNER_SUB',subject),plain('MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',owner));
          if(mode==='candidate-drift')bindings.find(b=>b.name==='COMPANION_MCP_DESKTOP_ENABLED').text='false';
          return Response.json({success:true,result:{id:mode==='candidate-wrong-id'?resVersion:candidateVersion,resources:{bindings,...(mode==='runtime-missing'?{}:{script_runtime:{compatibility_date:mode==='runtime-changed'?'2026-01-02':'2026-01-01',compatibility_flags:['nodejs_compat']}})}}});
        }
        if(url.endsWith('/meliturgos/versions/'+resVersion))return Response.json({success:true,result:{id:mode==='wrong-resource-version'?authVersion:resVersion,resources:{bindings:resourceSettings.result.bindings,script_runtime:{compatibility_date:'2026-01-01',compatibility_flags:['nodejs_compat']}}}});
      }else{
        assert.equal(new Headers(options.headers).has('authorization'),false);
        if(url.endsWith('/api/teacher/launch-readiness'))return Response.json({proof_source:'internal-exact-sha-cache',ok:true,status:'NO_GO',candidate_sha:mode==='wrong-sha'?'b'.repeat(40):sha});
        if(url.startsWith(issuer))return Response.json({issuer,scopes_supported:['companion:status','companion:control','companion:powershell']});
        if(url.includes('/.well-known/oauth-protected-resource/'))return Response.json({resource,authorization_servers:[issuer],scopes_supported:['companion:status','companion:control',...(mode==='early-exposure'?['companion:powershell']:[])]});
      }
      throw Error('unexpected fixture URL');
    };
    const proof=canonical?await observeCanonicalResourceStage({accountId:'1'.repeat(32),apiToken:'fixture-token',authTemplate:config,fetchImpl,
      canonicalConfig:{name:'meliturgos',vars:{...melConfig.vars,MCP_OAUTH_OWNER_SUB:subject,MELITURGOS_USER:actor,
        MEL_PERMISSION_OWNER_ID:mode==='canonical-owner-mismatch'?'other-owner':owner}}})
      :await inspectResourceStage({accountId:'1'.repeat(32),apiToken:'fixture-token',expectedSha:sha,
      expectedSubject:subject,expectedActor:actor,expectedOwner:owner,authTemplate:config,candidateVersion:candidate,prepareCandidate,fetchImpl});
    assert.ok(requests>10);return proof;
  };
  const proof=await run('ok');
  assert.deepEqual(proof,{ok:true,mode:'auth-only',deployed_sha:sha,resource_version:resVersion,auth_version:authVersion,
    resource_scope_enabled:false,activation_approved:false,device_grant_verified:false});
  assert.doesNotMatch(JSON.stringify(proof),/fixture-token|fixture-owner|fixture-client-id/);
  await assert.rejects(run('wrong-sha'),/RESOURCE_DEPLOYED_SHA_MISMATCH/);
  await assert.rejects(run('wrong-resource-version'),/RESOURCE_VERSION_SETTINGS_INVALID/);
  await assert.rejects(run('early-exposure'),/RESOURCE_ISSUER_ONLY_DISCOVERY_FAILED/);
  await assert.rejects(run('drift'),/RESOURCE_PREFLIGHT_BASELINE_CHANGED/);
  assert.deepEqual(await run('ok',candidateVersion),{...proof,candidate_version:candidateVersion,binding_delta_verified:true,secret_values_verified:false,code_identity_verified:false,module_identity_verified:true,module_count:1,runtime_metadata_verified:true,stateful_metadata_verified:true,asset_config_verified:false,durable_namespace_identity_verified:false,durable_namespace_count:0,asset_content_verified:false,durable_data_verified:false});
  await assert.rejects(run('candidate-drift',candidateVersion),/RESOURCE_UNRELATED_BINDINGS_CHANGED/);
  await assert.rejects(run('runtime-missing',candidateVersion),/RESOURCE_RUNTIME_UNAVAILABLE/);
  await assert.rejects(run('runtime-changed',candidateVersion),/RESOURCE_RUNTIME_CHANGED/);
  await assert.rejects(run('modules-unavailable',candidateVersion),/RESOURCE_MODULES_UNAVAILABLE/);
  await assert.rejects(run('modules-changed',candidateVersion),/RESOURCE_MODULES_CHANGED/);
  for(const mode of ['missing-assets','missing-objects'])
    await assert.rejects(run(mode,candidateVersion),/RESOURCE_STATEFUL_INVENTORY_MISMATCH/);
  await assert.rejects(run('stateful-missing',candidateVersion),/RESOURCE_STATEFUL_METADATA_UNAVAILABLE/);
  await assert.rejects(run('candidate-wrong-id',candidateVersion),/RESOURCE_CANDIDATE_VERSION_SETTINGS_INVALID/);
  await assert.rejects(run('ok',resVersion),/RESOURCE_CANDIDATE_ALREADY_SERVING/);
  await assert.rejects(run('ok','latest'),/RESOURCE_CANDIDATE_VERSION_INVALID/);
  await assert.rejects(run('drift',candidateVersion),/RESOURCE_PREFLIGHT_BASELINE_CHANGED/);
  const largePreparation=await run('large-module',undefined,true);
  assert.equal(largePreparation.preparation_inventory_verified,true);
  assert.equal(largePreparation.latest_version_matches_serving,true);
  assert.equal(largePreparation.minimal_patch_plan_prepared,true);
  assert.equal(largePreparation.patch_binding_count,3);
  assert.equal(largePreparation.patch_mutation_allowed,false);
  await assert.rejects(run('latest-not-serving',undefined,true),/RESOURCE_LATEST_NOT_SERVING/);
  await assert.rejects(run('latest-drift',undefined,true),/RESOURCE_LATEST_VERSION_CHANGED/);
  assert.equal(largePreparation.candidate_upload_ready,false);
  const largeCandidate=await run('large-module',candidateVersion);
  assert.equal(largeCandidate.module_identity_verified,true);
  assert.equal(largeCandidate.activation_approved,false);
  const preparation=await run('preparation-assets',undefined,true);
  assert.equal(preparation.preparation_inventory_verified,true);
  assert.equal(preparation.inheritance_plan_verified,true);
  assert.equal(preparation.candidate_upload_ready,false);
  assert.equal(preparation.assets_detected,true);
  assert.equal(preparation.durable_objects_detected,true);
  assert.ok(preparation.blockers.includes('RESOURCE_ASSET_PRESERVATION_UNPROVEN'));
  assert.ok(preparation.blockers.includes('RESOURCE_DURABLE_OBJECT_PRESERVATION_UNPROVEN'));
  assert.equal(preparation.activation_approved,false);
  assert.equal(preparation.module_count,1);
  assert.doesNotMatch(JSON.stringify(preparation),/fixture-token|fixture code|index.js|fixture-migration/);
  await assert.rejects(run('ok',candidateVersion,true),/RESOURCE_PREPARATION_MODE_INVALID/);
  await assert.rejects(run('modules-unavailable',undefined,true),/RESOURCE_MODULES_UNAVAILABLE/);
  await assert.rejects(run('drift',undefined,true),/RESOURCE_PREFLIGHT_BASELINE_CHANGED/);
  const observed=await run('preparation-assets',undefined,false,true);
  assert.equal(observed.observation_only,true);
  assert.equal(observed.canonical_identity_match,true);
  assert.equal(observed.independent_owner_approval_verified,false);
  assert.equal(observed.preparation_observed,true);
  assert.equal(observed.preparation_error,null);
  assert.equal(observed.candidate_upload_ready,false);
  assert.equal(observed.activation_approved,false);
  const partial=await run('modules-unavailable',undefined,false,true);
  assert.equal(partial.preparation_observed,false);
  assert.equal(partial.preparation_error,'RESOURCE_MODULES_UNAVAILABLE');
  assert.equal(partial.activation_approved,false);
  await assert.rejects(run('canonical-owner-mismatch',undefined,false,true),/RESOURCE_OWNER_MISMATCH/);
});


test('OAuth release reads the serving version, not the latest uploaded candidate settings', async()=>{
  const {inspectAuthRefresh,inspectAuthVersion}=await import('../scripts/prepare-companion-auth-release.mjs');
  const previous='11111111-1111-1111-1111-111111111111',candidate='22222222-2222-2222-2222-222222222222';
  const binding=(name,text)=>({name,type:'plain_text',text});
  const version=(id,flag)=>({success:true,result:{id,resources:{
    script_runtime:{compatibility_date:config.compatibility_date,compatibility_flags:config.compatibility_flags},
    bindings:[binding('GITHUB_OAUTH_ENABLED','true'),binding('GITHUB_OWNER_USER_ID',config.vars.GITHUB_OWNER_USER_ID),
      binding('GITHUB_OAUTH_REDIRECT_URI',config.vars.GITHUB_OAUTH_REDIRECT_URI),binding('GITHUB_OAUTH_CLIENT_ID','fixture-client-id'),
      {name:'OAUTH_KV',type:'kv_namespace',namespace_id:'1234567890abcdef1234567890abcdef'},
      {name:'GITHUB_OAUTH_CLIENT_SECRET',type:'secret_text'},binding('COMPANION_MCP_POWERSHELL_ENABLED',flag)]
  }}});
  let serving=previous;const paths=[];
  const fetchImpl=async(url,options)=>{
    assert.equal(options.method,'GET');assert.equal(options.redirect,'error');
    const path=new URL(url).pathname.split('/mel-companion-auth')[1];paths.push(path);
    if(path==='/deployments')return Response.json({success:true,result:{deployments:[{versions:[{version_id:serving,percentage:100}]}]}});
    if(path==='/versions/'+previous)return Response.json(version(previous,'false'));
    if(path==='/versions/'+candidate)return Response.json(version(candidate,'true'));
    throw Error('latest settings must never be consulted');
  };
  const creds={accountId:'1'.repeat(32),apiToken:'fixture-token',fetchImpl};
  const baseline=await inspectAuthRefresh(config,creds);
  assert.equal(baseline.previousVersion,previous);
  assert.equal(baseline.config.vars.COMPANION_MCP_POWERSHELL_ENABLED,'false');
  assert.equal((await inspectAuthVersion(config,{...creds,versionId:candidate,expectedPowerShell:true})).vars.COMPANION_MCP_POWERSHELL_ENABLED,'true');
  assert.deepEqual(paths,['/deployments','/versions/'+previous,'/deployments','/versions/'+candidate]);
  serving=candidate;
  await assert.rejects(inspectAuthRefresh(config,creds),/AUTH_POWERSHELL_ALREADY_ENABLED/);
  assert.equal((await inspectAuthRefresh(config,{...creds,expectedPowerShell:true})).previousVersion,candidate);
  await assert.rejects(inspectAuthVersion(config,{...creds,versionId:candidate,expectedPowerShell:true,
    fetchImpl:async()=>Response.json(version(previous,'true'))}),/AUTH_VERSION_SETTINGS_INVALID/);
});


test('version API normalizes only the documented calendar-date or midnight UTC compatibility date',async()=>{
  const {authVersionSettings}=await import('../scripts/prepare-companion-auth-release.mjs');
  const id='11111111-1111-1111-1111-111111111111';
  const response=date=>({success:true,result:{id,resources:{bindings:[],script_runtime:{compatibility_date:date}}}});
  for(const date of ['2025-01-01','2025-01-01T00:00:00Z','2025-01-01T00:00:00.000Z']){
    const parsed=authVersionSettings(response(date),id);
    assert.equal(parsed.result.compatibility_date,'2025-01-01');
    assert.deepEqual(parsed.result.compatibility_flags,[]);
  }
  for(const date of ['2025-01-01T12:00:00Z','2025-01-01T00:00:00+02:00','2025-01-01-extra',null]){
    assert.throws(()=>authVersionSettings(response(date),id),/AUTH_VERSION_SETTINGS_INVALID/);
  }
});


test('PowerShell metadata observation reports the stage without granting release or execution', async () => {
  const {observePowerShellDiscovery, inspectPowerShellDiscovery} = await import('../scripts/check-companion-powershell-discovery.mjs');
  const issuer = melConfig.vars.MCP_OAUTH_ISSUER, resource = melConfig.vars.MCP_RESOURCE_URL;
  const base = ['companion:status','companion:control'];
  const shell = [...base,'companion:powershell'];
  const auth = {issuer,scopes_supported:base};
  const rp = {resource,authorization_servers:[issuer],scopes_supported:base};
  const cases = [
    [auth,rp,'disabled'],
    [{...auth,scopes_supported:shell},rp,'auth-only'],
    [{...auth,scopes_supported:shell},{...rp,scopes_supported:shell},'enabled'],
    [auth,{...rp,scopes_supported:shell},'inconsistent'],
    [auth,{...rp,scopes_supported:['companion:status']},'inconsistent'],
    [{...auth,issuer:'https://wrong.test'},rp,'inconsistent'],
    [auth,{...rp,authorization_servers:[issuer,'https://wrong.test']},'inconsistent'],
    [auth,{...rp,scopes_supported:'companion:status'},'inconsistent'],
  ];
  for (const [a,r,mode] of cases) {
    const calls = [];
    const fetcher = async (url,options) => {
      calls.push(url);
      assert.equal(options.redirect,'error');
      assert.deepEqual(options.headers,{accept:'application/json'});
      assert.equal(options.method,undefined);
      return {ok:true,json:async()=>url.startsWith(issuer)?a:r};
    };
    assert.deepEqual(await observePowerShellDiscovery(fetcher),{
      observed_mode:mode,metadata_consistent:mode!=='inconsistent',
      activation_approved:false,consent_verified:false,execution_verified:false,
    });
    assert.equal(calls.length,2);
    await assert.rejects(inspectPowerShellDiscovery('--observe',fetcher),/INVALID_EXPECTED_MODE/);
  }
  await assert.rejects(observePowerShellDiscovery(async()=>({ok:false})),/DISCOVERY_HTTP_ERROR/);
});

test('resource activation binding delta admits only three exact PowerShell variables and never confers approval', async()=>{
  const {verifyResourceStageBindingDelta}=await import('../scripts/check-companion-resource-stage.mjs');
  const ids={expectedSubject:'github%3A325292704',expectedActor:'fixture-actor',expectedOwner:'fixture-owner'};
  const plain=(name,text)=>({name,type:'plain_text',text});
  const baseline={success:true,result:{bindings:[
    plain('MCP_RESOURCE_URL',melConfig.vars.MCP_RESOURCE_URL),plain('MCP_OAUTH_ISSUER',melConfig.vars.MCP_OAUTH_ISSUER),
    plain('MCP_OAUTH_VALIDATION_MODE','service-binding'),plain('MCP_OAUTH_OWNER_SUB',ids.expectedSubject),
    plain('MELITURGOS_USER',ids.expectedActor),plain('MEL_PERMISSION_OWNER_ID',ids.expectedOwner),
    plain('COMPANION_MCP_HTTP_ENABLED','true'),plain('COMPANION_MCP_DESKTOP_ENABLED','true'),
    {name:'AUTH_SERVER',type:'service',service:'mel-companion-auth',environment:'production'},
    {name:'EXISTING_SECRET',type:'secret_text'}, {name:'EXISTING_KV',type:'kv_namespace',namespace_id:'fixture-kv'}
  ]}};
  const candidate=structuredClone(baseline);
  candidate.result.bindings.push(plain('COMPANION_MCP_POWERSHELL_ENABLED','true'),
    plain('MCP_OAUTH_POWERSHELL_OWNER_SUB',ids.expectedSubject),
    plain('MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',ids.expectedOwner));
  const proof={binding_delta_verified:true,activation_approved:false,device_grant_verified:false,secret_values_verified:false,code_identity_verified:false};
  assert.deepEqual(verifyResourceStageBindingDelta(baseline,candidate,ids),proof);
  const reordered=structuredClone(candidate);
  reordered.result.bindings.reverse();
  reordered.result.bindings=reordered.result.bindings.map(b=>Object.fromEntries(Object.entries(b).reverse()));
  assert.deepEqual(verifyResourceStageBindingDelta(baseline,reordered,ids),proof);
  const existing=structuredClone(baseline);
  existing.result.bindings.push(plain('COMPANION_MCP_POWERSHELL_ENABLED','false'),
    plain('MCP_OAUTH_POWERSHELL_OWNER_SUB',ids.expectedSubject),
    plain('MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',ids.expectedOwner));
  assert.deepEqual(verifyResourceStageBindingDelta(existing,candidate,ids),proof);
  const edit=(name,patch)=>{const copy=structuredClone(candidate);Object.assign(copy.result.bindings.find(b=>b.name===name),patch);return copy;};
  for(const [name,patch,code] of [
    ['COMPANION_MCP_POWERSHELL_ENABLED',{text:'false'},'RESOURCE_CANDIDATE_MAPPING_INVALID'],
    ['MCP_OAUTH_POWERSHELL_OWNER_SUB',{text:'wrong'},'RESOURCE_CANDIDATE_MAPPING_INVALID'],
    ['MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',{type:'secret_text'},'RESOURCE_CANDIDATE_MAPPING_INVALID'],
    ['MCP_OAUTH_POWERSHELL_OWNER_SUB',{extra:true},'RESOURCE_CANDIDATE_MAPPING_INVALID'],
    ['AUTH_SERVER',{service:'other'},'RESOURCE_UNRELATED_BINDINGS_CHANGED'],
    ['COMPANION_MCP_DESKTOP_ENABLED',{text:'false'},'RESOURCE_UNRELATED_BINDINGS_CHANGED'],
    ['EXISTING_KV',{namespace_id:'other'},'RESOURCE_UNRELATED_BINDINGS_CHANGED'],
    ['EXISTING_SECRET',{type:'plain_text'},'RESOURCE_UNRELATED_BINDINGS_CHANGED'],
    ['MEL_PERMISSION_OWNER_ID',{text:'other'},'RESOURCE_UNRELATED_BINDINGS_CHANGED']
  ])assert.throws(()=>verifyResourceStageBindingDelta(baseline,edit(name,patch),ids),new RegExp(code));
  for(const name of ['MCP_OAUTH_POWERSHELL_OWNER_SUB','EXISTING_SECRET']){
    const copy=structuredClone(candidate);
    copy.result.bindings=copy.result.bindings.filter(b=>b.name!==name);
    assert.throws(()=>verifyResourceStageBindingDelta(baseline,copy,ids),/RESOURCE_(CANDIDATE_MAPPING_INVALID|UNRELATED_BINDINGS_CHANGED)/);
  }
  const extra=structuredClone(candidate);extra.result.bindings.push(plain('UNEXPECTED_FLAG','true'));
  assert.throws(()=>verifyResourceStageBindingDelta(baseline,extra,ids),/RESOURCE_UNRELATED_BINDINGS_CHANGED/);
  const duplicate=structuredClone(candidate);duplicate.result.bindings.push(duplicate.result.bindings[0]);
  assert.throws(()=>verifyResourceStageBindingDelta(baseline,duplicate,ids),/RESOURCE_CANDIDATE_BINDINGS_INVALID/);
  assert.throws(()=>verifyResourceStageBindingDelta(baseline,candidate,{...ids,expectedOwner:'wrong'}),/RESOURCE_OWNER_MISMATCH/);
  assert.doesNotMatch(JSON.stringify(proof),/fixture-|github%3A/);
});

test('resource preflight workflow accepts optional candidate UUID without granting write access',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/companion-resource-stage-readonly.yml',import.meta.url),'utf8');
  assert.match(workflow,/expected_candidate_version:\n[^\n]+\n\s+required: false\n\s+type: string/);
  assert.match(workflow,/EXPECTED_CANDIDATE_VERSION: \$\{\{ inputs.expected_candidate_version \}\}/);
  assert.match(workflow,/if \[ -z "\$EXPECTED_CANDIDATE_VERSION" \]; then\n\s+unset EXPECTED_CANDIDATE_VERSION/);
  assert.match(workflow,/Candidate version must be an exact lowercase UUID\.'\n\s+exit 1/);
  assert.match(workflow,/permissions:\n  contents: read/);
  assert.match(workflow,/CLOUDFLARE_API_TOKEN: \$\{\{ secrets.COMPANION_CLOUDFLARE_READONLY_TOKEN \}\}/);
  // Config filenames in trigger filters are not deployment commands.
  assert.doesNotMatch(workflow,/secrets\.CLOUDFLARE_API_TOKEN|contents:\s*write/);
  const jobs=workflow.slice(workflow.indexOf('\njobs:'));
  assert.ok(jobs.startsWith('\njobs:'));
  assert.doesNotMatch(jobs,/wrangler/);
  assert.match(workflow,/test "\$GITHUB_ACTOR" = "\$OWNER"/);
  assert.match(workflow,/test "\$TRIGGERING_ACTOR" = "\$OWNER"/);
  assert.match(workflow,/test "\$EXPECTED_MAIN_SHA" = "\$GITHUB_SHA"/);
});

test('resource promotion transition requires independently verified evidence and fences rollback to its own candidate', async()=>{
  const {planResourceStageTransition:plan}=await import('../scripts/check-companion-resource-stage.mjs');
  const expected={sha:'a'.repeat(40),resourceVersion:'11111111-1111-1111-1111-111111111111',candidateVersion:'22222222-2222-2222-2222-222222222222',authVersion:'33333333-3333-3333-3333-333333333333'};
  const observation={resourceVersion:expected.resourceVersion,authVersion:expected.authVersion,sha:expected.sha,mode:'auth-only'};
  const proof={assetContentVerified:true,durableDataVerified:true,runtimeMetadataVerified:true,ownerApprovalVerified:true,bindingDeltaVerified:true,codeIdentityVerified:true,secretPreservationVerified:true,atomicVersionFenceAvailable:true,candidateVersion:expected.candidateVersion,previousVersion:expected.resourceVersion,authVersion:expected.authVersion,sha:expected.sha};
  const run=(phase='promote',live=observation,evidence=proof)=>plan({phase,expected,observation:live,proof:evidence});
  assert.deepEqual(run(),{action:'promote',fromVersion:expected.resourceVersion,toVersion:expected.candidateVersion,requireAtomicVersionFence:true,requirePostDeployProof:true,activation_approved:false});
  for(const key of ['assetContentVerified','durableDataVerified','runtimeMetadataVerified','ownerApprovalVerified','bindingDeltaVerified','codeIdentityVerified','secretPreservationVerified','atomicVersionFenceAvailable','candidateVersion','previousVersion','authVersion','sha']){
    const incomplete={...proof};delete incomplete[key];assert.equal(run('promote',observation,incomplete).action,'none',key);
  }
  for(const live of [{...observation,sha:'b'.repeat(40)},{...observation,mode:'enabled'},{...observation,authVersion:expected.candidateVersion},{...observation,resourceVersion:expected.candidateVersion}]){
    assert.equal(run('promote',live).action,'none');
  }
  const active={...observation,resourceVersion:expected.candidateVersion,mode:'enabled'};
  assert.equal(run('verify',active).action,'none');
  assert.deepEqual(run('verify',active,{...proof,postDeploymentVerified:true}),{action:'complete',reason:'RESOURCE_METADATA_VERIFIED',activation_approved:false,execution_verified:false});
  assert.equal(run('verify',{...active,mode:'auth-only'},{...proof,postDeploymentVerified:true}).action,'none');
  assert.equal(run('recover',active).action,'none');
  const receipt={promotionReceiptVerified:true,authVersion:expected.authVersion,candidateVersion:expected.candidateVersion,previousVersion:expected.resourceVersion,sha:expected.sha};
  for(const key of ['assetContentVerified','durableDataVerified','runtimeMetadataVerified']){
    for(const invalid of [false,'true',null])
      assert.equal(run('promote',observation,{...proof,[key]:invalid}).action,'none');
  }
  for(const key of ['authVersion','previousVersion','candidateVersion','sha']){
    const stale={...receipt,[key]:undefined};
    assert.equal(run('recover',active,stale).action,'none');
    assert.equal(run('verify',active,{...stale,postDeploymentVerified:true}).action,'none');
  }
  for(const drift of [{sha:'b'.repeat(40)},{authVersion:expected.resourceVersion}])
    assert.equal(run('recover',{...active,...drift},receipt).action,'none');
  assert.deepEqual(run('recover',active,receipt),{action:'restore',fromVersion:expected.candidateVersion,toVersion:expected.resourceVersion,requireAtomicVersionFence:true,requirePostRestoreProof:true,activation_approved:false});
  assert.equal(run('recover',active,{...receipt,sha:'b'.repeat(40)}).action,'none');
  const unrelated={...active,resourceVersion:'44444444-4444-4444-4444-444444444444'};
  for(const phase of ['promote','verify','recover'])assert.equal(run(phase,unrelated,{...proof,...receipt,postDeploymentVerified:true}).reason,'RESOURCE_CONCURRENT_DEPLOYMENT_MANUAL_REVIEW');
  assert.equal(run('recover',observation,receipt).reason,'RESOURCE_BASELINE_RESTORED');
  assert.equal(run('recover',{...observation,mode:'enabled'},receipt).reason,'RESOURCE_BASELINE_REQUIRES_REVIEW');
  assert.throws(()=>plan({phase:'promote',expected:{...expected,sha:'main'},observation,proof}),/RESOURCE_TRANSITION_INPUT_INVALID/);
  assert.throws(()=>plan({phase:'promote',expected:{...expected,candidateVersion:expected.resourceVersion},observation,proof}),/RESOURCE_TRANSITION_INPUT_INVALID/);
});

test('exact version module identity compares bytes, names, types and entrypoint without disclosing content',async()=>{
  const {verifyResourceStageModules:check}=await import('../scripts/check-companion-resource-stage.mjs');
  const ids={baselineVersion:'11111111-1111-1111-1111-111111111111',candidateVersion:'22222222-2222-2222-2222-222222222222'};
  const module=(name,body,type='application/javascript+module')=>({name,content_type:type,content_base64:Buffer.from(body).toString('base64')});
  const baseline={success:true,result:{id:ids.baselineVersion,main_module:'index.js',modules:[module('index.js','fixture private source'),module('helper.js','fixture helper')]}};
  const candidate=structuredClone(baseline);candidate.result.id=ids.candidateVersion;candidate.result.modules.reverse();
  const proof=check(baseline,candidate,ids);
  assert.deepEqual(proof,{module_identity_verified:true,module_count:2,code_identity_verified:false,secret_values_verified:false,activation_approved:false});
  assert.doesNotMatch(JSON.stringify(proof),/fixture|index.js|helper.js/);
  const alter=fn=>{const c=structuredClone(candidate);fn(c.result);return c;};
  for(const [fn,error] of [
    [v=>v.id=ids.baselineVersion,'RESOURCE_MODULES_UNAVAILABLE'],
    [v=>delete v.modules,'RESOURCE_MODULES_UNAVAILABLE'],
    [v=>v.modules.push(v.modules[0]),'RESOURCE_MODULE_INVALID'],
    [v=>v.modules[0].content_base64='???','RESOURCE_MODULE_INVALID'],
    [v=>v.modules[0].content_base64='Zh==','RESOURCE_MODULE_INVALID'],
    [v=>v.modules[0].content_base64=Buffer.from('different').toString('base64'),'RESOURCE_MODULES_CHANGED'],
    [v=>v.modules[0].content_type='text/plain','RESOURCE_MODULES_CHANGED'],
    [v=>v.modules[0].name='other.js','RESOURCE_MODULES_CHANGED'],
    [v=>v.modules.pop(),'RESOURCE_MAIN_MODULE_INVALID'],
    [v=>v.main_module='helper.js','RESOURCE_MODULES_CHANGED'],
    [v=>v.main_module='missing.js','RESOURCE_MAIN_MODULE_INVALID']
  ])assert.throws(()=>check(baseline,alter(fn),ids),new RegExp(error));
});

test('resource runtime comparison is strict about visible metadata and never verifies secrets',async()=>{
  const {verifyResourceStageRuntime:check}=await import('../scripts/check-companion-resource-stage.mjs');
  const ids={baselineVersion:'11111111-1111-1111-1111-111111111111',candidateVersion:'22222222-2222-2222-2222-222222222222'};
  const baseline={success:true,result:{id:ids.baselineVersion,resources:{bindings:[],script_runtime:{compatibility_date:'2026-01-01',compatibility_flags:['nodejs_compat','global_fetch_strictly_public']},script:{handlers:['fetch']}}}};
  const candidate=structuredClone(baseline);candidate.result.id=ids.candidateVersion;candidate.result.resources.script_runtime.compatibility_flags.reverse();
  candidate.result.resources.bindings.push({name:'fixture',type:'plain_text',text:'not-for-output'});
  assert.deepEqual(check(baseline,candidate,ids),{runtime_metadata_verified:true,code_identity_verified:false,secret_values_verified:false,activation_approved:false});
  const alter=fn=>{const c=structuredClone(candidate);fn(c.result);return c;};
  for(const [fn,error] of [
    [v=>v.id=ids.baselineVersion,'RESOURCE_RUNTIME_UNAVAILABLE'],
    [v=>delete v.resources.script_runtime,'RESOURCE_RUNTIME_UNAVAILABLE'],
    [v=>v.resources.script_runtime.compatibility_date='2026-01-02','RESOURCE_RUNTIME_CHANGED'],
    [v=>v.resources.script_runtime.compatibility_date='unknown','RESOURCE_RUNTIME_UNAVAILABLE'],
    [v=>delete v.resources.script_runtime.compatibility_flags,'RESOURCE_RUNTIME_UNAVAILABLE'],
    [v=>v.resources.script_runtime.compatibility_flags.push('nodejs_compat'),'RESOURCE_RUNTIME_UNAVAILABLE'],
    [v=>v.resources.script_runtime.compatibility_flags.pop(),'RESOURCE_RUNTIME_CHANGED'],
    [v=>v.resources.script.handlers.push('scheduled'),'RESOURCE_RUNTIME_CHANGED'],
    [v=>v.resources.additional_setting=true,'RESOURCE_RUNTIME_CHANGED']
  ])assert.throws(()=>check(baseline,alter(fn),ids),new RegExp(error));
});

test('resource binding inheritance pins every unchanged binding to exact baseline without copying secrets',async()=>{
  const {planResourceStageInheritance:plan}=await import('../scripts/check-companion-resource-stage.mjs');
  const ids={baselineVersion:'11111111-1111-1111-1111-111111111111',expectedSubject:'github%3A325292704',expectedActor:'fixture-actor',expectedOwner:'fixture-owner'};
  const plain=(name,text)=>({name,type:'plain_text',text});
  const baseline={success:true,result:{id:ids.baselineVersion,bindings:[
    plain('MCP_RESOURCE_URL',melConfig.vars.MCP_RESOURCE_URL),plain('MCP_OAUTH_ISSUER',melConfig.vars.MCP_OAUTH_ISSUER),
    plain('MCP_OAUTH_VALIDATION_MODE','service-binding'),plain('MCP_OAUTH_OWNER_SUB',ids.expectedSubject),
    plain('MELITURGOS_USER',ids.expectedActor),plain('MEL_PERMISSION_OWNER_ID',ids.expectedOwner),
    plain('COMPANION_MCP_HTTP_ENABLED','true'),plain('COMPANION_MCP_DESKTOP_ENABLED','true'),
    {name:'AUTH_SERVER',type:'service',service:'mel-companion-auth'},
    {name:'FIXTURE_SECRET',type:'secret_text',text:'must-not-copy-secret-value'},
    {name:'FIXTURE_KV',type:'kv_namespace',namespace_id:'fixture-kv'},
    plain('COMPANION_MCP_POWERSHELL_ENABLED','false')
  ]}};
  const proof=plan(baseline,ids);
  assert.equal(proof.inheritance_plan_verified,true);
  assert.equal(proof.secret_preservation_verified,false);
  assert.equal(proof.activation_approved,false);
  assert.doesNotMatch(JSON.stringify(proof),/must-not-copy-secret-value|fixture-kv|"latest"/);
  const changes=['COMPANION_MCP_POWERSHELL_ENABLED','MCP_OAUTH_POWERSHELL_OWNER_SUB','MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID'];
  for(const entry of baseline.result.bindings.filter(b=>!changes.includes(b.name)))
    assert.deepEqual(proof.bindings.find(b=>b.name===entry.name),{name:entry.name,type:'inherit',version_id:ids.baselineVersion});
  assert.equal(proof.bindings.length,baseline.result.bindings.length+2);
  assert.deepEqual(proof.bindings.filter(b=>changes.includes(b.name)),[
    plain(changes[0],'true'),plain(changes[2],ids.expectedOwner),plain(changes[1],ids.expectedSubject)
  ]);
  assert.throws(()=>plan(baseline,{...ids,baselineVersion:'latest'}),/RESOURCE_INHERITANCE_VERSION_INVALID/);
  assert.throws(()=>plan(baseline,{...ids,baselineVersion:'22222222-2222-2222-2222-222222222222'}),/RESOURCE_INHERITANCE_VERSION_INVALID/);
  const altered=fn=>{const copy=structuredClone(baseline);fn(copy.result.bindings);return copy;};
  assert.throws(()=>plan(altered(b=>b.push(b[0])),ids),/RESOURCE_BINDINGS_INVALID/);
  assert.throws(()=>plan(altered(b=>b.push({name:'OTHER',type:'inherit'})),ids),/RESOURCE_INHERITANCE_BINDING_INVALID/);
  assert.throws(()=>plan(altered(b=>b.push({name:' OTHER',type:'plain_text',text:'x'})),ids),/RESOURCE_INHERITANCE_BINDING_INVALID/);
  assert.throws(()=>plan(altered(b=>b.find(x=>x.name===changes[0]).text='true'),ids),/RESOURCE_POWERSHELL_BOTH_MAPPINGS_MISSING/);
  assert.throws(()=>plan(baseline,{...ids,expectedOwner:'other'}),/RESOURCE_OWNER_MISMATCH/);
});

test('preparation inventory is owner-gated, read-only and distinct from candidate inspection',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/companion-resource-stage-readonly.yml',import.meta.url),'utf8');
  assert.match(workflow,/prepare_candidate:\n[^\n]+\n\s+required: false\n\s+type: boolean\n\s+default: false/);
  assert.match(workflow,/PREPARE_CANDIDATE: \$\{\{ inputs.prepare_candidate \}\}/);
  assert.match(workflow,/Preparation inventory and existing candidate inspection are distinct modes/);
  assert.match(workflow,/CLOUDFLARE_API_TOKEN: \$\{\{ secrets.COMPANION_CLOUDFLARE_READONLY_TOKEN \}\}/);
  // Config filenames in trigger filters are not deployment commands.
  assert.doesNotMatch(workflow,/secrets\.CLOUDFLARE_API_TOKEN|contents:\s*write/);
  const jobs=workflow.slice(workflow.indexOf('\njobs:'));
  assert.ok(jobs.startsWith('\njobs:'));
  assert.doesNotMatch(jobs,/wrangler/);
});

test('stateful resource identity checks assets config and exact live Durable Object namespace',async()=>{
  const {verifyResourceStageStatefulMetadata:check}=await import('../scripts/check-companion-resource-stage.mjs');
  const ids={baselineVersion:'11111111-1111-1111-1111-111111111111',candidateVersion:'22222222-2222-2222-2222-222222222222'};
  const baseline={success:true,result:{id:ids.baselineVersion,
    bindings:[{name:'ASSETS',type:'assets'},{name:'COMPANION_PROPOSAL_WAKE',type:'durable_object_namespace',class_name:'CompanionProposalWake',namespace_id:'a'.repeat(32)}],
    assets:{config:{run_worker_first:true,not_found_handling:'none'},jwt:'fixture-sensitive-token'},
    exports:{CompanionProposalWake:{type:'durable-object',storage:'sqlite',state:'created'},default:{type:'worker',state:'created'}}}};
  const candidate=structuredClone(baseline);candidate.result.id=ids.candidateVersion;candidate.result.bindings.reverse();candidate.result.assets.jwt='other-token';
  const proof=check(baseline,candidate,ids);
  assert.deepEqual(proof,{stateful_metadata_verified:true,asset_config_verified:true,durable_namespace_identity_verified:true,durable_namespace_count:1,asset_content_verified:false,durable_data_verified:false,activation_approved:false});
  assert.doesNotMatch(JSON.stringify(proof),/fixture-sensitive-token|other-token|CompanionProposalWake/);
  const alter=fn=>{const c=structuredClone(candidate);fn(c.result);return c;};
  for(const [fn,error] of [
    [v=>delete v.bindings,'RESOURCE_STATEFUL_METADATA_UNAVAILABLE'],
    [v=>v.bindings.push(v.bindings[0]),'RESOURCE_STATEFUL_METADATA_UNAVAILABLE'],
    [v=>delete v.assets.config,'RESOURCE_ASSET_CONFIG_UNAVAILABLE'],
    [v=>v.assets.config.run_worker_first=false,'RESOURCE_STATEFUL_METADATA_CHANGED'],
    [v=>delete v.exports,'RESOURCE_DURABLE_EXPORTS_UNAVAILABLE'],
    [v=>delete v.bindings.find(b=>b.type==='durable_object_namespace').namespace_id,'RESOURCE_DURABLE_NAMESPACE_UNAVAILABLE'],
    [v=>v.bindings.find(b=>b.type==='durable_object_namespace').namespace_id='b'.repeat(32),'RESOURCE_STATEFUL_METADATA_CHANGED'],
    [v=>v.bindings.find(b=>b.type==='durable_object_namespace').script_name='other-worker','RESOURCE_DURABLE_EXTERNAL_NAMESPACE_UNSUPPORTED'],
    [v=>v.exports.CompanionProposalWake.state='deleted','RESOURCE_DURABLE_EXPORT_NOT_LIVE'],
    [v=>v.exports.CompanionProposalWake.storage='legacy-kv','RESOURCE_STATEFUL_METADATA_CHANGED'],
    [v=>v.exports.NewClass={type:'durable-object',storage:'sqlite',state:'created'},'RESOURCE_STATEFUL_METADATA_CHANGED']
  ])assert.throws(()=>check(baseline,alter(fn),ids),new RegExp(error));
});

test('complete exact-version asset manifest comparison rejects subsets, changed bytes and unsafe paths',async()=>{
  const {compareResourceAssetManifests:check}=await import('../scripts/check-companion-resource-stage.mjs');
  const ids={baselineVersion:'11111111-1111-1111-1111-111111111111',candidateVersion:'22222222-2222-2222-2222-222222222222'};
  const baseline={version_id:ids.baselineVersion,complete:true,manifest:{'/index.html':{hash:'a'.repeat(32),size:50},'/assets/app.js':{hash:'b'.repeat(32),size:20}}};
  const candidate={...structuredClone(baseline),version_id:ids.candidateVersion,manifest:Object.fromEntries(Object.entries(baseline.manifest).reverse())};
  const proof=check(baseline,candidate,ids);
  assert.deepEqual(proof,{asset_manifest_equality_verified:true,asset_count:2,asset_manifest_provenance_verified:false,asset_content_verified:false,activation_approved:false});
  assert.doesNotMatch(JSON.stringify(proof),/index.html|app.js/);
  const alter=fn=>{const c=structuredClone(candidate);fn(c);return c;};
  for(const [fn,error] of [
    [v=>v.version_id=ids.baselineVersion,'RESOURCE_ASSET_MANIFEST_UNAVAILABLE'],
    [v=>v.complete=false,'RESOURCE_ASSET_MANIFEST_UNAVAILABLE'],
    [v=>v.manifest={},'RESOURCE_ASSET_MANIFEST_EMPTY'],
    [v=>delete v.manifest['/index.html'],'RESOURCE_ASSET_MANIFEST_CHANGED'],
    [v=>v.manifest['/new.js']={hash:'c'.repeat(32),size:1},'RESOURCE_ASSET_MANIFEST_CHANGED'],
    [v=>v.manifest['/index.html'].hash='c'.repeat(32),'RESOURCE_ASSET_MANIFEST_CHANGED'],
    [v=>v.manifest['/index.html'].size=51,'RESOURCE_ASSET_MANIFEST_CHANGED'],
    [v=>v.manifest['/index.html'].hash='invalid','RESOURCE_ASSET_MANIFEST_INVALID'],
    [v=>v.manifest['/index.html'].size=-1,'RESOURCE_ASSET_MANIFEST_INVALID'],
    [v=>v.manifest['/../bad']={hash:'c'.repeat(32),size:1},'RESOURCE_ASSET_MANIFEST_INVALID'],
    [v=>v.manifest['/a\\b']={hash:'c'.repeat(32),size:1},'RESOURCE_ASSET_MANIFEST_INVALID']
  ])assert.throws(()=>check(baseline,alter(fn),ids),new RegExp(error));
});

test('release asset source inventory hashes bytes and names, never outputs paths or contents',async()=>{
  const {inventoryAssetSource}=await import('../scripts/capture-companion-asset-source-receipt.mjs');
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'companion-assets-'));
  try{
    await assert.rejects(inventoryAssetSource(root),/ASSET_SOURCE_EMPTY/);
    await fs.mkdir(path.join(root,'nested'));
    await fs.writeFile(path.join(root,'nested','b.js'),'fixture-private');
    await fs.writeFile(path.join(root,'a.html'),'abc');
    const before=await inventoryAssetSource(root);
    assert.deepEqual(before,await inventoryAssetSource(root));
    assert.equal(before.source_file_count,2);
    assert.equal(before.source_total_bytes,18);
    assert.match(before.source_tree_sha256,/^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(before),/fixture-private|nested|a.html/);
    await fs.writeFile(path.join(root,'a.html'),'abd');
    assert.notEqual((await inventoryAssetSource(root)).source_tree_sha256,before.source_tree_sha256);
    await fs.writeFile(path.join(root,'a.html'),'abc');
    await fs.rename(path.join(root,'a.html'),path.join(root,'c.html'));
    assert.notEqual((await inventoryAssetSource(root)).source_tree_sha256,before.source_tree_sha256);
    await fs.symlink(path.join(root,'c.html'),path.join(root,'link'));
    await assert.rejects(inventoryAssetSource(root),/ASSET_SOURCE_SYMLINK/);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('release asset receipt correlates exact source, CI attempt and live version without overclaiming uploaded assets',async()=>{
  const {bindAssetSourceReceipt:bind}=await import('../scripts/capture-companion-asset-source-receipt.mjs');
  const opts={expectedSha:'a'.repeat(40),runId:'1234',runAttempt:'1'};
  const record={source_sha:opts.expectedSha,run_id:opts.runId,run_attempt:opts.runAttempt,
    source_tree_sha256:'b'.repeat(64),source_file_count:2,source_total_bytes:18};
  const provenance={proof_source:'live-worker-and-cloudflare-deployment',deployed_sha:opts.expectedSha,
    cloudflare_version_id:'11111111-1111-1111-1111-111111111111',secret:'must-not-copy'};
  const proof=bind(record,record,provenance,opts);
  assert.equal(proof.source_inventory_stable,true);
  assert.equal(proof.upload_manifest_verified,false);
  assert.equal(proof.asset_content_verified,false);
  assert.equal(proof.activation_approved,false);
  assert.doesNotMatch(JSON.stringify(proof),/must-not-copy/);
  for(const field of ['source_tree_sha256','source_file_count','source_total_bytes']){
    const other={...record,[field]:field==='source_tree_sha256'?'c'.repeat(64):record[field]+1};
    assert.throws(()=>bind(record,other,provenance,opts),/ASSET_SOURCE_CHANGED_DURING_RELEASE/);
  }
  assert.throws(()=>bind(record,{...record,run_attempt:'2'},provenance,opts),/ASSET_SOURCE_RECEIPT_INVALID/);
  assert.throws(()=>bind(record,record,{...provenance,deployed_sha:'c'.repeat(40)},opts),/ASSET_SOURCE_DEPLOYMENT_UNPROVEN/);
  assert.throws(()=>bind(record,record,{...provenance,cloudflare_version_id:'latest'},opts),/ASSET_SOURCE_DEPLOYMENT_UNPROVEN/);
});

test('canonical release captures asset source evidence without changing the existing deploy or rollback gates',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8');
  const capture=workflow.indexOf('name: Capture Companion release asset source inventory');
  const deploy=workflow.indexOf('name: Deploy exact approved SHA to production');
  const bind=workflow.indexOf('name: Bind Companion asset source inventory to observed production version');
  const artifact=workflow.indexOf('name: Upload sanitized Companion asset source receipt');
  assert.ok(capture>=0&&capture<deploy&&deploy<bind&&bind<artifact);
  const lane=workflow.slice(bind,artifact);
  assert.match(lane,/continue-on-error: true/);
  assert.match(lane,/secrets\.COMPANION_CLOUDFLARE_READONLY_TOKEN/);
  assert.doesNotMatch(lane,/secrets\.CLOUDFLARE_API_TOKEN|wrangler deploy/);
  const staging=workflow.indexOf('name: Stage verified published Companion engine for this exact release');
  assert.ok(staging>=0&&staging<capture);
  const upload=workflow.slice(artifact,workflow.indexOf('\n      - name:',artifact));
  assert.match(upload,/path: \|\r?\n\s+companion-asset-source-receipt\.json\r?\n\s+companion-signed-deployment-input\.json\r?\n/);
});

test('canonical observation is separate from owner dispatch and uses no deployment credential',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/companion-resource-stage-readonly.yml',import.meta.url),'utf8');
  const start=workflow.indexOf('  canonical-observation:'),end=workflow.indexOf('  preflight:',start);
  assert.ok(start>=0&&end>start);
  const lane=workflow.slice(start,end);
  assert.match(lane,/github.event_name == 'push' && github.ref == 'refs\/heads\/main'/);
  assert.match(lane,/node scripts\/check-companion-resource-stage\.mjs --observe-canonical/);
  assert.match(lane,/secrets\.COMPANION_CLOUDFLARE_READONLY_TOKEN/);
  assert.doesNotMatch(lane,/secrets\.CLOUDFLARE_API_TOKEN|wrangler|contents: write/);
  assert.match(workflow.slice(end),/test "\$GITHUB_ACTOR" = "\$OWNER"/);
  assert.match(workflow.slice(end),/test "\$TRIGGERING_ACTOR" = "\$OWNER"/);
});

test('auth publication CLI failures use bounded phase classifications without exposing command output', async () => {
  const {classifyAuthWranglerFailure}=await import('../scripts/publish-companion-auth-release.mjs');
  for(const [error,expected] of [
    [{stderr:Buffer.from('differs from the remote configuration of your Worker set via the Cloudflare Dashboard:\n    vars: {\n -    PRIVATE_NAME: "fixture-value"\n  }\n -  limits: {')},'DASHBOARD_CONFLICT_VARS_LIMITS'],
    [{stderr:Buffer.from('Aborting the upload operation because of conflicts.')},'REMOTE_CONFIGURATION_CONFLICT'],
    [{stderr:Buffer.from('strict mode prevents conflicting remote changes')},'REMOTE_CONFIGURATION_CONFLICT'],
    [{stderr:Buffer.from('Authentication error [code: 10000]')},'CLOUDFLARE_AUTHORIZATION'],
    [{stderr:Buffer.from('Missing required secret: fixture-value')},'REQUIRED_SECRET_MISSING'],
    [{stderr:Buffer.from('Unknown argument: fixture-value')},'CLI_ARGUMENT_INVALID'],
    [{code:'ETIMEDOUT'},'TIMEOUT'],
    [{stderr:Buffer.from('fixture-private-token')},'COMMAND_FAILED']
  ]) assert.equal(classifyAuthWranglerFailure(error),expected);
  const publisher=readFileSync(new URL('../scripts/publish-companion-auth-release.mjs',import.meta.url),'utf8');
  assert.match(publisher,/--keep-vars','--strict'/);
  assert.match(publisher,/AUTH_UPLOAD_RECEIPT_MISSING/);
  assert.doesNotMatch(publisher,/console\.(?:error|log)\(error\.(?:stderr|stdout)/);
});

test('strict upload retains Dashboard previews and logging without copying arbitrary fields',async()=>{
  const {dashboardGuard}=await import('../scripts/companion-auth-dashboard.mjs');
  const script={last_deployed_from:'dash',observability:{enabled:true,logs:{head_sampling_rate:0.5,enabled:true}},
    bindings:[{type:'secret_text',text:'never-copy'}],vars:{COMPANION_MCP_POWERSHELL_ENABLED:'true'}};
  const summary={environment:'production',script:{last_deployed_from:'dash'}};
  const subdomain={enabled:true,previews_enabled:false};
  const credentials={accountId:'a'.repeat(32),apiToken:'fixture',fetchImpl:async(url,options)=>{
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.equal(options.method??'GET','GET');
    const base='https://api.cloudflare.com/client/v4/accounts/'+'a'.repeat(32)+'/workers/';
    if(url===base+'services/mel-companion-auth')return Response.json({success:true,result:{default_environment:summary}});
    const path=base+'services/mel-companion-auth/environments/production';
    if(url===path)return Response.json({success:true,result:{script}});
    assert.equal(url,path+'/subdomain');
    return Response.json({success:true,result:subdomain});
  }};
  const read=dashboardGuard(credentials);
  assert.deepEqual(await read(),{preview_urls:false,observability:script.observability});
  assert.deepEqual(await read(),{preview_urls:false,observability:script.observability});
  subdomain.previews_enabled=true;
  await assert.rejects(read,/AUTH_DASHBOARD_CHANGED/);
  subdomain.enabled=false;
  await assert.rejects(read,/AUTH_SUBDOMAIN_MISMATCH/);
  subdomain.enabled=true;
  script.observability.logs.destinations=['unreviewed'];
  await assert.rejects(read,/AUTH_OBSERVABILITY_UNSUPPORTED/);
  delete script.observability.logs.destinations;
  script.limits={cpu_ms:50};
  script.placement_mode='smart';
  assert.deepEqual(await dashboardGuard(credentials)(),{preview_urls:true,observability:script.observability,
    limits:{cpu_ms:50},placement:{mode:'smart'}});
  script.limits.cpu_ms=-1;
  await assert.rejects(read,/AUTH_DASHBOARD_LIMITS_UNSUPPORTED/);
  summary.environment='../other';
  await assert.rejects(read,/AUTH_DASHBOARD_ENVIRONMENT_INVALID/);
  summary.script.last_deployed_from='api';
  await assert.rejects(read,/AUTH_SCRIPT_API_CONFLICT/);
  summary.script.last_deployed_from='wrangler';
  summary.environment='production';
  script.limits.cpu_ms=50;
  assert.deepEqual(await dashboardGuard(credentials)(),{preview_urls:true,observability:script.observability,
    limits:{cpu_ms:50},placement:{mode:'smart'}});
  await assert.rejects(dashboardGuard({...credentials,fetchImpl:async()=>new Response(null,{status:403})}),/AUTH_DASHBOARD_UNAVAILABLE/);
});

test('private publication retains all serving plain vars and refuses changes outside the serving version',async()=>{
  const {inspectAuthVersion,privateAuthVariables}=await import('../scripts/prepare-companion-auth-release.mjs');
  const {authUploadManifest}=await import('../scripts/publish-companion-auth-release.mjs');
  const {authDashboardSettings}=await import('../scripts/companion-auth-dashboard.mjs');
  const versionId='11111111-1111-1111-1111-111111111111';
  const binding=(name,text)=>({type:'plain_text',name,text});
  const bindings=[
    ...Object.entries({...config.vars,GITHUB_OAUTH_ENABLED:'true',GITHUB_OAUTH_CLIENT_ID:'fixture-client-id'}).map(([k,v])=>binding(k,v)),
    {type:'kv_namespace',name:'OAUTH_KV',namespace_id:'a'.repeat(32)},
    {type:'secret_text',name:'GITHUB_OAUTH_CLIENT_SECRET',text:'redaction-canary'},
    binding('LEGACY_SETTING','001'),binding('ANOTHER_SETTING','false')
  ];
  let remote=[...bindings].reverse();
  const creds={accountId:'a'.repeat(32),apiToken:'fixture',versionId,fetchImpl:async url=>{
    const route=url.split('/').pop();
    const result=route===versionId ? {id:versionId,resources:{bindings,script_runtime:config}} :
      route==='mel-companion-auth'?{default_environment:{environment:'production',script:{last_deployed_from:'dash'}}}:
      route==='bindings'?remote:route==='production'?{script:{}}:{enabled:true,previews_enabled:false};
    return Response.json({success:true,result});
  }};
  assert.equal((await inspectAuthVersion(config,creds)).vars.LEGACY_SETTING,undefined);
  const read=()=>inspectAuthVersion(config,{...creds,privatePublication:true});
  const initial=await read();
  const manifest=authUploadManifest(initial,{});
  assert.equal(manifest.vars.LEGACY_SETTING,'001');
  assert.equal(manifest.vars.ANOTHER_SETTING,'false');
  assert.equal(Object.hasOwn(manifest.vars,'COMPANION_MCP_POWERSHELL_ENABLED'),false);
  assert.doesNotMatch(JSON.stringify(manifest),/redaction-canary|powerShellFlagPresent/);
  await authDashboardSettings(creds,manifest.vars);
  bindings.reverse();
  assert.equal(JSON.stringify(initial),JSON.stringify(await read()));
  for(const changed of [bindings.slice(1),[...bindings,binding('NEW_FLAG','1')],
      bindings.map(b=>b.name==='LEGACY_SETTING'?binding(b.name,'2'):b)]){
    remote=changed;
    await assert.rejects(authDashboardSettings(creds,manifest.vars),/AUTH_DASHBOARD_VARIABLE_DRIFT/);
  }
  for(const key of ['__proto__','constructor','prototype','bad key','OTHER_API_KEY','ADMIN_PASSWORD']){
    assert.throws(()=>privateAuthVariables([binding(key,'redaction-canary')]),/AUTH_(VARIABLE_SNAPSHOT_INVALID|SENSITIVE_PLAINTEXT_REVIEW)$/);
  }
  bindings.push(binding('COMPANION_MCP_POWERSHELL_ENABLED','false'));
  assert.equal(authUploadManifest(await read(),{}).vars.COMPANION_MCP_POWERSHELL_ENABLED,'false');
});

test('upload can change Dashboard provenance but never the settings or environment before promotion',async()=>{
  const {dashboardGuard}=await import('../scripts/companion-auth-dashboard.mjs');
  const {publishAuthRefresh}=await import('../scripts/publish-companion-auth-release.mjs');
  const previousVersion='11111111-1111-1111-1111-111111111111';
  const candidate='22222222-2222-2222-2222-222222222222';
  const config={vars:{COMPANION_MCP_POWERSHELL_ENABLED:'false'}};
  for(const change of ['source-only','logs','preview','environment','api']){
    let uploaded=false,promoted=false;
    const guard=dashboardGuard({accountId:'a'.repeat(32),apiToken:'fixture',fetchImpl:async url=>{
      const result=url.endsWith('/mel-companion-auth')?{default_environment:{
        environment:uploaded&&change==='environment'?'other':'production',
        script:{last_deployed_from:uploaded?(change==='api'?'api':'wrangler'):'dash'}
      }}:url.endsWith('/subdomain')?{enabled:true,previews_enabled:uploaded&&change==='preview'}:
        {script:{observability:{enabled:!(uploaded&&change==='logs')}}};
      return Response.json({success:true,result});
    }});
    const attempt=publishAuthRefresh({
      inspect:async()=>{await guard();return {previousVersion,config};},
      discovery:async()=>({ok:true}),
      upload:async()=>{uploaded=true;return candidate;},
      inspectCandidate:async()=>config,
      activate:async id=>{assert.equal(id,candidate);promoted=true;},
      verify:async()=>{}
    });
    if(change==='source-only') await attempt;
    else await assert.rejects(attempt,/AUTH_DASHBOARD_CHANGED|AUTH_SCRIPT_API_CONFLICT/);
    assert.equal(promoted,change==='source-only');
  }
});


test('resource preflight reports bounded stage failures without leaking transport details',async()=>{
  const {resourcePreflightStep:step}=await import('../scripts/check-companion-resource-stage.mjs');
  const privateText='PRIVATE_VALUE_DO_NOT_EMIT';
  const cases=[
    ['ISSUER_BEFORE',Object.assign(new TypeError(privateText),{cause:{code:'ENOTFOUND'}}),'RESOURCE_ISSUER_BEFORE_DNS_FAILED'],
    ['RESOURCE_VERSION',new SyntaxError(privateText),'RESOURCE_RESOURCE_VERSION_RESPONSE_INVALID_JSON'],
    ['MODULES',Object.assign(new Error(privateText),{name:'TimeoutError'}),'RESOURCE_MODULES_TIMEOUT'],
    ['DISCOVERY',new TypeError(privateText),'RESOURCE_DISCOVERY_TRANSPORT_OR_TYPE_ERROR'],
    ['ISSUER_AFTER',Object.assign(new Error(privateText),{code:'untrusted secret'}),'RESOURCE_ISSUER_AFTER_UNEXPECTED_ERROR']
  ];
  for(const [stage,error,expected] of cases){
    await assert.rejects(step(stage,async()=>{throw error;}),actual=>actual.code===expected&&actual.message===expected&&!actual.cause);
  }
  await assert.rejects(step('ISSUER_BEFORE',async()=>{throw Object.assign(new Error('AUTH_API_READ_FAILED'),{code:'AUTH_API_READ_FAILED'});}),/AUTH_API_READ_FAILED/);
  await assert.rejects(step(privateText,async()=>true),/RESOURCE_DIAGNOSTIC_STAGE_INVALID/);
  assert.equal(await step('RESOURCE_VERSION',async()=>42),42);
});


test('preview authorization is isolated, owner sign-in remains disabled, and missing KV fails closed', () => {
  const preview = JSON.parse(readFileSync(new URL('../wrangler.companion-auth-preview.jsonc', import.meta.url), 'utf8'));
  assert.equal(preview.name, 'mel-companion-auth-preview');
  assert.equal(preview.vars.MCP_OAUTH_ISOLATED, 'true');
  assert.equal(preview.vars.MCP_OAUTH_ISSUER, 'https://mel-companion-auth-preview.adrien-lopezcarreras.workers.dev');
  assert.equal(preview.vars.MCP_RESOURCE_URL, 'https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp');
  assert.equal(preview.vars.MEL_CAPABILITY_MCP_RESOURCE_URL, 'https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp/capabilities');
  assert.equal(preview.vars.GITHUB_OAUTH_REDIRECT_URI,
    'https://mel-companion-auth-preview.adrien-lopezcarreras.workers.dev/github/callback');
  assert.equal(preview.vars.GITHUB_OAUTH_ENABLED, 'false');
  assert.equal(preview.vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED, 'false');
  assert.equal(preview.vars.COMPANION_MCP_POWERSHELL_ENABLED, 'false');
  assert.equal(preview.kv_namespaces.find(x => x.binding === 'OAUTH_KV')?.id,
    'REPLACE_WITH_PREVIEW_OAUTH_KV_NAMESPACE_ID');
  assert.match(source, /MCP_OAUTH_ISOLATED === 'true'/);
  assert.match(source, /env\?\.MCP_RESOURCE_URL/);
  assert.match(source, /env\?\.MCP_OAUTH_ISSUER/);
});

test('legacy and full CapabilityBus OAuth contracts remain separately disabled in production and Preview', () => {
  for (const vars of [melConfig.vars, melConfig.env.preview.vars]) {
    assert.equal(vars.MEL_CAPABILITY_MCP_ENABLED, 'false');
    assert.equal(vars.MEL_CAPABILITY_MCP_HTTP_ENABLED, 'false');
    assert.equal(vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED, 'false');
  }
  assert.match(source, /MEL_CAPABILITY_MCP_LEGACY_SCOPE = 'mel:capabilities'/);
  assert.match(source, /MEL_CAPABILITY_MCP_SCOPE = 'mel:capabilities:full'/);
  assert.match(source, /legacyCapabilityEnabled = env\?\.MEL_CAPABILITY_MCP_ENABLED === 'true'/);
  assert.match(source, /capabilityEnabled = env\?\.MEL_CAPABILITY_MCP_OAUTH_ENABLED === 'true'/);
});

test('CapabilityBus access documentation uses the full OAuth scope and separate issuer/resource gates', () => {
  const docs = readFileSync(new URL('../docs/MEL-CAPABILITY-MCP-ACCESS.md', import.meta.url), 'utf8');
  assert.ok(docs.includes('`mel:capabilities:full`'));
  assert.match(docs, /MEL_CAPABILITY_MCP_OAUTH_ENABLED=true/);
  assert.match(docs, /MEL_CAPABILITY_MCP_HTTP_ENABLED=true/);
  assert.match(docs, /Fresh consent/);
  assert.match(docs, /separate approval requirements/);
  assert.equal(docs.includes('permission: `mel:capabilities`.'), false);
});
