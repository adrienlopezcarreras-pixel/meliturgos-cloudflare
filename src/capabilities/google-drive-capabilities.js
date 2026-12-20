import { fetchWithoutRedirect } from '../core/fetch-without-redirect.js';
import { buildDriveUpload } from './drive-file-body.js';
import { createGoogleOAuthRuntime } from '../connectors/google-oauth-runtime.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const SLIDES_API = 'https://slides.googleapis.com/v1/presentations';
const FORMS_API = 'https://forms.googleapis.com/v1/forms';
const MAX_LIST = 50;
const MAX_CONTENT = 120000;
const objectOutput = { type: 'object', additionalProperties: true };

function capError(code, status = 502) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function responseError(code, method = 'GET') {
  return Object.assign(capError(code + '_INVALID_RESPONSE'), {
    retryable: method === 'GET', action_may_have_run: method !== 'GET',
  });
}

function requireFileIdentity(file, code, method = 'GET', expected = null) {
  if (!file || typeof file !== 'object' || Array.isArray(file)
      || typeof file.id !== 'string' || !file.id.trim()
      || (expected !== null && file.id !== expected)) {
    throw responseError(code, method);
  }
  return file;
}

// The first stage already created a resource. A failed second stage must
// never encourage a retry of the entire create capability.
async function completeCreatedResource(id, operation) {
  try {
    return await operation();
  } catch (cause) {
    throw Object.assign(capError(cause?.code || 'GOOGLE_DRIVE_CREATE_CONTENT_FAILED', cause?.status || 502), {
      retryable: false, action_may_have_run: true,
      partial_creation: true, created_file_id: id,
    });
  }
}

function text(value, code, max = 4000, { required = true } = {}) {
  const normalized = String(value ?? '').trim();
  if (required && !normalized) throw capError(code, 400);
  if (normalized.length > max) throw capError(code, 400);
  return normalized;
}

function limit(value, fallback = 20) {
  const n = Number(value);
  return Number.isInteger(n) ? Math.max(1, Math.min(MAX_LIST, n)) : fallback;
}

function encodeId(value, code = 'GOOGLE_DRIVE_FILE_ID_INVALID') {
  const id = text(value, code, 500);
  if (id.includes('/') || id.includes('..')) throw capError(code, 400);
  return encodeURIComponent(id);
}

function driveQueryLiteral(value) {
  return String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

function collectionPage(body, max, code) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      (body.files !== undefined && !Array.isArray(body.files)) ||
      (body.nextPageToken !== undefined && typeof body.nextPageToken !== 'string') ||
      (body.incompleteSearch !== undefined && typeof body.incompleteSearch !== 'boolean')) {
    throw capError(code + '_INVALID_RESPONSE', 502);
  }
  const all = body.files ?? [];
  const files = all.slice(0, max);
  if (files.some(row => !row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !row.id.trim())) {
    throw capError(code + '_INVALID_RESPONSE', 502);
  }
  const next = body.nextPageToken || '';
  return { files, count: files.length, next_page_token: next,
    has_more: Boolean(next) || all.length > max,
    incomplete_search: body.incompleteSearch === true };
}

// Decode only until one character beyond the output bound, then cancel.
async function boundedText(response) {
  if (!response.body) return { text: '', truncated: false };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let value = '';
  let finished = false;
  try {
    while (value.length <= MAX_CONTENT) {
      const { done, value: chunk } = await reader.read();
      if (done) {
        finished = true;
        value += decoder.decode();
        break;
      }
      value += decoder.decode(chunk, { stream: true });
    }
    const truncated = value.length > MAX_CONTENT;
    let output = value.slice(0, MAX_CONTENT);
    // Do not return an unpaired high surrogate when clipping an emoji.
    if (truncated && /[\uD800-\uDBFF]$/.test(output)) output = output.slice(0, -1);
    return { text: output, truncated };
  } finally {
    if (!finished) {
      try { await reader.cancel(); } catch { /* preserve original result/error */ }
    }
    reader.releaseLock();
  }
}

function textExportMime(mimeType) {
  const mime = String(mimeType || '').split(';', 1)[0].trim().toLowerCase();
  if (mime === 'application/vnd.google-apps.document') return 'text/plain';
  if (mime === 'application/vnd.google-apps.spreadsheet') return 'text/csv';
  if (mime.startsWith('application/vnd.google-apps.')) return null;
  if (mime.startsWith('text/')) return '';
  if (['application/json', 'application/xml', 'application/javascript', 'application/x-yaml'].includes(mime)) return '';
  return null;
}

function isTextWritableMime(mimeType) {
  return textExportMime(mimeType) !== null;
}

async function request(fetchImpl, token, url, {
  method = 'GET',
  body,
  headers = {},
  code = 'GOOGLE_DRIVE_REQUEST_FAILED',
  signal,
  responseType = 'json',
} = {}) {
  if (!token) throw capError(code.replace(/_FAILED$/, '') + '_AUTH_REQUIRED', 503);
  let response;
  try {
    response = await fetchWithoutRedirect(fetchImpl, url, {
      method,
      headers: {
        authorization: 'Bearer ' + token,
        accept: responseType === 'text' ? 'text/plain, application/json' : 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal || AbortSignal.timeout(15000),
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
  if (responseType === 'text') {
    return boundedText(response);
  }
  try {
    const raw = await response.text();
    if (!raw.trim()) return {};
    return JSON.parse(raw);
  } catch { throw responseError(code, method); }
}

async function requestRaw(fetchImpl, token, url, {
  method = 'POST',
  body,
  contentType,
  code = 'GOOGLE_DRIVE_UPLOAD_FAILED',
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
        'content-type': contentType || 'application/octet-stream',
      },
      body,
      signal: signal || AbortSignal.timeout(30000),
    });
  } catch (cause) {
    const timeout = cause?.name === 'TimeoutError' || cause?.name === 'AbortError';
    throw Object.assign(capError(code + (timeout ? '_TIMEOUT' : '_NETWORK'), 503), {
      retryable: false,
      action_may_have_run: true,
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
    if (!raw.trim()) return {};
    return JSON.parse(raw);
  } catch { throw responseError(code, method); }
}

function register(bus, record, execute, healthcheck = null) {
  bus.discover({
    version: '1.0.0',
    provider: 'google-drive-native',
    output_schema: objectOutput,
    health: 'DEGRADED',
    enabled: true,
    ...record,
  }, execute, healthcheck);
}

export function registerGoogleDriveCapabilities(bus, {
  env = {},
  fetchImpl = fetch,
  resolveAccessToken = null,
} = {}) {
  if (!bus || typeof bus.discover !== 'function') throw new TypeError('CAPABILITY_BUS_REQUIRED');

  let googleRuntime = null;
  const resolveToken = resolveAccessToken || (async (connectorId, context = {}) => {
    if (!env?.DB) throw capError('GOOGLE_OAUTH_DB_REQUIRED', 503);
    if (!googleRuntime) googleRuntime = createGoogleOAuthRuntime({ env, fetcher: fetchImpl });
    return googleRuntime.accessTokenResolver(connectorId, context);
  });

  const ownerFor = context => text(context?.owner || env.MELITURGOS_USER, 'OAUTH_OWNER_REQUIRED', 200);
  const tokenFor = async context => {
    const token = String(await resolveToken('google-drive', {
      ...context,
      owner: ownerFor(context),
    }) || '').trim();
    if (!token) throw capError('GOOGLE_DRIVE_AUTH_REQUIRED', 503);
    return token;
  };
  const health = async () => {
    try {
      const token = await tokenFor({ owner: env.MELITURGOS_USER });
      await request(fetchImpl, token,
        DRIVE_API + '/files?pageSize=1&fields=files(id)',
        { code: 'GOOGLE_DRIVE_HEALTH_FAILED' });
      return { status: 'HEALTHY', transport: 'google-drive-api' };
    } catch (cause) {
      const reason = String(cause?.code || cause?.message || 'GOOGLE_DRIVE_HEALTH_FAILED').slice(0, 160);
      return {
        status: cause?.status === 403 || /AUTH_REQUIRED|_AUTH$/.test(reason) ? 'UNAVAILABLE' : 'DEGRADED',
        reason,
      };
    }
  };

  register(bus, {
    id: 'drive.files.list',
    name: 'Google Drive files list',
    category: 'files',
    description: 'Lists app-created or user-opened Google Drive files through the native Drive API and the restricted drive.file OAuth grant.',
    input_schema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST },
        page_token: { type: 'string', maxLength: 2000 },
        parent_id: { type: 'string', maxLength: 500 },
      },
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['google.drive.read'],
    healthcheck: health,
  }, async (input, context) => {
    const params = new URLSearchParams({
      pageSize: String(limit(input.limit)),
      fields: 'nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,size,webViewLink,parents,trashed)',
      q: input.parent_id
        ? "'" + driveQueryLiteral(text(input.parent_id, 'GOOGLE_DRIVE_PARENT_ID_INVALID', 500)) + "' in parents and trashed=false"
        : 'trashed=false',
      orderBy: 'modifiedTime desc',
    });
    if (input.page_token) params.set('pageToken', text(input.page_token, 'GOOGLE_DRIVE_PAGE_TOKEN_INVALID', 2000));
    const token = await tokenFor(context);
    const body = await request(fetchImpl, token, DRIVE_API + '/files?' + params.toString(), {
      code: 'GOOGLE_DRIVE_LIST_FAILED',
      signal: context?.signal,
    });
    const page = collectionPage(body, limit(input.limit), 'GOOGLE_DRIVE_LIST_FAILED');
    return {
      provider: 'google-drive-api',
      ...page,
      access_scope: 'drive.file',
    };
  });

  register(bus, {
    id: 'drive.files.search',
    name: 'Google Drive files search',
    category: 'files',
    description: 'Searches app-created or user-opened Google Drive files by name using the native Drive API.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 300 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST },
        page_token: { type: 'string', maxLength: 2000 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['google.drive.read'],
    healthcheck: health,
  }, async (input, context) => {
    const name = driveQueryLiteral(text(input.query, 'GOOGLE_DRIVE_QUERY_INVALID', 300));
    const params = new URLSearchParams({
      pageSize: String(limit(input.limit)),
      fields: 'nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,size,webViewLink,parents,trashed)',
      q: "trashed=false and name contains '" + name + "'",
      orderBy: 'modifiedTime desc',
    });
    if (input.page_token) params.set('pageToken', text(input.page_token, 'GOOGLE_DRIVE_PAGE_TOKEN_INVALID', 2000));
    const token = await tokenFor(context);
    const body = await request(fetchImpl, token, DRIVE_API + '/files?' + params.toString(), {
      code: 'GOOGLE_DRIVE_SEARCH_FAILED',
      signal: context?.signal,
    });
    const page = collectionPage(body, limit(input.limit), 'GOOGLE_DRIVE_SEARCH_FAILED');
    return {
      provider: 'google-drive-api',
      query: input.query,
      ...page,
      access_scope: 'drive.file',
    };
  });

  register(bus, {
    id: 'drive.files.read',
    name: 'Google Drive file read',
    category: 'files',
    description: 'Reads metadata and, when requested, bounded text content of a Google Drive file using native Drive API.',
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', minLength: 1, maxLength: 500 },
        include_content: { type: 'boolean' },
      },
      required: ['file_id'],
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['google.drive.read'],
    healthcheck: health,
  }, async (input, context) => {
    const id = encodeId(input.file_id);
    const token = await tokenFor(context);
    const metadata = await request(fetchImpl, token,
      DRIVE_API + '/files/' + id + '?fields=id,name,mimeType,modifiedTime,size,webViewLink,parents,trashed',
      { code: 'GOOGLE_DRIVE_READ_FAILED', signal: context?.signal });
    requireFileIdentity(metadata, 'GOOGLE_DRIVE_READ_FAILED', 'GET', String(input.file_id).trim());
    let content = null;
    let contentTruncated = false;
    let contentUnavailableReason = '';
    let contentMimeType = '';
    if (input.include_content === true) {
      const exportMime = textExportMime(metadata.mimeType);
      if (exportMime === null) {
        contentUnavailableReason = String(metadata.mimeType || '').startsWith('application/vnd.google-apps.')
          ? 'GOOGLE_NATIVE_EXPORT_UNSUPPORTED'
          : 'NON_TEXT_CONTENT';
      } else {
        const endpoint = exportMime
          ? DRIVE_API + '/files/' + id + '/export?mimeType=' + encodeURIComponent(exportMime)
          : DRIVE_API + '/files/' + id + '?alt=media';
        const raw = await request(fetchImpl, token, endpoint, {
          code: 'GOOGLE_DRIVE_CONTENT_READ_FAILED',
          responseType: 'text',
          signal: context?.signal,
        });
        content = String(raw.text || '');
        contentTruncated = raw.truncated === true;
        contentMimeType = exportMime || String(metadata.mimeType || '');
      }
    }
    return {
      provider: 'google-drive-api',
      metadata,
      content,
      ...(contentUnavailableReason ? { content_unavailable_reason: contentUnavailableReason } : {}),
      content_mime_type: contentMimeType,
      content_truncated: contentTruncated,
      access_scope: 'drive.file',
    };
  });

  register(bus, {
    id: 'drive.files.create',
    name: 'Google Drive file create',
    category: 'files',
    description: 'Creates one supported text, Markdown, CSV, JSON, HTML, PDF, SVG, Google Doc, Google Sheet, Google Drawing, Slides or Form file through native Google APIs after explicit owner approval.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 300 },
        content: { type: 'string', maxLength: MAX_CONTENT },
        format: {
          type: 'string',
          enum: [
            'txt','md','csv','json','html','pdf','svg','gdoc','gsheet','gslides','gform','gdrawing',
            'doc','document','texte','sheet','classeur','tableur','vector','vectoriel','dessin','drawing',
            'slide','slides','presentation','présentation','diaporama','form','formulaire',
          ],
        },
        parent_id: { type: 'string', maxLength: 500 },
      },
      required: ['name', 'content'],
      additionalProperties: false,
    },
    risk: 'HIGH',
    permissions: ['google.drive.write'],
    approval: { required: true, scope: 'drive.files.create', reason: 'GOOGLE_DRIVE_FILE_CREATE' },
    healthcheck: health,
  }, async (input, context) => {
    const name = text(input.name, 'GOOGLE_DRIVE_NAME_INVALID', 300);
    if (/[\r\n]/.test(name)) throw capError('GOOGLE_DRIVE_NAME_INVALID', 400);
    const content = String(input.content ?? '');
    if (content.length > MAX_CONTENT) throw capError('GOOGLE_DRIVE_CONTENT_INVALID', 400);
    const parentId = input.parent_id ? text(input.parent_id, 'GOOGLE_DRIVE_PARENT_ID_INVALID', 500) : '';
    if (parentId.includes('/') || parentId.includes('..')) throw capError('GOOGLE_DRIVE_PARENT_ID_INVALID', 400);
    const upload = buildDriveUpload({ name, content, format: input.format, parentId });
    const token = await tokenFor(context);

    if (upload.api === 'slides' || upload.api === 'form') {
      const origin = upload.api === 'slides' ? SLIDES_API : FORMS_API;
      const created = await request(fetchImpl, token, origin, {
        method: 'POST',
        body: upload.create,
        code: 'GOOGLE_DRIVE_CREATE_FAILED',
        signal: context?.signal,
      });
      const id = upload.api === 'slides' ? created?.presentationId : created?.formId;
      if (typeof id !== 'string' || !id.trim() || /[/?#\s]/.test(id)) throw responseError('GOOGLE_DRIVE_CREATE_FAILED', 'POST');
      const requests = upload.api === 'slides'
        ? upload.batch(created?.slides?.[0]?.objectId || '').requests
        : upload.batch().requests;
      if (requests.length) {
        const batchPath = upload.api === 'slides'
          ? origin + '/' + encodeURIComponent(id) + ':batchUpdate'
          : origin + '/' + encodeURIComponent(id) + ':batchUpdate';
        await completeCreatedResource(id, () => request(fetchImpl, token, batchPath, {
          method: 'POST',
          body: { requests },
          code: 'GOOGLE_DRIVE_CREATE_CONTENT_FAILED',
          signal: context?.signal,
        }));
      }
      const mime = upload.api === 'slides'
        ? 'application/vnd.google-apps.presentation'
        : 'application/vnd.google-apps.form';
      const link = (upload.api === 'slides'
        ? 'https://docs.google.com/presentation/d/'
        : 'https://docs.google.com/forms/d/') + encodeURIComponent(id) + '/edit';
      return {
        provider: 'google-drive-api',
        accepted: true,
        format: upload.format,
        file: { id, name: upload.name, mimeType: mime, webViewLink: link },
      };
    }

    if (upload.google) {
      const created = await requestRaw(fetchImpl, token, upload.url, {
        method: 'POST',
        body: upload.body,
        contentType: upload.contentType,
        code: 'GOOGLE_DRIVE_CREATE_FAILED',
        signal: context?.signal,
      });
      requireFileIdentity(created, 'GOOGLE_DRIVE_CREATE_FAILED', 'POST');
      return { provider: 'google-drive-api', accepted: true, format: upload.format, file: created };
    }

    const metadata = { name: upload.name, mimeType: upload.mimeType.split(';', 1)[0] };
    if (parentId) metadata.parents = [parentId];
    const created = await request(fetchImpl, token, DRIVE_API + '/files?fields=id,name,mimeType,webViewLink', {
      method: 'POST',
      body: metadata,
      code: 'GOOGLE_DRIVE_CREATE_FAILED',
      signal: context?.signal,
    });
    requireFileIdentity(created, 'GOOGLE_DRIVE_CREATE_FAILED', 'POST');
    const id = encodeId(created.id, 'GOOGLE_DRIVE_CREATE_ID_MISSING');
    const uploaded = await completeCreatedResource(created.id, async () => {
      const result = await requestRaw(fetchImpl, token,
        UPLOAD_API + '/files/' + id + '?uploadType=media&fields=id,name,mimeType,webViewLink',
        {
          method: 'PATCH',
          body: upload.body,
          contentType: upload.mimeType,
          code: 'GOOGLE_DRIVE_UPLOAD_FAILED',
          signal: context?.signal,
        });
      return requireFileIdentity(result, 'GOOGLE_DRIVE_UPLOAD_FAILED', 'PATCH', created.id);
    });
    return {
      provider: 'google-drive-api',
      accepted: true,
      format: upload.format,
      file: uploaded,
    };
  });

  register(bus, {
    id: 'drive.files.update',
    name: 'Google Drive text file update',
    category: 'files',
    description: 'Replaces the bounded text content of an app-created or user-opened non-Google-native Drive file through the native upload API after explicit owner approval.',
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', minLength: 1, maxLength: 500 },
        content: { type: 'string', maxLength: MAX_CONTENT },
      },
      required: ['file_id', 'content'],
      additionalProperties: false,
    },
    risk: 'HIGH',
    permissions: ['google.drive.write'],
    approval: { required: true, scope: 'drive.files.update', reason: 'GOOGLE_DRIVE_FILE_UPDATE' },
    healthcheck: health,
  }, async (input, context) => {
    const id = encodeId(input.file_id);
    const content = String(input.content ?? '');
    if (content.length > MAX_CONTENT) throw capError('GOOGLE_DRIVE_CONTENT_INVALID', 400);
    const token = await tokenFor(context);
    const metadata = await request(fetchImpl, token,
      DRIVE_API + '/files/' + id + '?fields=id,name,mimeType,modifiedTime,size,webViewLink,parents,trashed',
      { code: 'GOOGLE_DRIVE_UPDATE_READ_FAILED', signal: context?.signal });
    requireFileIdentity(metadata, 'GOOGLE_DRIVE_UPDATE_READ_FAILED', 'GET', String(input.file_id).trim());
    const mimeType = String(metadata.mimeType || '').split(';', 1)[0].trim();
    if (!isTextWritableMime(mimeType) || mimeType.startsWith('application/vnd.google-apps.')) {
      throw capError('GOOGLE_DRIVE_UPDATE_TEXT_ONLY', 415);
    }
    if (mimeType.startsWith('application/') && !['application/json', 'application/xml', 'application/javascript', 'application/x-yaml'].includes(mimeType)) {
      throw capError('GOOGLE_DRIVE_UPDATE_TEXT_ONLY', 415);
    }
    const updated = await requestRaw(fetchImpl, token,
      UPLOAD_API + '/files/' + id + '?uploadType=media&fields=id,name,mimeType,modifiedTime,size,webViewLink',
      {
        method: 'PATCH',
        body: content,
        contentType: mimeType || 'text/plain',
        code: 'GOOGLE_DRIVE_UPDATE_FAILED',
        signal: context?.signal,
      });
    return {
      provider: 'google-drive-api',
      accepted: true,
      file: requireFileIdentity(updated, 'GOOGLE_DRIVE_UPDATE_FAILED', 'PATCH', String(input.file_id).trim()),
      access_scope: 'drive.file',
    };
  });

  register(bus, {
    id: 'drive.files.delete',
    name: 'Google Drive file delete',
    category: 'files',
    description: 'Deletes one app-created or user-opened Google Drive file through the native Drive API after explicit owner approval.',
    input_schema: {
      type: 'object',
      properties: { file_id: { type: 'string', minLength: 1, maxLength: 500 } },
      required: ['file_id'],
      additionalProperties: false,
    },
    risk: 'HIGH',
    permissions: ['google.drive.delete'],
    approval: { required: true, scope: 'drive.files.delete', reason: 'GOOGLE_DRIVE_FILE_DELETE' },
    healthcheck: health,
  }, async (input, context) => {
    const id = encodeId(input.file_id);
    const token = await tokenFor(context);
    await request(fetchImpl, token, DRIVE_API + '/files/' + id, {
      method: 'DELETE',
      code: 'GOOGLE_DRIVE_DELETE_FAILED',
      signal: context?.signal,
    });
    return { provider: 'google-drive-api', accepted: true, file_id: input.file_id };
  });

  return [
    'drive.files.list',
    'drive.files.search',
    'drive.files.read',
    'drive.files.create',
    'drive.files.update',
    'drive.files.delete',
  ];
}
