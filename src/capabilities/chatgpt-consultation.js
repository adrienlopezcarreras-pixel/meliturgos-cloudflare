import { plainTextIfHtml } from '../api/plain-text.js';

// MEL CORE asks ChatGPT for intellectual support through a durable queue.
// ChatGPT reaches it through the authenticated Companion/MCP capability
// inventory, lists pending questions and answers by correlation id. This
// channel has no dependency on MAX3, Ollama or any local model, and an
// answer is advisory data: it is never executed or treated as owner authority.

const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_QUESTION = 8000;
const MAX_CONTEXT = 6000;
const MAX_ANSWER = 12000;
const SECRET = /(?:bearer\s+[a-z0-9._~+/=-]{12,}|\bsk-[a-z0-9_-]{16,}|\bgh[pousr]_[a-z0-9]{20,}|\b(?:api[_ -]?key|password|mot\s+de\s+passe|secret|token)\s*[=:]\s*\S+)/gi;

function fail(code, status = 400) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

export function redactForConsultation(value, limit) {
  return String(value ?? '').replace(SECRET, '[REDACTED]').replace(/\s+\n/g, '\n').trim().slice(0, limit);
}

async function ensureTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS chatgpt_consultations (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    request_key TEXT NOT NULL,
    question TEXT NOT NULL,
    context TEXT NOT NULL DEFAULT '',
    conversation_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'PENDING',
    answer TEXT,
    answered_at INTEGER,
    delivered_at INTEGER,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    UNIQUE(owner, request_key)
  )`).run();
}

function view(row, now) {
  if (!row) return null;
  const expired = row.status === 'PENDING' && Number(row.expires_at) <= now;
  return {
    id: row.id,
    status: expired ? 'EXPIRED' : row.status,
    question: row.question,
    context: row.context,
    conversation_id: row.conversation_id,
    answer: row.answer ?? null,
    answered_at: row.answered_at ?? null,
    created_at: row.created_at,
    expires_at: row.expires_at,
    provenance: row.answer ? 'chatgpt-companion' : null,
    answer_is_advisory: true,
  };
}

export function createChatGPTConsultationService({ db, owner, now = () => Date.now(), uuid = () => crypto.randomUUID() } = {}) {
  const ready = async () => {
    if (!db) throw fail('DB_BINDING_MISSING', 503);
    if (!owner) throw fail('MELITURGOS_USER_MISSING', 503);
    await ensureTable(db);
  };
  const byId = async id => db.prepare('SELECT * FROM chatgpt_consultations WHERE id=? AND owner=?').bind(id, owner).first();

  return {
    async request({ question, context = '', conversationId = '', requestKey = '' }) {
      await ready();
      const q = redactForConsultation(question, MAX_QUESTION);
      if (!q) throw fail('CONSULTATION_QUESTION_REQUIRED');
      const key = String(requestKey || '').slice(0, 200) || `q:${q.slice(0, 120)}`;
      const existing = await db.prepare('SELECT * FROM chatgpt_consultations WHERE owner=? AND request_key=?').bind(owner, key).first();
      if (existing) return { ...view(existing, now()), reused: true };
      const t = now();
      const id = 'gptc_' + uuid().replace(/-/g, '').slice(0, 24);
      await db.prepare(`INSERT OR IGNORE INTO chatgpt_consultations
        (id, owner, request_key, question, context, conversation_id, status, created_at, expires_at)
        VALUES (?,?,?,?,?,?, 'PENDING', ?, ?)`)
        .bind(id, owner, key, q, redactForConsultation(context, MAX_CONTEXT), String(conversationId).slice(0, 200), t, t + TTL_MS).run();
      const row = await db.prepare('SELECT * FROM chatgpt_consultations WHERE owner=? AND request_key=?').bind(owner, key).first();
      return { ...view(row, t), reused: row.id !== id };
    },
    async list({ status = 'PENDING', limit = 20 } = {}) {
      await ready();
      const t = now();
      const rows = (await db.prepare('SELECT * FROM chatgpt_consultations WHERE owner=? AND status=? ORDER BY created_at ASC LIMIT ?')
        .bind(owner, status, Math.max(1, Math.min(50, Number(limit) || 20))).all()).results || [];
      return { consultations: rows.map(row => view(row, t)).filter(item => status !== 'PENDING' || item.status === 'PENDING') };
    },
    // Hands each answer to the owner conversation exactly once.
    async takeAnswered({ conversationId = '', limit = 3 } = {}) {
      await ready();
      const rows = (await db.prepare(`SELECT * FROM chatgpt_consultations WHERE owner=? AND status='ANSWERED' AND delivered_at IS NULL
        AND (conversation_id=? OR conversation_id='') ORDER BY answered_at ASC LIMIT ?`).bind(owner, String(conversationId).slice(0, 200), Math.max(1, Math.min(10, Number(limit) || 3))).all()).results || [];
      const taken = [];
      for (const row of rows) {
        const result = await db.prepare('UPDATE chatgpt_consultations SET delivered_at=? WHERE id=? AND delivered_at IS NULL').bind(now(), row.id).run();
        if (result?.meta?.changes > 0) taken.push(view(row, now()));
      }
      return taken;
    },
    async get({ id }) {
      await ready();
      const row = await byId(String(id || ''));
      if (!row) throw fail('CONSULTATION_NOT_FOUND', 404);
      return view(row, now());
    },
    async answer({ id, answer }) {
      await ready();
      const text = redactForConsultation(plainTextIfHtml(answer), MAX_ANSWER);
      if (!text) throw fail('CONSULTATION_ANSWER_REQUIRED');
      const t = now();
      const result = await db.prepare(`UPDATE chatgpt_consultations SET status='ANSWERED', answer=?, answered_at=?
        WHERE id=? AND owner=? AND status='PENDING' AND expires_at>?`).bind(text, t, String(id || ''), owner, t).run();
      if (!(result?.meta?.changes > 0)) {
        const row = await byId(String(id || ''));
        if (!row) throw fail('CONSULTATION_NOT_FOUND', 404);
        throw fail(row.status === 'ANSWERED' ? 'CONSULTATION_ALREADY_ANSWERED' : 'CONSULTATION_EXPIRED', 409);
      }
      return view(await byId(String(id)), t);
    },
  };
}

const ID = { type: 'string', minLength: 1, maxLength: 80 };

export function registerChatGPTConsultationCapabilities(bus, { env = {} } = {}) {
  const service = () => createChatGPTConsultationService({ db: env.DB, owner: String(env.MELITURGOS_USER || '') });
  const health = env.DB ? 'HEALTHY' : 'UNAVAILABLE';
  const define = (record, execute) => bus.discover({ version: '1.0.0', provider: 'core', permissions: [], enabled: true, risk: 'LOW', health, output_schema: { type: 'object', additionalProperties: true }, ...record }, execute);

  define({
    id: 'chatgpt.consult.request', name: 'Consulter ChatGPT', category: 'conversation',
    description: 'MEL CORE records one question for ChatGPT (Companion/MCP channel). Idempotent per request_key; secrets are redacted; the reply is advisory only.',
    input_schema: { type: 'object', properties: {
      question: { type: 'string', minLength: 1, maxLength: MAX_QUESTION },
      context: { type: 'string', maxLength: MAX_CONTEXT },
      conversation_id: { type: 'string', maxLength: 200 },
      request_key: { type: 'string', maxLength: 200 },
    }, required: ['question'], additionalProperties: false },
  }, input => service().request({ question: input.question, context: input.context, conversationId: input.conversation_id, requestKey: input.request_key }));

  define({
    id: 'chatgpt.consult.list', name: 'Lister les consultations ChatGPT', category: 'conversation',
    description: 'Lists MEL questions waiting for (or already given) a ChatGPT answer.',
    input_schema: { type: 'object', properties: {
      status: { type: 'string', enum: ['PENDING', 'ANSWERED', 'EXPIRED'] },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    }, additionalProperties: false },
  }, input => service().list(input));

  define({
    id: 'chatgpt.consult.get', name: 'Lire une consultation ChatGPT', category: 'conversation',
    description: 'Reads one consultation and its answer by correlation id.',
    input_schema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false },
  }, input => service().get(input));

  define({
    id: 'chatgpt.consult.answer', name: 'Répondre à MEL (ChatGPT)', category: 'conversation',
    description: 'ChatGPT records its advice for one pending MEL question. A single answer per consultation; the text is stored as data and never executed.',
    input_schema: { type: 'object', properties: { id: ID, answer: { type: 'string', minLength: 1, maxLength: MAX_ANSWER } }, required: ['id', 'answer'], additionalProperties: false },
  }, input => service().answer(input));
}
