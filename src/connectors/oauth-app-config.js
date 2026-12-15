import { requireValue } from '../core/contracts.js';

const APP_KEYS = Object.freeze({
  google: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'],
  microsoft: ['MICROSOFT_OAUTH_CLIENT_ID', 'MICROSOFT_OAUTH_CLIENT_SECRET'],
  yahoo: ['YAHOO_OAUTH_CLIENT_ID', 'YAHOO_OAUTH_CLIENT_SECRET'],
});
const clean = (value, max) => String(value ?? '').trim().slice(0, max);

// Same binding-first precedence as the connection settings API. Resolve
// per owner and per operation: never cache decrypted app data across owners.
export async function resolveOAuthAppEnv(env, provider, tokenVault, context = {}) {
  const keys = APP_KEYS[provider];
  requireValue(keys, 'OAUTH_APP_PROVIDER_UNSUPPORTED', 404);
  const [idKey, secretKey] = keys;
  if (clean(env[idKey], 1000) && clean(env[secretKey], 2000)) return env;
  const owner = clean(context.owner, 200);
  requireValue(owner, 'OAUTH_OWNER_REQUIRED', 401);
  const stored = await tokenVault.get({ owner, connector_id: 'oauth-app-' + provider });
  const result = { ...env };
  if (!clean(result[idKey], 1000) && clean(stored?.client_id, 1000)) result[idKey] = clean(stored.client_id, 1000);
  if (!clean(result[secretKey], 2000) && clean(stored?.client_secret, 2000)) result[secretKey] = clean(stored.client_secret, 2000);
  return result;
}
