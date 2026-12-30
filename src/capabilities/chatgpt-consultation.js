import { plainTextIfHtml } from '../api/plain-text.js';
import { ownerForbidsChatGPTConsultation } from '../evolution/turn-intent.js';

// MEL CORE asks ChatGPT for intellectual support through a durable queue.
// ChatGPT reaches it through the authenticated Companion/MCP capability
// inventory, lists pending questions and answers by correlation id. This
// channel has no dependency on MAX3, Ollama or any local model, and an
// answer is advisory data: it is never executed or treated as owner authority.

const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_QUESTION = 8000;
const MAX_CONTEXT = 6000;
const MAX_ANSWER = 12000;
const SECRET = /(?:bearer\s+[a-z0-9._~+/%:=-]{12,}|\bsk-[a-z0-9_-]{16,}|\bgh[pousr]_[a-z0-9]{20,}|\b(?:api[_ -]?key|password|mot\s+de\s+passe|secret|token)\s*[=:]\s*\S+)/gi;

// An advisory consultation is not a model fallback, a vote, or authority to
// execute. Unknown privacy or local-only state must not export a question.
// This decision deliberately does not depend on any legacy Council predicate.
export function shouldRequestChatGPTConsultation({
  question = '', ownerTurn = '', explicit = false, localOnly = true, privateData = true,
  developmentQueued = null, executionForbidden = true, excludedScope = true,
  unusableAnswer = false, failedTool = false, uncertain = false, actionWithoutAnswer = false,
} = {}) {
  // A retry can use a previous question. The current owner turn still has veto authority.
  if (ownerForbidsChatGPTConsultation(ownerTurn) || ownerForbidsChatGPTConsultation(question)) return false;
  if (localOnly !== false || privateData !== false || developmentQueued || excludedScope !== false) return false;
  if (explicit === true) return true;
  if (executionForbidden !== false) return false;
  return [unusableAnswer, failedTool, uncertain, actionWithoutAnswer].some(value => value === true);
}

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

// Legacy fallback keys shortened the question and ignored conversation
// identity. Never let a colliding key recover a different conversation or
// question. New fallback keys bind the full redacted question and exact
// conversation without exposing question text in the key.
async function consultationKey(question, conversationId) {
  const bytes = new TextEncoder().encode(JSON.stringify([conversationId, question]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'q2:' + Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
}

function assertRequestIdentity(row, question, conversationId) {
  if (row?.question !== question || row?.conversation_id !== conversationId)
    throw fail('CONSULTATION_REQUEST_KEY_CONFLICT', 409);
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
      if (typeof requestKey !== 'string' || requestKey.length > 200 ||
          typeof conversationId !== 'string' || conversationId.length > 200)
        throw fail('CONSULTATION_IDENTITY_INVALID');
      const key = requestKey || await consultationKey(q, conversationId);
      const byKey = value => db.prepare('SELECT * FROM chatgpt_consultations WHERE owner=? AND request_key=?').bind(owner, value).first();
      const existing = await byKey(key);
      if (existing) {
        assertRequestIdentity(existing, q, conversationId);
        return { ...view(existing, now()), reused: true };
      }
      if (!requestKey) {
        // Reconcile legacy rows only when BOTH full question and conversation
        // match; otherwise they represent a distinct historical consultation.
        const legacy = await byKey(`q:${q.slice(0, 120)}`);
        if (legacy?.question === q && legacy?.conversation_id === conversationId)
          return { ...view(legacy, now()), reused: true };
      }
      const t = now();
      const id = 'gptc_' + uuid().replace(/-/g, '').slice(0, 24);
      await db.prepare(`INSERT OR IGNORE INTO chatgpt_consultations
        (id, owner, request_key, question, context, conversation_id, status, created_at, expires_at)
        VALUES (?,?,?,?,?,?, 'PENDING', ?, ?)`)
        .bind(id, owner, key, q, redactForConsultation(context, MAX_CONTEXT), conversationId, t, t + TTL_MS).run();
      const row = await byKey(key);
      if (!row) throw fail('CONSULTATION_REQUEST_UNCONFIRMED', 409);
      // The INSERT may have lost a concurrent race for the same key. Verify
      // the winning row just as strictly as the initial lookup.
      assertRequestIdentity(row, q, conversationId);
      return { ...view(row, t), reused: row.id !== id };
    },
    async list({ status = 'PENDING', limit = 20 } = {}) {
      await ready();
      const t = now();
      if (!['PENDING', 'ANSWERED', 'EXPIRED'].includes(status)) throw fail('CONSULTATION_STATUS_INVALID');
      const cap = Math.max(1, Math.min(50, Math.trunc(Number(limit) || 20)));
      // Expiry is derived from expires_at rather than a mutation. Apply it
      // before LIMIT, so expired rows cannot hide later pending questions.
      const statement = status === 'PENDING'
        ? db.prepare("SELECT * FROM chatgpt_consultations WHERE owner=? AND status='PENDING' AND expires_at>? ORDER BY created_at ASC LIMIT ?").bind(owner, t, cap)
        : status === 'EXPIRED'
          ? db.prepare("SELECT * FROM chatgpt_consultations WHERE owner=? AND (status='EXPIRED' OR (status='PENDING' AND expires_at<=?)) ORDER BY created_at ASC LIMIT ?").bind(owner, t, cap)
          : db.prepare("SELECT * FROM chatgpt_consultations WHERE owner=? AND status='ANSWERED' ORDER BY created_at ASC LIMIT ?").bind(owner, cap);
      const rows = (await statement.all()).results || [];
      return { consultations: rows.map(row => view(row, t)) };
    },
    // Archive an advisory message and consume its queue entry in one D1
    // transaction. A lost HTTP response can then be recovered from conversation
    // history; an interrupted transaction never silently consumes the answer.
    // The deterministic archive id also prevents concurrent duplicate inserts.
    async archiveAnswered({ conversationId = '', limit = 3 } = {}) {
      await ready();
      if (typeof conversationId !== 'string' || conversationId.length > 200)
        throw fail('CONSULTATION_IDENTITY_INVALID');
      if (!conversationId) return [];
      if (typeof db.batch !== 'function') throw fail('CONSULTATION_ATOMIC_ARCHIVE_REQUIRED', 503);
      const rows = (await db.prepare(`SELECT c.* FROM chatgpt_consultations c
        JOIN conversations v ON v.id=c.conversation_id AND v.owner=c.owner
        WHERE c.owner=? AND c.status='ANSWERED' AND c.delivered_at IS NULL
          AND c.conversation_id=? ORDER BY c.answered_at ASC, c.id ASC LIMIT ?`)
        .bind(owner, conversationId, Math.max(1, Math.min(10, Math.trunc(Number(limit) || 3)))).all()).results || [];
      const archived = [];
      for (const row of rows) {
        const messageId = 'chatgpt-consultation:' + row.id;
        const text = `Avis de ChatGPT sur ma question « ${row.question.slice(0, 120)} » (non vérifié, consultation ${row.id}) :\n${row.answer}`;
        const metadata = JSON.stringify({ consultation_id:row.id, answer_is_advisory:true });
        const stamp = now()+2;
        const results = await db.batch([
          db.prepare(`INSERT OR IGNORE INTO archive_messages
            (id, conversation_id, role, content, timestamp, provenance, metadata)
            SELECT ?, c.conversation_id, 'assistant', ?, ?, 'chatgpt-consultation:advisory', ?
            FROM chatgpt_consultations c JOIN conversations v ON v.id=c.conversation_id AND v.owner=c.owner
            WHERE c.id=? AND c.owner=? AND c.conversation_id=? AND c.status='ANSWERED'
              AND c.delivered_at IS NULL AND c.answer=? AND c.question=?`)
            .bind(messageId,text,stamp,metadata,row.id,owner,conversationId,row.answer,row.question),
          db.prepare(`UPDATE chatgpt_consultations SET delivered_at=?
            WHERE id=? AND owner=? AND conversation_id=? AND status='ANSWERED' AND delivered_at IS NULL
              AND answer=? AND question=?
              AND EXISTS(SELECT 1 FROM conversations v WHERE v.id=? AND v.owner=?)
              AND EXISTS(SELECT 1 FROM archive_messages m WHERE m.id=? AND m.conversation_id=?
                AND m.role='assistant' AND m.content=? AND m.provenance='chatgpt-consultation:advisory' AND m.metadata=?)`)
            .bind(stamp,row.id,owner,conversationId,row.answer,row.question,conversationId,owner,messageId,conversationId,text,metadata),
        ]);
        if (results?.[1]?.meta?.changes === 1) archived.push({ ...view(row, now()), text });
      }
      return archived;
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
    description: 'MEL CORE records one question for ChatGPT (Companion/MCP channel). Idempotent per exact question, conversation and request_key; collisions are refused, secrets are redacted; the reply is advisory only.',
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
