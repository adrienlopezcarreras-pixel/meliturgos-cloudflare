import { permissionBrokerPrincipal, permissionBrokerDeviceAllowed, unauthorizedResponse, rejectCrossSiteMutation } from '../core/security.js';
import { activeCopilotCredentialId, activeD1CopilotCredential } from '../devices/companion-mcp-copilot-auth.js';

const API = '/api/permissions/v1';
const UI = '/permission-center';
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Reserved no-expiry marker, not a calendar date. Existing atomic SQL fences
// (ACTIVE and expires_at > now) remain effective without a schema migration.
const UNTIL_REVOKED = Number.MAX_SAFE_INTEGER;
const SCOPES = new Set([
  'companion:status', 'companion:control', 'companion:powershell',
  'browser:control', 'mel:execute', 'via:execute',
  'media:read', 'files:read', 'files:write',
]);
// A scope is grantable only after its consumer enforces it at every execution
// boundary. New Companion scopes remain opt-in and fail closed by default.
const IMPLEMENTED_SCOPES = new Set(['companion:powershell', 'mel:execute']);
export const COPILOT_CREDENTIAL_SCOPE = 'companion:copilot:credential';
const NO_STORE = { 'cache-control': 'no-store' };

export function copilotPowerShellProbeScope(env, tool) {
  if (!['exec', 'wait'].includes(tool) ||
      env?.[tool === 'exec' ? 'COPILOT_MCP_GUARDED_EXEC_ENABLED' : 'COPILOT_MCP_GUARDED_WAIT_ENABLED'] !== 'true') return null;
  const sha = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? String(MEL_DEPLOYED_GIT_SHA || '') : '';
  return /^[a-f0-9]{40}$/.test(sha) ? `companion:copilot:${tool}-probe:${sha}` : null;
}
export function copilotCompanionToolScope(env, tool) {
  if (tool !== 'observe' || env?.COPILOT_MCP_GUARDED_OBSERVE_ENABLED !== 'true') return null;
  const sha = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? String(MEL_DEPLOYED_GIT_SHA || '') : '';
  return /^[a-f0-9]{40}$/.test(sha) ? `companion:copilot:${tool}:${sha}` : null;
}
function probeTool(scope) {
  return /^companion:copilot:(exec|wait)-probe:[a-f0-9]{40}$/.exec(scope)?.[1] || null;
}
function companionTool(scope) {
  return /^companion:copilot:(observe):[a-f0-9]{40}$/.exec(scope)?.[1] || null;
}
function scopeAllowed(scope) {
  return SCOPES.has(scope) || scope === COPILOT_CREDENTIAL_SCOPE || !!probeTool(scope) || !!companionTool(scope);
}
function scopeImplemented(env, scope) {
  const tool = probeTool(scope);
  const companion = companionTool(scope);
  return IMPLEMENTED_SCOPES.has(scope) ||
    (scope === COPILOT_CREDENTIAL_SCOPE &&
      (!!copilotPowerShellProbeScope(env, 'exec') || !!copilotCompanionToolScope(env, 'observe'))) ||
    (!!tool && scope === copilotPowerShellProbeScope(env, tool)) ||
    (!!companion && scope === copilotCompanionToolScope(env, companion));
}
function requiresExactDevice(scope) {
  return ['companion:powershell', 'mel:execute', COPILOT_CREDENTIAL_SCOPE].includes(scope) ||
    !!probeTool(scope) || !!companionTool(scope);
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}
function fail(code, status = 400) {
  return json({ ok: false, code }, status);
}
function clean(value, max = 160) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function safeId(value) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(String(value || ''));
}
async function ensureTables(db) {
  if (!db?.prepare) throw Object.assign(new Error('PERMISSION_BROKER_DB_REQUIRED'), { status: 503 });
  // No backfill: existing devices do not acquire a Broker identity automatically.
  await db.prepare(`CREATE TABLE IF NOT EXISTS permission_device_bindings (
    device_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
  )`).run();
  // Assignment is provisioned only by a trusted registration path, never by
  // an execution request. No implicit ownership of historical jobs.
  await db.prepare(`CREATE TABLE IF NOT EXISTS permission_job_bindings (
    job_id TEXT PRIMARY KEY,
    job_created_at INTEGER NOT NULL,
    owner_id TEXT NOT NULL
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS permission_grants (
    grant_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    resource TEXT NOT NULL,
    device_id TEXT,
    status TEXT NOT NULL,
    issued_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER,
    idempotency_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    UNIQUE(owner_id, idempotency_key)
  )`).run();
  await db.prepare(`CREATE INDEX IF NOT EXISTS idx_permission_grants_owner_status
    ON permission_grants(owner_id, status, expires_at)`).run();
  await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_copilot_credential_grant_once
    ON permission_grants(owner_id, scope, resource, device_id)
    WHERE scope='companion:copilot:credential'`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS copilot_status_credentials (
    credential_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, digest TEXT NOT NULL,
    audience TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, revoked_at INTEGER
  )`).run();
  await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_copilot_status_owner_active
    ON copilot_status_credentials(owner_id) WHERE status='ACTIVE'`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS permission_audit (
    event_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    grant_id TEXT,
    action TEXT NOT NULL,
    event_at INTEGER NOT NULL,
    details_json TEXT NOT NULL
  )`).run();
  await db.prepare(`CREATE INDEX IF NOT EXISTS idx_permission_audit_owner_time
    ON permission_audit(owner_id, event_at)`).run();
  // Audit immutability is enforced by SQLite, not merely by route convention.
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS permission_audit_no_update
    BEFORE UPDATE ON permission_audit
    BEGIN SELECT RAISE(ABORT, 'PERMISSION_AUDIT_APPEND_ONLY'); END`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS permission_audit_no_delete
    BEFORE DELETE ON permission_audit
    BEGIN SELECT RAISE(ABORT, 'PERMISSION_AUDIT_APPEND_ONLY'); END`).run();
}
async function hash(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(x => x.toString(16).padStart(2, '0')).join('');
}
function toGrant(row, now = Date.now()) {
  if (!row) return null;
  return {
    id: row.grant_id, owner: row.owner_id, scope: row.scope,
    resource: row.resource, device_id: row.device_id || null,
    status: row.status, effective_status: row.status === 'ACTIVE' && Number(row.expires_at) <= now ? 'EXPIRED' : row.status,
    issued_by: row.issued_by,
    created_at: Number(row.created_at), expires_at: Number(row.expires_at),
    until_revoked: Number(row.expires_at) === UNTIL_REVOKED,
    revoked_at: row.revoked_at == null ? null : Number(row.revoked_at),
  };
}
async function appendAudit(db, owner, actor, grantId, action, details, now) {
  await db.prepare(`INSERT INTO permission_audit
    (event_id, owner_id, actor_id, grant_id, action, event_at, details_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), owner, actor, grantId || null, action, now, JSON.stringify(details || {})).run();
}
async function listGrants(db, owner, grantId = null) {
  const sql = `SELECT grant_id, owner_id, scope, resource, device_id, status,
    issued_by, created_at, expires_at, revoked_at FROM permission_grants
    WHERE owner_id = ?` + (grantId === null ? '' : ' AND grant_id = ?') + ' ORDER BY created_at DESC LIMIT 200';
  const result = await db.prepare(sql).bind(...(grantId === null ? [owner] : [owner, grantId])).all();
  return (result.results || []).map(row => toGrant(row));
}
function receiptGrantId(url) {
  const ids = url.searchParams.getAll('grant_id');
  if (ids.length === 0) return null;
  if (ids.length !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ids[0])) return false;
  return ids[0];
}
async function handleCreate(request, env, principal, now) {
  let body;
  try { body = await request.json(); } catch { return fail('INVALID_JSON'); }
  const { actor, owner } = principal;
  const scope = clean(body?.scope, 80);
  const resource = typeof body?.resource === 'string' ? body.resource : '';
  const deviceId = typeof body?.device_id === 'string' ? body.device_id : null;
  const ttl = Number(body?.ttl_seconds);
  const permanent = body?.until_revoked === true;
  const idem = request.headers.get('idempotency-key') || '';
  if (!scopeAllowed(scope)) return fail('PERMISSION_SCOPE_NOT_ALLOWED', 403);
  if (scope === 'mel:execute' || !scopeImplemented(env, scope)) return fail('PERMISSION_SCOPE_NOT_IMPLEMENTED', 501);
  if (scope === COPILOT_CREDENTIAL_SCOPE &&
      (actor !== String(env.MELITURGOS_USER || '') ||
       owner !== String(env.MEL_PERMISSION_OWNER_ID || env.MELITURGOS_USER || '') ||
       (resource !== activeCopilotCredentialId(env) && !await activeD1CopilotCredential(env, owner, resource))))
    return fail('COPILOT_CREDENTIAL_ENROLLMENT_DENIED', 403);
  if (!resource) return fail('PERMISSION_RESOURCE_REQUIRED');
  if (resource !== '*' && !safeId(resource)) return fail('PERMISSION_RESOURCE_INVALID');
  if (deviceId && !safeId(deviceId)) return fail('PERMISSION_DEVICE_INVALID');
  if (requiresExactDevice(scope) && (!deviceId || resource === '*' || resource !== deviceId)) return fail(scope === 'companion:powershell' ? 'POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE' : 'EXECUTION_GRANT_REQUIRES_EXACT_DEVICE', 400);
  if (!permissionBrokerDeviceAllowed(env, principal, deviceId)) return fail('PERMISSION_DEVICE_NOT_ALLOWED', 403);
  if (Object.hasOwn(body, 'until_revoked') && body.until_revoked !== true) return fail('PERMISSION_DURATION_INVALID');
  if (permanent && Object.hasOwn(body, 'ttl_seconds')) return fail('PERMISSION_DURATION_INVALID');
  if (!permanent && (!Number.isSafeInteger(ttl) || ttl < 60 || ttl * 1000 > MAX_TTL_MS)) return fail('PERMISSION_TTL_OUT_OF_RANGE');
  if ((probeTool(scope) && (permanent || ttl > 3600)) || (companionTool(scope) && permanent))
    return fail('PERMISSION_TTL_OUT_OF_RANGE');
  if (scope === COPILOT_CREDENTIAL_SCOPE && permanent) return fail('PERMISSION_TTL_OUT_OF_RANGE');
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idem)) return fail('IDEMPOTENCY_KEY_REQUIRED');
  const bodyHash = await hash(JSON.stringify({ scope, resource, device_id: deviceId, ...(permanent ? { until_revoked: true } : { ttl_seconds: ttl }) }));
  const existing = await env.DB.prepare('SELECT * FROM permission_grants WHERE owner_id=? AND idempotency_key=?')
    .bind(owner, idem).first();
  if (existing) {
    if (existing.request_hash !== bodyHash) return fail('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST', 409);
    return json({ ok: true, replayed: true, grant: toGrant(existing) });
  }
  const grantId = crypto.randomUUID();
  const expiresAt = permanent ? UNTIL_REVOKED : now + ttl * 1000;
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO permission_grants
        (grant_id, owner_id, scope, resource, device_id, status, issued_by, created_at,
         expires_at, revoked_at, idempotency_key, request_hash)
        VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, NULL, ?, ?)`)
        .bind(grantId, owner, scope, resource, deviceId, actor, now, expiresAt, idem, bodyHash),
      env.DB.prepare(`INSERT INTO permission_audit
        (event_id, owner_id, actor_id, grant_id, action, event_at, details_json)
        VALUES (?, ?, ?, ?, 'GRANT_CREATED', ?, ?)`)
        .bind(crypto.randomUUID(), owner, actor, grantId, now, JSON.stringify({ scope, resource, device_id: deviceId, expires_at: expiresAt, ...(permanent ? { until_revoked: true } : {}) })),
    ]);
  } catch (error) {
    const raced = await env.DB.prepare('SELECT * FROM permission_grants WHERE owner_id=? AND idempotency_key=?')
      .bind(owner, idem).first();
    if (raced) return raced.request_hash === bodyHash
      ? json({ ok: true, replayed: true, grant: toGrant(raced) })
      : fail('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST', 409);
    if (scope === COPILOT_CREDENTIAL_SCOPE) {
      const enrolled = await env.DB.prepare('SELECT grant_id FROM permission_grants WHERE owner_id=? AND scope=? AND resource=? AND device_id=?')
        .bind(owner, scope, resource, deviceId).first();
      if (enrolled) return fail('COPILOT_CREDENTIAL_ALREADY_ENROLLED', 409);
    }
    throw error;
  }
  return json({ ok: true, replayed: false, grant: toGrant(await env.DB.prepare('SELECT * FROM permission_grants WHERE grant_id=?').bind(grantId).first()) }, 201);
}
async function handleRevoke(request, env, actor, owner, grantId, now) {
  const row = await env.DB.prepare('SELECT * FROM permission_grants WHERE grant_id=? AND owner_id=?')
    .bind(grantId, owner).first();
  if (!row) return fail('PERMISSION_GRANT_NOT_FOUND', 404);
  if (row.status !== 'REVOKED') {
    await env.DB.batch([
      env.DB.prepare(`UPDATE permission_grants SET status='REVOKED', revoked_at=?
        WHERE grant_id=? AND owner_id=? AND status='ACTIVE'`).bind(now, grantId, owner),
      env.DB.prepare(`INSERT INTO permission_audit
        (event_id, owner_id, actor_id, grant_id, action, event_at, details_json)
        SELECT ?, ?, ?, ?, 'GRANT_REVOKED', ?, '{}'
        WHERE NOT EXISTS (
          SELECT 1 FROM permission_audit WHERE grant_id=? AND action='GRANT_REVOKED'
        )`)
        .bind('revoke-' + grantId, owner, actor, grantId, now, grantId),
    ]);
  }
  const updated = await env.DB.prepare('SELECT * FROM permission_grants WHERE grant_id=?').bind(grantId).first();
  return json({ ok: true, grant: toGrant(updated) });
}
async function rotateCopilotStatusCredential(request, env, principal, now) {
  if (env.COPILOT_MCP_D1_CREDENTIALS_ENABLED !== 'true') return fail('COPILOT_CREDENTIAL_ROTATION_DISABLED', 403);
  let body;
  try { body = await request.json(); } catch { return fail('INVALID_JSON'); }
  const ttl = body?.ttl_seconds;
  if (!Number.isSafeInteger(ttl) || ttl < 60 || ttl * 1000 > MAX_TTL_MS)
    return fail('PERMISSION_TTL_OUT_OF_RANGE');
  let resource;
  try { resource = new URL(env.MCP_RESOURCE_URL); } catch { return fail('MCP_OAUTH_NOT_CONFIGURED', 503); }
  if (resource.protocol !== 'https:' || resource.username || resource.password ||
      resource.search || resource.hash || !resource.pathname.endsWith('/mcp') ||
      resource.href !== env.MCP_RESOURCE_URL) return fail('MCP_OAUTH_NOT_CONFIGURED', 503);
  const random = crypto.getRandomValues(new Uint8Array(32));
  const token = 'melcp_' + btoa(String.fromCharCode(...random)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const digest = await hash(token);
  const id = crypto.randomUUID(), expiresAt = now + ttl * 1000;
  await env.DB.batch([
    env.DB.prepare("UPDATE copilot_status_credentials SET status='REVOKED',revoked_at=? WHERE owner_id=? AND status='ACTIVE'")
      .bind(now, principal.owner),
    env.DB.prepare(`INSERT INTO copilot_status_credentials
      (credential_id,owner_id,digest,audience,status,created_at,expires_at,revoked_at)
      VALUES(?,?,?,?,'ACTIVE',?,?,NULL)`).bind(id, principal.owner, digest, resource.href, now, expiresAt),
    env.DB.prepare(`INSERT INTO permission_audit
      (event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
      VALUES(?,?,?,NULL,'COPILOT_STATUS_CREDENTIAL_ROTATED',?,?)`)
      .bind(crypto.randomUUID(), principal.owner, principal.actor, now, JSON.stringify({ credential_id: id, expires_at: expiresAt }))
  ]);
  return json({ ok: true, credential_id: id, token, expires_at: expiresAt, scope: 'companion:status' }, 201);
}
async function revokeCopilotStatusCredential(env, principal, id, now) {
  const row = await env.DB.prepare('SELECT status FROM copilot_status_credentials WHERE credential_id=? AND owner_id=?')
    .bind(id, principal.owner).first();
  if (!row) return fail('COPILOT_CREDENTIAL_NOT_FOUND', 404);
  if (row.status === 'ACTIVE') {
    await env.DB.batch([
      env.DB.prepare("UPDATE copilot_status_credentials SET status='REVOKED',revoked_at=? WHERE credential_id=? AND owner_id=? AND status='ACTIVE'")
        .bind(now, id, principal.owner),
      env.DB.prepare(`INSERT OR IGNORE INTO permission_audit
        (event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
        VALUES(?,?,?,NULL,'COPILOT_STATUS_CREDENTIAL_REVOKED',?,?)`)
        .bind('copilot-status-revoke-' + id, principal.owner, principal.actor, now, JSON.stringify({ credential_id: id }))
    ]);
  }
  return json({ ok: true, credential_id: id, status: 'REVOKED' });
}
async function handleAuthorize(request, env, principal, now) {
  let body;
  try { body = await request.json(); } catch { return fail('INVALID_JSON'); }
  const scope = clean(body?.scope, 80);
  const resource = typeof body?.resource === 'string' ? body.resource : '';
  const deviceId = typeof body?.device_id === 'string' ? body.device_id : '';
  const owner = principal.owner;
  if (!scopeAllowed(scope)) return fail('PERMISSION_SCOPE_NOT_ALLOWED', 403);
  if (scope === 'mel:execute' || !scopeImplemented(env, scope)) return fail('PERMISSION_SCOPE_NOT_IMPLEMENTED', 501);
  if (!resource) return fail('PERMISSION_RESOURCE_REQUIRED');
  if (resource !== '*' && !safeId(resource)) return fail('PERMISSION_RESOURCE_INVALID');
  if (requiresExactDevice(scope) && (!deviceId || resource === '*' || resource !== deviceId))
    return fail(scope === 'companion:powershell' ? 'POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE' : 'EXECUTION_GRANT_REQUIRES_EXACT_DEVICE', 400);
  if (!permissionBrokerDeviceAllowed(env, principal, deviceId)) return fail('PERMISSION_DEVICE_NOT_ALLOWED', 403);
  // PowerShell is always bound to one exact device. Do not let a legacy
  // wildcard row authorize it, even if such a row predates V1 validation.
  const exactExecution = requiresExactDevice(scope);
  const sql = exactExecution
    ? `SELECT * FROM permission_grants
       WHERE owner_id=? AND scope=? AND status='ACTIVE' AND expires_at>?
         AND resource=? AND device_id=?
       ORDER BY created_at DESC LIMIT 1`
    : `SELECT * FROM permission_grants
       WHERE owner_id=? AND scope=? AND status='ACTIVE' AND expires_at>?
         AND (resource=? OR resource='*')
         AND (device_id IS NULL OR device_id=?)
       ORDER BY CASE WHEN resource=? THEN 0 ELSE 1 END, created_at DESC LIMIT 1`;
  const bindings = exactExecution
    ? [owner, scope, now, resource, deviceId]
    : [owner, scope, now, resource, deviceId || '', resource];
  const row = await env.DB.prepare(sql).bind(...bindings).first();
  if (!row) return json({ ok: true, authorized: false, code: 'PERMISSION_GRANT_REQUIRED' }, 403);
  return json({ ok: true, authorized: true, grant: toGrant(row), checked_at: now });
}
const PAGE = `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Permission Center</title>
<style>body{font:16px system-ui;max-width:980px;margin:32px auto;padding:0 18px;color:#18202a}h1{font-size:1.8rem}p,small{color:#536171}.panel{border:1px solid #d5dce4;border-radius:12px;padding:18px;margin:18px 0}label{display:block;margin:10px 0 4px}input,select,button{font:inherit;padding:9px;border:1px solid #aeb8c4;border-radius:7px}button{cursor:pointer;background:#172b4d;color:white}button.danger{background:#8c1d18}.grant{padding:12px 0;border-top:1px solid #e1e6eb;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}.muted{color:#657384}.status{font-weight:600}code{overflow-wrap:anywhere}</style>
<body><h1>Permission Center</h1><p id="identity" role="status">Identification du propriétaire…</p><p>Autorisation centrale actuellement raccordée : PowerShell Companion sur un PC exact. Les autres capacités ne seront proposées qu'après raccordement de leurs contrôles d'exécution. Le consentement local Windows reste obligatoire.</p>
<div class="panel"><h2>Attribuer un droit</h2><form id="grant"><label for="scope">Permission</label><select id="scope"><option>companion:powershell</option><option disabled>mel:execute (qualification en cours)</option></select><label for="resource">Identifiant exact du PC</label><input id="resource" placeholder="DESKTOP-…" maxlength="180" required><label for="device">Appareil Windows</label><input id="device" placeholder="Même identifiant exact que le périmètre" maxlength="128" required><label for="ttl">Durée</label><select id="ttl"><option value="until_revoked" selected>Jusqu’à révocation</option><option value="3600">1 heure</option><option value="86400">24 heures</option><option value="604800">7 jours</option><option value="2592000">30 jours</option></select><p><button id="submitGrant" disabled>Attribuer explicitement</button></p></form><p id="message" role="status" aria-live="polite"></p></div>
<div class="panel"><h2>Appareils associés</h2><form id="bindDevice"><label for="bindingId">Identifiant exact</label><input id="bindingId" maxlength="128" required><p><button id="bindSubmit" disabled>Associer explicitement</button></p></form><div id="bindings">Chargement…</div></div><div class="panel"><h2>Droits existants</h2><div id="grants">Chargement…</div></div><div class="panel"><h2>Journal des opérations</h2><div id="audit">Chargement…</div></div>
<script>
const api='/api/permissions/v1';const msg=document.getElementById('message');
async function call(path,opts={}){const r=await fetch(api+path,{credentials:'same-origin',cache:'no-store',...opts,headers:{'content-type':'application/json',...(opts.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.code||'REQUEST_FAILED_'+r.status);return d}
let viewedOwner=null;let submitting=false;
const journalPrefix='mel.permission.pending.v1.';
async function requestFingerprint(identity){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));return [...new Uint8Array(bytes)].map(v=>v.toString(16).padStart(2,'0')).join('')}
async function withJournal(fn){if(!navigator.locks?.request)throw Error('PERMISSION_JOURNAL_UNAVAILABLE');return navigator.locks.request('mel-permission-journal-v1',{mode:'exclusive'},fn)}
async function reserveRequest(identity){const slot=journalPrefix+await requestFingerprint(identity);return withJournal(()=>{const existing=localStorage.getItem(slot);if(existing!==null){if(!/^[a-zA-Z0-9._:-]{16,128}$/.test(existing))throw Error('PERMISSION_JOURNAL_CORRUPT');return {slot,key:existing,retry:true}}let count=0;for(let i=0;i<localStorage.length;i++){if(localStorage.key(i)?.startsWith(journalPrefix))count++}if(count>=64)throw Error('PERMISSION_PENDING_LIMIT');const key=crypto.randomUUID();localStorage.setItem(slot,key);if(localStorage.getItem(slot)!==key)throw Error('PERMISSION_JOURNAL_UNAVAILABLE');return {slot,key,retry:false}})}
async function completeRequest(slot,key){return withJournal(()=>{if(localStorage.getItem(slot)===key)localStorage.removeItem(slot)})}
async function readIdentity(){const d=await call('/health');if(d.ok!==true||d.schema!=='mel.permission-broker/v1'||d.storage!=='D1'||typeof d.owner!=='string'||!d.owner)throw Error('PERMISSION_IDENTITY_UNVERIFIED');return d.owner}
async function requireOwner(owner){if(await readIdentity()!==owner)throw Error('PERMISSION_OWNER_CHANGED')}
function mutationHeaders(owner,extra={}){return {'x-mel-expected-permission-owner':encodeURIComponent(owner),...extra}}
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n}
let refreshGeneration=0;
function clearView(){viewedOwner=null;document.getElementById('identity').textContent='Identité non vérifiée';for(const id of ['grants','audit','bindings']){const root=document.getElementById(id);root.replaceChildren();root.textContent='Données indisponibles.'}document.getElementById('submitGrant').disabled=true;document.getElementById('bindSubmit').disabled=true}
async function refresh(){
  const generation=++refreshGeneration;clearView();
  try{
    const owner=await readIdentity(),opts={headers:mutationHeaders(owner)};
    const d=await call('/grants',opts),a=await call('/audit',opts),bindings=await call('/devices',opts);
    if(bindings.ok!==true||typeof bindings.can_enroll!=='boolean'||!Array.isArray(bindings.devices)||bindings.devices.some(v=>!v||typeof v.device_id!=='string'))throw Error('PERMISSION_DEVICE_INVENTORY_UNVERIFIED');
    if(d.ok!==true||d.schema!=='mel.permission-broker.grants/v1'||!Array.isArray(d.grants)||d.grants.some(g=>!g||g.owner!==owner)||a.ok!==true||!Array.isArray(a.events))throw Error('PERMISSION_INVENTORY_UNVERIFIED');
    await requireOwner(owner);
    if(generation!==refreshGeneration)return;
    const root=document.getElementById('grants'),audit=document.getElementById('audit');
    root.replaceChildren();audit.replaceChildren();
    if(!d.grants.length)root.textContent='Aucun droit attribué.';
    for(const g of d.grants){
      const row=el('div','grant'),left=el('div');
      left.append(el('strong','',g.scope),el('div','muted',g.resource+' · '+(g.until_revoked===true&&g.expires_at===Number.MAX_SAFE_INTEGER?'Jusqu’à révocation':new Date(g.expires_at).toLocaleString('fr-FR'))),el('div','muted','État : '+g.effective_status+' · propriétaire : '+g.owner));row.append(left);
      if(g.effective_status==='ACTIVE'&&g.expires_at>Date.now()){
        const b=el('button','danger','Révoquer');
        b.addEventListener('click',async()=>{
          if(b.disabled||viewedOwner!==g.owner)return;b.disabled=true;
          try{
            await requireOwner(g.owner);
            const receipt=await call('/grants/'+encodeURIComponent(g.id)+'/revoke',{method:'POST',headers:mutationHeaders(g.owner),body:'{}'});
            if(receipt.ok!==true||receipt.grant?.id!==g.id||receipt.grant?.owner!==g.owner||receipt.grant?.status!=='REVOKED')throw Error('PERMISSION_REVOCATION_UNCONFIRMED');
            const query='?grant_id='+encodeURIComponent(g.id);
            const inventory=await call('/grants'+query,opts),log=await call('/audit'+query,opts);
            if(inventory.ok!==true||!Array.isArray(inventory.grants)||inventory.grants.some(r=>r.owner!==g.owner)||inventory.grants.filter(r=>r.id===g.id&&r.status==='REVOKED'&&r.revoked_at===receipt.grant.revoked_at).length!==1||log.ok!==true||!Array.isArray(log.events)||log.events.filter(r=>r.grant_id===g.id&&r.action==='GRANT_REVOKED'&&r.at===receipt.grant.revoked_at).length!==1)throw Error('PERMISSION_REVOCATION_UNCONFIRMED');
            await requireOwner(g.owner);await refresh();msg.textContent='Droit révoqué.';
          }catch(e){++refreshGeneration;clearView();msg.textContent=e.message}finally{b.disabled=false}
        });row.append(b);
      }root.append(row);
    }
    if(!a.events.length)audit.textContent='Aucun événement enregistré.';
    for(const e of a.events){const row=el('div','grant');row.append(el('strong','',e.action),el('div','muted',new Date(e.at).toLocaleString('fr-FR')+' · '+e.actor+' · '+(e.grant_id||'—')));audit.append(row)}
    const deviceRoot=document.getElementById('bindings');deviceRoot.replaceChildren();
    if(!bindings.devices.length)deviceRoot.textContent='Aucun appareil associé.';
    for(const device of bindings.devices){
      const row=el('div','grant');row.append(el('strong','',device.device_id),el('span','muted',({REVOKED:'Révoqué',MISSING:'Absent',ROTATED:'Jeton renouvelé',HALTED:'Arrêté',ACTIVE:'Associé'})[device.status]||'État inconnu'));
      if(!device.revoked_at){
        const button=el('button','danger','Révoquer association');
        button.addEventListener('click',async()=>{
          if(button.disabled||viewedOwner!==owner||!confirm('Révoquer cette association et ses droits MEL ?'))return;
          button.disabled=true;
          try{
            await requireOwner(owner);
            const receipt=await call('/devices/'+encodeURIComponent(device.device_id)+'/revoke',{method:'POST',headers:mutationHeaders(owner),body:'{}'});
            const inventory=await call('/devices',opts);
            if(receipt.ok!==true||receipt.device_id!==device.device_id||receipt.revoked!==true||inventory.ok!==true||!Array.isArray(inventory.devices)||inventory.devices.filter(v=>v.device_id===device.device_id&&v.status==='REVOKED'&&v.revoked_at!=null).length!==1)throw Error('PERMISSION_DEVICE_REVOCATION_UNCONFIRMED');
            await requireOwner(owner);await refresh();msg.textContent='Association révoquée.';
          }catch(e){++refreshGeneration;clearView();msg.textContent=e.message}
        });row.append(button);
      }deviceRoot.append(row);
    }
    document.getElementById('bindSubmit').disabled=bindings.can_enroll!==true;
    viewedOwner=owner;document.getElementById('identity').textContent='Propriétaire connecté : '+owner;document.getElementById('submitGrant').disabled=submitting;
  }catch(e){if(generation===refreshGeneration){clearView();throw e}}
}
document.getElementById('bindDevice').addEventListener('submit',async e=>{
  e.preventDefault();const button=document.getElementById('bindSubmit');if(button.disabled||!viewedOwner||!confirm('Associer cet appareil à votre compte ?'))return;
  const owner=viewedOwner,deviceId=document.getElementById('bindingId').value;button.disabled=true;
  try{
    await requireOwner(owner);
    const receipt=await call('/devices',{method:'POST',headers:mutationHeaders(owner),body:JSON.stringify({device_id:deviceId,confirm:true})});
    const inventory=await call('/devices',{headers:mutationHeaders(owner)});
    if(receipt.ok!==true||receipt.device_id!==deviceId||inventory.ok!==true||!Array.isArray(inventory.devices)||inventory.devices.filter(v=>v.device_id===deviceId&&v.status==='ACTIVE'&&v.revoked_at==null).length!==1)throw Error('PERMISSION_DEVICE_ENROLLMENT_UNCONFIRMED');
    await requireOwner(owner);await refresh();msg.textContent='Association enregistrée.';
  }catch(e){++refreshGeneration;clearView();msg.textContent=e.message}
});
document.getElementById('scope').addEventListener('change',()=>{const exactExecution=['companion:powershell','mel:execute'].includes(document.getElementById('scope').value);document.getElementById('device').required=exactExecution;document.getElementById('resource').placeholder=exactExecution?'Identifiant exact du PC':'Identifiant de ressource';});document.getElementById('device').required=true;
document.getElementById('grant').addEventListener('submit',async e=>{
  e.preventDefault();const button=document.getElementById('submitGrant');if(button.disabled||submitting||!viewedOwner)return;submitting=true;button.disabled=true;
  const owner=viewedOwner;
  try{
    await requireOwner(owner);
    const scope=document.getElementById('scope').value,resource=document.getElementById('resource').value,device=document.getElementById('device').value,duration=document.getElementById('ttl').value,permanent=duration==='until_revoked',ttl=Number(duration);
    if(scope!=='companion:powershell'||!device||resource==='*'||resource!==device)throw Error('POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE');
    const body=JSON.stringify({scope,resource,device_id:device,...(permanent?{until_revoked:true}:{ttl_seconds:ttl})}),requestIdentity=JSON.stringify([owner,body]);
    const {slot,key,retry}=await reserveRequest(requestIdentity);
    await requireOwner(owner);
    const receipt=await call('/grants',{method:'POST',headers:mutationHeaders(owner,{'idempotency-key':key}),body});
    const g=receipt.grant;
    if(receipt.ok!==true||typeof receipt.replayed!=='boolean'||(receipt.replayed&&!retry)||!g||typeof g.id!=='string'||g.owner!==owner||g.scope!==scope||g.resource!==resource||g.device_id!==device||!Number.isSafeInteger(g.created_at)||!Number.isSafeInteger(g.expires_at)||(permanent?(g.until_revoked!==true||g.expires_at!==Number.MAX_SAFE_INTEGER):(g.until_revoked===true||g.expires_at-g.created_at!==ttl*1000))||!['ACTIVE','REVOKED'].includes(g.status))throw Error('PERMISSION_RECEIPT_UNCONFIRMED');
    const query='?grant_id='+encodeURIComponent(g.id);
    const inventory=await call('/grants'+query,{headers:mutationHeaders(owner)}),audit=await call('/audit'+query,{headers:mutationHeaders(owner)});
    const rows=inventory.grants,events=audit.events;
    if(inventory.ok!==true||inventory.schema!=='mel.permission-broker.grants/v1'||!Array.isArray(rows)||rows.some(row=>row.owner!==owner)||rows.filter(row=>row.id===g.id&&row.scope===scope&&row.resource===resource&&row.device_id===device&&row.created_at===g.created_at&&row.expires_at===g.expires_at&&(!permanent||row.until_revoked===true)&&row.status===g.status&&row.revoked_at===g.revoked_at).length!==1||audit.ok!==true||!Array.isArray(events)||events.filter(row=>row.grant_id===g.id&&row.action==='GRANT_CREATED'&&row.actor===g.issued_by&&row.at===g.created_at&&row.details?.scope===scope&&row.details?.resource===resource&&row.details?.device_id===device&&row.details?.expires_at===g.expires_at&&(!permanent||row.details?.until_revoked===true)).length!==1)throw Error('PERMISSION_RECEIPT_UNCONFIRMED');
    if(g.status==='REVOKED'&&events.filter(row=>row.grant_id===g.id&&row.action==='GRANT_REVOKED'&&row.at===g.revoked_at).length!==1)throw Error('PERMISSION_RECEIPT_UNCONFIRMED');
    await requireOwner(owner);
    await completeRequest(slot,key);
    msg.textContent=g.status==='REVOKED'||g.expires_at<=Date.now()?'Ancienne demande clôturée : droit expiré ou révoqué. Aucun nouveau droit.':'Droit attribué et journalisé.';
    await refresh();
  }catch(err){if(err.message==='PERMISSION_OWNER_CHANGED'||err.message==='PERMISSION_IDENTITY_UNVERIFIED'){++refreshGeneration;clearView()}msg.textContent=err.message}finally{submitting=false;button.disabled=!viewedOwner}
});
refresh().catch(e=>{msg.textContent='Échec du chargement : '+e.message});
</script></body></html>`;

export async function assertPermissionGrant(env, { owner, scope, resource, deviceId = '', grantId = null } = {}, now = Date.now()) {
  await ensureTables(env?.DB);
  if (!owner || !scopeAllowed(scope) || typeof resource !== 'string' || !resource.trim())
    return { ok: false, code: 'PERMISSION_CONTEXT_INVALID' };
  if (!scopeImplemented(env, scope))
    return { ok: false, code: 'PERMISSION_SCOPE_NOT_IMPLEMENTED' };
  if (resource !== '*' && !safeId(resource)) return { ok: false, code: 'PERMISSION_RESOURCE_INVALID' };
  const powershell = scope === 'companion:powershell';
  const exactExecution = requiresExactDevice(scope);
  if (exactExecution && (!deviceId || resource === '*' || resource !== deviceId))
    return { ok: false, code: powershell ? 'POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE' : 'EXECUTION_GRANT_REQUIRES_EXACT_DEVICE' };
  if (grantId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(grantId)))
    return { ok: false, code: 'PERMISSION_GRANT_ID_INVALID' };
  const primaryOwner = String(env.MEL_PERMISSION_OWNER_ID || env.MELITURGOS_USER || '');
  const actor = owner === primaryOwner ? String(env.MELITURGOS_USER || '') : String(env.MEL_PERMISSION_SECONDARY_USER || '');
  if (!permissionBrokerDeviceAllowed(env, { owner, actor }, deviceId))
    return { ok: false, code: 'PERMISSION_DEVICE_NOT_ALLOWED' };
  const resourcePredicate = exactExecution
    ? 'resource=? AND device_id=?'
    : "(resource=? OR resource='*') AND (device_id IS NULL OR device_id=?)";
  const grantPredicate = grantId === null ? '' : ' AND grant_id=?';
  const bindings = [owner, scope, now, resource, deviceId];
  if (grantId !== null) bindings.push(grantId);
  const sql = "SELECT grant_id FROM permission_grants WHERE owner_id=? AND scope=? AND status='ACTIVE' AND expires_at>? AND " +
    resourcePredicate + grantPredicate + " ORDER BY created_at DESC LIMIT 1";
  const row = await env.DB.prepare(sql).bind(...bindings).first();
  return row ? { ok: true, grant_id: row.grant_id } : { ok: false, code: 'PERMISSION_GRANT_REQUIRED' };
}

export async function maybeHandlePermissionBroker(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== UI && !url.pathname.startsWith(API)) return null;
  // Authentication is scoped to the Broker. Do not allow release-smoke
  // credentials or caller-provided owner headers to select an identity.
  const blockedMutation = rejectCrossSiteMutation(request);
  if (blockedMutation) return blockedMutation;
  const principal = permissionBrokerPrincipal(request, env);
  if (!principal) return unauthorizedResponse(request);
  const { actor, owner } = principal;
  const canEnroll = actor === String(env.MELITURGOS_USER || '') && owner === String(env.MEL_PERMISSION_OWNER_ID || env.MELITURGOS_USER || '');
  // The expected identity is a comparison guard, never a source of authority.
  // Native/legacy clients without this optional header retain compatibility.
  const expectedOwner = request.headers.get('x-mel-expected-permission-owner');
  if (expectedOwner !== null && expectedOwner !== encodeURIComponent(owner))
    return fail('PERMISSION_OWNER_CHANGED', 409);
  try {
    await ensureTables(env.DB);
    if (url.pathname === UI && request.method === 'GET') {
      return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', ...NO_STORE } });
    }
    if (url.pathname === API + '/health' && request.method === 'GET') {
      return json({ ok: true, schema: 'mel.permission-broker/v1', storage: 'D1', owner });
    }
    if (url.pathname === API + '/grants' && request.method === 'GET') {
      const grantId = receiptGrantId(url);
      if (grantId === false) return fail('PERMISSION_GRANT_ID_INVALID');
      return json({ ok: true, schema: 'mel.permission-broker.grants/v1', grants: await listGrants(env.DB, owner, grantId) });
    }
    if (url.pathname === API + '/grants' && request.method === 'POST') {
      return await handleCreate(request, env, principal, Date.now());
    }
    if (url.pathname === API + '/authorize' && request.method === 'POST') {
      return await handleAuthorize(request, env, principal, Date.now());
    }
    if (url.pathname === API + '/copilot-credentials/rotate' && request.method === 'POST')
      return canEnroll ? await rotateCopilotStatusCredential(request, env, principal, Date.now()) : fail('PERMISSION_PRIMARY_OWNER_REQUIRED', 403);
    const credentialRevoke = url.pathname.match(/^\/api\/permissions\/v1\/copilot-credentials\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/revoke$/);
    if (credentialRevoke && request.method === 'POST')
      return canEnroll ? await revokeCopilotStatusCredential(env, principal, credentialRevoke[1], Date.now()) : fail('PERMISSION_PRIMARY_OWNER_REQUIRED', 403);
    const match = url.pathname.match(/^\/api\/permissions\/v1\/grants\/([a-zA-Z0-9-]{36})\/revoke$/);
    if (match && request.method === 'POST') return await handleRevoke(request, env, actor, owner, match[1], Date.now());
    // Dedicated, explicit mission assignment. Do not turn the general MAX
    // queue into an externally claimable work queue. The primary owner can
    // register an eligible new MEL WORK job to their own namespace only.
    const jobAssign = url.pathname.match(/^\/api\/permissions\/v1\/jobs\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/assign$/);
    if (jobAssign && request.method === 'POST') {
      if (!canEnroll) return fail('PERMISSION_JOB_ASSIGNMENT_PRIMARY_ONLY',403);
      if (env.MEL_WORK_JOB_ASSIGNMENT_ENABLED !== 'true') return fail('PERMISSION_JOB_ASSIGNMENT_DISABLED',501);
      let body;
      try { body = await request.json(); } catch { return fail('INVALID_JSON'); }
      const jobId=jobAssign[1], generation=body?.job_created_at;
      if (body?.confirm !== true || !Number.isSafeInteger(generation) || generation<=0 ||
          Object.hasOwn(body,'owner') || Object.hasOwn(body,'owner_id'))
        return fail('PERMISSION_JOB_ASSIGNMENT_CONFIRMATION_REQUIRED',400);
      const now=Date.now();
      const [write]=await env.DB.batch([
        env.DB.prepare(`INSERT INTO permission_job_bindings(job_id,job_created_at,owner_id)
          SELECT id,created_at,? FROM dev_jobs
          WHERE id=? AND created_at=? AND requested_by='mel-work'
            AND status='QUEUED' AND result_json IS NULL
          ON CONFLICT(job_id) DO NOTHING`).bind(owner,jobId,generation),
        env.DB.prepare(`INSERT INTO permission_audit(event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
          SELECT ?,?,?,NULL,'JOB_BOUND',?,? WHERE changes()=1`)
          .bind(crypto.randomUUID(),owner,actor,now,JSON.stringify({job_id:jobId,job_created_at:generation}))
      ]);
      const row=await env.DB.prepare(`SELECT b.job_id,b.job_created_at,b.owner_id
        FROM permission_job_bindings b JOIN dev_jobs j ON j.id=b.job_id AND j.created_at=b.job_created_at
        WHERE b.job_id=? AND b.job_created_at=? AND b.owner_id=? AND j.requested_by='mel-work'`).bind(jobId,generation,owner).first();
      if (!row) return fail('PERMISSION_JOB_ASSIGNMENT_CONFLICT_OR_UNAVAILABLE',409);
      const created=Number(write.meta?.changes || 0)===1;
      return json({ok:true,job_id:row.job_id,job_created_at:row.job_created_at,owner:row.owner_id,replayed:!created},created?201:200);
    }
    // Only the primary owner can enroll existing legacy computers: their
    // pairing records do not establish secondary ownership.
    if (url.pathname === API + '/devices' && request.method === 'POST') {
      if (!canEnroll)
        return fail('PERMISSION_DEVICE_ENROLLMENT_PRIMARY_ONLY', 403);
      let body;
      try { body = await request.json(); } catch { return fail('INVALID_JSON'); }
      const deviceId = body?.device_id;
      if (typeof deviceId !== 'string' || !safeId(deviceId) || body?.confirm !== true)
        return fail('PERMISSION_DEVICE_ENROLLMENT_CONFIRMATION_REQUIRED', 400);
      if (!permissionBrokerDeviceAllowed(env, principal, deviceId)) return fail('PERMISSION_DEVICE_NOT_ALLOWED', 403);
      const now = Date.now();
      const [result] = await env.DB.batch([
        env.DB.prepare(`INSERT INTO permission_device_bindings(device_id,owner_id,token_hash,created_at,revoked_at)
          SELECT id,?,token_hash,?,NULL FROM computer_devices WHERE id=? AND halted=0
          ON CONFLICT(device_id) DO UPDATE SET token_hash=excluded.token_hash,created_at=excluded.created_at,revoked_at=NULL
          WHERE permission_device_bindings.owner_id=excluded.owner_id
            AND permission_device_bindings.revoked_at IS NOT NULL
            AND permission_device_bindings.token_hash<>excluded.token_hash`).bind(owner,now,deviceId),
        env.DB.prepare(`INSERT INTO permission_audit(event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
          SELECT ?,?,?,NULL,'DEVICE_BOUND',?,? WHERE changes()=1`)
          .bind(crypto.randomUUID(),owner,actor,now,JSON.stringify({device_id:deviceId}))
      ]);
      if (Number(result.meta?.changes || 0) !== 1)
        return fail('PERMISSION_DEVICE_ENROLLMENT_CONFLICT_OR_UNAVAILABLE',409);
      return json({ok:true,device_id:deviceId},201);
    }
    // Revocation is owner-scoped and idempotent; never expose credential hashes.
    const bindingRevoke = url.pathname.match(/^\/api\/permissions\/v1\/devices\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/revoke$/);
    if (bindingRevoke && request.method === 'POST') {
      const deviceId = bindingRevoke[1];
      const row = await env.DB.prepare('SELECT device_id FROM permission_device_bindings WHERE device_id=? AND owner_id=?').bind(deviceId, owner).first();
      if (!row) return fail('PERMISSION_DEVICE_BINDING_NOT_FOUND', 404);
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare('UPDATE permission_device_bindings SET revoked_at=? WHERE device_id=? AND owner_id=? AND revoked_at IS NULL').bind(now,deviceId,owner),
        env.DB.prepare(`INSERT INTO permission_audit(event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
          SELECT ?,?,?,NULL,'DEVICE_UNBOUND',?,? WHERE changes()=1`)
          .bind(crypto.randomUUID(),owner,actor,now,JSON.stringify({device_id:deviceId})),
        env.DB.prepare(`INSERT INTO permission_audit(event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
          SELECT 'revoke-'||grant_id,owner_id,?,grant_id,'GRANT_REVOKED',?,'{}'
          FROM permission_grants WHERE owner_id=? AND device_id=? AND scope='mel:execute' AND status='ACTIVE'
          ON CONFLICT(event_id) DO NOTHING`).bind(actor,now,owner,deviceId),
        env.DB.prepare("UPDATE permission_grants SET status='REVOKED',revoked_at=? WHERE owner_id=? AND device_id=? AND scope='mel:execute' AND status='ACTIVE'").bind(now,owner,deviceId)
      ]);
      return json({ok:true,device_id:deviceId,revoked:true});
    }
    if (url.pathname === API + '/devices' && request.method === 'GET') {
      const rows = await env.DB.prepare(`SELECT b.device_id,b.created_at,b.revoked_at, CASE WHEN b.revoked_at IS NOT NULL THEN 'REVOKED' WHEN d.id IS NULL THEN 'MISSING' WHEN d.token_hash IS NOT b.token_hash THEN 'ROTATED' WHEN d.halted<>0 THEN 'HALTED' ELSE 'ACTIVE' END AS status FROM permission_device_bindings b LEFT JOIN computer_devices d ON d.id=b.device_id WHERE b.owner_id=? ORDER BY b.device_id`).bind(owner).all();
      return json({ok:true,can_enroll:canEnroll,devices:rows.results || []});
    }
    if (url.pathname === API + '/audit' && request.method === 'GET') {
      const grantId = receiptGrantId(url);
      if (grantId === false) return fail('PERMISSION_GRANT_ID_INVALID');
      const sql = `SELECT event_id, actor_id, grant_id, action, event_at, details_json
        FROM permission_audit WHERE owner_id=?` + (grantId === null ? '' : ' AND grant_id=?') + ' ORDER BY event_at DESC LIMIT 200';
      const rows = await env.DB.prepare(sql).bind(...(grantId === null ? [owner] : [owner, grantId])).all();
      return json({ ok: true, events: (rows.results || []).map(row => ({
        id: row.event_id, actor: row.actor_id, grant_id: row.grant_id,
        action: row.action, at: Number(row.event_at), details: JSON.parse(row.details_json || '{}'),
      })) });
    }
    return fail('PERMISSION_BROKER_ROUTE_NOT_FOUND', 404);
  } catch (error) {
    console.error('permission_broker_error', String(error?.message || error));
    return error?.message === 'PERMISSION_BROKER_DB_REQUIRED'
      ? fail('PERMISSION_BROKER_DB_REQUIRED', 503)
      : fail('PERMISSION_BROKER_FAILED', 500);
  }
}
