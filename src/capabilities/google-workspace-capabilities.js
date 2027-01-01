import { fetchWithoutRedirect } from '../core/fetch-without-redirect.js';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GMAIL_SEARCH_METADATA_MAX = 10;
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const TASKS_API = 'https://tasks.googleapis.com/tasks/v1';
const MAX_LIST = 50;

function error(code, status = 502) {
  const err = new Error(code);
  err.code = code;
  err.status = status;
  return err;
}

function responseError(code, method = 'GET') {
  return Object.assign(error(code + '_INVALID_RESPONSE'), {
    retryable: method === 'GET', action_may_have_run: method !== 'GET',
  });
}

function resourceReceipt(body, code, method = 'GET', expectedId = null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || typeof body.id !== 'string' || !body.id.trim()
      || (expectedId !== null && body.id !== expectedId)) {
    throw responseError(code, method);
  }
  return body.id;
}

function text(value, code, max = 4000, { required = true } = {}) {
  const normalized = String(value ?? '').trim();
  if (required && !normalized) throw error(code, 400);
  if (normalized.length > max) throw error(code, 400);
  return normalized;
}

function listLimit(value, fallback = 20) {
  const n = Number(value);
  return Number.isInteger(n) ? Math.max(1, Math.min(MAX_LIST, n)) : fallback;
}

function planningPage(body, limit, code) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || (Object.hasOwn(body, 'items') && !Array.isArray(body.items))
      || (Object.hasOwn(body, 'nextPageToken') && typeof body.nextPageToken !== 'string')) {
    throw error(code + '_INVALID_RESPONSE');
  }
  const items = body.items || [];
  const page = items.slice(0, limit);
  if (page.some(item => !item || typeof item !== 'object' || Array.isArray(item)
      || typeof item.id !== 'string' || !item.id.trim())) {
    throw error(code + '_INVALID_RESPONSE');
  }
  return { page, hasMore: items.length > limit || Boolean(body.nextPageToken?.trim()), nextPageToken: body.nextPageToken || '' };
}

function fixedTokenResolver(env = {}) {
  return async connectorId => {
    const keys = {
      gmail: 'GMAIL_ACCESS_TOKEN',
      'google-calendar': 'GOOGLE_CALENDAR_ACCESS_TOKEN',
      'google-tasks': 'GOOGLE_TASKS_ACCESS_TOKEN',
    };
    return String(env[keys[connectorId]] || '').trim();
  };
}

function encodePath(value, code, max = 300) {
  const v = text(value, code, max);
  if (v.includes('/') || v.includes('..')) throw error(code, 400);
  return encodeURIComponent(v);
}

function query(params = {}) {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    out.set(key, String(value));
  }
  return out.toString();
}

async function requestJson(fetchImpl, token, url, { method = 'GET', body, code = 'GOOGLE_REQUEST_FAILED', signal } = {}) {
  if (!token) throw error(code.replace(/_FAILED$/, '') + '_AUTH_REQUIRED', 503);
  let response;
  try {
    response = await fetchWithoutRedirect(fetchImpl, url, {
      method,
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal || AbortSignal.timeout(10000),
    });
  } catch (cause) {
    const kind = String(cause?.name || '');
    // MEL-CHAT-08: a timeout on a non-GET call is not a failure to retry
    // blindly — the write may already have been applied upstream.
    throw Object.assign(
      error(code + (kind === 'TimeoutError' || kind === 'AbortError' ? '_TIMEOUT' : '_NETWORK'), 503),
      { retryable: method === 'GET', action_may_have_run: method !== 'GET' });
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel?.();
    throw error(code + '_AUTH', 403);
  }
  if (response.status === 429) {
    await response.body?.cancel?.();
    // Quota refused the call outright: nothing ran, so this one is safe to retry.
    throw Object.assign(error(code + '_RATE_LIMITED', 503), { retryable: true, action_may_have_run: false });
  }
  if (!response.ok) {
    await response.body?.cancel?.();
    const status = response.status >= 400 && response.status < 600 ? response.status : 502;
    const failure = error(code, status);
    // A server error or request timeout can arrive after an upstream write.
    // Do not retry or select another transport when the outcome is uncertain.
    if (method !== 'GET' && (status >= 500 || status === 408)) {
      Object.assign(failure, { retryable: false, action_may_have_run: true });
    }
    throw failure;
  }
  if (response.status === 204) return {};
  try {
    const raw = await response.text();
    if (!raw.trim()) return {};
    return JSON.parse(raw);
  } catch { throw responseError(code, method); }
}

function safeEmail(value) {
  const email = text(value, 'GMAIL_EMAIL_INVALID', 320);
  if (/[\r\n]/.test(email) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw error('GMAIL_EMAIL_INVALID', 400);
  return email;
}

function safeEmails(values, max = 20) {
  if (!Array.isArray(values) || values.length < 1 || values.length > max) throw error('GMAIL_RECIPIENTS_INVALID', 400);
  return [...new Set(values.map(safeEmail))];
}

function optionalEmails(values, max = 20) {
  if (values == null) return [];
  if (!Array.isArray(values) || values.length > max) throw error('GMAIL_RECIPIENTS_INVALID', 400);
  return [...new Set(values.map(safeEmail))];
}

function header(value, code, max) {
  const v = text(value, code, max);
  if (/[\r\n]/.test(v)) throw error(code, 400);
  return v;
}

function base64UrlUtf8(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

function mimeMessage(input) {
  const to = safeEmails(input.to);
  const cc = optionalEmails(input.cc);
  const bcc = optionalEmails(input.bcc);
  const subject = header(input.subject, 'GMAIL_SUBJECT_INVALID', 998);
  const body = String(input.body ?? '');
  if (!body.trim() || body.length > 100000) throw error('GMAIL_BODY_INVALID', 400);
  const lines = [
    'To: ' + to.join(', '),
    ...(cc.length ? ['Cc: ' + cc.join(', ')] : []),
    ...(bcc.length ? ['Bcc: ' + bcc.join(', ')] : []),
    'Subject: ' + subject,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    body,
  ];
  return base64UrlUtf8(lines.join('\r\n'));
}

function calendarEvent(input, { partial = false } = {}) {
  const event = {};
  if (!partial || input.summary !== undefined) event.summary = text(input.summary, 'CALENDAR_SUMMARY_INVALID', 1000, { required: !partial });
  if (input.description !== undefined) event.description = text(input.description, 'CALENDAR_DESCRIPTION_INVALID', 12000, { required: false });
  if (input.location !== undefined) event.location = text(input.location, 'CALENDAR_LOCATION_INVALID', 1000, { required: false });
  if (!partial || input.start !== undefined) event.start = { dateTime: text(input.start, 'CALENDAR_START_INVALID', 80) };
  if (!partial || input.end !== undefined) event.end = { dateTime: text(input.end, 'CALENDAR_END_INVALID', 80) };
  if (input.timeZone) {
    const tz = text(input.timeZone, 'CALENDAR_TIMEZONE_INVALID', 100);
    if (event.start) event.start.timeZone = tz;
    if (event.end) event.end.timeZone = tz;
  }
  if (input.attendees !== undefined) {
    const attendees = optionalEmails(input.attendees, 50);
    event.attendees = attendees.map(email => ({ email }));
  }
  return event;
}

function taskBody(input, { partial = false } = {}) {
  const body = {};
  if (!partial || input.title !== undefined) body.title = text(input.title, 'TASK_TITLE_INVALID', 1024, { required: !partial });
  if (input.notes !== undefined) body.notes = text(input.notes, 'TASK_NOTES_INVALID', 8192, { required: false });
  if (input.due !== undefined) body.due = text(input.due, 'TASK_DUE_INVALID', 80, { required: false });
  if (input.status !== undefined) {
    const status = text(input.status, 'TASK_STATUS_INVALID', 32);
    if (!['needsAction', 'completed'].includes(status)) throw error('TASK_STATUS_INVALID', 400);
    body.status = status;
  }
  return body;
}

async function tokenFor(resolveAccessToken, connectorId, context) {
  const token = String(await resolveAccessToken(connectorId, context) || '').trim();
  if (!token) throw error(connectorId.toUpperCase().replaceAll('-', '_') + '_AUTH_REQUIRED', 503);
  return token;
}

function workspaceHealthcheck(resolveAccessToken, fetchImpl, env, connectorId, { protectedAction = false } = {}) {
  const owner = String(env?.MELITURGOS_USER || 'owner').trim() || 'owner';
  const probe = connectorId === 'gmail'
    ? GMAIL_API + '/profile'
    : connectorId === 'google-calendar'
      ? CALENDAR_API + '/calendars/primary'
      : TASKS_API + '/users/@me/lists?maxResults=1';
  const prefix = connectorId.toUpperCase().replaceAll('-', '_') + '_HEALTH';
  return async () => {
    try {
      const token = await tokenFor(resolveAccessToken, connectorId, { owner });
      await requestJson(fetchImpl, token, probe, { method: 'GET', code: prefix + '_FAILED' });
      return { status: protectedAction ? 'PROTECTED' : 'HEALTHY' };
    } catch (cause) {
      const code = String(cause?.code || cause?.message || prefix + '_FAILED').slice(0, 180);
      const http = Number(cause?.status || 0);
      const unavailable = http === 401 || http === 403 || /AUTH_REQUIRED|_AUTH$/.test(code);
      return { status: unavailable ? 'UNAVAILABLE' : 'DEGRADED', reason: code };
    }
  };
}

const objectOutput = { type: 'object', additionalProperties: true };

async function calendarRequest({
  resolveAccessToken,
  fetchImpl,
  pipedreamRuntime,
  env,
  context,
  url,
  method = 'GET',
  body,
  code,
  nativeOnly = false,
} = {}) {
  let nativeError = null;
  try {
    const token = await tokenFor(resolveAccessToken, 'google-calendar', context);
    const result = await requestJson(fetchImpl, token, url, {
      method,
      body,
      code,
      signal: context?.signal,
    });
    return { provider: 'google', body: result };
  } catch (error) {
    nativeError = error;
  }

  if (nativeOnly) throw nativeError;
  if (method !== 'GET' && nativeError?.action_may_have_run) throw nativeError;
  if (!pipedreamRuntime || typeof pipedreamRuntime.proxy !== 'function') throw nativeError;
  try {
    const proxied = await pipedreamRuntime.proxy({
      owner: context?.owner || env?.MELITURGOS_USER || 'owner',
      app: 'google_calendar',
      url,
      method,
      body,
      signal: context?.signal,
    });
    return { provider: 'pipedream', body: proxied?.body || {} };
  } catch (fallbackError) {
    const combined = error(code + '_ALL_PATHS_FAILED', 503);
    combined.native_code = String(nativeError?.code || nativeError?.message || 'CALENDAR_NATIVE_FAILED').slice(0, 160);
    combined.fallback_code = String(fallbackError?.code || fallbackError?.message || 'CALENDAR_PIPEDREAM_FAILED').slice(0, 160);
    throw combined;
  }
}

function calendarHealthcheck(resolveAccessToken, fetchImpl, env, pipedreamRuntime, { protectedAction = false } = {}) {
  const owner = String(env?.MELITURGOS_USER || 'owner').trim() || 'owner';
  const probe = CALENDAR_API + '/calendars/primary';
  return async () => {
    try {
      const token = await tokenFor(resolveAccessToken, 'google-calendar', { owner });
      await requestJson(fetchImpl, token, probe, { method: 'GET', code: 'GOOGLE_CALENDAR_HEALTH_FAILED' });
      return { status: protectedAction ? 'PROTECTED' : 'HEALTHY', transport: 'google' };
    } catch (nativeError) {
      if (!pipedreamRuntime || typeof pipedreamRuntime.proxy !== 'function') {
        const code = String(nativeError?.code || nativeError?.message || 'GOOGLE_CALENDAR_HEALTH_FAILED').slice(0, 180);
        return { status: 'UNAVAILABLE', reason: code };
      }
      try {
        await pipedreamRuntime.proxy({
          owner,
          app: 'google_calendar',
          url: probe,
          method: 'GET',
        });
        return {
          status: protectedAction ? 'PROTECTED' : 'HEALTHY',
          transport: 'pipedream',
          native_reason: String(nativeError?.code || nativeError?.message || '').slice(0, 160),
        };
      } catch (fallbackError) {
        return {
          status: 'UNAVAILABLE',
          reason: String(fallbackError?.code || fallbackError?.message || 'GOOGLE_CALENDAR_ALL_PATHS_FAILED').slice(0, 180),
        };
      }
    }
  };
}

async function tasksRequest({
  resolveAccessToken,
  fetchImpl,
  pipedreamRuntime,
  env,
  context,
  url,
  method = 'GET',
  body,
  code,
  nativeOnly = false,
} = {}) {
  let nativeError = null;
  try {
    const token = await tokenFor(resolveAccessToken, 'google-tasks', context);
    const result = await requestJson(fetchImpl, token, url, {
      method,
      body,
      code,
      signal: context?.signal,
    });
    return { provider: 'google', body: result };
  } catch (error) {
    nativeError = error;
  }

  if (nativeOnly) throw nativeError;
  if (method !== 'GET' && nativeError?.action_may_have_run) throw nativeError;
  if (!pipedreamRuntime || typeof pipedreamRuntime.proxy !== 'function') throw nativeError;
  try {
    const proxied = await pipedreamRuntime.proxy({
      owner: context?.owner || env?.MELITURGOS_USER || 'owner',
      app: 'google_tasks',
      url,
      method,
      body,
      signal: context?.signal,
    });
    return { provider: 'pipedream', body: proxied?.body || {} };
  } catch (fallbackError) {
    const combined = error(code + '_ALL_PATHS_FAILED', 503);
    combined.native_code = String(nativeError?.code || nativeError?.message || 'GOOGLE_TASKS_NATIVE_FAILED').slice(0, 160);
    combined.fallback_code = String(fallbackError?.code || fallbackError?.message || 'GOOGLE_TASKS_PIPEDREAM_FAILED').slice(0, 160);
    throw combined;
  }
}

function tasksHealthcheck(resolveAccessToken, fetchImpl, env, pipedreamRuntime, { protectedAction = false } = {}) {
  const owner = String(env?.MELITURGOS_USER || 'owner').trim() || 'owner';
  const probe = TASKS_API + '/users/@me/lists?maxResults=1';
  return async () => {
    try {
      const token = await tokenFor(resolveAccessToken, 'google-tasks', { owner });
      await requestJson(fetchImpl, token, probe, { method: 'GET', code: 'GOOGLE_TASKS_HEALTH_FAILED' });
      return { status: protectedAction ? 'PROTECTED' : 'HEALTHY', transport: 'google' };
    } catch (nativeError) {
      if (!pipedreamRuntime || typeof pipedreamRuntime.proxy !== 'function') {
        return {
          status: 'UNAVAILABLE',
          reason: String(nativeError?.code || nativeError?.message || 'GOOGLE_TASKS_HEALTH_FAILED').slice(0, 180),
        };
      }
      try {
        await pipedreamRuntime.proxy({
          owner,
          app: 'google_tasks',
          url: probe,
          method: 'GET',
        });
        return {
          status: protectedAction ? 'PROTECTED' : 'HEALTHY',
          transport: 'pipedream',
          native_reason: String(nativeError?.code || nativeError?.message || '').slice(0, 160),
        };
      } catch (fallbackError) {
        return {
          status: 'UNAVAILABLE',
          reason: String(fallbackError?.code || fallbackError?.message || 'GOOGLE_TASKS_ALL_PATHS_FAILED').slice(0, 180),
        };
      }
    }
  };
}


const GMAIL_TOKEN_CONNECTORS = ['gmail', 'google-calendar', 'google-drive', 'google-tasks'];

function gmailAuthFailure(cause) {
  const code = String(cause?.code || '');
  const http = Number(cause?.status || 0);
  return http === 401 || http === 403 || /AUTH_REQUIRED|_AUTH$/.test(code);
}

async function gmailNativeRead({ resolveAccessToken, fetchImpl, context, url, method, body, code }) {
  for (const connectorId of GMAIL_TOKEN_CONNECTORS) {
    try {
      const token = await tokenFor(resolveAccessToken, connectorId, context);
      const result = await requestJson(fetchImpl, token, url, { method, body, code, signal: context?.signal });
      return { provider: 'google', body: result };
    } catch (cause) {
      if (gmailAuthFailure(cause)) continue;
      throw cause;
    }
  }
  // All four token sources were tried and none authorized Gmail. Returning
  // the last *other-service* error (e.g. GOOGLE_TASKS_AUTH_REQUIRED) hides the
  // actual missing Gmail authorization and blocks the founder proof forever.
  // A non-auth network/timeout failure has already been thrown above.
  throw error('GMAIL_AUTH_REQUIRED', 503);
}

async function gmailRequest({
  resolveAccessToken,
  fetchImpl,
  pipedreamRuntime,
  env,
  context,
  url,
  method = 'GET',
  body,
  code,
  provider = null,
  nativeOnly = false,
} = {}) {
  const owner = context?.owner || env?.MELITURGOS_USER || 'owner';
  const viaPipedream = async () => {
    if (!pipedreamRuntime || typeof pipedreamRuntime.proxy !== 'function') return null;
    const proxied = await pipedreamRuntime.proxy({ owner, app: 'gmail', url, method, body, signal: context?.signal });
    return { provider: 'pipedream', body: proxied?.body || {} };
  };
  if (provider === 'pipedream') {
    const proxied = await viaPipedream();
    if (!proxied) throw error('PIPEDREAM_RUNTIME_UNAVAILABLE', 503);
    return proxied;
  }
  let nativeError = null;
  try {
    return await gmailNativeRead({ resolveAccessToken, fetchImpl, context, url, method, body, code });
  } catch (error_) {
    nativeError = error_;
  }
  if (nativeOnly) throw nativeError;
  try {
    const proxied = await viaPipedream();
    if (!proxied) throw nativeError;
    return proxied;
  } catch (fallbackError) {
    if (!pipedreamRuntime || typeof pipedreamRuntime.proxy !== 'function') throw nativeError;
    const combined = error(code + '_ALL_PATHS_FAILED', 503);
    combined.native_code = String(nativeError?.code || nativeError?.message || 'GMAIL_NATIVE_FAILED').slice(0, 160);
    combined.fallback_code = String(fallbackError?.code || fallbackError?.message || 'GMAIL_PIPEDREAM_FAILED').slice(0, 160);
    throw combined;
  }
}

function gmailHealthcheck(resolveAccessToken, fetchImpl, env, pipedreamRuntime, { protectedAction = false } = {}) {
  const owner = String(env?.MELITURGOS_USER || 'owner').trim() || 'owner';
  const probe = GMAIL_API + '/profile';
  return async () => {
    try {
      await gmailNativeRead({
        resolveAccessToken, fetchImpl, context: { owner }, url: probe, method: 'GET', code: 'GMAIL_HEALTH_FAILED',
      });
      return { status: protectedAction ? 'PROTECTED' : 'HEALTHY', transport: 'google' };
    } catch (nativeError) {
      if (!pipedreamRuntime || typeof pipedreamRuntime.proxy !== 'function') {
        const code = String(nativeError?.code || nativeError?.message || 'GMAIL_HEALTH_FAILED').slice(0, 180);
        const http = Number(nativeError?.status || 0);
        const unavailable = http === 401 || http === 403 || /AUTH_REQUIRED|_AUTH$/.test(code);
        return { status: unavailable ? 'UNAVAILABLE' : 'DEGRADED', reason: code };
      }
      try {
        await pipedreamRuntime.proxy({ owner, app: 'gmail', url: probe, method: 'GET' });
        return {
          status: protectedAction ? 'PROTECTED' : 'HEALTHY',
          transport: 'pipedream',
          native_reason: String(nativeError?.code || nativeError?.message || '').slice(0, 160),
        };
      } catch (fallbackError) {
        const reason = String(fallbackError?.code || fallbackError?.message || 'GMAIL_ALL_PATHS_FAILED').slice(0, 180);
        const accountMissing = /ACCOUNT_REQUIRED$/.test(reason);
        return { status: accountMissing ? 'DEGRADED' : 'UNAVAILABLE', reason };
      }
    }
  };
}

export function registerGoogleWorkspaceCapabilities(bus, { env = {}, fetchImpl = fetch, resolveAccessToken = null, pipedreamRuntime = null } = {}) {
  if (!bus || typeof bus.discover !== 'function') throw new TypeError('CAPABILITY_BUS_REQUIRED');
  const resolveToken = resolveAccessToken || fixedTokenResolver(env);

  bus.discover({
    id: 'gmail.messages.search',
    name: 'Gmail message search',
    category: 'communication',
    version: '1.0.0',
    provider: 'google',
    description: 'Searches Gmail with a bounded Gmail query and returns subject, sender, date and snippet of the first messages (never the body).',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 1000 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST },
        page_token: { type: 'string', minLength: 1, maxLength: 2000 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output_schema: objectOutput,
    risk: 'LOW',
    permissions: ['google.gmail.read'],
    health: 'DEGRADED',
    healthcheck: gmailHealthcheck(resolveToken, fetchImpl, env, pipedreamRuntime),
    enabled: true,
  }, async (input, context) => {
    const q = text(input.query, 'GMAIL_QUERY_INVALID', 1000);
    const url = GMAIL_API + '/messages?' + query({ q, maxResults: listLimit(input.limit), pageToken: input.page_token });
    const listed = await gmailRequest({
      resolveAccessToken: resolveToken, fetchImpl, pipedreamRuntime, env, context, url, code: 'GMAIL_SEARCH_FAILED', nativeOnly: Boolean(input.page_token),
    });
    const body = listed.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || (Object.hasOwn(body, 'messages') && !Array.isArray(body.messages))
        || (Object.hasOwn(body, 'nextPageToken') && typeof body.nextPageToken !== 'string')) {
      throw error('GMAIL_SEARCH_FAILED_INVALID_RESPONSE');
    }
    const page = body.messages || [];
    const limit = listLimit(input.limit);
    const bounded = page.slice(0, limit);
    if (bounded.some(row => !row || typeof row !== 'object' || Array.isArray(row)
        || typeof row.id !== 'string' || !row.id.trim())) {
      throw error('GMAIL_SEARCH_FAILED_INVALID_RESPONSE');
    }
    if (new Set(bounded.map(row => row.id)).size !== bounded.length) {
      throw error('GMAIL_SEARCH_FAILED_INVALID_RESPONSE');
    }
    const ids = bounded.map(row => ({
      id: row.id,
      thread_id: String(row.threadId || ''),
    }));
    // Identifiers alone are useless in a conversation: add subject, sender,
    // date and Gmail's short snippet for the first messages (metadata only,
    // never the body). A failed header read keeps the bare identifier.
    const headerFor = (headers, name) => String((Array.isArray(headers) ? headers : []).find(h => String(h?.name || '').toLowerCase() === name)?.value || '').slice(0, 300);
    const messages = await Promise.all(ids.map(async (row, index) => {
      if (index >= GMAIL_SEARCH_METADATA_MAX || !row.id) return row;
      try {
        const metaResult = await gmailRequest({
          resolveAccessToken: resolveToken, fetchImpl, pipedreamRuntime, env, context,
          url: GMAIL_API + '/messages/' + encodeURIComponent(row.id) + '?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date',
          code: 'GMAIL_METADATA_FAILED', provider: listed.provider, nativeOnly: Boolean(input.page_token),
        });
        const meta = metaResult.body;
        const headers = meta?.payload?.headers;
        if ((meta?.id !== undefined && meta.id !== row.id) ||
            !Array.isArray(headers) || !headers.some(h =>
              /^(subject|from|date)$/i.test(h?.name) && typeof h.value === 'string' && h.value.trim())) {
          throw error('GMAIL_METADATA_FAILED_INVALID_RESPONSE');
        }
        return {
          ...row,
          subject: headerFor(headers, 'subject'),
          from: headerFor(headers, 'from'),
          date: headerFor(headers, 'date'),
          snippet: String(meta?.snippet || '').slice(0, 300),
          unread: Array.isArray(meta?.labelIds) ? meta.labelIds.includes('UNREAD') : null,
        };
      } catch (cause) {
        // MEL-MANIFEST-08: a message whose headers could not be read is not a
        // rendered message; keep its exact error code instead of a bare id.
        return { ...row, metadata_error: /^[A-Z][A-Z0-9_]{0,159}$/.test(cause?.code || '') ? cause.code : 'GMAIL_METADATA_FAILED' };
      }
    }));
    const rendered = messages.filter(row => !row.metadata_error && row.subject !== undefined).length;
    const hasMore = page.length > limit || Boolean(body.nextPageToken?.trim());
    return {
      provider: listed.provider, query: q, messages, count: messages.length, rendered,
      has_more: hasMore, incomplete_search: hasMore || rendered < messages.length,
      next_page_token: listed.provider === 'google' ? (body.nextPageToken || '') : '',
    };
  });

  bus.discover({
    id: 'gmail.messages.read',
    name: 'Gmail message read',
    category: 'communication',
    version: '1.0.0',
    provider: 'google',
    description: 'Reads one Gmail message by fixed message id.',
    input_schema: {
      type: 'object',
      properties: { message_id: { type: 'string', minLength: 1, maxLength: 300 } },
      required: ['message_id'],
      additionalProperties: false,
    },
    output_schema: objectOutput,
    risk: 'LOW',
    permissions: ['google.gmail.read'],
    health: 'DEGRADED',
    healthcheck: gmailHealthcheck(resolveToken, fetchImpl, env, pipedreamRuntime),
    enabled: true,
  }, async (input, context) => {
    const id = encodePath(input.message_id, 'GMAIL_MESSAGE_ID_INVALID');
    const read = await gmailRequest({
      resolveAccessToken: resolveToken, fetchImpl, pipedreamRuntime, env, context,
      url: GMAIL_API + '/messages/' + id + '?format=full', code: 'GMAIL_READ_FAILED',
    });
    resourceReceipt(read.body, 'GMAIL_READ_FAILED', 'GET', String(input.message_id).trim());
    return { provider: read.provider, message: read.body };
  });

  for (const [id, draft, approvalScope] of [
    ['gmail.drafts.create', true, 'gmail.drafts.create'],
    ['gmail.messages.send', false, 'gmail.messages.send'],
  ]) {
    bus.discover({
      id,
      name: draft ? 'Gmail draft create' : 'Gmail send message',
      category: 'communication',
      version: '1.0.0',
      provider: 'google',
      description: draft
        ? 'Creates one bounded Gmail draft after explicit owner approval.'
        : 'Sends one bounded plain-text Gmail message after explicit owner approval.',
      input_schema: {
        type: 'object',
        properties: {
          to: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 3, maxLength: 320 } },
          cc: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 3, maxLength: 320 } },
          bcc: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 3, maxLength: 320 } },
          subject: { type: 'string', minLength: 1, maxLength: 998 },
          body: { type: 'string', minLength: 1, maxLength: 100000 },
        },
        required: ['to', 'subject', 'body'],
        additionalProperties: false,
      },
      output_schema: objectOutput,
      risk: draft ? 'MEDIUM' : 'HIGH',
      permissions: [draft ? 'google.gmail.draft' : 'google.gmail.send'],
      approval: { required: true, scope: approvalScope, reason: draft ? 'GMAIL_DRAFT_MUTATION' : 'GMAIL_SEND_MUTATION' },
      health: 'DEGRADED',
    healthcheck: workspaceHealthcheck(resolveToken, fetchImpl, env, 'gmail', { protectedAction: true }),
      enabled: true,
    }, async (input, context) => {
      const token = await tokenFor(resolveToken, 'gmail', context);
      const raw = mimeMessage(input);
      const endpoint = draft ? GMAIL_API + '/drafts' : GMAIL_API + '/messages/send';
      const body = await requestJson(fetchImpl, token, endpoint, {
        method: 'POST',
        body: draft ? { message: { raw } } : { raw },
        code: draft ? 'GMAIL_DRAFT_CREATE_FAILED' : 'GMAIL_SEND_FAILED',
        signal: context?.signal,
      });
      const receiptCode = draft ? 'GMAIL_DRAFT_CREATE_FAILED' : 'GMAIL_SEND_FAILED';
      const receiptId = resourceReceipt(body, receiptCode, 'POST');
      const messageId = draft ? resourceReceipt(body.message, receiptCode, 'POST') : receiptId;
      return {
        provider: 'google',
        accepted: true,
        draft_id: draft ? receiptId : '',
        message_id: messageId,
        thread_id: draft ? String(body.message?.threadId || '') : String(body.threadId || ''),
      };
    });
  }

  bus.discover({
    id: 'calendar.events.read',
    name: 'Google Calendar event search',
    category: 'planning',
    version: '1.1.0',
    provider: 'google+pipedream',
    description: 'Reads a bounded set of events from one Google calendar, using native Google first and the linked Pipedream account as an authenticated fallback.',
    input_schema: {
      type: 'object',
      properties: {
        calendar_id: { type: 'string', minLength: 1, maxLength: 300 },
        time_min: { type: 'string', maxLength: 80 },
        time_max: { type: 'string', maxLength: 80 },
        query: { type: 'string', maxLength: 1000 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST },
        page_token: { type: 'string', minLength: 1, maxLength: 2000 },
      },
      additionalProperties: false,
    },
    output_schema: objectOutput,
    risk: 'LOW',
    permissions: ['google.calendar.read'],
    health: 'DEGRADED',
    healthcheck: calendarHealthcheck(resolveToken, fetchImpl, env, pipedreamRuntime),
    enabled: true,
  }, async (input, context) => {
    const calendarId = encodeURIComponent(text(input.calendar_id || 'primary', 'CALENDAR_ID_INVALID', 300));
    const params = query({
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: listLimit(input.limit),
      timeMin: input.time_min ? text(input.time_min, 'CALENDAR_TIME_INVALID', 80) : '',
      timeMax: input.time_max ? text(input.time_max, 'CALENDAR_TIME_INVALID', 80) : '',
      q: input.query ? text(input.query, 'CALENDAR_QUERY_INVALID', 1000) : '',
      pageToken: input.page_token,
    });
    const transport = await calendarRequest({
      resolveAccessToken: resolveToken,
      fetchImpl,
      pipedreamRuntime,
      env,
      context,
      url: CALENDAR_API + '/calendars/' + calendarId + '/events?' + params,
      code: 'CALENDAR_READ_FAILED', nativeOnly: Boolean(input.page_token),
    });
    const { page: events, hasMore, nextPageToken } = planningPage(transport.body, listLimit(input.limit), 'CALENDAR_READ_FAILED');
    return {
      provider: transport.provider,
      calendar_id: input.calendar_id || 'primary',
      events,
      count: events.length,
      has_more: hasMore,
      next_page_token: transport.provider === 'google' ? nextPageToken : '',
    };
  });

  for (const spec of [
    { id: 'calendar.events.create', method: 'POST', action: 'create', permission: 'google.calendar.write', risk: 'HIGH' },
    { id: 'calendar.events.update', method: 'PATCH', action: 'update', permission: 'google.calendar.write', risk: 'HIGH' },
    { id: 'calendar.events.delete', method: 'DELETE', action: 'delete', permission: 'google.calendar.delete', risk: 'HIGH' },
  ]) {
    bus.discover({
      id: spec.id,
      name: 'Google Calendar event ' + spec.action,
      category: 'planning',
      version: '1.1.0',
      provider: 'google+pipedream',
      description: 'Mutates one Google Calendar event after explicit owner approval, using native Google first and Pipedream only as an authenticated fallback.',
      input_schema: {
        type: 'object',
        properties: {
          calendar_id: { type: 'string', minLength: 1, maxLength: 300 },
          event_id: { type: 'string', minLength: 1, maxLength: 300 },
          summary: { type: 'string', maxLength: 1000 },
          description: { type: 'string', maxLength: 12000 },
          location: { type: 'string', maxLength: 1000 },
          start: { type: 'string', maxLength: 80 },
          end: { type: 'string', maxLength: 80 },
          timeZone: { type: 'string', maxLength: 100 },
          attendees: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 3, maxLength: 320 } },
        },
        ...(spec.action === 'create' ? { required: ['summary', 'start', 'end'] } : { required: ['event_id'] }),
        additionalProperties: false,
      },
      output_schema: objectOutput,
      risk: spec.risk,
      permissions: [spec.permission],
      approval: { required: true, scope: spec.id, reason: 'CALENDAR_EVENT_MUTATION' },
      health: 'DEGRADED',
      healthcheck: calendarHealthcheck(resolveToken, fetchImpl, env, pipedreamRuntime, { protectedAction: true }),
      enabled: true,
    }, async (input, context) => {
      const calendarId = encodeURIComponent(text(input.calendar_id || 'primary', 'CALENDAR_ID_INVALID', 300));
      const base = CALENDAR_API + '/calendars/' + calendarId + '/events';
      let url = base;
      let body;
      if (spec.action === 'create') body = calendarEvent(input);
      else {
        const eventId = encodePath(input.event_id, 'CALENDAR_EVENT_ID_INVALID');
        url += '/' + eventId;
        if (spec.action === 'update') body = calendarEvent(input, { partial: true });
      }
      const transport = await calendarRequest({
        resolveAccessToken: resolveToken,
        fetchImpl,
        pipedreamRuntime,
        env,
        context,
        url,
        method: spec.method,
        body,
        code: 'CALENDAR_' + spec.action.toUpperCase() + '_FAILED',
      });
      return {
        provider: transport.provider,
        calendar_id: input.calendar_id || 'primary',
        event_id: spec.action === 'delete' ? String(input.event_id).trim() : resourceReceipt(transport.body, 'CALENDAR_' + spec.action.toUpperCase() + '_FAILED', spec.method, spec.action === 'update' ? String(input.event_id).trim() : null),
        accepted: true,
      };
    });
  }

  bus.discover({
    id: 'tasks.tasklists.read',
    name: 'Google Tasks lists read',
    category: 'planning',
    version: '1.0.0',
    provider: 'google+pipedream',
    description: 'Lists bounded Google Tasks task lists, using native Google first and the linked Pipedream account as fallback.',
    input_schema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: MAX_LIST }, page_token: { type: 'string', minLength: 1, maxLength: 2000 } },
      additionalProperties: false,
    },
    output_schema: objectOutput,
    risk: 'LOW',
    permissions: ['google.tasks.read'],
    health: 'DEGRADED',
    healthcheck: tasksHealthcheck(resolveToken, fetchImpl, env, pipedreamRuntime),
    enabled: true,
  }, async (input, context) => {
    const limit = listLimit(input.limit);
    const transport = await tasksRequest({
      resolveAccessToken: resolveToken, fetchImpl, pipedreamRuntime, env, context,
      url: TASKS_API + '/users/@me/lists?' + query({ maxResults: limit, pageToken: input.page_token }), code: 'TASKLISTS_READ_FAILED', nativeOnly: Boolean(input.page_token),
    });
    const { page: tasklists, hasMore, nextPageToken } = planningPage(transport.body, limit, 'TASKLISTS_READ_FAILED');
    return { provider: transport.provider, tasklists, count: tasklists.length, has_more: hasMore, next_page_token: transport.provider === 'google' ? nextPageToken : '' };
  });

  bus.discover({
    id: 'tasks.tasks.read',
    name: 'Google Tasks read',
    category: 'planning',
    version: '1.0.0',
    provider: 'google+pipedream',
    description: 'Lists bounded tasks in one Google Tasks task list, using native Google first and Pipedream as fallback.',
    input_schema: {
      type: 'object',
      properties: {
        tasklist_id: { type: 'string', minLength: 1, maxLength: 300 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST },
        page_token: { type: 'string', minLength: 1, maxLength: 2000 },
        show_completed: { type: 'boolean' },
      },
      required: ['tasklist_id'],
      additionalProperties: false,
    },
    output_schema: objectOutput,
    risk: 'LOW',
    permissions: ['google.tasks.read'],
    health: 'DEGRADED',
    healthcheck: tasksHealthcheck(resolveToken, fetchImpl, env, pipedreamRuntime),
    enabled: true,
  }, async (input, context) => {
    const tasklist = encodePath(input.tasklist_id, 'TASKLIST_ID_INVALID');
    const limit = listLimit(input.limit);
    const transport = await tasksRequest({
      resolveAccessToken: resolveToken, fetchImpl, pipedreamRuntime, env, context,
      url: TASKS_API + '/lists/' + tasklist + '/tasks?' + query({
        maxResults: limit,
        showCompleted: input.show_completed === false ? 'false' : 'true',
        pageToken: input.page_token,
      }), code: 'TASKS_READ_FAILED', nativeOnly: Boolean(input.page_token),
    });
    const { page: tasks, hasMore, nextPageToken } = planningPage(transport.body, limit, 'TASKS_READ_FAILED');
    return { provider: transport.provider, tasklist_id: input.tasklist_id, tasks, count: tasks.length, has_more: hasMore, next_page_token: transport.provider === 'google' ? nextPageToken : '' };
  });

  for (const spec of [
    { id: 'tasks.tasks.create', method: 'POST', action: 'create', permission: 'google.tasks.write' },
    { id: 'tasks.tasks.update', method: 'PATCH', action: 'update', permission: 'google.tasks.write' },
    { id: 'tasks.tasks.delete', method: 'DELETE', action: 'delete', permission: 'google.tasks.delete' },
  ]) {
    bus.discover({
      id: spec.id,
      name: 'Google Tasks ' + spec.action,
      category: 'planning',
      version: '1.0.0',
      provider: 'google+pipedream',
      description: 'Mutates one Google task after explicit owner approval, using native Google first and Pipedream as fallback.',
      input_schema: {
        type: 'object',
        properties: {
          tasklist_id: { type: 'string', minLength: 1, maxLength: 300 },
          task_id: { type: 'string', minLength: 1, maxLength: 300 },
          title: { type: 'string', maxLength: 1024 },
          notes: { type: 'string', maxLength: 8192 },
          due: { type: 'string', maxLength: 80 },
          status: { type: 'string', enum: ['needsAction', 'completed'] },
        },
        required: spec.action === 'create' ? ['tasklist_id', 'title'] : ['tasklist_id', 'task_id'],
        additionalProperties: false,
      },
      output_schema: objectOutput,
      risk: 'HIGH',
      permissions: [spec.permission],
      approval: { required: true, scope: spec.id, reason: 'GOOGLE_TASK_MUTATION' },
      health: 'DEGRADED',
    healthcheck: tasksHealthcheck(resolveToken, fetchImpl, env, pipedreamRuntime, { protectedAction: true }),
      enabled: true,
    }, async (input, context) => {
      const tasklist = encodePath(input.tasklist_id, 'TASKLIST_ID_INVALID');
      let url = TASKS_API + '/lists/' + tasklist + '/tasks';
      let body;
      if (spec.action === 'create') body = taskBody(input);
      else {
        const taskId = encodePath(input.task_id, 'TASK_ID_INVALID');
        url += '/' + taskId;
        if (spec.action === 'update') body = taskBody(input, { partial: true });
      }
      const transport = await tasksRequest({
        resolveAccessToken: resolveToken, fetchImpl, pipedreamRuntime, env, context,
        url, method: spec.method, body,
        code: 'TASKS_' + spec.action.toUpperCase() + '_FAILED',
      });
      const taskId = spec.action === 'delete' ? String(input.task_id).trim() : resourceReceipt(transport.body, 'TASKS_' + spec.action.toUpperCase() + '_FAILED', spec.method, spec.action === 'update' ? String(input.task_id).trim() : null);
      return { provider: transport.provider, tasklist_id: input.tasklist_id, task_id: taskId, accepted: true };
    });
  }

  return Object.freeze([
    'gmail.messages.search',
    'gmail.messages.read',
    'gmail.drafts.create',
    'gmail.messages.send',
    'calendar.events.read',
    'calendar.events.create',
    'calendar.events.update',
    'calendar.events.delete',
    'tasks.tasklists.read',
    'tasks.tasks.read',
    'tasks.tasks.create',
    'tasks.tasks.update',
    'tasks.tasks.delete',
  ]);
}
