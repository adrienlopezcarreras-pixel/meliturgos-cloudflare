import { DomainError, requireValue } from '../core/contracts.js';
import { createOAuth2, createOAuthHttpTokenClient } from './oauth.js';
import { createD1OAuthVaults } from './d1-oauth-vault.js';
import { resolveOAuthAppEnv } from './oauth-app-config.js';

const GOOGLE_AUTHORIZATION = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';

const MANIFESTS = Object.freeze({
  gmail: Object.freeze({
    id: 'gmail',
    name: 'Gmail',
    version: '1.0.0',
    auth: 'oauth2',
    capabilities: Object.freeze([
      'gmail.messages.search',
      'gmail.messages.read',
      'gmail.drafts.create',
      'gmail.messages.send',
    ]),
    scopes: Object.freeze({
      required: Object.freeze(['https://www.googleapis.com/auth/gmail.readonly']),
      optional: Object.freeze([
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.send',
        // The single Google connect button intentionally grants the read-only
        // suite scopes too, so Calendar, Tasks and Drive can reuse the same
        // durable Google grant instead of requiring connector-local tokens.
        'https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/tasks.readonly',
        'https://www.googleapis.com/auth/tasks',
        // drive.file is deliberately narrower than full Drive access: MEL may
        // manage only files it creates or that the user explicitly opens with it.
        'https://www.googleapis.com/auth/drive.file',
      ]),
    }),
  }),
  'google-calendar': Object.freeze({
    id: 'google-calendar',
    name: 'Google Calendar',
    version: '1.0.0',
    auth: 'oauth2',
    capabilities: Object.freeze([
      'calendar.events.read',
      'calendar.events.create',
      'calendar.events.update',
      'calendar.events.delete',
    ]),
    scopes: Object.freeze({
      required: Object.freeze(['https://www.googleapis.com/auth/calendar.events.readonly']),
      optional: Object.freeze(['https://www.googleapis.com/auth/calendar.events']),
    }),
  }),
  'google-tasks': Object.freeze({
    id: 'google-tasks',
    name: 'Google Tasks',
    version: '1.0.0',
    auth: 'oauth2',
    capabilities: Object.freeze([
      'tasks.tasklists.read',
      'tasks.tasks.read',
      'tasks.tasks.create',
      'tasks.tasks.update',
      'tasks.tasks.delete',
    ]),
    scopes: Object.freeze({
      required: Object.freeze(['https://www.googleapis.com/auth/tasks.readonly']),
      optional: Object.freeze(['https://www.googleapis.com/auth/tasks']),
    }),
  }),
  'google-drive': Object.freeze({
    id: 'google-drive',
    name: 'Google Drive',
    version: '1.0.0',
    auth: 'oauth2',
    capabilities: Object.freeze([
      'drive.files.list',
      'drive.files.search',
      'drive.files.read',
      'drive.files.create',
      'drive.files.update',
      'drive.files.delete',
    ]),
    scopes: Object.freeze({
      required: Object.freeze(['https://www.googleapis.com/auth/drive.file']),
      optional: Object.freeze([]),
    }),
  }),
  'google-contacts': Object.freeze({
    id: 'google-contacts',
    name: 'Google Contacts',
    version: '1.0.0',
    auth: 'oauth2',
    capabilities: Object.freeze([
      'contacts.list',
      'contacts.search',
      'contacts.read',
    ]),
    scopes: Object.freeze({
      required: Object.freeze(['https://www.googleapis.com/auth/contacts.readonly']),
      optional: Object.freeze([]),
    }),
  }),
});

function oauthError(code, status = 503) {
  return new DomainError(code, status);
}

function clean(value, max = 1000) {
  return String(value ?? '').trim().slice(0, max);
}

function publicOrigin(env = {}) {
  const raw = clean(env.MEL_PUBLIC_ORIGIN || env.GOOGLE_OAUTH_REDIRECT_ORIGIN, 500);
  requireValue(raw, 'GOOGLE_OAUTH_PUBLIC_ORIGIN_REQUIRED', 503);
  let url;
  try { url = new URL(raw); }
  catch { throw oauthError('GOOGLE_OAUTH_PUBLIC_ORIGIN_INVALID'); }
  requireValue(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash, 'GOOGLE_OAUTH_PUBLIC_ORIGIN_INVALID', 503);
  return url.origin;
}

function clientId(env = {}) {
  const value = clean(env.GOOGLE_OAUTH_CLIENT_ID, 1000);
  requireValue(value, 'GOOGLE_OAUTH_CLIENT_ID_REQUIRED', 503);
  return value;
}

function connectorManifest(connectorId) {
  const manifest = MANIFESTS[clean(connectorId, 160)];
  requireValue(manifest, 'GOOGLE_OAUTH_CONNECTOR_UNSUPPORTED', 404);
  return structuredClone(manifest);
}

function tokenHasRequiredScopes(tokenSet, connectorId) {
  const required = connectorManifest(connectorId).scopes.required;
  const granted = new Set(
    Array.isArray(tokenSet?.scopes)
      ? tokenSet.scopes.map(scope => clean(scope, 500)).filter(Boolean)
      : [],
  );
  const impliedByBroaderGrant = new Map([
    ['https://www.googleapis.com/auth/calendar.events.readonly', 'https://www.googleapis.com/auth/calendar.events'],
    ['https://www.googleapis.com/auth/tasks.readonly', 'https://www.googleapis.com/auth/tasks'],
  ]);
  return required.every(scope => granted.has(scope) || granted.has(impliedByBroaderGrant.get(scope)));
}

function usableGoogleGrant(tokenSet, connectorId) {
  if (!tokenSet?.access_token || !tokenHasRequiredScopes(tokenSet, connectorId)) return false;
  const expiry = Number(tokenSet.expires_at);
  return !(Number.isFinite(expiry) && expiry > 0 && expiry <= Date.now() && !tokenSet.refresh_token);
}

// A refreshable grant can be authorized without its current access token
// being usable. Check the actual bearer again after refreshing the vault.
function liveGoogleBearer(tokenSet, connectorId) {
  if (!usableGoogleGrant(tokenSet, connectorId)) return '';
  const expiry = Number(tokenSet.expires_at);
  if (Number.isFinite(expiry) && expiry > 0 && expiry <= Date.now()) return '';
  return clean(tokenSet.access_token, 20000);
}

async function reusableGoogleToken(tokenVault, owner, connectorId) {
  for (const candidateId of Object.keys(MANIFESTS)) {
    if (candidateId === connectorId) continue;
    const candidate = await tokenVault.get({ owner, connector_id: candidateId });
    if (!candidate?.access_token || !tokenHasRequiredScopes(candidate, connectorId)) continue;
    const expiresAt = Number(candidate.expires_at);
    const expiring = Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= Date.now() + 60_000;
    if (!usableGoogleGrant(candidate, connectorId)) continue;
    return Object.freeze({
      source_connector_id: candidateId,
      token_set: candidate,
      expiring,
    });
  }
  return null;
}

function providerFor(env, connectorId) {
  const id = clean(connectorId, 160);
  connectorManifest(id);
  const origin = publicOrigin(env);
  return {
    connector_id: id,
    auth: 'oauth2',
    client_id: clientId(env),
    authorization_endpoint: GOOGLE_AUTHORIZATION,
    token_endpoint: GOOGLE_TOKEN,
    revocation_endpoint: GOOGLE_REVOKE,
    redirect_uri: origin + '/api/gen2/oauth/google/' + encodeURIComponent(id) + '/callback',
    extra_authorization_params: {
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
    },
  };
}

function googleTokenClient({ env = {}, fetcher = fetch, resolveEnv = async () => env } = {}) {
  const base = createOAuthHttpTokenClient({
    fetcher,
    resolveClientSecret: async (connectorId, context) => {
      connectorManifest(connectorId);
      const resolved = await resolveEnv(context);
      const secret = clean(resolved.GOOGLE_OAUTH_CLIENT_SECRET, 2000);
      requireValue(secret, 'GOOGLE_OAUTH_CLIENT_SECRET_REQUIRED', 503);
      return secret;
    },
  });

  return Object.freeze({
    exchange: (input, context) => base.exchange(input, context),
    refresh: (input, context) => base.refresh(input, context),
    async revoke(input = {}, context = {}) {
      connectorManifest(input.connector_id);
      const token = clean(input.refresh_token || input.access_token, 20000);
      requireValue(token, 'OAUTH_REVOKE_TOKEN_REQUIRED', 500);
      let response;
      try {
        response = await fetcher(GOOGLE_REVOKE, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            accept: 'application/json',
          },
          body: new URLSearchParams({ token }).toString(),
          redirect: 'manual',
          signal: context?.signal || AbortSignal.timeout(8000),
        });
      } catch {
        throw oauthError('GOOGLE_OAUTH_REVOKE_FAILED', 503);
      }
      if (!response?.ok) {
        await response?.body?.cancel?.();
        throw oauthError('GOOGLE_OAUTH_REVOKE_FAILED', response?.status === 401 || response?.status === 403 ? 403 : 502);
      }
      await response.body?.cancel?.();
      return Object.freeze({ ok: true });
    },
  });
}

export function googleOAuthConnectorIds() {
  return Object.freeze(Object.keys(MANIFESTS));
}

export function googleOAuthManifest(connectorId) {
  return connectorManifest(connectorId);
}

export function createGoogleOAuthRuntime({ env = {}, fetcher = fetch, vaults = null } = {}) {
  const durableVaults = vaults || createD1OAuthVaults(env);
  const resolveEnv = context => resolveOAuthAppEnv(env, 'google', durableVaults.tokenVault, context);
  const tokenClient = googleTokenClient({ env, fetcher, resolveEnv });
  const oauth = createOAuth2({
    resolveProvider: async (connectorId, context) => providerFor(await resolveEnv(context), connectorId),
    resolveManifest: async connectorId => connectorManifest(connectorId),
    transactionVault: durableVaults.transactionVault,
    tokenVault: durableVaults.tokenVault,
    tokenClient,
  });

  const accessTokenResolver = async (connectorId, context = {}) => {
    const id = clean(connectorId, 160);
    connectorManifest(id);
    const owner = clean(context.owner, 200);
    requireValue(owner, 'OAUTH_OWNER_REQUIRED', 401);
    let tokenSet = await durableVaults.tokenVault.get({ owner, connector_id: id });
    if (!usableGoogleGrant(tokenSet, id)) {
      const reusable = await reusableGoogleToken(durableVaults.tokenVault, owner, id);
      if (!reusable) return '';
      if (reusable.expiring && reusable.token_set.refresh_token) {
        await oauth.refresh({ connector_id: reusable.source_connector_id }, context);
        tokenSet = await durableVaults.tokenVault.get({
          owner,
          connector_id: reusable.source_connector_id,
        });
        return liveGoogleBearer(tokenSet, id);
      }
      return liveGoogleBearer(reusable.token_set, id);
    }
    const expiresAt = Number(tokenSet.expires_at);
    const shouldRefresh = Number.isFinite(expiresAt)
      && expiresAt <= Date.now() + 60_000
      && Boolean(tokenSet.refresh_token);
    if (shouldRefresh) {
      await oauth.refresh({ connector_id: id }, context);
      tokenSet = await durableVaults.tokenVault.get({ owner, connector_id: id });
    }
    return liveGoogleBearer(tokenSet, id);
  };

  const status = async (connectorId, context = {}) => {
    const id = clean(connectorId, 160);
    connectorManifest(id);
    const owner = clean(context.owner, 200);
    requireValue(owner, 'OAUTH_OWNER_REQUIRED', 401);
    const directTokenSet = await durableVaults.tokenVault.get({ owner, connector_id: id });
    const directUsable = usableGoogleGrant(directTokenSet, id);
    const reusable = directUsable ? null : await reusableGoogleToken(durableVaults.tokenVault, owner, id);
    const tokenSet = directUsable ? directTokenSet : reusable?.token_set;
    return Object.freeze({
      connector_id: id,
      authorized: Boolean(tokenSet?.access_token),
      token_source: directUsable
        ? 'connector'
        : reusable?.token_set?.access_token ? 'shared_google_grant' : 'none',
      scopes: Array.isArray(tokenSet?.scopes) ? [...tokenSet.scopes] : [],
      expires_at: Number.isFinite(Number(tokenSet?.expires_at)) ? Number(tokenSet.expires_at) : null,
      refreshable: Boolean(tokenSet?.refresh_token),
    });
  };

  return Object.freeze({
    oauth,
    vaults: durableVaults,
    accessTokenResolver,
    status,
    connector_ids: googleOAuthConnectorIds(),
    manifest: googleOAuthManifest,
  });
}

export function createGoogleAccessTokenResolver(env = {}, options = {}) {
  if (!env?.DB) return null;
  const hasDedicatedKeyId = Boolean(clean(env.MEL_OAUTH_ENCRYPTION_KEY_ID, 200));
  const hasDedicatedKey = Boolean(clean(env.MEL_OAUTH_ENCRYPTION_KEY_B64, 1000));
  if (hasDedicatedKeyId !== hasDedicatedKey) {
    requireValue(false, 'OAUTH_VAULT_CONFIGURATION_INCOMPLETE', 503);
  }

  const hasRecoveryKeyId = Boolean(clean(env.MEL_BACKUP_ENCRYPTION_KEY_ID, 200));
  const hasRecoveryKey = Boolean(clean(env.MEL_BACKUP_ENCRYPTION_KEY_B64, 1000));
  if (!hasDedicatedKeyId && hasRecoveryKeyId !== hasRecoveryKey) {
    requireValue(false, 'OAUTH_VAULT_RECOVERY_CONFIGURATION_INCOMPLETE', 503);
  }
  if (!hasDedicatedKeyId && !hasRecoveryKeyId) return null;

  // Use the exact same vault resolver as the connection-settings API. This
  // preserves legacy dedicated OAuth keys and otherwise derives the OAuth vault
  // key from MEL's canonical backup root.
  const vaults = options.vaults || createD1OAuthVaults(env, options);
  const hasOrigin = Boolean(clean(env.MEL_PUBLIC_ORIGIN || env.GOOGLE_OAUTH_REDIRECT_ORIGIN, 500));
  if (!hasOrigin || !vaults.tokenVault || !vaults.transactionVault) return vaults.accessTokenResolver();
  return createGoogleOAuthRuntime({ env, fetcher: options.fetcher || fetch, vaults }).accessTokenResolver;
}
