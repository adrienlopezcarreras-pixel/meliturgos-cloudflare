import { fetchWithoutRedirect } from '../core/fetch-without-redirect.js';
import { createGoogleOAuthRuntime } from '../connectors/google-oauth-runtime.js';

const PEOPLE_API = 'https://people.googleapis.com/v1';
const MAX_LIST = 50;
const PERSON_FIELDS = 'names,emailAddresses,phoneNumbers,organizations,photos';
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

function limit(value, fallback = 20) {
  const n = Number(value);
  return Number.isInteger(n) ? Math.max(1, Math.min(MAX_LIST, n)) : fallback;
}

function personPath(value) {
  const resource = text(value, 'GOOGLE_CONTACT_RESOURCE_INVALID', 500);
  if (!resource.startsWith('people/')) throw capError('GOOGLE_CONTACT_RESOURCE_INVALID', 400);
  const id = resource.slice('people/'.length);
  if (!id || id === '.' || id.includes('/') || id.includes('..') || /[?#\\\s]/.test(id)) {
    throw capError('GOOGLE_CONTACT_RESOURCE_INVALID', 400);
  }
  return 'people/' + encodeURIComponent(id);
}

async function request(fetchImpl, token, url, {
  method = 'GET',
  body,
  code = 'GOOGLE_CONTACTS_REQUEST_FAILED',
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
  const raw = await response.text();
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TypeError('Expected a People API response object');
    }
    return parsed;
  } catch { throw capError(code + '_INVALID_RESPONSE', 502); }
}

// Google can omit an empty repeated field; a malformed field is not an empty address book.
function boundedPeopleRows(rows, max, code) {
  if (rows === undefined) return [];
  if (!Array.isArray(rows)) throw capError(code, 502);
  const bounded = rows.slice(0, max);
  if (bounded.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw capError(code, 502);
  }
  return bounded;
}

function register(bus, record, execute, healthcheck = null) {
  bus.discover({
    version: '1.0.0',
    provider: 'google-people-native',
    output_schema: objectOutput,
    health: 'DEGRADED',
    enabled: true,
    ...record,
  }, execute, healthcheck);
}

export function registerGoogleContactsCapabilities(bus, {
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
    const token = String(await resolveToken('google-contacts', {
      ...context,
      owner: ownerFor(context),
    }) || '').trim();
    if (!token) throw capError('GOOGLE_CONTACTS_AUTH_REQUIRED', 503);
    return token;
  };
  const health = async () => {
    try {
      const token = await tokenFor({ owner: env.MELITURGOS_USER });
      await request(fetchImpl, token,
        PEOPLE_API + '/people/me/connections?pageSize=1&personFields=names',
        { code: 'GOOGLE_CONTACTS_HEALTH_FAILED' });
      return { status: 'HEALTHY', transport: 'google-people-api' };
    } catch (cause) {
      const reason = String(cause?.code || cause?.message || 'GOOGLE_CONTACTS_HEALTH_FAILED').slice(0, 160);
      return {
        status: cause?.status === 403 || /AUTH_REQUIRED|_AUTH$/.test(reason) ? 'UNAVAILABLE' : 'DEGRADED',
        reason,
      };
    }
  };

  register(bus, {
    id: 'contacts.list',
    name: 'Google Contacts list',
    category: 'communication',
    description: 'Lists bounded contacts from the authenticated Google Contacts account via the native People API.',
    input_schema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST },
        page_token: { type: 'string', maxLength: 2000 },
      },
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['google.contacts.read'],
    healthcheck: health,
  }, async (input, context) => {
    const params = new URLSearchParams({
      pageSize: String(limit(input.limit)),
      personFields: PERSON_FIELDS,
      sortOrder: 'LAST_MODIFIED_DESCENDING',
    });
    if (input.page_token) params.set('pageToken', text(input.page_token, 'GOOGLE_CONTACT_PAGE_TOKEN_INVALID', 2000));
    const token = await tokenFor(context);
    const body = await request(fetchImpl, token, PEOPLE_API + '/people/me/connections?' + params.toString(), {
      code: 'GOOGLE_CONTACTS_LIST_FAILED',
      signal: context?.signal,
    });
    const max = limit(input.limit);
    if (body.nextPageToken !== undefined && typeof body.nextPageToken !== 'string') {
      throw capError('GOOGLE_CONTACTS_LIST_FAILED_INVALID_RESPONSE', 502);
    }
    const connections = boundedPeopleRows(body.connections, max, 'GOOGLE_CONTACTS_LIST_FAILED_INVALID_RESPONSE');
    return {
      provider: 'google-people-api',
      contacts: connections,
      count: connections.length,
      next_page_token: body.nextPageToken || '',
      has_more: Boolean(body.nextPageToken) || (body.connections?.length || 0) > max,
      access_scope: 'contacts.readonly',
    };
  });

  register(bus, {
    id: 'contacts.search',
    name: 'Google Contacts search',
    category: 'communication',
    description: 'Searches the authenticated Google Contacts address book by bounded name, email or phone query using the native People API.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 300 },
        limit: { type: 'integer', minimum: 1, maximum: 30 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['google.contacts.read'],
    healthcheck: health,
  }, async (input, context) => {
    const search = text(input.query, 'GOOGLE_CONTACT_QUERY_INVALID', 300);
    const token = await tokenFor(context);
    const searchLimit = Math.min(30, limit(input.limit, 10));
    const pageSize = String(searchLimit);
    // Google requires a warmup request with an empty query before each search
    // session so its contacts search cache is fresh.
    const warmup = new URLSearchParams({
      query: '',
      pageSize: '1',
      readMask: PERSON_FIELDS,
    });
    await request(fetchImpl, token, PEOPLE_API + '/people:searchContacts?' + warmup.toString(), {
      code: 'GOOGLE_CONTACTS_SEARCH_WARMUP_FAILED',
      signal: context?.signal,
    });
    const params = new URLSearchParams({
      query: search,
      pageSize,
      readMask: PERSON_FIELDS,
    });
    const body = await request(fetchImpl, token, PEOPLE_API + '/people:searchContacts?' + params.toString(), {
      code: 'GOOGLE_CONTACTS_SEARCH_FAILED',
      signal: context?.signal,
    });
    const results = boundedPeopleRows(body.results, searchLimit, 'GOOGLE_CONTACTS_SEARCH_FAILED_INVALID_RESPONSE');
    const contacts = results.map(row => {
      if (!row.person || typeof row.person !== 'object' || Array.isArray(row.person)) {
        throw capError('GOOGLE_CONTACTS_SEARCH_FAILED_INVALID_RESPONSE', 502);
      }
      return row.person;
    });
    return {
      provider: 'google-people-api',
      query: search,
      contacts,
      count: contacts.length,
      has_more: (body.results?.length || 0) > searchLimit,
      incomplete_search: contacts.length >= searchLimit,
      access_scope: 'contacts.readonly',
    };
  });

  register(bus, {
    id: 'contacts.read',
    name: 'Google Contact read',
    category: 'communication',
    description: 'Reads one Google Contact resource by its fixed People API resource name.',
    input_schema: {
      type: 'object',
      properties: { resource_name: { type: 'string', minLength: 8, maxLength: 500 } },
      required: ['resource_name'],
      additionalProperties: false,
    },
    risk: 'LOW',
    permissions: ['google.contacts.read'],
  }, async (input, context) => {
    const resource = personPath(input.resource_name);
    const params = new URLSearchParams({ personFields: PERSON_FIELDS });
    const token = await tokenFor(context);
    const person = await request(fetchImpl, token, PEOPLE_API + '/' + resource + '?' + params.toString(), {
      code: 'GOOGLE_CONTACTS_READ_FAILED',
      signal: context?.signal,
    });
    if (person.resourceName !== String(input.resource_name).trim()) {
      throw capError('GOOGLE_CONTACTS_READ_FAILED_INVALID_RESPONSE', 502);
    }
    return {
      provider: 'google-people-api',
      contact: person,
      access_scope: 'contacts.readonly',
    };
  });

  return ['contacts.list', 'contacts.search', 'contacts.read'];
}
