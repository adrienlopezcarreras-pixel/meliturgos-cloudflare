// Exact former main push scopes. No credentials, writes, or network access.
export const authenticatedProofPaths={
  "resource": [
    ".github/workflows/companion-resource-stage-readonly.yml",
    "scripts/check-companion-resource-stage.mjs",
    "scripts/check-capability-resource-stage.mjs",
    "scripts/check-companion-capability-discovery.mjs",
    "tests/capability-resource-stage.test.mjs",
    "scripts/read-production-provenance.mjs",
    "tests/production-sha-provenance.test.mjs",
    "wrangler.jsonc",
    "wrangler.companion-auth.jsonc"
  ],
  "provider": [
    ".github/workflows/gen2-36-authenticated-provider-smokes.yml",
    ".github/workflows/gen2-36-provider-write-smoke.yml",
    "src/capabilities/platform-control-capabilities.js",
    "src/capabilities/platform-read-capabilities.js",
    "wrangler.jsonc"
  ]
};
export const authenticatedProofOrchestration=[".github/workflows/main-authenticated-proofs.yml","scripts/ci/main-authenticated-proof-plan.mjs"];
export function selectAuthenticatedProofs(changed,{unknown=false,allowNoMatch=false}={}){
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string'))throw Error('invalid changed paths');
 const all=unknown||!changed.length||changed.some(p=>authenticatedProofOrchestration.includes(p));
 const resource=all||changed.some(p=>authenticatedProofPaths.resource.includes(p));
 const provider=all||changed.some(p=>authenticatedProofPaths.provider.includes(p));
 return resource||provider||allowNoMatch?{resource,provider}:{resource:true,provider:true};
}
