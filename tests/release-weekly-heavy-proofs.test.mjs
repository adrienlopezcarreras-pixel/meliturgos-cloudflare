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
  assert.match(deep,/node scripts\/check-release-council-proof\.mjs production-mel-council-02\.json/);
  assert.match(deep,/PUBLICATION_ONLY — LIVE AI CERTIFICATION DEFERRED/);
  assert.match(wf,/Record full functional certification for this release\s+id: certification\s+if: success\(\) && env\.FULL_RELEASE_CERTIFICATION == 'true'/);
  assert.match(wf,/Keep MAX disabled after hardening release\s+if: success\(\) && \(steps\.certification\.outputs\.verified != 'true'/);
  assert.match(wf,/Re-enable MAX 100% after verified autonomous release\s+id: restore_max\s+if: success\(\) && steps\.certification\.outputs\.verified == 'true'/);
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
