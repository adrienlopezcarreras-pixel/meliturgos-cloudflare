import { runtimeCapabilityPermissions, PERSONAL_AGENT_OWNER_PERMISSIONS } from '../security/runtime-permissions.js';
import { createGoogleOAuthRuntime } from '../connectors/google-oauth-runtime.js';
import { createMailOAuthRuntime } from '../connectors/mail-oauth-runtime.js';
import { createD1OAuthVaults } from '../connectors/d1-oauth-vault.js';

const GOOGLE_CONNECTORS = Object.freeze(['gmail','google-calendar','google-tasks','google-drive','google-contacts']);
const MAIL_CONNECTORS = Object.freeze({
  microsoft: ['microsoft-mail','microsoft-onedrive'],
  yahoo: ['yahoo-mail'],
});

function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

function explicitPermissions(env = {}) {
  const raw = env.CAPABILITY_PERMISSIONS;
  if (Array.isArray(raw)) return [...new Set(raw.map(value => clean(value, 160)).filter(Boolean))].sort();
  const value = clean(raw, 8000);
  if (!value) return [];
  if (value.startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return [...new Set(parsed.map(item => clean(item, 160)).filter(Boolean))].sort();
    } catch {}
  }
  return [...new Set(value.split(/[, \t\r\n]+/).map(item => clean(item, 160)).filter(Boolean))].sort();
}

function safeCode(error, fallback) {
  return clean(error?.code || fallback, 120) || fallback;
}

async function fetchProbe(fetcher, url, headers) {
  let response;
  try {
    response = await fetcher(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    return { status: 'UNREACHABLE', http_status: null, body: null };
  }
  const status = Number(response?.status || 0);
  let body = null;
  const declaredLength = Number(response?.headers?.get?.('content-length') || 0);
  if (!Number.isFinite(declaredLength) || declaredLength <= 256 * 1024) {
    try {
      const reader = response.body?.getReader();
      if (reader) {
        const chunks = [];
        let total = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > 256 * 1024) {
            await reader.cancel();
            chunks.length = 0;
            break;
          }
          chunks.push(value);
        }
        if (total <= 256 * 1024) {
          const bytes = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
          const raw = new TextDecoder().decode(bytes);
          if (raw) body = JSON.parse(raw);
        }
      }
    } catch {}
  }
  return { status: response?.ok ? 'HTTP_OK' : 'HTTP_ERROR', http_status: status, body };
}

async function probeGitHub(fetcher, env) {
  const token = clean(env?.MEL_GITHUB_TOKEN, 1000);
  const repo = clean(env?.MEL_GITHUB_REPOSITORY || 'adrienlopezcarreras-pixel/meliturgos-cloudflare', 300);
  if (!token) return { configured: false, probed: false, status: 'TOKEN_MISSING' };
  const headers = { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  const [user, repository] = await Promise.all([
    fetchProbe(fetcher, 'https://api.github.com/user', headers),
    fetchProbe(fetcher, 'https://api.github.com/repos/' + repo.split('/').map(encodeURIComponent).join('/'), headers),
  ]);
  const repoBody = repository.body || {};
  const permissions = repoBody.permissions && typeof repoBody.permissions === 'object' ? repoBody.permissions : {};
  const ready = user.http_status === 200 && repository.http_status === 200;
  return {
    configured: true,
    probed: true,
    status: ready ? 'AUTHENTICATED_REPOSITORY_ACCESS' : user.http_status === 401
      ? 'TOKEN_INVALID' : repository.http_status === 404 ? 'REPOSITORY_NOT_ACCESSIBLE'
        : repository.http_status === 403 ? 'REPOSITORY_ACCESS_FORBIDDEN'
          : 'PROBE_INCOMPLETE',
    identity_verified: user.http_status === 200,
    repository_access: repository.http_status === 200,
    repository_push_permission: typeof permissions.push === 'boolean' ? permissions.push : null,
    repository_admin_permission: typeof permissions.admin === 'boolean' ? permissions.admin : null,
    user_http_status: user.http_status,
    repository_http_status: repository.http_status,
    write_permission_verified: typeof permissions.push === 'boolean',
  };
}

async function probeCloudflare(fetcher, env) {
  const token = clean(env?.CLOUDFLARE_API_TOKEN, 1000);
  const accountId = clean(env?.CLOUDFLARE_ACCOUNT_ID, 200);
  if (!token) return { configured: false, probed: false, status: 'TOKEN_MISSING' };
  if (!accountId) return { configured: true, probed: false, status: 'ACCOUNT_ID_MISSING' };
  const headers = { authorization: 'Bearer ' + token, accept: 'application/json' };
  const accountUrl = 'https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(accountId);
  const [verification, account, workerScripts] = await Promise.all([
    fetchProbe(fetcher, 'https://api.cloudflare.com/client/v4/user/tokens/verify', headers),
    fetchProbe(fetcher, accountUrl, headers),
    fetchProbe(fetcher, accountUrl + '/workers/scripts', headers),
  ]);
  const verifyBody = verification.body || {};
  const accountBody = account.body || {};
  const scriptsBody = workerScripts.body || {};
  const tokenActive = verification.http_status === 200 && verifyBody.success === true
    && String(verifyBody.result?.status || '').toLowerCase() === 'active';
  const accountAccess = account.http_status === 200 && accountBody.success === true;
  const workerScriptsRead = workerScripts.http_status === 200 && scriptsBody.success === true;
  return {
    configured: true,
    probed: true,
    status: tokenActive && accountAccess ? 'ACTIVE_ACCOUNT_ACCESS'
      : verification.http_status === 401 ? 'TOKEN_INVALID'
        : account.http_status === 403 ? 'ACCOUNT_ACCESS_FORBIDDEN'
          : account.http_status === 404 ? 'ACCOUNT_NOT_ACCESSIBLE'
            : 'PROBE_INCOMPLETE',
    token_active: tokenActive,
    account_access: accountAccess,
    worker_scripts_read: workerScriptsRead,
    token_http_status: verification.http_status,
    account_http_status: account.http_status,
    worker_scripts_http_status: workerScripts.http_status,
    write_permission_verified: false,
  };
}

function credentialsConfigured(env, provider) {
  const values = {
    google: ['GOOGLE_OAUTH_CLIENT_ID','GOOGLE_OAUTH_CLIENT_SECRET'],
    microsoft: ['MICROSOFT_OAUTH_CLIENT_ID','MICROSOFT_OAUTH_CLIENT_SECRET'],
    yahoo: ['YAHOO_OAUTH_CLIENT_ID','YAHOO_OAUTH_CLIENT_SECRET'],
  }[provider] || [];
  return values.length > 0 && values.every(key => Boolean(clean(env?.[key], 2000)));
}

function connectorStatus(provider, connectorId, status, manifest = null) {
  const scopes = Array.isArray(status?.scopes) ? status.scopes.map(scope => clean(scope, 500)).filter(Boolean) : [];
  const requiredScopes = Array.isArray(manifest?.scopes?.required)
    ? manifest.scopes.required.map(scope => clean(scope, 500)).filter(Boolean)
    : [];
  const missingRequiredScopes = requiredScopes.filter(scope => !scopes.includes(scope));
  const credentialPresent = status?.authorized === true;
  const expiryValue = status?.expires_at;
  const expiresAt = expiryValue === null || expiryValue === undefined
    ? null
    : Number.isFinite(Number(expiryValue)) ? Number(expiryValue) : null;
  const expired = expiresAt !== null && expiresAt <= Date.now();
  return {
    provider,
    connector_id: connectorId,
    credential_present: credentialPresent,
    authorization_complete: credentialPresent && missingRequiredScopes.length === 0,
    token_source: status?.token_source || 'connector',
    granted_scopes: scopes,
    required_scopes: requiredScopes,
    missing_required_scopes: missingRequiredScopes,
    expires_at: expiresAt,
    expired,
    refreshable: status?.refreshable === true,
    token_state: !credentialPresent ? 'MISSING'
      : missingRequiredScopes.length ? 'SCOPES_INCOMPLETE'
        : expired && status?.refreshable === true ? 'EXPIRED_REFRESHABLE'
          : expired ? 'EXPIRED'
            : 'PRESENT',
  };
}

async function statusRows(runtime, provider, connectorIds, owner) {
  const rows = [];
  for (const connectorId of connectorIds) {
    try {
      const status = await runtime.status(connectorId, { owner });
      const manifest = typeof runtime.manifest === 'function' ? runtime.manifest(connectorId) : null;
      rows.push(connectorStatus(provider, connectorId, status, manifest));
    } catch (error) {
      rows.push({
        provider,
        connector_id: connectorId,
        credential_present: false,
        authorization_complete: false,
        status: 'UNAVAILABLE',
        reason: safeCode(error, 'CONNECTOR_STATUS_UNAVAILABLE'),
      });
    }
  }
  return rows;
}

/**
 * Non-destructive, secret-free access inventory for MEL.
 *
 * It distinguishes owner permissions, OAuth app configuration, stored
 * connector credentials, connected Pipedream accounts, and registered
 * CapabilityBus gates. It never returns token, secret, password or account IDs.
 */
export function registerOwnerAccessAuditCapability(bus, { env = {}, pipedreamRuntime = null, fetchImpl = fetch } = {}) {
  if (!bus || typeof bus.discover !== 'function') throw new TypeError('CAPABILITY_BUS_REQUIRED');

  bus.discover({
    id: 'access.audit',
    name: 'Audit des accès MEL',
    category: 'diagnostic',
    version: '1.0.0',
    provider: 'core',
    description: 'Builds a non-destructive, secret-free inventory of effective owner permissions, Google/Microsoft/Yahoo OAuth connection state, live Pipedream linked apps, GitHub/Cloudflare configuration and CapabilityBus permission/health gates. Existing OAuth vault access may ensure its D1 tables exist; it never creates, refreshes, changes or revokes credentials.',
    input_schema: {
      type: 'object',
      properties: {
        probe_pipedream: { type: 'boolean' },
        probe_platform_access: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    output_schema: { type: 'object', additionalProperties: true },
    risk: 'LOW',
    permissions: [],
    health: 'HEALTHY',
    enabled: true,
  }, async (input = {}, context = {}) => {
    const owner = clean(context.owner || env.MELITURGOS_USER || '', 200);
    const permissions = runtimeCapabilityPermissions(env);
    const explicit = explicitPermissions(env);
    const ownerPolicyEnabled = String(env.MEL_OWNER_PERSONAL_AGENT || '').toLowerCase() === 'true';
    const explicitSet = new Set(explicit);
    const ownerPolicyPermissions = ownerPolicyEnabled
      ? PERSONAL_AGENT_OWNER_PERMISSIONS.filter(permission => permissions.includes(permission) && !explicitSet.has(permission))
      : [];
    const granted = new Set(permissions);
    const records = bus.list();
    const missingPermissionRecords = [];
    let approvalRequired = 0;
    for (const row of records) {
      if (row.approval?.required === true) approvalRequired += 1;
      const missing = (Array.isArray(row.permissions) ? row.permissions : []).filter(item => !granted.has(item));
      if (missing.length) missingPermissionRecords.push({ capability: row.id, missing_permissions: missing });
    }
    const health = records.reduce((result, row) => {
      const state = row.enabled === false ? 'DISABLED' : clean(row.health || 'UNKNOWN', 40).toUpperCase();
      result[state] = (result[state] || 0) + 1;
      return result;
    }, {});

    const oauthConnections = [];
    const oauthAppConfiguration = {
      google: credentialsConfigured(env, 'google'),
      microsoft: credentialsConfigured(env, 'microsoft'),
      yahoo: credentialsConfigured(env, 'yahoo'),
      public_origin_configured: Boolean(clean(env.MEL_PUBLIC_ORIGIN || env.GOOGLE_OAUTH_REDIRECT_ORIGIN, 500)),
      google_redirect_origin_configured: Boolean(clean(env.MEL_PUBLIC_ORIGIN || env.GOOGLE_OAUTH_REDIRECT_ORIGIN, 500)),
      mail_redirect_origin_configured: Boolean(clean(env.MEL_PUBLIC_ORIGIN || env.MAIL_OAUTH_REDIRECT_ORIGIN, 500)),
    };

    if (env.DB) {
      try {
        const google = createGoogleOAuthRuntime({ env });
        oauthConnections.push(...await statusRows(google, 'google', GOOGLE_CONNECTORS, owner));
      } catch (error) {
        for (const connectorId of GOOGLE_CONNECTORS) oauthConnections.push({
          provider: 'google', connector_id: connectorId, credential_present: false,
          status: 'UNAVAILABLE', reason: safeCode(error, 'GOOGLE_OAUTH_VAULT_UNAVAILABLE'),
        });
      }
      for (const [provider, connectors] of Object.entries(MAIL_CONNECTORS)) {
        try {
          const mail = createMailOAuthRuntime({ providerId: provider, env });
          oauthConnections.push(...await statusRows(mail, provider, connectors, owner));
        } catch (error) {
          for (const connectorId of connectors) oauthConnections.push({
            provider, connector_id: connectorId, credential_present: false,
            status: 'UNAVAILABLE', reason: safeCode(error, 'MAIL_OAUTH_VAULT_UNAVAILABLE'),
          });
        }
      }
      try {
        const vault = createD1OAuthVaults(env);
        const direct = await vault.tokenVault.get({ owner, connector_id: 'yahoo-imap-smtp' });
        oauthConnections.push({
          provider: 'yahoo-imap',
          connector_id: 'yahoo-imap-smtp',
          credential_present: Boolean(direct?.username && direct?.password),
          configured: Boolean(direct?.imap_host && direct?.smtp_host),
        });
      } catch (error) {
        oauthConnections.push({
          provider: 'yahoo-imap', connector_id: 'yahoo-imap-smtp',
          credential_present: false, status: 'UNAVAILABLE',
          reason: safeCode(error, 'YAHOO_DIRECT_VAULT_UNAVAILABLE'),
        });
      }
    } else {
      for (const connectorId of [...GOOGLE_CONNECTORS, ...Object.values(MAIL_CONNECTORS).flat(), 'yahoo-imap-smtp']) {
        const provider = connectorId.startsWith('google') || connectorId === 'gmail' ? 'google'
          : connectorId.startsWith('microsoft') ? 'microsoft'
            : connectorId.startsWith('yahoo') ? 'yahoo' : 'unknown';
        oauthConnections.push({ provider, connector_id: connectorId, credential_present: false, status: 'DB_UNAVAILABLE' });
      }
    }

    let pipedream = {
      configured: false,
      probed: false,
      connected_apps: [],
      healthy_account_count: 0,
      status: 'NOT_CONFIGURED',
    };
    if (input.probe_pipedream !== false && pipedreamRuntime && owner) {
      try {
        const state = await pipedreamRuntime.status(owner, { signal: context.signal });
        pipedream = {
          configured: state.configured === true,
          probed: true,
          environment: state.environment || null,
          connected_apps: Array.isArray(state.connected_apps) ? state.connected_apps : [],
          healthy_account_count: Number(state.healthy_account_count || 0),
          status: 'READ_SUCCEEDED',
        };
      } catch (error) {
        pipedream = {
          configured: !['PIPEDREAM_NOT_CONFIGURED','PIPEDREAM_RUNTIME_DB_REQUIRED'].includes(safeCode(error, 'PIPEDREAM_STATUS_FAILED')),
          probed: true,
          connected_apps: [],
          healthy_account_count: 0,
          status: safeCode(error, 'PIPEDREAM_STATUS_FAILED'),
        };
      }
    } else if (pipedreamRuntime && input.probe_pipedream === false) {
      pipedream.status = 'NOT_PROBED_BY_REQUEST';
    }

    const platformProbed = input.probe_platform_access === true;
    const platformProbe = platformProbed
      ? await Promise.all([probeGitHub(fetchImpl, env), probeCloudflare(fetchImpl, env)])
      : null;
    const enabled = records.filter(row => row.enabled !== false);
    return {
      schema: 'mel.access.audit/v1',
      observed_at: new Date().toISOString(),
      owner_configured: Boolean(owner),
      database_configured: Boolean(env.DB),
      permission_policy: {
        personal_agent_owner_enabled: ownerPolicyEnabled,
        explicit_environment_permission_count: explicit.length,
        explicit_environment_permissions: explicit,
        owner_policy_added_permission_count: ownerPolicyPermissions.length,
        owner_policy_added_permissions: ownerPolicyPermissions,
        effective_permission_count: permissions.length,
        effective_permissions: permissions,
      },
      oauth_app_configuration: oauthAppConfiguration,
      oauth_connections: oauthConnections,
      mcp_bridge: {
        capability_scope_feature_enabled: String(env.MEL_CAPABILITY_MCP_ENABLED || '').toLowerCase() === 'true',
        resource_url_configured: Boolean(clean(env.MCP_RESOURCE_URL, 500)),
        oauth_issuer_configured: Boolean(clean(env.MCP_OAUTH_ISSUER || env.COMPANION_OAUTH_ISSUER, 500)),
        owner_subject_configured: Boolean(clean(env.MCP_OAUTH_OWNER_SUB, 500)),
        companion_status_scope_available: true,
        companion_control_scope_feature_enabled: String(env.COMPANION_MCP_DESKTOP_ENABLED ?? 'true').toLowerCase() !== 'false',
        companion_powershell_scope_feature_enabled: String(env.COMPANION_MCP_POWERSHELL_ENABLED || '').toLowerCase() === 'true',
      },
      pipedream,
      platform_access: {
        github_repository: clean(env.MEL_GITHUB_REPOSITORY || 'adrienlopezcarreras-pixel/meliturgos-cloudflare', 300),
        github_token_configured: Boolean(clean(env.MEL_GITHUB_TOKEN, 1000)),
        github_writable_workflow_count: String(env.MEL_GITHUB_WRITABLE_WORKFLOWS || '').split(/[\s,]+/).filter(Boolean).length,
        cloudflare_token_configured: Boolean(clean(env.CLOUDFLARE_API_TOKEN, 1000)),
        cloudflare_account_configured: Boolean(clean(env.CLOUDFLARE_ACCOUNT_ID, 200)),
        cloudflare_script_configured: Boolean(clean(env.MEL_CLOUDFLARE_SCRIPT, 200)),
        browser_companion_binding_configured: Boolean(env.MEL_BROWSER_COMPANION?.fetch),
        probed: platformProbed,
        github_live: platformProbe ? platformProbe[0] : { probed: false, status: 'NOT_PROBED_BY_REQUEST' },
        cloudflare_live: platformProbe ? platformProbe[1] : { probed: false, status: 'NOT_PROBED_BY_REQUEST' },
      },
      capability_bus: {
        registered_count: records.length,
        enabled_count: enabled.length,
        disabled_count: records.length - enabled.length,
        last_registered_health_counts: health,
        approvals_required_count: approvalRequired,
        permission_blocked_count: missingPermissionRecords.length,
        permission_blocked: missingPermissionRecords.slice(0, 40),
        health_is_live_probe: false,
      },
      interpretation: 'A stored OAuth credential is not proof of a successful provider API call. Pipedream connected_apps are read from its live accounts endpoint. CapabilityBus health values are registration/last-known state unless a separate capability probe is executed. No credentials, tokens, passwords or account IDs are returned. OAuth vault readers may execute idempotent CREATE TABLE IF NOT EXISTS checks when the vault schema has not yet been initialized; existing token and grant rows are never changed.',
    };
  });
}
