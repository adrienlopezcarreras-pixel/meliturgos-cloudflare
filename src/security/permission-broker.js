import { permissionBrokerPrincipal, permissionBrokerDeviceAllowed, unauthorizedResponse, rejectCrossSiteMutation } from '../core/security.js';

const API = '/api/permissions/v1';
const UI = '/permission-center';
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCOPES = new Set([
  'companion:status', 'companion:control', 'companion:powershell',
  'browser:control', 'mel:execute', 'via:execute',
  'media:read', 'files:read', 'files:write',
]);
// A scope is grantable only after its consumer enforces it at every execution
// boundary. The V1 implementation currently wires only Windows PowerShell.
const IMPLEMENTED_SCOPES = new Set(['companion:powershell', 'mel:execute']);
const NO_STORE = { 'cache-control': 'no-store' };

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
    revoked_at: row.revoked_at == null ? null : Number(row.revoked_at),
  };
}
async function appendAudit(db, owner, actor, grantId, action, details, now) {
  await db.prepare(`INSERT INTO permission_audit
    (event_id, owner_id, actor_id, grant_id, action, event_at, details_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), owner, actor, grantId || null, action, now, JSON.stringify(details || {})).run();
}
async function listGrants(db, owner) {
  const result = await db.prepare(`SELECT grant_id, owner_id, scope, resource, device_id, status,
    issued_by, created_at, expires_at, revoked_at FROM permission_grants
    WHERE owner_id = ? ORDER BY created_at DESC LIMIT 200`).bind(owner).all();
  return (result.results || []).map(row => toGrant(row));
}
async function handleCreate(request, env, principal, now) {
  let body;
  try { body = await request.json(); } catch { return fail('INVALID_JSON'); }
  const { actor, owner } = principal;
  const scope = clean(body?.scope, 80);
  const resource = typeof body?.resource === 'string' ? body.resource : '';
  const deviceId = typeof body?.device_id === 'string' ? body.device_id : null;
  const ttl = Number(body?.ttl_seconds);
  const idem = request.headers.get('idempotency-key') || '';
  if (!SCOPES.has(scope)) return fail('PERMISSION_SCOPE_NOT_ALLOWED', 403);
  if (scope === 'mel:execute' || !IMPLEMENTED_SCOPES.has(scope)) return fail('PERMISSION_SCOPE_NOT_IMPLEMENTED', 501);
  if (!resource) return fail('PERMISSION_RESOURCE_REQUIRED');
  if (resource !== '*' && !safeId(resource)) return fail('PERMISSION_RESOURCE_INVALID');
  if (deviceId && !safeId(deviceId)) return fail('PERMISSION_DEVICE_INVALID');
  if (['companion:powershell', 'mel:execute'].includes(scope) && (!deviceId || resource === '*' || resource !== deviceId)) return fail('POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE', 400);
  if (!permissionBrokerDeviceAllowed(env, principal, deviceId)) return fail('PERMISSION_DEVICE_NOT_ALLOWED', 403);
  if (!Number.isSafeInteger(ttl) || ttl < 60 || ttl * 1000 > MAX_TTL_MS) return fail('PERMISSION_TTL_OUT_OF_RANGE');
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idem)) return fail('IDEMPOTENCY_KEY_REQUIRED');
  const bodyHash = await hash(JSON.stringify({ scope, resource, device_id: deviceId, ttl_seconds: ttl }));
  const existing = await env.DB.prepare('SELECT * FROM permission_grants WHERE owner_id=? AND idempotency_key=?')
    .bind(owner, idem).first();
  if (existing) {
    if (existing.request_hash !== bodyHash) return fail('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST', 409);
    return json({ ok: true, replayed: true, grant: toGrant(existing) });
  }
  const grantId = crypto.randomUUID();
  const expiresAt = now + ttl * 1000;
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
        .bind(crypto.randomUUID(), owner, actor, grantId, now, JSON.stringify({ scope, resource, device_id: deviceId, expires_at: expiresAt })),
    ]);
  } catch (error) {
    const raced = await env.DB.prepare('SELECT * FROM permission_grants WHERE owner_id=? AND idempotency_key=?')
      .bind(owner, idem).first();
    if (raced) return raced.request_hash === bodyHash
      ? json({ ok: true, replayed: true, grant: toGrant(raced) })
      : fail('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST', 409);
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
async function handleAuthorize(request, env, principal, now) {
  let body;
  try { body = await request.json(); } catch { return fail('INVALID_JSON'); }
  const scope = clean(body?.scope, 80);
  const resource = typeof body?.resource === 'string' ? body.resource : '';
  const deviceId = typeof body?.device_id === 'string' ? body.device_id : '';
  const owner = principal.owner;
  if (!SCOPES.has(scope)) return fail('PERMISSION_SCOPE_NOT_ALLOWED', 403);
  if (scope === 'mel:execute' || !IMPLEMENTED_SCOPES.has(scope)) return fail('PERMISSION_SCOPE_NOT_IMPLEMENTED', 501);
  if (!resource) return fail('PERMISSION_RESOURCE_REQUIRED');
  if (resource !== '*' && !safeId(resource)) return fail('PERMISSION_RESOURCE_INVALID');
  if (['companion:powershell', 'mel:execute'].includes(scope) && (!deviceId || resource === '*' || resource !== deviceId))
    return fail(scope === 'companion:powershell' ? 'POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE' : 'EXECUTION_GRANT_REQUIRES_EXACT_DEVICE', 400);
  if (!permissionBrokerDeviceAllowed(env, principal, deviceId)) return fail('PERMISSION_DEVICE_NOT_ALLOWED', 403);
  // PowerShell is always bound to one exact device. Do not let a legacy
  // wildcard row authorize it, even if such a row predates V1 validation.
  const exactExecution = ['companion:powershell', 'mel:execute'].includes(scope);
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
<div class="panel"><h2>Attribuer un droit</h2><form id="grant"><label for="scope">Permission</label><select id="scope"><option>companion:powershell</option><option disabled>mel:execute (indisponible)</option></select><label for="resource">Identifiant exact du PC</label><input id="resource" placeholder="DESKTOP-…" maxlength="180" required><label for="device">Appareil Windows</label><input id="device" placeholder="Même identifiant exact que le périmètre" maxlength="128" required><label for="ttl">Durée</label><select id="ttl"><option value="3600">1 heure</option><option value="86400" selected>24 heures</option><option value="604800">7 jours</option><option value="2592000">30 jours</option></select><p><button id="submitGrant" disabled>Attribuer explicitement</button></p></form><p id="message" role="status" aria-live="polite"></p></div>
<div class="panel"><h2>Appareils associés</h2><form id="bindDevice"><label for="bindingId">Identifiant exact</label><input id="bindingId" maxlength="128" required><p><button id="bindSubmit" disabled>Associer explicitement</button></p></form><div id="bindings">Chargement…</div></div><div class="panel"><h2>Droits existants</h2><div id="grants">Chargement…</div></div><div class="panel"><h2>Journal des opérations</h2><div id="audit">Chargement…</div></div>
<script>
const api='/api/permissions/v1';const msg=document.getElementById('message');
async function call(path,opts={}){const r=await fetch(api+path,{credentials:'same-origin',cache:'no-store',...opts,headers:{'content-type':'application/json',...(opts.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.code||'REQUEST_FAILED_'+r.status);return d}
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n}
const pendingGrants=new Map();
async function refresh(){const identity=await call('/health');document.getElementById('identity').textContent='Propriétaire connecté : '+identity.owner;const d=await call('/grants');const root=document.getElementById('grants');root.replaceChildren();if(!d.grants.length){root.textContent='Aucun droit attribué.'}else{for(const g of d.grants){const row=el('div','grant');const left=el('div');left.append(el('strong','',g.scope),el('div','muted',g.resource+' · '+new Date(g.expires_at).toLocaleString('fr-FR')),el('div','muted','État : '+g.effective_status+' · propriétaire : '+g.owner));row.append(left);if(g.effective_status==='ACTIVE'&&g.expires_at>Date.now()){const b=el('button','danger', 'Révoquer');b.addEventListener('click',async()=>{try{await call('/grants/'+encodeURIComponent(g.id)+'/revoke',{method:'POST',body:'{}'});msg.textContent='Droit révoqué.';await refresh()}catch(e){msg.textContent=e.message}});row.append(b)}root.append(row)}}await refreshBindings();await refreshAudit();document.getElementById('submitGrant').disabled=false}
async function refreshBindings(){const d=await call('/devices');const root=document.getElementById('bindings');root.replaceChildren();if(!d.devices.length)root.textContent='Aucun appareil associé.';for(const device of d.devices){const row=el('div','grant');row.append(el('strong','',device.device_id),el('span','muted',({REVOKED:'Révoqué',MISSING:'Absent',ROTATED:'Jeton renouvelé',HALTED:'Arrêté',ACTIVE:'Associé'})[device.status]||'État inconnu'));if(!device.revoked_at){const button=el('button','danger','Révoquer association');button.addEventListener('click',async()=>{if(!confirm('Révoquer cette association et ses droits MEL ?'))return;button.disabled=true;try{await call('/devices/'+encodeURIComponent(device.device_id)+'/revoke',{method:'POST',body:'{}'});await refresh()}catch(e){msg.textContent=e.message;button.disabled=false}});row.append(button)}root.append(row)}document.getElementById('bindSubmit').disabled=d.can_enroll!==true}
document.getElementById('bindDevice').addEventListener('submit',async e=>{e.preventDefault();const button=document.getElementById('bindSubmit');if(button.disabled||!confirm('Associer cet appareil à votre compte ?'))return;button.disabled=true;try{await call('/devices',{method:'POST',body:JSON.stringify({device_id:document.getElementById('bindingId').value,confirm:true})});msg.textContent='Association enregistrée.';await refresh()}catch(e){msg.textContent=e.message}finally{await refreshBindings().catch(()=>{button.disabled=true})}});
async function refreshAudit(){const d=await call('/audit');const root=document.getElementById('audit');root.replaceChildren();if(!d.events.length){root.textContent='Aucun événement enregistré.';return}for(const e of d.events){const row=el('div','grant');row.append(el('strong','',e.action),el('div','muted',new Date(e.at).toLocaleString('fr-FR')+' · '+e.actor+' · '+(e.grant_id||'—')));root.append(row)}}
document.getElementById('scope').addEventListener('change',()=>{const exactExecution=['companion:powershell','mel:execute'].includes(document.getElementById('scope').value);document.getElementById('device').required=exactExecution;document.getElementById('resource').placeholder=exactExecution?'Identifiant exact du PC':'Identifiant de ressource';});document.getElementById('device').required=true;
document.getElementById('grant').addEventListener('submit',async e=>{e.preventDefault();const button=document.getElementById('submitGrant');if(button.disabled)return;button.disabled=true;try{const scope=document.getElementById('scope').value;const resource=document.getElementById('resource').value;const device=document.getElementById('device').value;if(['companion:powershell','mel:execute'].includes(scope)&&(!device||resource==='*'||resource!==device))throw Error(scope==='companion:powershell'?'POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE':'EXECUTION_GRANT_REQUIRES_EXACT_DEVICE');const body=JSON.stringify({scope,resource,device_id:device,ttl_seconds:Number(document.getElementById('ttl').value)});const key=pendingGrants.get(body)||crypto.randomUUID();pendingGrants.set(body,key);const receipt=await call('/grants',{method:'POST',headers:{'idempotency-key':key},body});if(receipt.ok!==true||!receipt.grant?.id)throw Error('PERMISSION_RECEIPT_UNCONFIRMED');pendingGrants.delete(body);msg.textContent='Droit attribué et journalisé.';await refresh()}catch(err){msg.textContent=err.message}finally{button.disabled=false}});
refresh().catch(e=>{document.getElementById('grants').textContent=e.message;msg.textContent='Échec du chargement : '+e.message});
</script></body></html>`;

export async function assertPermissionGrant(env, { owner, scope, resource, deviceId = '', grantId = null } = {}, now = Date.now()) {
  await ensureTables(env?.DB);
  if (!owner || !SCOPES.has(scope) || typeof resource !== 'string' || !resource.trim())
    return { ok: false, code: 'PERMISSION_CONTEXT_INVALID' };
  if (!IMPLEMENTED_SCOPES.has(scope))
    return { ok: false, code: 'PERMISSION_SCOPE_NOT_IMPLEMENTED' };
  if (resource !== '*' && !safeId(resource)) return { ok: false, code: 'PERMISSION_RESOURCE_INVALID' };
  const powershell = scope === 'companion:powershell';
  const exactExecution = ['companion:powershell', 'mel:execute'].includes(scope);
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
  try {
    await ensureTables(env.DB);
    if (url.pathname === UI && request.method === 'GET') {
      return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', ...NO_STORE } });
    }
    if (url.pathname === API + '/health' && request.method === 'GET') {
      return json({ ok: true, schema: 'mel.permission-broker/v1', storage: 'D1', owner });
    }
    if (url.pathname === API + '/grants' && request.method === 'GET') {
      return json({ ok: true, schema: 'mel.permission-broker.grants/v1', grants: await listGrants(env.DB, owner) });
    }
    if (url.pathname === API + '/grants' && request.method === 'POST') {
      return await handleCreate(request, env, principal, Date.now());
    }
    if (url.pathname === API + '/authorize' && request.method === 'POST') {
      return await handleAuthorize(request, env, principal, Date.now());
    }
    const match = url.pathname.match(/^\/api\/permissions\/v1\/grants\/([a-zA-Z0-9-]{36})\/revoke$/);
    if (match && request.method === 'POST') return await handleRevoke(request, env, actor, owner, match[1], Date.now());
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
      const rows = await env.DB.prepare(`SELECT event_id, actor_id, grant_id, action, event_at, details_json
        FROM permission_audit WHERE owner_id=? ORDER BY event_at DESC LIMIT 200`).bind(owner).all();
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
