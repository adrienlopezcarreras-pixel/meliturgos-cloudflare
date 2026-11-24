import { readFileSync } from 'node:fs';
import { isConfiguredGitHubOAuthClientId } from '../src/companion-auth/github-client-id.js';

const config = JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const melConfig = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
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
if (!isConfiguredGitHubOAuthClientId(config.vars?.GITHUB_OAUTH_CLIENT_ID)) {
  errors.push('GITHUB_OAUTH_CLIENT_ID must be configured as the public GitHub OAuth App client ID');
}
if (!config.secrets?.required?.includes('GITHUB_OAUTH_CLIENT_SECRET')) {
  errors.push('GitHub OAuth client secret must be declared as a required Cloudflare secret');
}
if (Object.hasOwn(config.vars || {}, 'GITHUB_OAUTH_CLIENT_SECRET')) {
  errors.push('GitHub OAuth client secret must never be committed as a Wrangler variable');
}
if (config.vars?.GITHUB_OAUTH_ENABLED === 'true') {
  errors.push('Do not enable GitHub OAuth in committed Wrangler configuration');
}
const kv = config.kv_namespaces?.find(item => item.binding === 'OAUTH_KV');
const vars = melConfig.vars || {};
if (!melConfig.services?.some(item => item.binding === 'AUTH_SERVER' && item.service === config.name)) {
  errors.push('MEL AUTH_SERVER Service Binding must target the dedicated authorization Worker');
}
if (vars.MCP_RESOURCE_URL !== 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp' ||
    vars.MCP_OAUTH_ISSUER !== 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev' ||
    vars.MCP_OAUTH_OWNER_SUB !== 'github%3A325292704' ||
    vars.MCP_OAUTH_VALIDATION_MODE !== 'service-binding') {
  errors.push('MEL OAuth resource, issuer, owner subject and validation mode must match the authorization Worker');
}
if (vars.COMPANION_MCP_HTTP_ENABLED === 'true' && vars.COMPANION_MCP_DESKTOP_ENABLED !== 'false') {
  errors.push('The committed Companion MCP route must remain disabled by default; use the approved status-only production release option');
}
const previewVars = melConfig.env?.preview?.vars || {};
if (previewVars.COMPANION_MCP_HTTP_ENABLED !== 'false') {
  errors.push('The Companion MCP HTTP route must be explicitly disabled in preview before staging acceptance');
}
if (previewVars.COMPANION_SIGNED_PROPOSALS_ENABLED !== 'false') {
  errors.push('Native signed proposals must remain disabled in preview before staging acceptance');
}
if (!melConfig.env?.preview?.services?.some(item =>
  item.binding === 'AUTH_SERVER' && item.service === config.name)) {
  errors.push('Preview AUTH_SERVER Service Binding must target the dedicated authorization Worker');
}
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
