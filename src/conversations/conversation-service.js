import { migrate } from "../persistence/migrations.js";
import { createD1MemoryCandidateSink, createExchangeMemorySync } from "../memory/exchange-sync.js";

export class ConversationService {
  constructor(db, { archiveOwner = '', advanceOnWrite = true } = {}) {
    this.archiveOwner = archiveOwner;
    this.advanceOnWrite = advanceOnWrite;
    this.db = db;
    this.memorySync = createExchangeMemorySync({ candidateSink: createD1MemoryCandidateSink(db) });
  }

  async create({id=crypto.randomUUID(),owner='',title=''}={}) { await this.migrate(); await this.ensureConversation(id,owner,title); return this.get({id}); }
  async list({owner='',limit=100,offset=0}={}) {
    await this.migrate();
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('CONVERSATION_PAGE_INVALID');
    }
    const rows = await this.db.prepare("SELECT * FROM conversations WHERE owner=? ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?")
      .bind(owner,limit,offset).all();
    if (rows?.success === false || !Array.isArray(rows?.results)) throw new Error('CONVERSATION_LIST_UNAVAILABLE');
    return rows.results;
  }

  async latestForOwner(owner) {
    if (!owner) return null;
    await this.migrate();
    return this.db.prepare(`SELECT * FROM conversations WHERE owner=?
      ORDER BY CASE WHEN lower(status)='archived' THEN 1 ELSE 0 END, updated_at DESC, id DESC LIMIT 1`)
      .bind(owner).first();
  }
  async get({id}) { await this.migrate(); return this.db.prepare('SELECT * FROM conversations WHERE id=?').bind(id).first(); }
  async update({id,title}) { await this.migrate(); await this.db.prepare('UPDATE conversations SET title=?,updated_at=? WHERE id=?').bind(title,Date.now(),id).run(); return this.get({id}); }
  async archive({id}) { await this.migrate(); await this.db.prepare("UPDATE conversations SET status='archived',updated_at=? WHERE id=?").bind(Date.now(),id).run(); return this.get({id}); }
  addMessage(input) { return this.archiveMessage(input); }
  listMessages({conversationId,...options}) { return this.getMessages(conversationId,options); }
  sync({deviceId,conversationId,limit}) { return this.getSyncMessages(deviceId,conversationId,limit); }

  async migrate() {
    if (!this._migrated) {
      await migrate(this.db);
      this._migrated = true;
    }
    return this;
  }

  async archiveMessage(input) {
    const row = await this.prepareArchiveRow(input);
    return row.finish(await row.statement.run());
  }

  // Commit both messages before memory projection or device checkpoints.
  // A retry can fill an older partial turn only for the same immutable user text.
  async archiveTurn(user, assistant) {
    if (user.role !== 'user' || assistant.role !== 'assistant' ||
        user.conversationId !== assistant.conversationId ||
        user.metadata?.client_message_id !== assistant.metadata?.client_message_id)
      throw new Error('ARCHIVE_TURN_INVALID');
    const first = await this.prepareArchiveRow(user);
    const second = await this.prepareArchiveRow(assistant, first);
    const writes = await this.db.batch([first.statement, second.statement]);
    if (writes?.length !== 2 || writes.some(w => !w?.success || ![0,1].includes(w.meta?.changes)))
      throw new Error('ARCHIVE_WRITE_UNCONFIRMED');
    const saved = await first.finish(writes[0]);
    if (saved.conflict) throw new Error('ARCHIVE_TURN_CONFLICT');
    return [saved, await second.finish(writes[1])];
  }

  async prepareArchiveRow({
    id = crypto.randomUUID(),
    conversationId,
    deviceId = null,
    role,
    content,
    attachments = null,
    model = null,
    capabilitiesUsed = null,
    systemPromptVersion = null,
    timestamp = Date.now(),
    provenance = "",
    metadata = {},
  }, prior = null) {
    await this.migrate();
    if (!conversationId) throw new Error("conversationId required");
    if (!role) throw new Error("role required");

    if (!prior) await this.ensureConversation(conversationId, this.archiveOwner);

    const turnKey = String(metadata?.client_message_id || '').replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 80);
    const messageId = turnKey
      ? `${role}:${conversationId}:${turnKey}`.slice(0, 180)
      : id;

    const statement = this.db
      .prepare(
        `INSERT OR IGNORE INTO archive_messages(
          id, conversation_id, device_id, role, content, attachments_json,
          model, capabilities_used_json, system_prompt_version, timestamp,
          provenance, metadata
        ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        ${prior ? "WHERE EXISTS (SELECT 1 FROM archive_messages WHERE id=? AND conversation_id=? AND role='user' AND content=?)" : ""}`
      )
      .bind(
        messageId,
        conversationId,
        deviceId || null,
        role,
        content,
        attachments ? JSON.stringify(attachments) : null,
        model || null,
        capabilitiesUsed ? JSON.stringify(capabilitiesUsed) : null,
        systemPromptVersion || null,
        timestamp,
        provenance,
        JSON.stringify(metadata),
        ...(prior ? [prior.messageId, conversationId, prior.content] : [])
      );

    const finish = async write => {

      // A competing request can win between the initial lookup and the insert.
      // Only the immutable row may feed memory or move a device checkpoint.
      if (turnKey && write?.meta?.changes === 0) {
        const existing = await this.db.prepare(
          'SELECT content, timestamp, provenance FROM archive_messages WHERE id=? AND conversation_id=? AND role=?'
        ).bind(messageId, conversationId, role).first();
        if (!existing) throw new Error('ARCHIVE_WRITE_UNCONFIRMED');
        if (role === 'user' && existing.content !== content) {
          return { id:messageId, conversationId, conflict:true };
        }
        ({ content, timestamp, provenance } = existing);
      }

      // The archive row is the durable source event. Memory synchronization is
      // deliberately replay-safe: retries keep the immutable message id and the
      // candidate sink uses INSERT OR IGNORE on the deterministic candidate id.
      // If candidate persistence fails after archival, retrying archiveMessage()
      // completes the missing memory write without duplicating either record.
      await this.memorySync.sync([{
        conversationId,
        messageId,
        role,
        content,
        timestamp,
        provenance: provenance || 'conversation-service',
      }]);

      if (deviceId && this.advanceOnWrite) {
        await this.updateSyncCheckpoint(deviceId, conversationId, messageId, timestamp);
      }

      return { id: messageId, conversationId };
    };
    return { statement, finish, messageId, content };
  }

  async ensureConversation(id, owner = "", title = "") {
    const now = Date.now();
    await this.db
      .prepare(
        `INSERT INTO conversations(id, owner, title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`
      )
      .bind(id, owner || "", title || "", now, now)
      .run();
    return id;
  }

  async updateSyncCheckpoint(deviceId, conversationId, lastMessageId, lastMessageTimestamp) {
    const now = Date.now();
    await this.db
      .prepare(
        `INSERT INTO sync_checkpoints(device_id, conversation_id, last_message_id, last_message_timestamp, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(device_id, conversation_id) DO UPDATE SET
           last_message_id = excluded.last_message_id,
           last_message_timestamp = excluded.last_message_timestamp,
           updated_at = excluded.updated_at
         WHERE excluded.last_message_timestamp > sync_checkpoints.last_message_timestamp
            OR (excluded.last_message_timestamp = sync_checkpoints.last_message_timestamp
                AND excluded.last_message_id > sync_checkpoints.last_message_id)`
      )
      .bind(deviceId, conversationId, lastMessageId, lastMessageTimestamp, now)
      .run();
  }

  async countExchanges(owner = '') {
    await this.migrate();
    // Same visibility as list(), without its pagination limit. An empty
    // conversation or an unanswered message is not a two-way exchange.
    const row = await this.db.prepare(`SELECT COUNT(*) AS total FROM (
      SELECT c.id FROM conversations c JOIN archive_messages m ON m.conversation_id=c.id
      WHERE (c.owner=? OR c.owner='') AND m.role IN ('user','assistant')
        AND c.id NOT LIKE 'selftest-%'
      GROUP BY c.id HAVING COUNT(DISTINCT m.role)=2
    )`).bind(owner).first();
    if (!Number.isSafeInteger(row?.total) || row.total < 0) throw new Error('CONVERSATION_COUNT_UNAVAILABLE');
    return row.total;
  }

  async historyPage(conversationId, before = null) {
    await this.migrate();
    const args = before ? [conversationId,before.timestamp,before.timestamp,before.id] : [conversationId];
    const page = await this.db.prepare(`SELECT * FROM archive_messages WHERE conversation_id = ?
      ${before ? 'AND (timestamp < ? OR (timestamp = ? AND id < ?))' : ''}
      ORDER BY timestamp DESC, id DESC LIMIT 81`).bind(...args).all();
    if (page?.success === false || !Array.isArray(page?.results)) throw new Error('CONVERSATION_MESSAGES_UNAVAILABLE');
    const messages = page.results.slice(0,80).reverse().map(this._rowToMessage);
    const has_more = page.results.length > 80;
    return {messages,has_more,before:has_more ? {timestamp:messages[0].timestamp,id:messages[0].id} : null};
  }

  async getMessages(conversationId, { since = 0, limit = 1000, latest = false, offset = 0 } = {}) {
    await this.migrate();
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('CONVERSATION_PAGE_INVALID');
    const boundedLimit = Math.max(1, Math.min(10000, Number(limit) || 1000));
    const order = latest ? 'DESC' : 'ASC';
    const rows = await this.db
      .prepare(
        `SELECT * FROM archive_messages
         WHERE conversation_id = ? AND timestamp >= ?
         ORDER BY timestamp ${order}, id ${order}
         LIMIT ? OFFSET ?`
      )
      .bind(conversationId, since, boundedLimit, offset)
      .all();
    if (rows?.success === false || !Array.isArray(rows?.results)) throw new Error('CONVERSATION_MESSAGES_UNAVAILABLE');
    const messages = rows.results.map(this._rowToMessage);
    return latest ? messages.reverse() : messages;
  }

  async getArchivedTurn(conversationId, clientMessageId, { includePartial = false } = {}) {
    const turnKey = String(clientMessageId || '').replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 80);
    if (!conversationId || !turnKey) return null;
    await this.migrate();
    const rows = await this.db.prepare(`SELECT * FROM archive_messages
      WHERE conversation_id = ? AND id IN (?, ?)`)
      .bind(conversationId, `user:${conversationId}:${turnKey}`.slice(0, 180), `assistant:${conversationId}:${turnKey}`.slice(0, 180)).all();
    const messages = (rows.results || []).map(this._rowToMessage);
    const user = messages.find(row => row.role === 'user');
    const assistant = messages.find(row => row.role === 'assistant');
    if (includePartial && (user || assistant)) return { user, assistant };
    return user && assistant ? { user, assistant } : null;
  }

  async registerDevice({ id, owner = "", name = "", kind = "unknown", metadata = {} }) {
    await this.migrate();
    const now = Date.now();
    await this.db
      .prepare(
        `INSERT INTO devices(id, owner, name, kind, created_at, updated_at, last_seen_at, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           kind = excluded.kind,
           updated_at = excluded.updated_at,
           last_seen_at = excluded.last_seen_at,
           metadata = excluded.metadata`
      )
      .bind(id, owner, name, kind, now, now, now, JSON.stringify(metadata))
      .run();
    return { deviceId: id };
  }

  async getSyncMessages(deviceId, conversationId, limit = 10000) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw new Error('SYNC_LIMIT_INVALID');
    await this.migrate();
    const checkpoint = await this.db
      .prepare(
        `SELECT last_message_timestamp, last_message_id FROM sync_checkpoints
         WHERE device_id = ? AND conversation_id = ?`
      )
      .bind(deviceId, conversationId)
      .first();
    const since = Number(checkpoint?.last_message_timestamp || 0);
    // Timestamp alone is not a complete cursor: two messages can have the
    // same millisecond. Use exactly the sort key (timestamp, immutable id).
    const lastId = String(checkpoint?.last_message_id || '');
    const rows = await this.db
      .prepare(
        `SELECT * FROM archive_messages
         WHERE conversation_id = ?
           AND (timestamp > ? OR (timestamp = ? AND id > ?))
         ORDER BY timestamp ASC, id ASC
         LIMIT ?`
      )
      .bind(conversationId, since, since, lastId, limit + 1)
      .all();
    if (rows?.success === false || !Array.isArray(rows?.results)) throw new Error('SYNC_READ_UNAVAILABLE');
    const messages = rows.results.slice(0,limit).map(row => this._rowToMessage(row));
    const last = messages.at(-1);
    return {
      deviceId,
      conversationId,
      since,
      has_more: rows.results.length > messages.length,
      cursor: last ? {last_message_id:last.id,last_message_timestamp:last.timestamp} : null,
      messages,
    };
  }

  _rowToMessage(row) {
    return {
      id: row.id,
      conversationId: row.conversation_id,
      deviceId: row.device_id,
      role: row.role,
      content: row.content,
      attachments: row.attachments_json ? JSON.parse(row.attachments_json) : null,
      model: row.model,
      capabilitiesUsed: row.capabilities_used_json ? JSON.parse(row.capabilities_used_json) : null,
      systemPromptVersion: row.system_prompt_version,
      timestamp: row.timestamp,
      provenance: row.provenance,
      metadata: row.metadata ? JSON.parse(row.metadata) : {},
    };
  }
}

export function createConversationService(env, options) {
  return new ConversationService(env.DB, options);
}
