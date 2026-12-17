import { pipedreamAccountHealthy } from '../connectors/pipedream-account-health.js';
import { createD1OAuthVaults } from '../connectors/d1-oauth-vault.js';
import { createGoogleOAuthRuntime } from '../connectors/google-oauth-runtime.js';
import { createMailOAuthRuntime } from '../connectors/mail-oauth-runtime.js';

const PROVIDERS = new Set(['google','microsoft','yahoo','yahoo-imap','pipedream']);
const OAUTH_APP_KEYS = Object.freeze({
  google: Object.freeze({ id: 'oauth-app-google', clientIdEnv: 'GOOGLE_OAUTH_CLIENT_ID', clientSecretEnv: 'GOOGLE_OAUTH_CLIENT_SECRET' }),
  microsoft: Object.freeze({ id: 'oauth-app-microsoft', clientIdEnv: 'MICROSOFT_OAUTH_CLIENT_ID', clientSecretEnv: 'MICROSOFT_OAUTH_CLIENT_SECRET' }),
  yahoo: Object.freeze({ id: 'oauth-app-yahoo', clientIdEnv: 'YAHOO_OAUTH_CLIENT_ID', clientSecretEnv: 'YAHOO_OAUTH_CLIENT_SECRET' }),
});
const PROVIDER_CONNECTORS = Object.freeze({
  google: Object.freeze(['gmail','google-calendar','google-tasks','google-drive','google-contacts']),
  microsoft: Object.freeze(['microsoft-mail','microsoft-onedrive']),
  yahoo: Object.freeze(['yahoo-mail']),
});

function clean(value, max = 2000) {
  return String(value ?? '').trim().slice(0, max);
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

function owner(env = {}) {
  return clean(env.MELITURGOS_USER || 'owner', 200) || 'owner';
}

function appKey(provider) {
  const cfg = OAUTH_APP_KEYS[provider];
  if (!cfg) {
    const error = new Error('OAUTH_APP_PROVIDER_UNSUPPORTED');
    error.code = 'OAUTH_APP_PROVIDER_UNSUPPORTED';
    error.status = 404;
    throw error;
  }
  return cfg;
}

function isHost(value) {
  const host = clean(value, 255);
  return Boolean(host) && /^[a-z0-9.-]+$/i.test(host) && !host.startsWith('.') && !host.endsWith('.');
}

function port(value, fallback) {
  const n = Number(value ?? fallback);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

function b64Utf8(value) {
  const bytes = new TextEncoder().encode(String(value ?? ''));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 0x8000)));
  }
  return btoa(binary);
}

function b64UrlUtf8(value) {
  return b64Utf8(value).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

function quotedImap(value) {
  return '"' + String(value ?? '').replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
}

async function timeoutRead(reader, matcher, timeoutMs = 9000) {
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const left = Math.max(1, deadline - Date.now());
    let timer;
    const next = await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('MAIL_SOCKET_TIMEOUT'), { code: 'MAIL_SOCKET_TIMEOUT' })), left);
      }),
    ]).finally(() => clearTimeout(timer));
    if (next.done) break;
    text += decoder.decode(next.value, { stream: true });
    if (matcher(text)) return text;
    if (text.length > 64_000) break;
  }
  const error = new Error('MAIL_SOCKET_RESPONSE_INCOMPLETE');
  error.code = 'MAIL_SOCKET_RESPONSE_INCOMPLETE';
  throw error;
}

async function writeLine(writer, value) {
  await writer.write(new TextEncoder().encode(String(value) + '\r\n'));
}

async function directSocket(hostname, socketPort, security = 'tls') {
  const mod = await import('cloudflare:sockets');
  return mod.connect(
    { hostname, port: socketPort },
    { secureTransport: security === 'starttls' ? 'starttls' : 'on', allowHalfOpen: false },
  );
}

async function imapAuthProbe(config) {
  let socket = await directSocket(config.imap_host, config.imap_port, config.imap_security);
  let reader = socket.readable.getReader();
  let writer = socket.writable.getWriter();
  try {
    const greeting = await timeoutRead(reader, text => /(?:^|\r\n)\*\s+(?:OK|PREAUTH)\b/i.test(text));
    if (!/(?:^|\r\n)\*\s+(?:OK|PREAUTH)\b/i.test(greeting)) throw Object.assign(new Error('IMAP_GREETING_REJECTED'), { code: 'IMAP_GREETING_REJECTED' });

    if (config.imap_security === 'starttls') {
      await writeLine(writer, 'A0 STARTTLS');
      const tlsReady = await timeoutRead(reader, text => /(?:^|\r\n)A0\s+(?:OK|NO|BAD)\b/i.test(text));
      if (!/(?:^|\r\n)A0\s+OK\b/i.test(tlsReady)) throw Object.assign(new Error('IMAP_STARTTLS_REJECTED'), { code: 'IMAP_STARTTLS_REJECTED' });
      reader.releaseLock();
      writer.releaseLock();
      socket = socket.startTls();
      reader = socket.readable.getReader();
      writer = socket.writable.getWriter();
    }

    await writeLine(writer, 'A1 LOGIN ' + quotedImap(config.username) + ' ' + quotedImap(config.password));
    const login = await timeoutRead(reader, text => /(?:^|\r\n)A1\s+(?:OK|NO|BAD)\b/i.test(text));
    if (!/(?:^|\r\n)A1\s+OK\b/i.test(login)) throw Object.assign(new Error('IMAP_AUTH_REJECTED'), { code: 'IMAP_AUTH_REJECTED' });
    await writeLine(writer, 'A2 LOGOUT').catch(() => {});
    return { ok: true, protocol: 'IMAP', host: config.imap_host, port: config.imap_port };
  } finally {
    try { reader.releaseLock(); } catch {}
    try { await writer.close(); } catch {}
    try { socket.close(); } catch {}
  }
}

async function smtpReadCode(reader, code) {
  const expected = String(code);
  return timeoutRead(reader, text => {
    if (new RegExp('(?:^|\\r\\n)' + expected + ' ').test(text)) return true;
    const failure = text.match(/(?:^|\\r\\n)([45]\\d\\d) [^\\r\\n]*/);
    if (!failure) return false;
    const authStep = expected === '235' || expected === '334';
    const error = new Error(authStep ? 'SMTP_AUTH_REJECTED' : 'SMTP_COMMAND_REJECTED');
    error.code = authStep ? 'SMTP_AUTH_REJECTED' : 'SMTP_COMMAND_REJECTED';
    error.status = authStep ? 409 : 502;
    throw error;
  });
}

async function smtpAuthProbe(config) {
  let socket = await directSocket(config.smtp_host, config.smtp_port, config.smtp_security);
  let reader = socket.readable.getReader();
  let writer = socket.writable.getWriter();
  try {
    await smtpReadCode(reader, 220);
    await writeLine(writer, 'EHLO meliturgos.local');
    await smtpReadCode(reader, 250);

    if (config.smtp_security === 'starttls') {
      await writeLine(writer, 'STARTTLS');
      await smtpReadCode(reader, 220);
      reader.releaseLock();
      writer.releaseLock();
      socket = socket.startTls();
      reader = socket.readable.getReader();
      writer = socket.writable.getWriter();
      await writeLine(writer, 'EHLO meliturgos.local');
      await smtpReadCode(reader, 250);
    }

    await writeLine(writer, 'AUTH LOGIN');
    await smtpReadCode(reader, 334);
    await writeLine(writer, b64Utf8(config.username));
    await smtpReadCode(reader, 334);
    await writeLine(writer, b64Utf8(config.password));
    await smtpReadCode(reader, 235);
    await writeLine(writer, 'QUIT').catch(() => {});
    return { ok: true, protocol: 'SMTP', host: config.smtp_host, port: config.smtp_port };
  } finally {
    try { reader.releaseLock(); } catch {}
    try { await writer.close(); } catch {}
    try { socket.close(); } catch {}
  }
}

function mailProbeError(prefix, error) {
  const raw = clean(error?.code || error?.message || 'MAIL_PROBE_FAILED', 120).replace(/[^A-Z0-9_]/gi, '_').toUpperCase();
  const wrapped = new Error(prefix + '_' + raw);
  wrapped.code = prefix + '_' + raw;
  wrapped.status = Number(error?.status) || 502;
  return wrapped;
}

export async function probeYahooDirect(config, probes = {}) {
  const imapProbe = probes.imapProbe || imapAuthProbe;
  const smtpProbe = probes.smtpProbe || smtpAuthProbe;
  let imap;
  try {
    imap = await imapProbe(config);
  } catch (error) {
    throw mailProbeError('YAHOO_IMAP', error);
  }

  let smtpConfig = config;
  let smtp;
  try {
    smtp = await smtpProbe(smtpConfig);
  } catch (error) {
    const code = clean(error?.code || error?.message, 120);
    if (code === 'SMTP_AUTH_REJECTED') throw mailProbeError('YAHOO_SMTP', error);
    smtpConfig = { ...config, smtp_port: 587, smtp_security: 'starttls' };
    try {
      smtp = await smtpProbe(smtpConfig);
    } catch (fallbackError) {
      throw mailProbeError('YAHOO_SMTP', fallbackError);
    }
  }

  return {
    imap,
    smtp,
    smtp_port: Number(smtpConfig.smtp_port) || 465,
    smtp_security: smtpConfig.smtp_security === 'starttls' ? 'starttls' : 'tls',
  };
}

async function loadStoredAppConfig(env, provider, contextOwner) {
  const cfg = appKey(provider);
  const vaults = createD1OAuthVaults(env);
  return vaults.tokenVault.get({ owner: contextOwner, connector_id: cfg.id });
}

export async function resolveConnectionOAuthEnv(env = {}, provider, contextOwner = owner(env)) {
  const cfg = appKey(provider);
  const base = { ...env };
  if (clean(base[cfg.clientIdEnv], 1000) && clean(base[cfg.clientSecretEnv], 2000)) return base;
  const stored = await loadStoredAppConfig(env, provider, contextOwner).catch(() => null);
  if (!clean(base[cfg.clientIdEnv], 1000) && clean(stored?.client_id, 1000)) base[cfg.clientIdEnv] = clean(stored.client_id, 1000);
  if (!clean(base[cfg.clientSecretEnv], 2000) && clean(stored?.client_secret, 2000)) base[cfg.clientSecretEnv] = clean(stored.client_secret, 2000);
  return base;
}

async function oauthStatus(env, provider, contextOwner) {
  const cfg = appKey(provider);
  const resolved = await resolveConnectionOAuthEnv(env, provider, contextOwner);
  const appConfigured = Boolean(clean(resolved[cfg.clientIdEnv], 1000) && clean(resolved[cfg.clientSecretEnv], 2000));
  const runtime = provider === 'google'
    ? createGoogleOAuthRuntime({ env: resolved })
    : createMailOAuthRuntime({ providerId: provider, env: resolved });
  const connectors = {};
  for (const connectorId of PROVIDER_CONNECTORS[provider]) {
    try {
      connectors[connectorId] = await runtime.status(connectorId, { owner: contextOwner });
    } catch (error) {
      const code=clean(error?.code || error?.message || 'CONNECTION_STATUS_UNAVAILABLE',160);
      if (code==='OAUTH_VAULT_LEGACY_KEY_UNAVAILABLE_RECONNECT_REQUIRED') {
        connectors[connectorId] = {
          connector_id: connectorId,
          authorized: false,
          token_source: 'legacy_unreadable',
          scopes: [],
          expires_at: null,
          refreshable: false,
          reconnect_required: true,
          action_required: provider==='google' ? 'RECONNECT_GOOGLE' : provider==='microsoft' ? 'RECONNECT_MICROSOFT' : 'RECONNECT_YAHOO',
          reason: code,
        };
        continue;
      }
      throw error;
    }
  }
  return {
    provider,
    app_configured: appConfigured,
    client_id_present: Boolean(clean(resolved[cfg.clientIdEnv], 1000)),
    client_secret_present: Boolean(clean(resolved[cfg.clientSecretEnv], 2000)),
    connectors,
  };
}

export function classifyOAuthProbeFailure({ provider, connectorId, status, body } = {}) {
  const upstreamStatus = Number(status) || 0;
  const serialized = (() => {
    try { return JSON.stringify(body || {}).toLowerCase(); }
    catch { return ''; }
  })();
  let code = 'CONNECTION_LIVE_PROBE_FAILED';
  let actionRequired = null;

  if (provider === 'google' && connectorId === 'google-calendar') {
    if (upstreamStatus === 401) {
      code = 'GOOGLE_CALENDAR_REAUTH_REQUIRED';
      actionRequired = 'RECONNECT_GOOGLE';
    } else if (upstreamStatus === 403 && /(accessnotconfigured|service_disabled|has not been used in project|api[^a-z0-9]+(?:is )?disabled)/i.test(serialized)) {
      code = 'GOOGLE_CALENDAR_API_NOT_ENABLED';
      actionRequired = 'ENABLE_GOOGLE_CALENDAR_API';
    } else if (upstreamStatus === 403 && /(insufficientpermissions|insufficient[^a-z0-9]+(?:authentication )?scopes|access_token_scope_insufficient)/i.test(serialized)) {
      code = 'GOOGLE_CALENDAR_RECONSENT_REQUIRED';
      actionRequired = 'RECONNECT_GOOGLE_WITH_CALENDAR_SCOPE';
    } else if (upstreamStatus === 403) {
      code = 'GOOGLE_CALENDAR_ACCESS_FORBIDDEN';
      actionRequired = 'VERIFY_GOOGLE_CALENDAR_API_AND_CONSENT';
    }
  }

  if (provider === 'google' && connectorId === 'google-tasks') {
    if (upstreamStatus === 401) {
      code = 'GOOGLE_TASKS_REAUTH_REQUIRED';
      actionRequired = 'RECONNECT_GOOGLE';
    } else if (upstreamStatus === 403 && /(accessnotconfigured|service_disabled|has not been used in project|api[^a-z0-9]+(?:is )?disabled)/i.test(serialized)) {
      code = 'GOOGLE_TASKS_API_NOT_ENABLED';
      actionRequired = 'ENABLE_GOOGLE_TASKS_API';
    } else if (upstreamStatus === 403 && /(insufficientpermissions|insufficient[^a-z0-9]+(?:authentication )?scopes|access_token_scope_insufficient)/i.test(serialized)) {
      code = 'GOOGLE_TASKS_RECONSENT_REQUIRED';
      actionRequired = 'RECONNECT_GOOGLE_WITH_TASKS_SCOPE';
    } else if (upstreamStatus === 403) {
      code = 'GOOGLE_TASKS_ACCESS_FORBIDDEN';
      actionRequired = 'VERIFY_GOOGLE_TASKS_API_AND_CONSENT';
    }
  }

  if (provider === 'google' && connectorId === 'google-contacts') {
    if (upstreamStatus === 401) {
      code = 'GOOGLE_CONTACTS_REAUTH_REQUIRED';
      actionRequired = 'RECONNECT_GOOGLE';
    } else if (upstreamStatus === 403 && /(accessnotconfigured|service_disabled|has not been used in project|api[^a-z0-9]+(?:is )?disabled)/i.test(serialized)) {
      code = 'GOOGLE_CONTACTS_API_NOT_ENABLED';
      actionRequired = 'ENABLE_GOOGLE_PEOPLE_API';
    } else if (upstreamStatus === 403 && /(insufficientpermissions|insufficient[^a-z0-9]+(?:authentication )?scopes|access_token_scope_insufficient)/i.test(serialized)) {
      code = 'GOOGLE_CONTACTS_RECONSENT_REQUIRED';
      actionRequired = 'RECONNECT_GOOGLE_WITH_CONTACTS_SCOPE';
    } else if (upstreamStatus === 403) {
      code = 'GOOGLE_CONTACTS_ACCESS_FORBIDDEN';
      actionRequired = 'VERIFY_GOOGLE_PEOPLE_API_AND_CONSENT';
    }
  }

  if (provider === 'google' && connectorId === 'google-drive') {
    if (upstreamStatus === 401) {
      code = 'GOOGLE_DRIVE_REAUTH_REQUIRED';
      actionRequired = 'RECONNECT_GOOGLE';
    } else if (upstreamStatus === 403 && /(accessnotconfigured|service_disabled|has not been used in project|api[^a-z0-9]+(?:is )?disabled)/i.test(serialized)) {
      code = 'GOOGLE_DRIVE_API_NOT_ENABLED';
      actionRequired = 'ENABLE_GOOGLE_DRIVE_API';
    } else if (upstreamStatus === 403 && /(insufficientpermissions|insufficient[^a-z0-9]+(?:authentication )?scopes|access_token_scope_insufficient)/i.test(serialized)) {
      code = 'GOOGLE_DRIVE_RECONSENT_REQUIRED';
      actionRequired = 'RECONNECT_GOOGLE_WITH_DRIVE_SCOPE';
    } else if (upstreamStatus === 403) {
      code = 'GOOGLE_DRIVE_ACCESS_FORBIDDEN';
      actionRequired = 'VERIFY_GOOGLE_DRIVE_API_AND_CONSENT';
    }
  }

  return Object.freeze({
    code,
    status: upstreamStatus === 401 || upstreamStatus === 403 ? 409 : 502,
    upstream_status: upstreamStatus || null,
    action_required: actionRequired,
  });
}

function nativeProbeMatches(connectorId, body) {
  if (!body || body.error || body.ok === false || Array.isArray(body)) return false;
  const hasId = value => typeof value === 'string' && value.trim().length > 0;
  switch (connectorId) {
    case 'gmail': return hasId(body.emailAddress);
    case 'google-calendar': return Array.isArray(body.items) || (body.kind === 'calendar#events' && body.items == null);
    case 'google-tasks': return Array.isArray(body.items) || (body.kind === 'tasks#taskLists' && body.items == null);
    case 'google-drive': return Array.isArray(body.files);
    case 'google-contacts': return Array.isArray(body.connections) || body.totalPeople === 0;
    case 'microsoft-mail': return Array.isArray(body.value);
    case 'microsoft-onedrive': return hasId(body.id);
    case 'yahoo-mail': return hasId(body.sub);
    default: return false;
  }
}

async function testOAuthConnector(env, provider, connectorId, contextOwner, signal) {
  const resolved = await resolveConnectionOAuthEnv(env, provider, contextOwner);
  const context = { owner: contextOwner, signal };
  let token = '';
  let url = '';
  if (provider === 'google') {
    token = await createGoogleOAuthRuntime({ env: resolved }).accessTokenResolver(connectorId, context);
    if (connectorId === 'gmail') url = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
    else if (connectorId === 'google-calendar') url = 'https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1&singleEvents=true';
    else if (connectorId === 'google-tasks') url = 'https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=1';
    else if (connectorId === 'google-drive') url = 'https://www.googleapis.com/drive/v3/files?pageSize=1&fields=files(id)';
    else if (connectorId === 'google-contacts') url = 'https://people.googleapis.com/v1/people/me/connections?pageSize=1&personFields=names';
  } else if (provider === 'microsoft') {
    token = await createMailOAuthRuntime({ providerId: 'microsoft', env: resolved }).accessTokenResolver(connectorId, context);
    if (connectorId === 'microsoft-mail') url = 'https://graph.microsoft.com/v1.0/me/messages?$top=1&$select=id';
    else if (connectorId === 'microsoft-onedrive') url = 'https://graph.microsoft.com/v1.0/me/drive/root?$select=id,name';
  } else if (provider === 'yahoo' && connectorId === 'yahoo-mail') {
    token = await createMailOAuthRuntime({ providerId: 'yahoo', env: resolved }).accessTokenResolver(connectorId, context);
    url = 'https://api.login.yahoo.com/openid/v1/userinfo';
  }
  if (!token || !url) {
    const error = new Error('CONNECTION_TOKEN_NOT_AVAILABLE');
    error.code = 'CONNECTION_TOKEN_NOT_AVAILABLE';
    error.status = 409;
    // Do not guess which account or token is present. A missing usable token
    // needs either application configuration or owner-scoped OAuth consent.
    const cfg = appKey(provider);
    const configured = Boolean(clean(resolved[cfg.clientIdEnv], 1000) && clean(resolved[cfg.clientSecretEnv], 2000));
    const label = provider.toUpperCase();
    error.action_required = configured ? 'RECONNECT_' + label : 'CONFIGURE_' + label + '_OAUTH_APP';
    throw error;
  }
  const response = await fetch(url, {
    headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
    redirect: 'manual',
    signal: signal || AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let providerBody = {};
    if (text) {
      try { providerBody = JSON.parse(text); }
      catch { providerBody = {}; }
    }
    const failure = classifyOAuthProbeFailure({
      provider,
      connectorId,
      status: response.status,
      body: providerBody,
    });
    const error = new Error(failure.code);
    error.code = failure.code;
    error.status = failure.status;
    error.upstream_status = failure.upstream_status;
    error.action_required = failure.action_required;
    throw error;
  }
  // A captive page, empty 200 or generic success cannot prove account access.
  const evidence = await response.json().catch(() => null);
  if (!nativeProbeMatches(connectorId, evidence)) {
    const code = 'CONNECTION_READ_UNPROVEN';
    throw Object.assign(new Error(code), { code, status:502 });
  }
  return { ok: true, provider, connector_id: connectorId, live_probe: true };
}

async function yahooDirectStatus(env, contextOwner) {
  const vaults = createD1OAuthVaults(env);
  const stored = await vaults.tokenVault.get({ owner: contextOwner, connector_id: 'yahoo-imap-smtp' });
  if (!stored) {
    return {
      provider: 'yahoo-imap',
      configured: false,
      stored_securely: true,
      imap_host: 'imap.mail.yahoo.com',
      imap_port: 993,
      imap_security: 'tls',
      smtp_host: 'smtp.mail.yahoo.com',
      smtp_port: 465,
      smtp_security: 'tls',
    };
  }
  return {
    provider: 'yahoo-imap',
    configured: true,
    stored_securely: true,
    imap_host: 'imap.mail.yahoo.com',
    imap_port: 993,
    imap_security: 'tls',
    smtp_host: 'smtp.mail.yahoo.com',
    smtp_port: Number(stored.smtp_port) || 465,
    smtp_security: stored.smtp_security === 'starttls' ? 'starttls' : 'tls',
    username: clean(stored.username, 320),
    password_present: Boolean(clean(stored.password, 4000)),
  };
}

async function saveYahooDirect(env, contextOwner, body) {
  const username = clean(body.username, 320);
  const password = clean(body.password, 4000);
  if (!username || !password || !username.includes('@')) {
    const error = new Error('YAHOO_IMAP_CONFIGURATION_INVALID');
    error.code = 'YAHOO_IMAP_CONFIGURATION_INVALID';
    error.status = 400;
    throw error;
  }
  const vaults = createD1OAuthVaults(env);
  await vaults.tokenVault.put({
    owner: contextOwner,
    connector_id: 'yahoo-imap-smtp',
    token_set: {
      kind: 'imap-smtp-credentials',
      provider: 'yahoo',
      imap_host: 'imap.mail.yahoo.com',
      imap_port: 993,
      imap_security: 'tls',
      smtp_host: 'smtp.mail.yahoo.com',
      smtp_port: 465,
      smtp_security: 'tls',
      username,
      password,
      updated_at: Date.now(),
    },
  });
  return yahooDirectStatus(env, contextOwner);
}


const PIPEDREAM_CONFIG_ID = 'pipedream-connect-config';
const PIPEDREAM_ALLOWED_APPS = Object.freeze(new Set([
  'microsoft_outlook',
  'microsoft_onedrive',
  'imap',
  'lemlist',
  'gmail',
  'google_drive',
  'google_calendar',
  'google_tasks',
  'dropbox',
]));

async function pipedreamStoredConfig(env, contextOwner) {
  const vaults = createD1OAuthVaults(env);
  return vaults.tokenVault.get({ owner: contextOwner, connector_id: PIPEDREAM_CONFIG_ID });
}

function configuredPipedreamEnvironment(config = {}) {
  return config?.environment === 'production' ? 'production' : 'development';
}

function pipedreamEnvironmentCandidates(config = {}) {
  const configured = configuredPipedreamEnvironment(config);
  return configured === 'production' ? ['production', 'development'] : ['development'];
}

function canFallbackPipedreamEnvironment(error, environment, operation = 'generic') {
  const status = Number(error?.upstream_status);
  if (environment !== 'production') return false;
  if (status === 400) return true;
  // The server OAuth token is acquired before account inventory runs. A 401/403
  // from /accounts can therefore represent a Production-vs-Development user
  // namespace mismatch rather than invalid client credentials. Retry only this
  // read-only account operation in Development; never broaden auth fallback.
  return operation === 'accounts' && (status === 401 || status === 403);
}

function classifyPipedreamUpstreamAction(error, environment = '') {
  const detail = [
    clean(error?.upstream_code, 160),
    clean(error?.upstream_message, 240),
  ].filter(Boolean).join(' ').toLowerCase();
  if (environment === 'development' && /(no matching external user|external user[^a-z0-9]+(?:id )?(?:was )?not found|user[^a-z0-9]+not found[^a-z0-9]+development)/i.test(detail)) {
    return 'RECONNECT_PIPEDREAM_DEVELOPMENT';
  }
  if (/(production environment|production).*?(?:not available|not enabled|upgrade|plan|billing)/i.test(detail)) {
    return 'USE_PIPEDREAM_DEVELOPMENT';
  }
  if (/(project).*?(?:not found|invalid|unknown|mismatch)/i.test(detail)) {
    return 'VERIFY_PIPEDREAM_PROJECT_ID';
  }
  if (Number(error?.upstream_status) === 400 && environment === 'development') {
    return 'VERIFY_PIPEDREAM_DEVELOPMENT_PROJECT_AND_RECONNECT';
  }
  return '';
}

async function persistPipedreamEnvironment(env, contextOwner, stored, environment) {
  const normalized = environment === 'production' ? 'production' : 'development';
  if (configuredPipedreamEnvironment(stored) === normalized) return false;
  const vaults = createD1OAuthVaults(env);
  await vaults.tokenVault.put({
    owner: contextOwner,
    connector_id: PIPEDREAM_CONFIG_ID,
    token_set: {
      ...stored,
      environment: normalized,
      updated_at: Date.now(),
    },
  });
  return true;
}

async function pipedreamStatus(env, contextOwner) {
  const stored = await pipedreamStoredConfig(env, contextOwner).catch(() => null);
  return {
    provider: 'pipedream',
    configured: Boolean(stored?.project_id && stored?.client_id && stored?.client_secret),
    stored_securely: true,
    project_id: clean(stored?.project_id, 300) || null,
    client_id_present: Boolean(clean(stored?.client_id, 1000)),
    client_secret_present: Boolean(clean(stored?.client_secret, 2000)),
    environment: configuredPipedreamEnvironment(stored),
    external_user_id: contextOwner,
    supported_apps: [...PIPEDREAM_ALLOWED_APPS],
  };
}

async function savePipedreamConfig(env, contextOwner, body) {
  const projectId = clean(body.project_id, 300);
  const clientId = clean(body.client_id, 1000);
  const clientSecret = clean(body.client_secret, 2000);
  // Pipedream Free provides Connect in development only. Prevent a paid
  // environment selection from silently becoming a billed dependency.
  // Previously connected paid accounts remain readable until explicitly
  // reconfigured; new paid configurations require the owner's dedicated opt-in.
  const environment = body.environment === 'production' ? 'production' : 'development';
  if (environment === 'production' && String(env?.MEL_ALLOW_PAID_PROVIDERS || '').toLowerCase() !== 'true') {
    const error = new Error('PAID_PROVIDER_DISABLED_FREE_ONLY');
    error.code = 'PAID_PROVIDER_DISABLED_FREE_ONLY';
    error.status = 409;
    throw error;
  }
  if (!/^proj_[A-Za-z0-9_-]+$/.test(projectId) || !clientId || !clientSecret) {
    const error = new Error('PIPEDREAM_CONFIGURATION_INVALID');
    error.code = 'PIPEDREAM_CONFIGURATION_INVALID';
    error.status = 400;
    throw error;
  }
  const vaults = createD1OAuthVaults(env);
  await vaults.tokenVault.put({
    owner: contextOwner,
    connector_id: PIPEDREAM_CONFIG_ID,
    token_set: {
      kind: 'pipedream-connect-credentials',
      project_id: projectId,
      client_id: clientId,
      client_secret: clientSecret,
      environment,
      updated_at: Date.now(),
    },
  });
  return pipedreamStatus(env, contextOwner);
}

async function pipedreamJson(fetcher, url, init, code) {
  let response;
  // The client-credentials grant does not mutate linked accounts. Retry only
  // transient gateway responses from this endpoint; never retry invalid
  // credentials, account operations, or an explicitly aborted request.
  const retryTokenGateway = url === 'https://api.pipedream.com/v1/oauth/token'
    && init?.method === 'POST';
  for (let attempt = 0; attempt < (retryTokenGateway ? 3 : 1); attempt += 1) {
    try {
      response = await fetcher(url, {
        ...init,
        redirect: 'manual',
        signal: init?.signal || AbortSignal.timeout(12_000),
      });
    } catch {
      const error = new Error(code);
      error.code = code;
      error.status = 503;
      throw error;
    }
    if (!retryTokenGateway || ![502, 503, 504].includes(response.status)
      || attempt === 2 || init?.signal?.aborted) break;
    // Do not expose or log gateway HTML; release the body before retrying.
    await response.body?.cancel?.().catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
  }
  const responseText = await response.text().catch(() => '');
  const upstreamContentType = clean(response.headers?.get?.('content-type'), 120) || '';
  const upstreamRequestId = clean(
    response.headers?.get?.('x-request-id') || response.headers?.get?.('cf-ray'),
    160,
  ) || '';
  let body = {};
  let invalidJson = false;
  if (responseText) {
    try { body = JSON.parse(responseText); }
    catch { invalidJson = true; }
  }
  if (invalidJson) {
    // Never return or log an upstream HTML/error body: it may contain private
    // provider details. Preserve only bounded transport metadata so a gateway
    // failure can be distinguished from invalid OAuth credentials.
    const error = new Error(code + '_INVALID_RESPONSE');
    error.code = code + '_INVALID_RESPONSE';
    error.status = 502;
    error.upstream_status = Number(response.status) || null;
    if (upstreamContentType) error.upstream_content_type = upstreamContentType;
    if (upstreamRequestId) error.upstream_request_id = upstreamRequestId;
    error.upstream_response_format = 'non_json';
    throw error;
  }
  if (!response.ok) {
    const error = new Error(code);
    error.code = code;
    error.status = response.status === 401 || response.status === 403 ? 409 : 502;
    error.upstream_status = Number(response.status) || null;
    if (upstreamContentType) error.upstream_content_type = upstreamContentType;
    if (upstreamRequestId) error.upstream_request_id = upstreamRequestId;
    const upstreamCode = clean(body?.code || body?.error?.code || body?.error, 160);
    const upstreamMessage = clean(body?.message || body?.error?.message, 240);
    if (upstreamCode) error.upstream_code = upstreamCode;
    if (upstreamMessage) error.upstream_message = upstreamMessage;
    // Token endpoint credential rejection is not a linked-account consent or
    // environment mismatch. Do not retry it or encourage reconnecting users.
    if (code === 'PIPEDREAM_AUTH_FAILED' && response.status === 401 &&
        String(upstreamCode || '').toLowerCase() === 'invalid_client') {
      error.action_required = 'RECONFIGURE_PIPEDREAM_CLIENT_CREDENTIALS';
      delete error.upstream_message;
    }
    throw error;
  }
  return body;
}

export async function pipedreamAccessToken(config, options = {}) {
  const fetcher = options.fetcher || fetch;
  const environment = configuredPipedreamEnvironment(config);
  const body = await pipedreamJson(fetcher, 'https://api.pipedream.com/v1/oauth/token', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-pd-environment': environment,
    },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: clean(config?.client_id, 1000),
      client_secret: clean(config?.client_secret, 2000),
    }),
    signal: options.signal,
  }, 'PIPEDREAM_AUTH_FAILED');
  const accessToken = clean(body?.access_token, 10000);
  if (!accessToken) {
    const error = new Error('PIPEDREAM_ACCESS_TOKEN_MISSING');
    error.code = 'PIPEDREAM_ACCESS_TOKEN_MISSING';
    error.status = 502;
    throw error;
  }
  return accessToken;
}

export async function testPipedreamCredentials(config, options = {}) {
  const fetcher = options.fetcher || fetch;
  const token = await pipedreamAccessToken(config, { fetcher, signal: options.signal });
  const projectId = clean(config?.project_id, 300);
  const configuredEnvironment = configuredPipedreamEnvironment(config);
  let lastError = null;

  for (const environment of pipedreamEnvironmentCandidates(config)) {
    try {
      const checks = {};
      for (const app of ['microsoft_outlook', 'microsoft_onedrive']) {
        const url = 'https://api.pipedream.com/v1/connect/' + encodeURIComponent(projectId)
          + '/components?app=' + encodeURIComponent(app) + '&component_type=action';
        const body = await pipedreamJson(fetcher, url, {
          method: 'GET',
          headers: {
            authorization: 'Bearer ' + token,
            accept: 'application/json',
            'x-pd-environment': environment,
          },
          signal: options.signal,
        }, 'PIPEDREAM_PROJECT_TEST_FAILED');
        const components = Array.isArray(body?.data) ? body.data
          : Array.isArray(body?.components) ? body.components
            : Array.isArray(body) ? body : [];
        checks[app] = { reachable: true, component_count: components.length };
      }
      return {
        ok: true,
        provider: 'pipedream',
        authenticated: true,
        project_id: projectId,
        configured_environment: configuredEnvironment,
        environment,
        environment_fallback_used: environment !== configuredEnvironment,
        apps: checks,
      };
    } catch (error) {
      lastError = error;
      if (!canFallbackPipedreamEnvironment(error, environment)) {
        const actionRequired = classifyPipedreamUpstreamAction(error, environment);
        if (actionRequired) error.action_required = actionRequired;
        throw error;
      }
    }
  }
  if (lastError) {
    const actionRequired = classifyPipedreamUpstreamAction(lastError, 'development');
    if (actionRequired) lastError.action_required = actionRequired;
    throw lastError;
  }
  throw Object.assign(new Error('PIPEDREAM_PROJECT_TEST_FAILED'), { code: 'PIPEDREAM_PROJECT_TEST_FAILED', status: 502 });
}

async function createPipedreamUserToken(stored, contextOwner, requestUrl, signal, app = '') {
  const configuredEnvironment = configuredPipedreamEnvironment(stored);
  const accessToken = await pipedreamAccessToken(stored, { signal });
  const success = new URL('/professor', requestUrl.origin);
  success.searchParams.set('view', 'connections');
  success.searchParams.set('pd', 'connected');
  if (app) success.searchParams.set('app', app);
  const failure = new URL('/professor', requestUrl.origin);
  failure.searchParams.set('view', 'connections');
  failure.searchParams.set('pd', 'error');
  if (app) failure.searchParams.set('app', app);

  let lastError = null;
  for (const environment of pipedreamEnvironmentCandidates(stored)) {
    try {
      const tokenBody = await pipedreamJson(fetch, 'https://api.pipedream.com/v1/connect/' + encodeURIComponent(stored.project_id) + '/tokens', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + accessToken,
          'content-type': 'application/json',
          accept: 'application/json',
          'x-pd-environment': environment,
        },
        body: JSON.stringify({
          external_user_id: contextOwner,
          external_id: contextOwner,
          // Post-restoration Connect tokens require an explicit frontend scope.
          // Account linking needs account write; keep action/proxy/admin scopes server-side.
          scope: 'connect:accounts:write',
          expires_in: 3600,
          allowed_origins: [requestUrl.origin],
          success_redirect_uri: success.toString(),
          error_redirect_uri: failure.toString(),
        }),
        signal,
      }, 'PIPEDREAM_CONNECT_TOKEN_FAILED');
      const connectToken = clean(tokenBody?.token, 1000);
      if (!connectToken) {
        const error = new Error('PIPEDREAM_CONNECT_TOKEN_MISSING');
        error.code = 'PIPEDREAM_CONNECT_TOKEN_MISSING';
        error.status = 502;
        throw error;
      }
      return {
        tokenBody,
        connectToken,
        configured_environment: configuredEnvironment,
        environment,
        environment_fallback_used: environment !== configuredEnvironment,
      };
    } catch (error) {
      lastError = error;
      if (!canFallbackPipedreamEnvironment(error, environment)) throw error;
    }
  }
  throw lastError || Object.assign(new Error('PIPEDREAM_CONNECT_TOKEN_FAILED'), { code: 'PIPEDREAM_CONNECT_TOKEN_FAILED', status: 502 });
}

async function createPipedreamConnectLink(env, contextOwner, body, requestUrl, signal) {
  const stored = await pipedreamStoredConfig(env, contextOwner);
  if (!stored?.project_id || !stored?.client_id || !stored?.client_secret) {
    const error = new Error('PIPEDREAM_NOT_CONFIGURED');
    error.code = 'PIPEDREAM_NOT_CONFIGURED';
    error.status = 409;
    throw error;
  }
  const app = clean(body?.app, 120);
  if (!PIPEDREAM_ALLOWED_APPS.has(app)) {
    const error = new Error('PIPEDREAM_APP_UNSUPPORTED');
    error.code = 'PIPEDREAM_APP_UNSUPPORTED';
    error.status = 400;
    throw error;
  }
  const { tokenBody, environment, configured_environment, environment_fallback_used } = await createPipedreamUserToken(stored, contextOwner, requestUrl, signal, app);
  if (environment_fallback_used) await persistPipedreamEnvironment(env, contextOwner, stored, environment);
  const rawLink = clean(tokenBody?.connect_link_url || tokenBody?.connectLinkUrl, 4000);
  if (!rawLink) {
    const error = new Error('PIPEDREAM_CONNECT_LINK_MISSING');
    error.code = 'PIPEDREAM_CONNECT_LINK_MISSING';
    error.status = 502;
    throw error;
  }
  let link;
  try {
    link = new URL(rawLink);
  } catch {
    const error = new Error('PIPEDREAM_CONNECT_LINK_INVALID');
    error.code = 'PIPEDREAM_CONNECT_LINK_INVALID';
    error.status = 502;
    throw error;
  }
  link.searchParams.set('app', app);
  return {
    ok: true,
    provider: 'pipedream',
    app,
    connect_link_url: link.toString(),
    configured_environment,
    environment,
    environment_fallback_used,
    expires_at: clean(tokenBody?.expires_at || tokenBody?.expiresAt, 200) || null,
  };
}

export async function pipedreamAccountStatus(config, contextOwner, options = {}) {
  const fetcher = options.fetcher || fetch;
  const configuredEnvironment = configuredPipedreamEnvironment(config);
  const projectId = clean(config?.project_id, 300);
  const accessToken = clean(options.accessToken, 10000)
    || await pipedreamAccessToken(config, { fetcher, signal: options.signal });
  const params = new URLSearchParams({ external_user_id: contextOwner, limit: '100' });
  let lastError = null;

  for (const environment of pipedreamEnvironmentCandidates(config)) {
    try {
      const body = await pipedreamJson(
        fetcher,
        'https://api.pipedream.com/v1/connect/' + encodeURIComponent(projectId) + '/accounts?' + params.toString(),
        {
          method: 'GET',
          headers: {
            authorization: 'Bearer ' + accessToken,
            accept: 'application/json',
            'x-pd-environment': environment,
          },
          signal: options.signal,
        },
        'PIPEDREAM_ACCOUNTS_FAILED',
      );
      const rows = Array.isArray(body?.data) ? body.data
        : Array.isArray(body?.accounts) ? body.accounts
          : Array.isArray(body) ? body : [];
      const accounts = rows.map(row => ({
        id: clean(row?.id, 300),
        app: clean(row?.app?.name_slug || row?.app?.nameSlug || row?.app, 160),
        name: clean(row?.name || row?.external_id, 300),
        healthy: pipedreamAccountHealthy(row),
      })).filter(row => row.id && row.app);
      return {
        ok: true,
        provider: 'pipedream',
        project_id: projectId,
        configured_environment: configuredEnvironment,
        environment,
        environment_fallback_used: environment !== configuredEnvironment,
        accounts,
        connected_apps: [...new Set(accounts.filter(row => row.healthy).map(row => row.app))],
      };
    } catch (error) {
      lastError = error;
      if (!canFallbackPipedreamEnvironment(error, environment, 'accounts')) {
        const actionRequired = classifyPipedreamUpstreamAction(error, environment);
        if (actionRequired) error.action_required = actionRequired;
        throw error;
      }
    }
  }
  if (lastError) {
    const actionRequired = classifyPipedreamUpstreamAction(lastError, 'development');
    if (actionRequired) lastError.action_required = actionRequired;
    throw lastError;
  }
  throw Object.assign(new Error('PIPEDREAM_ACCOUNTS_FAILED'), { code: 'PIPEDREAM_ACCOUNTS_FAILED', status: 502 });
}

async function pipedreamAccounts(env, contextOwner, requestUrl, signal) {
  const stored = await pipedreamStoredConfig(env, contextOwner);
  if (!stored?.project_id || !stored?.client_id || !stored?.client_secret) {
    const error = new Error('PIPEDREAM_NOT_CONFIGURED');
    error.code = 'PIPEDREAM_NOT_CONFIGURED';
    error.status = 409;
    throw error;
  }
  try {
    const result = await pipedreamAccountStatus(stored, contextOwner, { signal });
    if (result.environment_fallback_used) await persistPipedreamEnvironment(env, contextOwner, stored, result.environment);
    return result;
  } catch (error) {
    if (error?.code !== 'PIPEDREAM_ACCOUNTS_FAILED') throw error;
    const configuredEnvironment = configuredPipedreamEnvironment(stored);
    const actionRequired = clean(error?.action_required || classifyPipedreamUpstreamAction(error, configuredEnvironment), 160) || null;
    return {
      ok: true,
      provider: 'pipedream',
      project_id: clean(stored.project_id, 300),
      accounts: [],
      connected_apps: [],
      account_status_available: false,
      account_status_degraded: true,
      authenticated: true,
      configured_environment: configuredEnvironment,
      environment: configuredEnvironment,
      environment_fallback_used: false,
      reconnect_required: actionRequired === 'RECONNECT_PIPEDREAM_DEVELOPMENT',
      action_required: actionRequired,
      upstream_status: Number(error?.upstream_status) || null,
      upstream_code: clean(error?.upstream_code, 160) || null,
      upstream_message: clean(error?.upstream_message, 240) || null,
      connect_link_supported: true,
      actions_supported: true,
      proxy_supported: true,
    };
  }
}

export async function testPipedreamGoogleTasksRead(config, contextOwner, options = {}) {
  const fetcher = options.fetcher || fetch;
  const projectId = clean(config?.project_id, 300);
  const accessToken = await pipedreamAccessToken(config, { fetcher, signal: options.signal });
  const accounts = await pipedreamAccountStatus(config, contextOwner, {
    fetcher, accessToken,
    signal: options.signal,
  });
  const environment = accounts.environment || configuredPipedreamEnvironment(config);
  const account = accounts.accounts.find(row => row.app === 'google_tasks' && row.healthy === true);
  if (!account?.id) {
    const error = new Error('PIPEDREAM_GOOGLE_TASKS_ACCOUNT_REQUIRED');
    error.code = 'PIPEDREAM_GOOGLE_TASKS_ACCOUNT_REQUIRED';
    error.status = 409;
    throw error;
  }

  const actionId = 'google_tasks-list-task-lists';
  let transport = 'action';
  try {
    const actionResult = await pipedreamJson(fetcher, 'https://api.pipedream.com/v1/connect/' + encodeURIComponent(projectId) + '/actions/run', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + accessToken,
        'content-type': 'application/json',
        accept: 'application/json',
        'x-pd-environment': environment,
      },
      body: JSON.stringify({
        external_user_id: contextOwner,
        id: actionId,
        configured_props: {
          app: { authProvisionId: account.id },
          maxResults: 1,
        },
      }),
      signal: options.signal,
    }, 'PIPEDREAM_GOOGLE_TASKS_READ_FAILED');
    if (actionResult?.ok === false || actionResult?.error || !Array.isArray(actionResult?.exports?.taskLists)) {
      throw Object.assign(new Error('PIPEDREAM_GOOGLE_TASKS_ACTION_UNPROVEN'), { code: 'PIPEDREAM_GOOGLE_TASKS_ACTION_UNPROVEN', status: 502 });
    }
  } catch {
    options.signal?.throwIfAborted();
    // The pre-built action can temporarily reject a healthy managed account
    // even though the Connect API proxy can still authenticate it. Prove a
    // real read-only Google Tasks request through the same linked account.
    const target = 'https://www.googleapis.com/tasks/v1/users/@me/lists?maxResults=1';
    const params = new URLSearchParams({
      external_user_id: contextOwner,
      account_id: account.id,
    });
    const proxyResult = await pipedreamJson(
      fetcher,
      'https://api.pipedream.com/v1/connect/' + encodeURIComponent(projectId)
        + '/proxy/' + b64UrlUtf8(target) + '?' + params.toString(),
      {
        method: 'GET',
        headers: {
          authorization: 'Bearer ' + accessToken,
          accept: 'application/json',
          'x-pd-environment': environment,
        },
        signal: options.signal,
      },
      'PIPEDREAM_GOOGLE_TASKS_PROXY_READ_FAILED',
    );
    if (proxyResult?.ok === false || proxyResult?.error || (!Array.isArray(proxyResult?.items)
        && !(proxyResult?.kind === 'tasks#taskLists' && proxyResult?.items == null))) {
      throw Object.assign(new Error('PIPEDREAM_GOOGLE_TASKS_PROXY_UNPROVEN'), { code: 'PIPEDREAM_GOOGLE_TASKS_PROXY_UNPROVEN', status: 502 });
    }
    transport = 'proxy';
  }

  return {
    ok: true,
    provider: 'pipedream',
    app: 'google_tasks',
    action_id: actionId,
    transport,
    live_action: transport === 'action',
    live_proxy: transport === 'proxy',
    read_only: true,
    account_connected: true,
    configured_environment: accounts.configured_environment,
    environment,
    environment_fallback_used: accounts.environment_fallback_used === true,
    private_content_returned: false,
  };
}

// Fixed, read-only targets; a caller cannot supply a URL or broaden the query.
const PIPEDREAM_READ_PROBES = Object.freeze({
  microsoft_outlook_read: { app: 'microsoft_outlook', target: 'https://graph.microsoft.com/v1.0/me/messages?$top=1&$select=id', resultKey: 'value' },
  microsoft_onedrive_read: { app: 'microsoft_onedrive', target: 'https://graph.microsoft.com/v1.0/me/drive/root/children?$top=1&$select=id', resultKey: 'value' },
  google_calendar_read: { app: 'google_calendar', target: 'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1&fields=items(id)', resultKey: 'items' },
});

export async function testPipedreamLinkedRead(config, contextOwner, probe, options = {}) {
  const spec = Object.hasOwn(PIPEDREAM_READ_PROBES, probe) ? PIPEDREAM_READ_PROBES[probe] : null;
  if (!spec) throw Object.assign(new Error('PIPEDREAM_READ_PROBE_UNSUPPORTED'), { code: 'PIPEDREAM_READ_PROBE_UNSUPPORTED', status: 400 });
  const fetcher = options.fetcher || fetch;
  const token = await pipedreamAccessToken(config, { fetcher, signal: options.signal });
  const inventory = await pipedreamAccountStatus(config, contextOwner, { fetcher, accessToken: token, signal: options.signal });
  const account = inventory.accounts.find(row => row.app === spec.app && row.healthy === true);
  if (!account?.id) throw Object.assign(new Error('PIPEDREAM_READ_ACCOUNT_REQUIRED'), { code: 'PIPEDREAM_READ_ACCOUNT_REQUIRED', status: 409 });
  const params = new URLSearchParams({ external_user_id: contextOwner, account_id: account.id });
  const result = await pipedreamJson(fetcher, 'https://api.pipedream.com/v1/connect/' + encodeURIComponent(config.project_id)
    + '/proxy/' + b64UrlUtf8(spec.target) + '?' + params.toString(), {
      method: 'GET',
      headers: { authorization: 'Bearer ' + token, accept: 'application/json', 'x-pd-environment': inventory.environment },
      signal: options.signal,
    }, 'PIPEDREAM_LINKED_READ_FAILED');
  if (result?.ok === false || result?.error || !Array.isArray(result?.[spec.resultKey])) throw Object.assign(new Error('PIPEDREAM_READ_RESPONSE_UNPROVEN'), { code: 'PIPEDREAM_READ_RESPONSE_UNPROVEN', status: 502 });
  return { ok: true, provider: 'pipedream', app: spec.app, live_probe: true, live_proxy: true,
    read_only: true, private_content_returned: false, environment: inventory.environment,
    configured_environment: inventory.configured_environment, environment_fallback_used: inventory.environment_fallback_used === true };
}

async function saveOAuthApp(env, provider, contextOwner, body) {
  const clientId = clean(body.client_id, 1000);
  const clientSecret = clean(body.client_secret, 2000);
  if (!clientId || !clientSecret) {
    const error = new Error('OAUTH_APP_CREDENTIALS_REQUIRED');
    error.code = 'OAUTH_APP_CREDENTIALS_REQUIRED';
    error.status = 400;
    throw error;
  }
  const cfg = appKey(provider);
  const vaults = createD1OAuthVaults(env);
  await vaults.tokenVault.put({
    owner: contextOwner,
    connector_id: cfg.id,
    token_set: {
      kind: 'oauth-app-credentials',
      provider,
      client_id: clientId,
      client_secret: clientSecret,
      updated_at: Date.now(),
    },
  });
  return oauthStatus(env, provider, contextOwner);
}

async function bodyObject(request) {
  if (!(request.headers.get('content-type') || '').includes('application/json')) return {};
  const value = await request.json().catch(() => ({}));
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export async function maybeHandleConnectionSettingsApi(request, env = {}, url = new URL(request.url)) {
  const match = url.pathname.match(/^\/api\/gen2\/connections\/(google|microsoft|yahoo|yahoo-imap|vercel|pipedream)\/(status|save|test|link|accounts)$/);
  if (!match) return null;
  const provider = match[1];
  const action = match[2];

  // Owner zero-cost policy: never make a paid Vercel request from MEL.
  if (provider === 'vercel') return json({ ok: false, code: 'PAID_PROVIDER_DISABLED_FREE_ONLY' }, 409);
  if (!PROVIDERS.has(provider)) return json({ ok: false, code: 'CONNECTION_PROVIDER_UNSUPPORTED' }, 404);
  const contextOwner = owner(env);

  try {
    if (action === 'status') {
      if (request.method !== 'GET') return json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
      const result = provider === 'yahoo-imap'
        ? await yahooDirectStatus(env, contextOwner)
        : provider === 'pipedream'
          ? await pipedreamStatus(env, contextOwner)
          : await oauthStatus(env, provider, contextOwner);
      return json({ ok: true, ...result });
    }

    if (action === 'save') {
      if (request.method !== 'POST') return json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
      const body = await bodyObject(request);
      const result = provider === 'yahoo-imap'
        ? await saveYahooDirect(env, contextOwner, body)
        : provider === 'pipedream'
          ? await savePipedreamConfig(env, contextOwner, body)
          : await saveOAuthApp(env, provider, contextOwner, body);
      return json({ ok: true, ...result });
    }

    if (action === 'link') {
      if (request.method !== 'POST') return json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
      if (provider !== 'pipedream') return json({ ok: false, code: 'CONNECTION_ACTION_UNSUPPORTED' }, 404);
      const body = await bodyObject(request);
      return json(await createPipedreamConnectLink(env, contextOwner, body, url, request.signal));
    }

    if (action === 'accounts') {
      if (request.method !== 'GET') return json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
      if (provider !== 'pipedream') return json({ ok: false, code: 'CONNECTION_ACTION_UNSUPPORTED' }, 404);
      return json(await pipedreamAccounts(env, contextOwner, url, request.signal));
    }

    if (action === 'test') {
      if (request.method !== 'POST') return json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
      if (provider === 'yahoo-imap') {
        const vaults = createD1OAuthVaults(env);
        const stored = await vaults.tokenVault.get({ owner: contextOwner, connector_id: 'yahoo-imap-smtp' });
        if (!stored) return json({ ok: false, code: 'YAHOO_IMAP_NOT_CONFIGURED' }, 409);
        const result = await probeYahooDirect(stored);
        if (Number(stored.smtp_port) !== result.smtp_port || stored.smtp_security !== result.smtp_security) {
          await vaults.tokenVault.put({
            owner: contextOwner,
            connector_id: 'yahoo-imap-smtp',
            token_set: {
              ...stored,
              smtp_port: result.smtp_port,
              smtp_security: result.smtp_security,
              updated_at: Date.now(),
            },
          });
        }
        return json({ ok: true, provider, imap: result.imap, smtp: result.smtp, persistent: true, smtp_fallback: result.smtp_port === 587 });
      }
      if (provider === 'pipedream') {
        const stored = await pipedreamStoredConfig(env, contextOwner);
        if (!stored) return json({ ok: false, code: 'PIPEDREAM_NOT_CONFIGURED' }, 409);
        const body = await bodyObject(request);
        if (clean(body?.probe, 120) === 'google_tasks_read') {
          const result = await testPipedreamGoogleTasksRead(stored, contextOwner, { signal: request.signal });
          if (result.environment_fallback_used) await persistPipedreamEnvironment(env, contextOwner, stored, result.environment);
          return json(result);
        }
        if (Object.hasOwn(PIPEDREAM_READ_PROBES, clean(body?.probe, 120))) {
          if (configuredPipedreamEnvironment(stored) === 'production' &&
              String(env?.MEL_ALLOW_PAID_PROVIDERS || '').toLowerCase() !== 'true') {
            return json({ ok:false, code:'PAID_PROVIDER_DISABLED_FREE_ONLY' }, 409);
          }
          const result = await testPipedreamLinkedRead(stored, contextOwner, clean(body.probe, 120), { signal: request.signal });
          if (result.environment_fallback_used) await persistPipedreamEnvironment(env, contextOwner, stored, result.environment);
          return json(result);
        }
        if (body?.probe != null && body.probe !== '') {
          return json({ ok:false, code:'PIPEDREAM_READ_PROBE_UNSUPPORTED' }, 400);
        }
        const result = await testPipedreamCredentials(stored, { signal: request.signal });
        if (result.environment_fallback_used) await persistPipedreamEnvironment(env, contextOwner, stored, result.environment);
        return json(result);
      }
      const body = await bodyObject(request);
      const connectorId = clean(body.connector_id, 160);
      if (!PROVIDER_CONNECTORS[provider]?.includes(connectorId)) return json({ ok: false, code: 'CONNECTION_CONNECTOR_UNSUPPORTED' }, 404);
      return json(await testOAuthConnector(env, provider, connectorId, contextOwner, request.signal));
    }

    return json({ ok: false, code: 'NOT_FOUND' }, 404);
  } catch (error) {
    const code=clean(error?.code || 'CONNECTION_OPERATION_FAILED',160);
    const inferredAction = code==='OAUTH_VAULT_LEGACY_KEY_UNAVAILABLE_RECONNECT_REQUIRED'
      ? (provider==='google' ? 'RECONNECT_GOOGLE' : provider==='microsoft' ? 'RECONNECT_MICROSOFT' : provider==='yahoo' ? 'RECONNECT_YAHOO' : 'RECONNECT_CONNECTION')
      : '';
    return json({
      ok: false,
      error: clean(error?.code || error?.message || 'CONNECTION_OPERATION_FAILED', 160),
      code,
      ...(Number.isFinite(Number(error?.upstream_status)) ? { upstream_status: Number(error.upstream_status) } : {}),
      ...(clean(error?.upstream_code, 160) ? { upstream_code: clean(error.upstream_code, 160) } : {}),
      ...(clean(error?.upstream_message, 240) ? { upstream_message: clean(error.upstream_message, 240) } : {}),
      ...(clean(error?.upstream_content_type, 120) ? { upstream_content_type: clean(error.upstream_content_type, 120) } : {}),
      ...(clean(error?.upstream_request_id, 160) ? { upstream_request_id: clean(error.upstream_request_id, 160) } : {}),
      ...(clean(error?.upstream_response_format, 40) ? { upstream_response_format: clean(error.upstream_response_format, 40) } : {}),
      ...(clean(error?.action_required || inferredAction, 160) ? { action_required: clean(error?.action_required || inferredAction, 160) } : {}),
    }, Number(error?.status) || 500);
  }
}
