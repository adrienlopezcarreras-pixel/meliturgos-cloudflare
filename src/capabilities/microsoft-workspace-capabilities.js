import { fetchWithoutRedirect } from '../core/fetch-without-redirect.js';
import { createMailOAuthRuntime } from '../connectors/mail-oauth-runtime.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const MAX_LIST = 50;
const objectOutput = { type: 'object', additionalProperties: true };

function capError(code, status = 502) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function text(value, code, max = 4000, { required = true } = {}) {
  const normalized = String(value ?? '').trim();
  if (required && !normalized) throw capError(code, 400);
  if (normalized.length > max) throw capError(code, 400);
  return normalized;
}

function listLimit(value, fallback = 20) {
  const n = Number(value);
  return Number.isInteger(n) ? Math.max(1, Math.min(MAX_LIST, n)) : fallback;
}

function encodeId(value, code) {
  const id = text(value, code, 500);
  if (id.includes('/') || id.includes('..')) throw capError(code, 400);
  return encodeURIComponent(id);
}

function safeEmail(value) {
  const email = text(value, 'OUTLOOK_EMAIL_INVALID', 320);
  if (/[\r\n]/.test(email) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw capError('OUTLOOK_EMAIL_INVALID', 400);
  }
  return email;
}

function safePath(value) {
  const raw = text(value, 'ONEDRIVE_PATH_INVALID', 1200).replaceAll('\\', '/');
  const parts = raw.split('/').filter(Boolean);
  if (!parts.length || parts.some(part => part === '.' || part === '..' || /[\r\n]/.test(part))) {
    throw capError('ONEDRIVE_PATH_INVALID', 400);
  }
  return parts.map(part => encodeURIComponent(part)).join('/');
}

function invalidGraphResponse(code, mutation = false) {
  return Object.assign(capError(code + '_INVALID_RESPONSE', 502), {
    retryable: !mutation,
    action_may_have_run: mutation,
  });
}

function graphItem(body, code, { mutation = false, expectedId = null } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || typeof body.id !== 'string' || !body.id.trim()
      || (expectedId !== null && body.id !== expectedId)) {
    throw invalidGraphResponse(code, mutation);
  }
  return body;
}

function rows(body, code, max) {
  if (!Array.isArray(body?.value)) throw capError(code + '_INVALID_RESPONSE', 502);
  const bounded = body.value.slice(0, max);
  if (bounded.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw capError(code + '_INVALID_RESPONSE', 502);
  }
  return bounded;
}

// A bounded page is not necessarily the complete mailbox or drive.
function hasMoreRows(body, max) {
  return body.value.length > max || (typeof body['@odata.nextLink'] === 'string' && body['@odata.nextLink'].trim().length > 0);
}

async function requestJson(fetchImpl, token, url, {
  method = 'GET',
  body,
  headers = {},
  code = 'MICROSOFT_GRAPH_REQUEST_FAILED',
  signal,
} = {}) {
  if (!token) throw capError(code.replace(/_FAILED$/, '') + '_AUTH_REQUIRED', 503);
  let response;
  try {
    response = await fetchWithoutRedirect(fetchImpl, url, {
      method,
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal || AbortSignal.timeout(10000),
    });
  } catch (cause) {
    const timeout = cause?.name === 'TimeoutError' || cause?.name === 'AbortError';
    throw Object.assign(capError(code + (timeout ? '_TIMEOUT' : '_NETWORK'), 503), {
      retryable: method === 'GET',
      action_may_have_run: method !== 'GET',
    });
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel?.();
    throw capError(code + '_AUTH', 403);
  }
  if (response.status === 429) {
    await response.body?.cancel?.();
    throw Object.assign(capError(code + '_RATE_LIMITED', 503), {
      retryable: true,
      action_may_have_run: false,
    });
  }
  if (!response.ok) {
    await response.body?.cancel?.();
    throw capError(code, response.status >= 400 && response.status < 600 ? response.status : 502);
  }
  if (response.status === 204) return {};
  try {
    const raw = await response.text();
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    throw invalidGraphResponse(code, method !== 'GET');
  }
}

function register(bus, record, execute, healthcheck) {
  bus.discover({
    version: '1.0.0',
    provider: 'microsoft-native',
    output_schema: objectOutput,
    health: 'DEGRADED',
    enabled: true,
    ...record,
  }, execute, healthcheck || null);
}

/**
 * Native Microsoft Graph capabilities. Tokens are resolved through MEL's
 * encrypted D1 OAuth vault; this module has no Pipedream dependency.
 */
export function registerMicrosoftWorkspaceCapabilities(bus, {
  env = {},
  fetchImpl = fetch,
  resolveAccessToken = null,
} = {}) {
  if (!bus || typeof bus.discover !== 'function') throw new TypeError('CAPABILITY_BUS_REQUIRED');
  let mailRuntime = null;
  const resolveToken = resolveAccessToken || ((connectorId, context) => {
    if (!env?.DB) throw capError('MICROSOFT_OAUTH_DB_REQUIRED', 503);
    if (!mailRuntime) mailRuntime = createMailOAuthRuntime({
      providerId: 'microsoft',
      env,
      fetcher: fetchImpl,
    });
    return mailRuntime.accessTokenResolver(connectorId, context);
  });
  const ownerFor = context => text(context?.owner || env.MELITURGOS_USER, 'OAUTH_OWNER_REQUIRED', 200);
  const tokenFor = async (connectorId, context) => {
    const token = String(await resolveToken(connectorId, {
      ...context,
      owner: ownerFor(context),
    }) || '').trim();
    if (!token) throw capError(connectorId.toUpperCase().replaceAll('-', '_') + '_AUTH_REQUIRED', 503);
    return token;
  };
  const health = (connectorId, url, code, protectedAction = false) => async () => {
    try {
      const owner = ownerFor({ owner: env.MELITURGOS_USER });
      const token = await resolveToken(connectorId, { owner });
      await requestJson(fetchImpl, String(token || '').trim(), url, { code });
      return { status: protectedAction ? 'PROTECTED' : 'HEALTHY', transport: 'microsoft-graph' };
    } catch (cause) {
      const reason = String(cause?.code || cause?.message || code).slice(0, 160);
      const status = cause?.status === 403 || /AUTH_REQUIRED|_AUTH$/.test(reason)
        ? 'UNAVAILABLE' : 'DEGRADED';
      return { status, reason };
    }
  };

  const mailProbe = GRAPH + '/me/messages?$top=1&$select=id';
  const driveProbe = GRAPH + '/me/drive/root?$select=id,name';

  register(bus, {
    id: 'outlook.messages.search',
    name: 'Recherche des messages Outlook',
    category: 'communication',
    description: 'Recherche dans les messages Outlook via Microsoft Graph natif et retourne un aperçu borné.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 500 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST },
        unread_only: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['microsoft.mail.read'],
    healthcheck: health('microsoft-mail', mailProbe, 'OUTLOOK_HEALTH_FAILED'),
  }, async (input, context) => {
    const requested = listLimit(input.limit);
    const queryText = input.query ? text(input.query, 'OUTLOOK_QUERY_INVALID', 500).replaceAll('"', '').trim() : '';
    if (input.query && !queryText) throw capError('OUTLOOK_QUERY_INVALID', 400);
    const unreadOnly = input.unread_only === true;
    const localUnread = Boolean(queryText && unreadOnly);
    const scanLimit = localUnread ? MAX_LIST : requested;
    const params = new URLSearchParams({
      '$top': String(scanLimit),
      '$select': 'id,subject,from,receivedDateTime,isRead,bodyPreview',
    });
    const headers = {};
    // Graph message search cannot be combined with $filter or a custom sort.
    // A keyword + unread request filters the bounded search page locally.
    if (queryText) {
      params.set('$search', '"' + queryText + '"');
      headers.ConsistencyLevel = 'eventual';
    } else if (unreadOnly) {
      params.set('$filter', 'isRead eq false');
    } else {
      params.set('$orderby', 'receivedDateTime desc');
    }
    const token = await tokenFor('microsoft-mail', context);
    const body = await requestJson(fetchImpl, token, GRAPH + '/me/messages?' + params.toString(), {
      headers,
      code: 'OUTLOOK_SEARCH_FAILED',
      signal: context?.signal,
    });
    const scanned = rows(body, 'OUTLOOK_SEARCH_FAILED', scanLimit);
    const matching = unreadOnly ? scanned.filter(row => row.isRead === false) : scanned;
    const messages = matching.slice(0, requested).map(row => ({
      id: String(row.id || ''),
      subject: String(row.subject || ''),
      from: String(row.from?.emailAddress?.address || row.from?.emailAddress?.name || ''),
      received_at: String(row.receivedDateTime || ''),
      unread: row.isRead === false,
      preview: String(row.bodyPreview || '').slice(0, 1000),
    }));
    return {
      provider: 'microsoft-graph', messages, count: messages.length,
      has_more: hasMoreRows(body, scanLimit) || matching.length > requested,
      scanned_count: scanned.length,
      filter_mode: localUnread ? 'bounded_local_unread' : unreadOnly ? 'server_unread' : queryText ? 'server_search' : 'server_list',
    };
  });

  register(bus, {
    id: 'outlook.messages.read',
    name: 'Lecture d’un message Outlook',
    category: 'communication',
    description: 'Lit un message Outlook identifié, avec ses en-têtes et son corps, via Microsoft Graph natif.',
    input_schema: {
      type: 'object',
      properties: { message_id: { type: 'string', minLength: 1, maxLength: 500 } },
      required: ['message_id'],
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['microsoft.mail.read'],
    healthcheck: health('microsoft-mail', mailProbe, 'OUTLOOK_HEALTH_FAILED'),
  }, async (input, context) => {
    const id = encodeId(input.message_id, 'OUTLOOK_MESSAGE_ID_INVALID');
    const token = await tokenFor('microsoft-mail', context);
    const message = await requestJson(fetchImpl, token,
      GRAPH + '/me/messages/' + id + '?$select=id,subject,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,isRead,bodyPreview,body',
      { code: 'OUTLOOK_READ_FAILED', signal: context?.signal });
    return { provider: 'microsoft-graph', message: graphItem(message, 'OUTLOOK_READ_FAILED', { expectedId: String(input.message_id).trim() }) };
  });

  register(bus, {
    id: 'outlook.messages.send',
    name: 'Envoi d’un message Outlook',
    category: 'communication',
    description: 'Envoie un message texte via Microsoft Graph après approbation explicite du propriétaire.',
    input_schema: {
      type: 'object',
      properties: {
        to: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 3, maxLength: 320 } },
        cc: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 3, maxLength: 320 } },
        subject: { type: 'string', minLength: 1, maxLength: 998 },
        body: { type: 'string', minLength: 1, maxLength: 100000 },
      },
      required: ['to', 'subject', 'body'],
      additionalProperties: false,
    },
    risk: 'HIGH',
    permissions: ['microsoft.mail.send'],
    approval: { required: true, scope: 'outlook.messages.send', reason: 'OUTLOOK_SEND_MUTATION' },
    healthcheck: health('microsoft-mail', mailProbe, 'OUTLOOK_HEALTH_FAILED', true),
  }, async (input, context) => {
    const recipients = [...new Set(input.to.map(safeEmail))].map(address => ({
      emailAddress: { address },
    }));
    const cc = input.cc == null ? [] : [...new Set(input.cc.map(safeEmail))].map(address => ({
      emailAddress: { address },
    }));
    const subject = text(input.subject, 'OUTLOOK_SUBJECT_INVALID', 998);
    const bodyText = String(input.body ?? '');
    if (!bodyText.trim() || bodyText.length > 100000) throw capError('OUTLOOK_BODY_INVALID', 400);
    if (/[\r\n]/.test(subject)) throw capError('OUTLOOK_SUBJECT_INVALID', 400);
    const token = await tokenFor('microsoft-mail', context);
    await requestJson(fetchImpl, token, GRAPH + '/me/sendMail', {
      method: 'POST',
      body: {
        message: {
          subject,
          body: { contentType: 'Text', content: bodyText },
          toRecipients: recipients,
          ccRecipients: cc,
        },
        saveToSentItems: true,
      },
      code: 'OUTLOOK_SEND_FAILED',
      signal: context?.signal,
    });
    return { provider: 'microsoft-graph', accepted: true };
  });

  register(bus, {
    id: 'outlook.messages.move',
    name: 'Déplacement d’un message Outlook',
    category: 'communication',
    description: 'Déplace un message Outlook dans un dossier après approbation explicite du propriétaire.',
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', minLength: 1, maxLength: 500 },
        destination_id: { type: 'string', minLength: 1, maxLength: 500 },
      },
      required: ['message_id', 'destination_id'],
      additionalProperties: false,
    },
    risk: 'HIGH',
    permissions: ['microsoft.mail.move'],
    approval: { required: true, scope: 'outlook.messages.move', reason: 'OUTLOOK_MOVE_MUTATION' },
    healthcheck: health('microsoft-mail', mailProbe, 'OUTLOOK_HEALTH_FAILED', true),
  }, async (input, context) => {
    const id = encodeId(input.message_id, 'OUTLOOK_MESSAGE_ID_INVALID');
    const destinationId = text(input.destination_id, 'OUTLOOK_DESTINATION_ID_INVALID', 500);
    const token = await tokenFor('microsoft-mail', context);
    const moved = await requestJson(fetchImpl, token, GRAPH + '/me/messages/' + id + '/move', {
      method: 'POST',
      body: { destinationId },
      code: 'OUTLOOK_MOVE_FAILED',
      signal: context?.signal,
    });
    return { provider: 'microsoft-graph', accepted: true, message_id: graphItem(moved, 'OUTLOOK_MOVE_FAILED', { mutation: true }).id };
  });

  register(bus, {
    id: 'onedrive.files.list',
    name: 'Liste des fichiers OneDrive',
    category: 'files',
    description: 'Liste les éléments d’un dossier OneDrive via Microsoft Graph natif.',
    input_schema: {
      type: 'object',
      properties: {
        folder_id: { type: 'string', maxLength: 500 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST },
      },
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['microsoft.files.read'],
    healthcheck: health('microsoft-onedrive', driveProbe, 'ONEDRIVE_HEALTH_FAILED'),
  }, async (input, context) => {
    const target = input.folder_id
      ? GRAPH + '/me/drive/items/' + encodeId(input.folder_id, 'ONEDRIVE_FOLDER_ID_INVALID') + '/children'
      : GRAPH + '/me/drive/root/children';
    const params = new URLSearchParams({
      '$top': String(listLimit(input.limit)),
      '$select': 'id,name,size,lastModifiedDateTime,webUrl,file,folder,parentReference',
    });
    const token = await tokenFor('microsoft-onedrive', context);
    const body = await requestJson(fetchImpl, token, target + '?' + params.toString(), {
      code: 'ONEDRIVE_LIST_FAILED',
      signal: context?.signal,
    });
    const files = rows(body, 'ONEDRIVE_LIST_FAILED', listLimit(input.limit));
    return { provider: 'microsoft-graph', files, count: files.length, has_more: hasMoreRows(body, listLimit(input.limit)) };
  });

  register(bus, {
    id: 'onedrive.files.search',
    name: 'Recherche des fichiers OneDrive',
    category: 'files',
    description: 'Recherche les fichiers OneDrive par nom via Microsoft Graph natif.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 300 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST },
      },
      required: ['query'],
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['microsoft.files.read'],
    healthcheck: health('microsoft-onedrive', driveProbe, 'ONEDRIVE_HEALTH_FAILED'),
  }, async (input, context) => {
    const q = text(input.query, 'ONEDRIVE_QUERY_INVALID', 300).replaceAll("'", "''");
    const url = GRAPH + "/me/drive/root/search(q='" + encodeURIComponent(q) + "')?$top=" + listLimit(input.limit);
    const token = await tokenFor('microsoft-onedrive', context);
    const body = await requestJson(fetchImpl, token, url, {
      code: 'ONEDRIVE_SEARCH_FAILED',
      signal: context?.signal,
    });
    const files = rows(body, 'ONEDRIVE_SEARCH_FAILED', listLimit(input.limit));
    return { provider: 'microsoft-graph', query: input.query, files, count: files.length, has_more: hasMoreRows(body, listLimit(input.limit)) };
  });

  register(bus, {
    id: 'onedrive.files.read',
    name: 'Lecture des métadonnées OneDrive',
    category: 'files',
    description: 'Lit les métadonnées d’un fichier OneDrive via Microsoft Graph natif.',
    input_schema: {
      type: 'object',
      properties: { file_id: { type: 'string', minLength: 1, maxLength: 500 } },
      required: ['file_id'],
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['microsoft.files.read'],
    healthcheck: health('microsoft-onedrive', driveProbe, 'ONEDRIVE_HEALTH_FAILED'),
  }, async (input, context) => {
    const id = encodeId(input.file_id, 'ONEDRIVE_FILE_ID_INVALID');
    const token = await tokenFor('microsoft-onedrive', context);
    const metadata = await requestJson(fetchImpl, token,
      GRAPH + '/me/drive/items/' + id + '?$select=id,name,size,lastModifiedDateTime,webUrl,file,folder,parentReference',
      { code: 'ONEDRIVE_READ_FAILED', signal: context?.signal });
    return { provider: 'microsoft-graph', metadata: graphItem(metadata, 'ONEDRIVE_READ_FAILED', { expectedId: String(input.file_id).trim() }) };
  });

  register(bus, {
    id: 'onedrive.files.write',
    name: 'Écriture d’un fichier texte OneDrive',
    category: 'files',
    description: 'Crée ou remplace un fichier texte OneDrive après approbation explicite du propriétaire.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 1200 },
        content: { type: 'string', maxLength: 120000 },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    risk: 'HIGH',
    permissions: ['microsoft.files.write'],
    approval: { required: true, scope: 'onedrive.files.write', reason: 'ONEDRIVE_FILE_WRITE' },
    healthcheck: health('microsoft-onedrive', driveProbe, 'ONEDRIVE_HEALTH_FAILED', true),
  }, async (input, context) => {
    const path = safePath(input.path);
    const body = String(input.content ?? '');
    if (body.length > 120000) throw capError('ONEDRIVE_CONTENT_INVALID', 400);
    const token = await tokenFor('microsoft-onedrive', context);
    const url = GRAPH + '/me/drive/root:/' + path + ':/content';
    let response;
    try {
      response = await fetchWithoutRedirect(fetchImpl, url, {
        method: 'PUT',
        headers: {
          authorization: 'Bearer ' + token,
          accept: 'application/json',
          'content-type': 'text/plain; charset=utf-8',
        },
        body,
        signal: context?.signal || AbortSignal.timeout(15000),
      });
    } catch (cause) {
      throw Object.assign(capError('ONEDRIVE_WRITE_NETWORK', 503), {
        retryable: false,
        action_may_have_run: true,
      });
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel?.();
      throw capError('ONEDRIVE_WRITE_AUTH', 403);
    }
    if (response.status === 429) {
      await response.body?.cancel?.();
      throw Object.assign(capError('ONEDRIVE_WRITE_RATE_LIMITED', 503), {
        retryable: true,
        action_may_have_run: false,
      });
    }
    if (!response.ok) {
      await response.body?.cancel?.();
      throw capError('ONEDRIVE_WRITE_FAILED', response.status >= 400 ? response.status : 502);
    }
    let item;
    try { item = await response.json(); }
    catch { throw invalidGraphResponse('ONEDRIVE_WRITE_FAILED', true); }
    graphItem(item, 'ONEDRIVE_WRITE_FAILED', { mutation: true });
    return {
      provider: 'microsoft-graph',
      accepted: true,
      item: {
        id: String(item.id || ''),
        name: String(item.name || ''),
        webUrl: String(item.webUrl || ''),
      },
    };
  });

  register(bus, {
    id: 'onedrive.files.delete',
    name: 'Suppression d’un fichier OneDrive',
    category: 'files',
    description: 'Supprime un fichier OneDrive après approbation explicite du propriétaire.',
    input_schema: {
      type: 'object',
      properties: { file_id: { type: 'string', minLength: 1, maxLength: 500 } },
      required: ['file_id'],
      additionalProperties: false,
    },
    risk: 'HIGH',
    permissions: ['microsoft.files.delete'],
    approval: { required: true, scope: 'onedrive.files.delete', reason: 'ONEDRIVE_FILE_DELETE' },
    healthcheck: health('microsoft-onedrive', driveProbe, 'ONEDRIVE_HEALTH_FAILED', true),
  }, async (input, context) => {
    const id = encodeId(input.file_id, 'ONEDRIVE_FILE_ID_INVALID');
    const token = await tokenFor('microsoft-onedrive', context);
    await requestJson(fetchImpl, token, GRAPH + '/me/drive/items/' + id, {
      method: 'DELETE',
      code: 'ONEDRIVE_DELETE_FAILED',
      signal: context?.signal,
    });
    return { provider: 'microsoft-graph', accepted: true, file_id: input.file_id };
  });

  return [
    'outlook.messages.search',
    'outlook.messages.read',
    'outlook.messages.send',
    'outlook.messages.move',
    'onedrive.files.list',
    'onedrive.files.search',
    'onedrive.files.read',
    'onedrive.files.write',
    'onedrive.files.delete',
  ];
}
