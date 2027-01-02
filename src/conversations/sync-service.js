import { ConversationService } from './conversation-service.js';
import {
  createD1MemoryCandidateSink,
  createExchangeMemorySync,
} from '../memory/exchange-sync.js';

export const VALID_ARCHIVE_JSON_SQL = `(
  (a.attachments_json IS NULL OR a.attachments_json = '' OR json_valid(a.attachments_json))
  AND (a.capabilities_used_json IS NULL OR a.capabilities_used_json = '' OR json_valid(a.capabilities_used_json))
  AND (a.metadata IS NULL OR a.metadata = '' OR json_valid(a.metadata))
)`;

/**
 * ConversationService-compatible sync layer.
 *
 * Existing device sync APIs remain inherited. MEL-MEM-02 adds syncToMemory(),
 * which incrementally copies archive messages that do not yet have a memory
 * candidate. It never confirms cognitive memory directly.
 */
export class SyncService extends ConversationService {
  constructor(db, options = {}) {
    super(db);
    this.memorySync = options.memorySync || createExchangeMemorySync({
      candidateSink: options.candidateSink || createD1MemoryCandidateSink(db),
      maxContentLength: options.maxContentLength,
      maxBatchSize: options.maxBatchSize,
    });
  }

  async syncToMemory({ conversationId, limit = 250, provenance = null, skipInvalidArchiveJson = false } = {}) {
    await this.migrate();
    if (typeof conversationId !== 'string' || !conversationId.trim()) {
      const error = new Error('MEMORY_CONVERSATION_ID_REQUIRED');
      error.code = 'MEMORY_CONVERSATION_ID_REQUIRED';
      throw error;
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      const error = new Error('MEMORY_SYNC_LIMIT_INVALID');
      error.code = 'MEMORY_SYNC_LIMIT_INVALID';
      throw error;
    }
    const normalizedProvenance = provenance == null ? null : String(provenance).trim();
    if (provenance != null && !normalizedProvenance) {
      const error = new Error('MEMORY_SYNC_PROVENANCE_INVALID');
      error.code = 'MEMORY_SYNC_PROVENANCE_INVALID';
      throw error;
    }

    const rows = await this.db.prepare(`
      SELECT a.*
      FROM archive_messages a
      WHERE a.conversation_id = ?
        AND (? IS NULL OR a.provenance = ?)
        AND trim(COALESCE(a.content,'')) <> ''
        AND lower(COALESCE(a.role,'')) IN ('user','assistant','system','tool')
        ${skipInvalidArchiveJson ? `AND ${VALID_ARCHIVE_JSON_SQL}` : ''}
        AND NOT EXISTS (
          SELECT 1
          FROM memory_candidates c
          WHERE c.conversation_id = a.conversation_id
            AND c.message_id = a.id
        )
      ORDER BY a.timestamp ASC, a.id ASC
      LIMIT ?
    `).bind(conversationId.trim(), normalizedProvenance, normalizedProvenance, limit).all();

    if (rows?.success === false || !Array.isArray(rows?.results)) throw new Error('MEMORY_ARCHIVE_READ_FAILED');
    const messages = rows.results.map(row => {
      try { return this._rowToMessage(row); }
      catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw Object.assign(new SyntaxError('ARCHIVE_METADATA_INVALID'), { code: 'ARCHIVE_METADATA_INVALID', message_id: row.id });
      }
    });
    const result = await this.memorySync.sync(messages);
    return Object.freeze({ conversationId: conversationId.trim(), ...result });
  }
}

export function createSyncService(env, options = {}) {
  return new SyncService(env.DB, options);
}
