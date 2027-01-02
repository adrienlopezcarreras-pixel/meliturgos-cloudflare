import app from './learning-entry.js';
import { requireAuth } from './core/security.js';
import { jsonHeartbeatResponse } from './core/json-heartbeat-response.js';
import { migrate } from './persistence/migrations.js';
import { createConversationService } from './conversations/conversation-service.js';
import { buildActivitySnapshot } from './activity/activity-snapshot.js';
import { answerOwnerRequest, listOwnerRequests } from './evolution/owner-requests.js';
import { DEFAULT_DAILY_NEURON_CAP, grantNeuronBonus, readNeuronBonusTotal, readNeuronBudget } from './augmentio/neuron-budget.js';
import { recordError } from './diagnostics/error-ledger.js';
import { getEcosystemCapabilityWatchStatus, runEcosystemCapabilityWatch, applyEcosystemProposalDecision } from './evaluation/capability-watch-runtime.js';

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function activityRows(db, sql, limit) {
  try {
    const result = await db.prepare(sql).bind(limit).all();
    if (result?.success === false || !Array.isArray(result?.results)) return { rows: [], status: 'unavailable' };
    return { rows: result.results, status: 'ok' };
  } catch {
    return { rows: [], status: 'unavailable' };
  }
}

function deployedBuild() {
  const sha = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? String(MEL_DEPLOYED_GIT_SHA) : null;
  const branch = typeof MEL_DEPLOYED_GIT_BRANCH !== 'undefined' ? String(MEL_DEPLOYED_GIT_BRANCH) : null;
  if (!sha && !branch) return null;
  return {
    sha,
    branch,
    worker: 'meliturgos',
    source: 'wrangler-build-define',
    explanation: 'Version réellement injectée au build Cloudflare ; aucune progression ou date n’est inventée.',
  };
}

async function activityResponse(request, env) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  try {
    await migrate(env.DB);
    const [jobs, audits, lessons, backups] = await Promise.all([
      activityRows(env.DB, 'SELECT * FROM dev_jobs ORDER BY updated_at DESC LIMIT ?', 50),
      activityRows(env.DB, 'SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT ?', 80),
      activityRows(env.DB, 'SELECT * FROM mentor_lessons ORDER BY created_at DESC LIMIT ?', 30),
      activityRows(env.DB, 'SELECT * FROM backup_objects ORDER BY created_at DESC LIMIT ?', 30),
    ]);
    const sources = { dev_jobs: jobs.status, audit_logs: audits.status, mentor_lessons: lessons.status, backup_objects: backups.status };
    const partial = Object.values(sources).some(status => status !== 'ok');
    const snapshot = buildActivitySnapshot({ jobs: jobs.rows, audits: audits.rows, lessons: lessons.rows, backups: backups.rows, deployment: deployedBuild(), limit: 100 });
    for (const [key, source] of Object.entries({ jobs, audits, lessons, backups })) {
      if (source.status !== 'ok') snapshot.counts[key] = null;
    }
    if (partial) snapshot.counts.events = null;
    return json({ ok: !partial, ...(partial ? { error: 'ACTIVITY_PARTIAL' } : {}), partial, sources, ...snapshot }, partial ? 503 : 200);
  } catch (error) {
    return json({ ok: false, error: 'ACTIVITY_UNAVAILABLE', detail: String(error?.message || 'unknown').slice(0, 180) }, 503);
  }
}

async function capabilityWatchResponse(request, env) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  try {
    return json(await getEcosystemCapabilityWatchStatus(env));
  } catch (error) {
    return json({
      ok: false,
      error: 'CAPABILITY_WATCH_UNAVAILABLE',
      detail: String(error?.code || error?.message || 'unknown').slice(0, 180),
    }, 503);
  }
}

async function capabilityWatchRunResponse(request, env, ctx) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  let body = {};
  try { body = await request.clone().json(); } catch {}
  const force = body?.force === true;
  // The preview proof needs the full result in the response; the UI does not.
  const wait = body?.wait === true;
  try {
    const build = deployedBuild();
    const run = runEcosystemCapabilityWatch(env, {
      force,
      sourceSha: build?.sha || null,
    });
    if (wait && body?.heartbeat === true) {
      return jsonHeartbeatResponse(run.then(result => ({ ok: true, manual: true, forced: force, result }))
        .catch(() => ({ ok: false, error: 'CAPABILITY_WATCH_RUN_FAILED' })));
    }
    // A full watch outlives the HTTP request: Cloudflare then answered with an
    // HTML error page and the UI showed "Réponse serveur invalide".
    if (!wait && typeof ctx?.waitUntil === 'function') {
      ctx.waitUntil(run.catch(() => null));
      return json({ ok: true, manual: true, forced: force, started: true }, 202);
    }
    return json({ ok: true, manual: true, forced: force, result: await run });
  } catch (error) {
    return json({
      ok: false,
      error: 'CAPABILITY_WATCH_RUN_FAILED',
      detail: String(error?.code || error?.message || 'unknown').slice(0, 180),
    }, 503);
  }
}

async function capabilityWatchTestAllResponse(request, env, ctx) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  try {
    const build = deployedBuild();
    const run = runEcosystemCapabilityWatch(env, {
      force: true,
      // The owner wants every watch result submitted to the Mentor, tests
      // included: discoveries are handed off exactly like a real run.
      sourceSha: build?.sha || null,
    });
    if (typeof ctx?.waitUntil === 'function') {
      ctx.waitUntil(run.catch(() => null));
      return json({ ok: true, handoff: false, handoff_pending: true, production_activation_allowed: false, started: true }, 202);
    }
    const result = await run;
    return json({
      ok: true,
      handoff: Boolean(result?.discoveries?.handoff?.job_id),
      handoff_deferred: result?.discoveries?.handoff_deferred || null,
      production_activation_allowed: false,
      result,
    });
  } catch (error) {
    return json({
      ok: false,
      error: 'CAPABILITY_WATCH_TEST_ALL_FAILED',
      detail: String(error?.code || error?.message || 'unknown').slice(0, 180),
    }, 503);
  }
}

async function capabilityWatchProposalActionResponse(request, env) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  let body = {};
  try { body = await request.clone().json(); } catch {}
  try {
    const result = await applyEcosystemProposalDecision(env, {
      fingerprint: body?.fingerprint,
      action: body?.action,
    });
    return json(result);
  } catch (error) {
    return json({
      ok: false,
      error: 'CAPABILITY_WATCH_PROPOSAL_ACTION_FAILED',
      code: String(error?.code || error?.message || 'unknown').slice(0, 180),
      detail: String(error?.message || error?.code || 'unknown').slice(0, 180),
    }, Number(error?.status) || 503);
  }
}

async function ownerRequestsResponse(request, env) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  try {
    if (request.method === 'GET') return json({ ok: true, requests: await listOwnerRequests(env.DB) });
    let body = {};
    try { body = await request.clone().json(); } catch {}
    return json(await answerOwnerRequest(env, { id: body?.id, answer: body?.answer }));
  } catch (error) {
    return json({ ok: false, error: String(error?.code || 'OWNER_REQUEST_FAILED').slice(0, 120) }, Number(error?.status) || 503);
  }
}

// Owner banner: today's neurons, the pause countdown and "+1 day" (the
// owner's click is the authorization to spend one more day of neurons).
async function neuronBudgetResponse(request, env) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  const now = Date.now();
  const cap = Number(env.MEL_AI_DAILY_NEURON_CAP) > 0 ? Number(env.MEL_AI_DAILY_NEURON_CAP) : DEFAULT_DAILY_NEURON_CAP;
  try {
    if (request.method === 'POST') {
      await grantNeuronBonus(env.DB, { id: 'owner-day-' + now, neurons: cap, expiresAt: now + 7 * 86_400_000, reason: 'Propriétaire : +1 jour de neurones (bouton)' });
    }
    const budget = await readNeuronBudget(env.DB, { now, cap });
    const bonusRemaining = await readNeuronBonusTotal(env.DB, { now });
    const resetAt = Date.parse(budget.day + 'T00:00:00Z') + 86_400_000;
    return json({ ok: true, day: budget.day, cap, used: Math.round(budget.neurons), remaining: Math.max(0, Math.round(cap - budget.neurons)),
      bonus_remaining: Math.round(bonusRemaining), paused: budget.neurons >= cap && bonusRemaining <= 0, reset_at: new Date(resetAt).toISOString(), refused: budget.refused });
  } catch (error) {
    return json({ ok: false, code: 'NEURON_BUDGET_UNAVAILABLE' }, 503);
  }
}

async function clientErrorResponse(request, env) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  let body = {};
  try { body = await request.clone().json(); } catch {}
  const code = String(body?.code || body?.message || '').slice(0, 120);
  if (!code) return json({ ok: false, code: 'CLIENT_ERROR_CODE_REQUIRED' }, 400);
  await recordError(env.DB, { source: 'UI ' + String(body?.page || '/').slice(0, 80), code, detail: String(body?.detail || '').slice(0, 300) }).catch(() => null);
  return json({ ok: true });
}

async function latestConversationResponse(request, env) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  try {
    const service = createConversationService(env);
    const latest = await service.latestForOwner(env.MELITURGOS_USER || '');
    if (!latest?.id) return json({ ok: true, conversation: null, messages: [], source: 'global-archive' });
    const page = await service.historyPage(latest.id);
    return json({
      ok: true,
      conversation: {
        id: latest.id,
        title: latest.title,
        status: latest.status,
        created_at: latest.created_at,
        updated_at: latest.updated_at,
      },
      ...page,
      source: 'global-archive',
    });
  } catch (error) {
    return json({ ok: false, error: 'LATEST_CONVERSATION_UNAVAILABLE', detail: String(error?.message || 'unknown').slice(0, 180) }, 503);
  }
}

// Native VIA uses a pinned conversation ID rather than silently following
// /latest. This endpoint exposes only the authenticated owner's archive.
async function conversationByIdResponse(request, env) {
  const auth = requireAuth(request, env);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get('id');
  const beforeId = url.searchParams.get('before_id');
  const stamp = url.searchParams.get('before_timestamp');
  const before = beforeId && beforeId.length<=512 && /^\d+$/.test(stamp) && Number.isSafeInteger(Number(stamp))
    ? {id:beforeId,timestamp:Number(stamp)} : null;
  if (!id || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(id) || url.searchParams.size !== (before ? 3 : 1)) {
    return json({ ok:false, code:'INVALID_CONVERSATION_ID' }, 400);
  }
  try {
    const service = createConversationService(env);
    const conversation = await service.get({ id });
    const owner = String(env.MELITURGOS_USER || '');
    if (!owner || conversation?.owner !== owner) {
      return json({ ok:false, code:'CONVERSATION_NOT_FOUND' }, 404);
    }
    const page = await service.historyPage(id,before);
    return json({
      ok:true,
      conversation:{
        id:conversation.id, title:conversation.title, status:conversation.status,
        created_at:conversation.created_at, updated_at:conversation.updated_at,
      },
      ...page, source:'owner-archive-by-id',
    });
  } catch {
    return json({ ok:false, code:'CONVERSATION_LOOKUP_UNAVAILABLE' }, 503);
  }
}

export async function enhanceOwnerInterface(response) {
  // UI ownership lives in the canonical page and the final release/visual layer.
  // This entry keeps API routes only and must not inject a competing DOM runtime.
  return response;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/api/mel/activity') return activityResponse(request, env);
    if (request.method === 'GET' && url.pathname === '/api/mel/capability-watch') return capabilityWatchResponse(request, env);
    if (request.method === 'POST' && url.pathname === '/api/mel/capability-watch/run') return capabilityWatchRunResponse(request, env, ctx);
    if (request.method === 'POST' && url.pathname === '/api/mel/capability-watch/test-all') return capabilityWatchTestAllResponse(request, env, ctx);
    if (request.method === 'POST' && url.pathname === '/api/mel/capability-watch/proposal') return capabilityWatchProposalActionResponse(request, env);
    if (url.pathname === '/api/mel/neuron-budget' && (request.method === 'GET' || request.method === 'POST')) return neuronBudgetResponse(request, env);
    if (request.method === 'POST' && url.pathname === '/api/mel/client-error') return clientErrorResponse(request, env);
    if (url.pathname === '/api/mel/owner-requests' && (request.method === 'GET' || request.method === 'POST')) return ownerRequestsResponse(request, env);
    if (request.method === 'GET' && url.pathname === '/api/mel/conversations/latest') return latestConversationResponse(request, env);
    if (request.method === 'GET' && url.pathname === '/api/mel/conversations/by-id') return conversationByIdResponse(request, env);
    const response = await app.fetch(request, env, ctx);
    if (request.method !== 'GET') return response;
    return enhanceOwnerInterface(response, url.pathname);
  },
  async scheduled(controller, env, ctx) {
    return app.scheduled(controller, env, ctx);
  },
};
