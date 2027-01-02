import { MAX_STEPS, applyObjectiveStep, objectiveFromMessage, stepsForObjective } from '../chat/objective-plan.js';

const schemaReady = new WeakMap();

function ensureSchema(db) {
  if (!schemaReady.has(db)) {
    schemaReady.set(db, db.prepare(`CREATE TABLE IF NOT EXISTS mel_chat_objectives (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      conversation_id TEXT,
      title TEXT NOT NULL,
      steps TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`).run().catch(error => { schemaReady.delete(db); throw error; }));
  }
  return schemaReady.get(db);
}

function fail(code, status = 400) {
  return Object.assign(new Error(code), { code, status });
}

function ownerOf(env) {
  return String(env?.MELITURGOS_USER || 'owner').trim().slice(0, 200) || 'owner';
}

function planFromRow(row) {
  if (!row) return null;
  let steps;
  try { steps = JSON.parse(row.steps); } catch { throw fail('OBJECTIVE_STEPS_CORRUPT', 500); }
  if (!Array.isArray(steps) || steps.length > MAX_STEPS || steps.some(step =>
    !step?.id || typeof step.label !== 'string' || !['todo','doing','done'].includes(step.state))) {
    throw fail('OBJECTIVE_STEPS_CORRUPT', 500);
  }
  return {
    id: row.id,
    title: row.title,
    conversation_id: row.conversation_id || '',
    status: row.status,
    steps,
    updated_at: row.updated_at,
  };
}

function scopeOf(id = '') {
  if (typeof id !== 'string' || (id && !/^[a-zA-Z0-9_.:-]{1,128}$/.test(id))) {
    throw fail('OBJECTIVE_CONVERSATION_INVALID');
  }
  return id;
}

export async function readActiveObjective(env, conversationId = '') {
  const db = env?.DB;
  if (!db) throw fail('OBJECTIVE_DB_REQUIRED', 503);
  const scope = scopeOf(conversationId);
  await ensureSchema(db);
  const row = await db.prepare(`SELECT id, title, conversation_id, steps, status, updated_at
    FROM mel_chat_objectives WHERE owner = ? AND COALESCE(conversation_id, '') = ?
    AND status = 'ACTIVE' ORDER BY updated_at DESC LIMIT 1`)
    .bind(ownerOf(env), scope).first();
  return planFromRow(row);
}

export async function saveObjective(env, { text = '', conversationId = '', turnId = '', now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db) throw fail('OBJECTIVE_DB_REQUIRED', 503);
  const scope = scopeOf(conversationId);
  if (typeof text !== 'string') throw fail('OBJECTIVE_TEXT_REQUIRED');
  const title = objectiveFromMessage(text) || text.trim().slice(0, 400);
  if (title.length < 8) throw fail('OBJECTIVE_TEXT_REQUIRED');
  const steps = stepsForObjective(title);
  await ensureSchema(db);
  const owner = ownerOf(env);
  if (typeof turnId !== 'string' || turnId.length > 240) throw fail('OBJECTIVE_TURN_INVALID');
  let id;
  if (turnId) {
    const key = new TextEncoder().encode(JSON.stringify([owner, scope, turnId]));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', key));
    id = 'obj-' + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
  } else id = 'obj-' + crypto.randomUUID();
  // D1 executes a batch as one transaction. If the insert fails the old plan
  // is still active, and two conversations can replace plans independently.
  const result = await db.batch([
    db.prepare(`UPDATE mel_chat_objectives SET status = 'REPLACED', updated_at = ?
      WHERE owner = ? AND COALESCE(conversation_id, '') = ? AND status = 'ACTIVE'
        AND NOT EXISTS (SELECT 1 FROM mel_chat_objectives WHERE id = ?)`)
      .bind(now, owner, scope, id),
    db.prepare(`INSERT INTO mel_chat_objectives (id, owner, conversation_id, title, steps, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?) ON CONFLICT(id) DO NOTHING`)
      .bind(id, owner, scope, title, JSON.stringify(steps), now, now),
  ]);
  if (result?.some(row => row?.success === false)) throw fail('OBJECTIVE_WRITE_FAILED', 503);
  if (turnId && result?.[1]?.meta?.changes === 0) {
    const plan = await readActiveObjective(env, scope);
    if (plan?.id !== id || plan.title !== title) throw fail('OBJECTIVE_CHANGED', 409);
    return plan;
  }
  return { id, title, conversation_id: scope, status: 'ACTIVE', steps, updated_at: now };
}

export async function updateObjectiveStep(env, {
  conversationId = '', planId, expectedUpdatedAt, stepId = '', state = '', label = '', now = Date.now(),
} = {}) {
  const db = env?.DB;
  const scope = scopeOf(conversationId);
  const current = await readActiveObjective(env, scope);
  if (!current) throw fail('OBJECTIVE_NOT_FOUND', 404);
  if ((planId !== undefined && planId !== current.id) ||
      (expectedUpdatedAt !== undefined && expectedUpdatedAt !== current.updated_at)) {
    throw fail('OBJECTIVE_CHANGED', 409);
  }
  if (stepId) {
    if (!current.steps.some(step => step.id === stepId) || !['todo','doing','done'].includes(state)) {
      throw fail('OBJECTIVE_STEP_INVALID');
    }
  } else {
    if (typeof label !== 'string' || !label.trim() || label.trim().length > 180) throw fail('OBJECTIVE_LABEL_REQUIRED');
    if (current.steps.length >= MAX_STEPS) throw fail('OBJECTIVE_FULL', 409);
  }
  const steps = applyObjectiveStep(current.steps, { stepId, state, label });
  const updated = Math.max(now, current.updated_at + 1);
  const result = await db.prepare(`UPDATE mel_chat_objectives SET steps = ?, updated_at = ?
    WHERE id = ? AND owner = ? AND COALESCE(conversation_id, '') = ? AND status = 'ACTIVE' AND updated_at = ?`)
    .bind(JSON.stringify(steps), updated, current.id, ownerOf(env), scope, current.updated_at).run();
  if (result?.meta?.changes !== 1) throw fail('OBJECTIVE_CHANGED', 409);
  return { ...current, steps, updated_at: updated };
}

export async function handleChatObjective(request, env) {
  const url = new URL(request.url);
  try {
    if (request.method === 'GET' && url.pathname === '/api/chat/objective') {
      return Response.json({ ok: true, plan: await readActiveObjective(env, url.searchParams.get('conversation_id') ?? '') }, { headers: { 'cache-control': 'no-store' } });
    }
    if (request.method !== 'POST') return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, { status: 405 });
    const body = await request.json().catch(() => ({}));
    if (url.pathname === '/api/chat/objective') {
      const plan = await saveObjective(env, { text: body.text, conversationId: body.conversation_id, turnId: body.client_message_id });
      return Response.json({ ok: true, plan });
    }
    if (url.pathname === '/api/chat/objective/step') {
      const plan = await updateObjectiveStep(env, { conversationId: body.conversation_id, planId: body.plan_id, expectedUpdatedAt: body.expected_updated_at, stepId: body.step_id, state: body.state, label: body.label });
      return Response.json({ ok: true, plan });
    }
    return null;
  } catch (error) {
    return Response.json({ ok: false, code: error.code || 'OBJECTIVE_FAILED' }, { status: error.status || 500 });
  }
}
