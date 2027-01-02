import {mainQualificationPaths,routeMainQualification} from '../scripts/ci/main-qualification-router.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Routine publication is not full certification. The same strict checks
// remain in the explicit owner lane and in independent proof workflows.
test('routine release defers external proofs and explicit full certification preserves them', () => {
  const wf=readFileSync('.github/workflows/deploy-cloudflare-release.yml','utf8');
  const deep=readFileSync('scripts/release-autonomy-deep-proof.sh','utf8');
  const downstream=readFileSync('.github/workflows/release-downstream-proof-decoupled.yml','utf8');
  const decide=wf.indexOf('- name: Select routine publication or explicit full certification');
  assert.ok(decide>0);
  assert.match(wf,/FULL_RELEASE_CERTIFICATION:.*github\.event_name == 'workflow_dispatch'.*!inputs\.autonomous_release/);
  assert.match(wf,/test "\$GITHUB_ACTOR" = "\$\{GITHUB_REPOSITORY_OWNER\}"/);
  assert.match(wf,/echo "MEL_RELEASE_DEEP_AI_PROOFS_PAUSED=true" >> "\$GITHUB_ENV"/);
  assert.match(wf,/echo "MEL_RELEASE_DEEP_AI_PROOFS_PAUSED=false" >> "\$GITHUB_ENV"/);
  assert.doesNotMatch(wf,/status=success&created=>=\$MONDAY/);
  assert.doesNotMatch(wf,/- name: Dispatch decoupled downstream production proofs/);
  for(const name of ['Prove real production browser.execute','Prove MEL-FILE-01 in real production browser','Upload MEL-FILE-01 production proof']){
    const at=wf.indexOf('- name: '+name);
    assert.ok(at>decide,name);
    assert.match(wf.slice(at,at+200),/if: (always\(\) && )?env\.HEAVY_PROOFS == 'true'/,name);
  }
  assert.match(downstream,/workflow_dispatch:/);
  assert.match(downstream,/Require every independent downstream proof/);
  assert.match(deep,/"ok":false,"skipped":true,"status":"DEFERRED"/);
  assert.match(deep,/"id":"work\.plan\.generate"/);
  assert.match(deep,/PUBLICATION_ONLY — LIVE AI CERTIFICATION DEFERRED/);
  assert.match(wf,/Record full functional certification for this release\s+id: certification\s+if: success\(\) && env\.FULL_RELEASE_CERTIFICATION == 'true'/);
  assert.match(wf,/Keep MAX disabled after hardening release\s+if: success\(\) && \(env\.PREVIOUS_MAX_AUTONOMY != 'true' \|\| env\.PREDEPLOY_MAX2_REAUTH_REQUIRED == 'true'\)/);
  assert.match(wf,/Report MAX pending post-release health\s+if: success\(\) && env\.PREVIOUS_MAX_AUTONOMY == 'true'/);
  assert.doesNotMatch(wf.split('\n  post-release-health:')[0],/release_restore=true|gen2-42-owner-max/);
  assert.match(wf,/full-autonomy-certification:\s+name: full-autonomy-certification\s+needs: \[deploy, post-release-health\]\s+if: needs\.deploy\.outputs\.full_certification == 'true'/);
  assert.match(wf,/resume-verified-repair:\s+name: resume-verified-repair\s+needs: \[deploy, post-release-health, full-autonomy-certification\]\s+if: needs\.full-autonomy-certification\.result == 'success'/);
});

test('manual Companion release and ordinary publication defer live media without certifying it', () => {
  const wf = readFileSync('.github/workflows/deploy-cloudflare-release.yml', 'utf8');
  assert.match(wf, /test "\$APPROVAL" = "DEPLOY_APPROVED"/);
  assert.match(wf, /test "\$AUTONOMOUS_DISPATCH" = "false"/);
  assert.match(wf, /if \[ "\$FULL_RELEASE_CERTIFICATION" = "true" \] && \[ "\$COMPANION_DESKTOP_RELEASE" != "true" \]; then/);
  assert.match(wf, /echo "MEDIA_PROOF_VERIFIED=false" >> "\$GITHUB_ENV"/);
  assert.match(wf, /MEDIA_PROOF_DEFERRED: routine publication/);
  assert.doesNotMatch(wf, /Prove MEL-MEDIA-02 12\/12 live on exact deployed SHA/);
  assert.match(wf, /Verify MEL-MEDIA-02 exact SHA \(12\/12 or explicit provider-capacity deferral\)\s+if: env\.MEDIA_PROOF_DUE == 'true'/);
});

test('production Companion probe rejects a Basic challenge and missing control scope', async () => {
  const { verifyProductionCompanionMcp } = await import('../scripts/verify-production-companion-mcp.mjs');
  const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
  const metadataUrl = new URL('/.well-known/oauth-protected-resource/mcp', resource).href;
  const mock = (authorization, scopes) => async url => url === resource
    ? new Response(null, { status: 401, headers: { 'www-authenticate': authorization } })
    : Response.json({
      resource,
      authorization_servers: ['https://mel-companion-auth.adrien-lopezcarreras.workers.dev'],
      scopes_supported: scopes
    });
  const bearer = `Bearer resource_metadata="${metadataUrl}"`;
  const both = ['companion:status', 'companion:control'];
  await verifyProductionCompanionMcp({ desktop: true, request: mock(bearer, both) });
  await assert.rejects(verifyProductionCompanionMcp({ desktop: true, request: mock('Basic realm="MELITURGOS"', both) }),
    /COMPANION_BEARER_CHALLENGE_MISMATCH/);
  await assert.rejects(verifyProductionCompanionMcp({ desktop: true, request: mock(bearer, ['companion:status']) }),
    /COMPANION_METADATA_MISMATCH/);
});

test('ordinary production releases retain Companion HTTP and desktop access', () => {
  const wf = readFileSync('.github/workflows/deploy-cloudflare-release.yml', 'utf8');
  const deploy = wf.indexOf('- name: Deploy exact approved SHA to production');
  const verification = wf.indexOf('- name: Verify production Companion OAuth discovery');
  const rollback = wf.indexOf('- name: Automatic rollback on failed production verification');
  assert.ok(deploy >= 0 && deploy < verification && verification < rollback);
  const release = wf.slice(deploy, verification);
  assert.match(release, /COMPANION_MCP_DESKTOP_ENABLED=true[\s\S]+COMPANION_MCP_STATUS_ONLY.*"true"[\s\S]+COMPANION_MCP_DESKTOP_ENABLED=false/);
  assert.match(release, /--var "COMPANION_MCP_HTTP_ENABLED:true"/);
  assert.match(wf.slice(verification, rollback), /verify-production-companion-mcp\.mjs "\$EXPECTED_COMPANION_DESKTOP"/);
});


test('production Companion probe independently verifies the PowerShell scope and rejects unapproved exposure', async () => {
  const { verifyProductionCompanionMcp } = await import('../scripts/verify-production-companion-mcp.mjs');
  const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
  const metadataUrl = new URL('/.well-known/oauth-protected-resource/mcp',resource).href;
  const issuer = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
  const status = 'companion:status', desktop = 'companion:control', powerShell = 'companion:powershell';
  let calls = [];
  const mock = (scopes, challengeStatus = 401) => async (url,options) => {
    calls.push(url);
    assert.equal(options.redirect,'error');
    assert.ok(options.signal instanceof AbortSignal);
    if(url===metadataUrl) return Response.json({resource,authorization_servers:[issuer],scopes_supported:scopes});
    assert.equal(url,resource);
    assert.equal(options.method,'POST');
    assert.equal(JSON.parse(options.body).method,'tools/list');
    assert.equal(new Headers(options.headers).has('authorization'),false);
    return new Response(null,{status:challengeStatus,headers:{'www-authenticate':'Bearer resource_metadata="'+metadataUrl+'"'}});
  };
  await verifyProductionCompanionMcp({desktop:true,request:mock([status,desktop])});
  assert.deepEqual(calls,[metadataUrl,resource]);
  calls=[];
  await assert.rejects(verifyProductionCompanionMcp({desktop:true,request:mock([status,desktop,powerShell])}),/COMPANION_METADATA_MISMATCH/);
  assert.deepEqual(calls,[metadataUrl]);
  await assert.rejects(verifyProductionCompanionMcp({desktop:true,powerShell:true,request:mock([status,desktop])}),/COMPANION_METADATA_MISMATCH/);
  await verifyProductionCompanionMcp({desktop:true,powerShell:true,request:mock([status,desktop,powerShell])});
  await verifyProductionCompanionMcp({desktop:false,powerShell:false,request:mock([status])});
  await assert.rejects(verifyProductionCompanionMcp({desktop:true,powerShell:true,request:mock([status,desktop,powerShell],200)}),/COMPANION_BEARER_CHALLENGE_MISMATCH/);
  calls=[];
  await assert.rejects(verifyProductionCompanionMcp({desktop:true,powerShell:'true',request:mock([status,desktop,powerShell])}),/COMPANION_SCOPE_MODE_INVALID/);
  assert.deepEqual(calls,[]);
});


test('authenticated main observations share one entry without sharing credentials or reducing proof coverage',async()=>{
 const {authenticatedProofPaths,authenticatedProofOrchestration,selectAuthenticatedProofs}=await import('../scripts/ci/main-authenticated-proof-plan.mjs');
 const read=p=>readFileSync(p,'utf8');
 const entry=read('.github/workflows/main-authenticated-proofs.yml');
 const resource=read('.github/workflows/companion-resource-stage-readonly.yml');
 const provider=read('.github/workflows/gen2-36-authenticated-provider-smokes.yml');
 const caller=read('.github/workflows/linux-main-specialized-ci.yml');
 const triggered=mainQualificationPaths.linux;
 for(const path of [...Object.values(authenticatedProofPaths).flat(),...authenticatedProofOrchestration])assert.ok(triggered.includes(path),path);
 assert.doesNotMatch(entry,/^  push:/m);
 assert.match(entry,/^  workflow_call:/m);
 assert.match(caller,/uses: \.\/\.github\/workflows\/main-authenticated-proofs\.yml/);
 assert.equal(authenticatedProofPaths.resource.length,9);
 assert.equal(authenticatedProofPaths.provider.length,5);
 assert.deepEqual(selectAuthenticatedProofs(['wrangler.jsonc']),{resource:true,provider:true});
 assert.deepEqual(selectAuthenticatedProofs(['scripts/check-companion-resource-stage.mjs']),{resource:true,provider:false});
 assert.deepEqual(selectAuthenticatedProofs(['scripts/check-capability-resource-stage.mjs']),{resource:true,provider:false});
 assert.deepEqual(selectAuthenticatedProofs(['src/capabilities/platform-read-capabilities.js']),{resource:false,provider:true});
 for(const path of authenticatedProofOrchestration)assert.deepEqual(selectAuthenticatedProofs([path]),{resource:true,provider:true});
 for(const paths of [[],['unknown']])assert.deepEqual(selectAuthenticatedProofs(paths),{resource:true,provider:true});
 for(const old of [resource,provider]){
  assert.doesNotMatch(old,/^  push:/m);
  assert.match(old,/^  workflow_call:/m);
  assert.match(old,/^  workflow_dispatch:/m);
 }
 assert.match(resource,/^  pull_request:/m);
 assert.match(resource,/--observe-canonical/);
 assert.match(resource,/capabilitybus-canonical-observation/);
 assert.match(resource,/check-capability-resource-stage\.mjs --observe-canonical/);
 assert.match(resource,/test "\$GITHUB_ACTOR" = "\$OWNER"/);
 assert.match(provider,/gen2-36-provider-write-smoke\.yml\/dispatches/);
 assert.match(provider,/CLOUDFLARE_AUTH_SMOKE_FAILED/);
 const resourceStart=entry.indexOf('\n  resource:\n');
 const providerStart=entry.indexOf('\n  provider:\n');
 assert.ok(resourceStart>=0&&providerStart>resourceStart);
 const route=caller.slice(caller.indexOf('\n  contracts:\n'),caller.indexOf('\n  oauth:\n'));
 const readOnly=entry.slice(resourceStart,providerStart);
 const writeProof=entry.slice(providerStart);
 assert.doesNotMatch(route,/secrets\.|actions: write/);
 assert.match(readOnly,/COMPANION_CLOUDFLARE_READONLY_TOKEN:/);
 assert.doesNotMatch(readOnly,/CLOUDFLARE_API_TOKEN:|actions: write/);
 assert.match(writeProof,/CLOUDFLARE_API_TOKEN:/);
 assert.match(writeProof,/actions: write/);
 assert.doesNotMatch(writeProof,/COMPANION_CLOUDFLARE_READONLY_TOKEN/);
 assert.doesNotMatch(entry,/secrets: inherit/);
 assert.match(caller,/checkout SHA mismatch/);
 assert.match(entry,/github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
});

test('ordinary releases can preserve an independently enabled scope but cannot activate it', async () => {
  const {spawnSync}=await import('node:child_process');
  const wf=readFileSync('.github/workflows/deploy-cloudflare-release.yml','utf8');
  assert.ok(wf.includes("EXPECTED_COMPANION_POWERSHELL: ${{ vars.EXPECTED_COMPANION_POWERSHELL || 'false' }}"));
  const start=wf.indexOf('case "$EXPECTED_COMPANION_POWERSHELL"');
  const end=wf.indexOf('touch production-deploy-started.marker');
  assert.ok(start>0 && end>start);
  const check=(mode,desktop,fail='',runId='12345')=>spawnSync('bash',['-c',[
    'set -eu','node(){ echo "$*"; [[ "$1" != "$FAIL" ]]; }',wf.slice(start,end)
  ].join('\n')],{encoding:'utf8',env:{GITHUB_RUN_ID:runId,PREDEPLOY_OWNER_CONTROL_VERSION:"42",EXPECTED_COMPANION_POWERSHELL:mode,COMPANION_MCP_DESKTOP_ENABLED:desktop,FAIL:fail}});
  for(const id of ['', '0', 'invalid'])assert.notEqual(check('true','true','',id).status,0);
  const ok=check('true','true');
  assert.equal(ok.status,0);
  assert.equal(ok.stdout.trim(),'scripts/check-companion-powershell-discovery.mjs enabled\nscripts/verify-production-companion-mcp.mjs true true');
  assert.equal(check('false','true').stdout,'');
  for(const args of [['other','true'],['true','false'],['true','true','scripts/check-companion-powershell-discovery.mjs'],['true','true','scripts/verify-production-companion-mcp.mjs']])
    assert.notEqual(check(...args).status,0);
  assert.ok(wf.slice(end).includes('verify-production-companion-mcp.mjs "$EXPECTED_COMPANION_DESKTOP" "$EXPECTED_COMPANION_POWERSHELL"'));
  assert.doesNotMatch(wf,/--var .*COMPANION_MCP_POWERSHELL_ENABLED/);
});

test('release rejects scope drift before backup, Browser Companion or MEL writes', async () => {
  const {verifyExistingPowerShellMode:check}=await import('../scripts/verify-production-companion-mcp.mjs');
  const wf=readFileSync('.github/workflows/deploy-cloudflare-release.yml','utf8');
  const guard=wf.indexOf('await verifyExistingPowerShellMode(process.env.EXPECTED_COMPANION_POWERSHELL)');
  assert.ok(guard>0 && guard<wf.indexOf('Refresh current production backup') && guard<wf.indexOf('npx wrangler deploy'));
  const mock=enabled=>async()=>Response.json({
    resource:'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp',
    authorization_servers:['https://mel-companion-auth.adrien-lopezcarreras.workers.dev'],
    scopes_supported:['companion:status',...(enabled?['companion:powershell']:[])]
  });
  for(const enabled of [true,false]){
    await check(String(enabled),mock(enabled));
    await assert.rejects(check(String(!enabled),mock(enabled)),/COMPANION_METADATA_MISMATCH/);
  }
  await assert.rejects(check('True',mock(true)),/MODE_INVALID/);
});
