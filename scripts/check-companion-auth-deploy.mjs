import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const errors = [];
const authSource = readFileSync(new URL('../src/companion-auth/index.js', import.meta.url), 'utf8');
// The consent preview deliberately cannot issue grants. A real owner identity
// verification and explicit approval flow must exist before production deploy.
if (!authSource.includes('completeAuthorization(') || authSource.includes('value="approve" disabled')) {
  errors.push('Owner authentication and explicit OAuth grant approval are not implemented');
}
const kv = config.kv_namespaces?.find(item => item.binding === 'OAUTH_KV');
if (!kv?.id || !/^[0-9a-f]{32}$/i.test(kv.id)) errors.push('OAUTH_KV must use a real 32-character Cloudflare KV namespace ID');
if (!pkg.dependencies?.['@cloudflare/workers-oauth-provider']) errors.push('Install and lock @cloudflare/workers-oauth-provider before deploying');
if (!config.compatibility_flags?.includes('global_fetch_strictly_public')) errors.push('Missing metadata fetch compatibility flag');
if (errors.length) {
  console.error('Companion authorization Worker deployment blocked:');
  for (const error of errors) console.error(' - ' + error);
  process.exitCode = 1;
} else {
  console.log('Static prerequisites satisfied. This does not validate owner login or consent.');
}
