import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const errors = [];
const authSource = readFileSync(new URL('../src/companion-auth/index.js', import.meta.url), 'utf8');
// Static preflight only: runtime configuration, credentials, and end-to-end
// security validation are still mandatory before production activation.
for (const required of [
  'api.approveConsent(', 'api.beginUpstream(', 'api.finishUpstream(',
  'verifyGitHubOwner(', 'api.completeAuthorization('
]) {
  if (!authSource.includes(required)) errors.push('Missing OAuth authorization stage: ' + required);
}
if (config.vars?.GITHUB_OAUTH_ENABLED === 'true') {
  errors.push('Do not enable GitHub OAuth in committed Wrangler configuration');
}
const kv = config.kv_namespaces?.find(item => item.binding === 'OAUTH_KV');
if (!kv?.id || !/^[0-9a-f]{32}$/i.test(kv.id)) errors.push('OAUTH_KV must use a real 32-character Cloudflare KV namespace ID');
if (pkg.dependencies?.['@cloudflare/workers-oauth-provider'] !== '1.2.4' ||
    lock.packages?.['']?.dependencies?.['@cloudflare/workers-oauth-provider'] !== '1.2.4' ||
    lock.packages?.['node_modules/@cloudflare/workers-oauth-provider']?.version !== '1.2.4') {
  errors.push('Cloudflare OAuth provider 1.2.4 must be declared and locked consistently');
}
if (!config.compatibility_flags?.includes('global_fetch_strictly_public')) errors.push('Missing metadata fetch compatibility flag');
if (errors.length) {
  console.error('Companion authorization Worker deployment blocked:');
  for (const error of errors) console.error(' - ' + error);
  process.exitCode = 1;
} else {
  console.log('Static prerequisites satisfied. This does not validate owner login or consent.');
}
