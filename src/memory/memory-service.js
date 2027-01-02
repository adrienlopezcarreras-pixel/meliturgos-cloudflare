import { port, requireValue } from '../core/contracts.js';
import { canonicalMemoryKey, compileMemoryCandidates } from './compiler.js';
import { activeMemoryWindow } from './active-memory-window.js';
import { RAGService } from '../search/rag-service.js';

export const methods = ['create','confirm','search','retrieve','update','supersede','findConflicts','consolidate','getProvenance'];

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function parseJsonObject(value) {
  if (!value || typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function boundedUniqueStrings(values, max = 32) {
  return [...new Set((Array.isArray(values) ? values : []).map(value => String(value || '').trim()).filter(Boolean))].slice(0, max);
}


// The compiler uses NFKC + locale-aware case folding. SQL lower() cannot
// replace it for historical rows without a fingerprint. Keep just the matches.
async function compileActive(db, candidates, now) {
  const compiled = compileMemoryCandidates({ candidates });
  const missing = new Set(compiled.proposals.map(p => p.canonical_key));
  if (!missing.size) return { compiled };
  const window = await activeMemoryWindow(db, now);
  const matches = [];
  let cursor = null;
  while (missing.size) {
    const page = await db.prepare(`SELECT id,kind,content FROM memories WHERE ${window.active}
      ${cursor == null ? '' : 'AND id > ?'} ORDER BY id LIMIT 512`)
      .bind(...window.values, ...(cursor == null ? [] : [cursor])).all();
    requireValue(page?.success !== false && Array.isArray(page?.results), 'MEMORY_READ_FAILED', 503);
    for (const row of page.results) {
      if (!String(row.content ?? '').trim()) continue;
      if (missing.delete(canonicalMemoryKey(row.content, row.kind))) matches.push(row);
    }
    if (page.results.length < 512) break;
    const last = page.results.at(-1).id;
    requireValue(Number.isSafeInteger(last) && (cursor == null || last > cursor), 'MEMORY_READ_FAILED', 503);
    cursor = last;
  }
  return {
    compiled: matches.length ? compileMemoryCandidates({ candidates, existingMemories: matches }) : compiled,
    window, matches,
  };
}

// Check the observed rows again inside D1's transaction. A single JSON
// binding keeps the largest allowed group below the SQL parameter limit.
const snapshotMatches = `(SELECT COUNT(*) FROM json_each(?) AS seen
  JOIN memory_candidates AS c ON c.id=json_extract(seen.value,'$.id')
  WHERE c.conversation_id=json_extract(seen.value,'$.conversation_id')
    AND c.message_id=json_extract(seen.value,'$.message_id')
    AND c.source=json_extract(seen.value,'$.source')
    AND c.created_at=json_extract(seen.value,'$.created_at')
    AND c.confidence=json_extract(seen.value,'$.confidence')
    AND c.content=json_extract(seen.value,'$.content')`;

// Only extend evidence produced by our compiler. An owner's fact remains
// authoritative even if it matches an archive fragment exactly.
function extendLearning(row, proof, meta) {
  const previous = parseJsonObject(row.provenance);
  const stored = parseJsonObject(row.metadata);
  requireValue(previous.version === 2 && previous.compiler === 'mel-memory-compiler'
    && Array.isArray(previous.evidence) && previous.evidence.length > 0
    && stored.learning_class === 'archive_confirmed' && Array.isArray(stored.contradictions),
    'MEMORY_PROVENANCE_INVALID', 409);
  const observations = new Map();
  for (const item of [...previous.evidence, ...proof.evidence]) {
    requireValue(item?.candidate_id && item.message_id && item.conversation_id && item.source
      && Number.isFinite(item.observed_at) && Number.isFinite(item.confidence),
      'MEMORY_PROVENANCE_INVALID', 409);
    const seen = observations.get(item.candidate_id);
    requireValue(!seen || JSON.stringify(seen) === JSON.stringify(item), 'MEMORY_CONFIRM_CHANGED', 409);
    observations.set(item.candidate_id, item);
  }
  const conflicts = new Map();
  for (const item of [...stored.contradictions, ...meta.contradictions]) {
    requireValue(item?.id != null, 'MEMORY_PROVENANCE_INVALID', 409);
    if (!conflicts.has(String(item.id))) conflicts.set(String(item.id), item);
  }
  requireValue(observations.size <= 32 && conflicts.size <= 32, 'MEMORY_PROVENANCE_LIMIT', 409);
  if (observations.size === previous.evidence.length && conflicts.size === stored.contradictions.length) {
    return null;
  }
  const evidence = [...observations.values()].sort((a,b) => a.observed_at - b.observed_at
    || a.candidate_id.localeCompare(b.candidate_id, 'en'));
  const compiled = compileMemoryCandidates({ candidates: evidence.map(item => ({
    ...item, id: item.candidate_id, created_at: item.observed_at, content: row.content, kind: row.kind,
  })) });
  requireValue(compiled.rejected_count === 0 && compiled.proposal_count === 1, 'MEMORY_PROVENANCE_INVALID', 409);
  const next = compiled.proposals[0];
  // Older confidence corrections must not be overwritten by a replay.
  requireValue(row.confidence === Math.max(...previous.evidence.map(item => item.confidence)),
    'MEMORY_CONFIRM_CHANGED', 409);
  return {
    confidence: next.confidence,
    provenance: JSON.stringify({ ...previous, ...next.provenance, version: 2, evidence }),
    metadata: JSON.stringify({ ...stored, quality: next.quality, recency: next.recency,
      contradictions: [...conflicts.values()] }),
  };
}

async function persistConfirmation(db, { candidates, proposal, provenance, metadata, window, existing, now }) {
  const { columns, active, values } = window;
  const snapshot = [JSON.stringify(candidates), candidates.length];
  const statements = [];
  let target, params;
  if (existing) {
    const row = await db.prepare(`SELECT id,kind,content,source,confidence,provenance,metadata
      FROM memories WHERE ${active} AND id=? AND kind=? AND content=?`)
      .bind(...values, existing.id, existing.kind, existing.content).first();
    requireValue(row, 'MEMORY_CONFIRM_CHANGED', 409);
    target = 'id=? AND kind=? AND content=? AND source IS ? AND confidence IS ? AND provenance IS ? AND metadata IS ?';
    params = [row.id, row.kind, row.content, row.source, row.confidence, row.provenance, row.metadata];
    const next = row.source === 'archive_learning' && extendLearning(row, provenance, metadata);
    if (next) {
      const updates = [next.confidence, next.provenance, next.metadata];
      statements.push(db.prepare(`UPDATE memories SET confidence=?,provenance=?,metadata=?
        WHERE ${active} AND ${target}
          AND ${snapshotMatches} AND c.status IN ('PENDING','CONFIRMED'))=?`)
        .bind(...updates, ...values, ...params, ...snapshot));
      params = [...params.slice(0,4), ...updates];
    }
  } else {
    // A replay after expiry or revocation is never permission to recreate a fact.
    requireValue(candidates.every(row => row.status === 'PENDING'), 'MEMORY_CONFIRM_INACTIVE', 409);
    const fingerprint = await sha256Hex(proposal.canonical_key);
    const digest = columns.has('fingerprint') ? 'fingerprint'
      : "CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.canonical_sha256') END";
    const insert = {
      created_at: now, kind: proposal.kind, content: proposal.content, importance: 0.8,
      confidence: proposal.confidence, source: 'archive_learning', provenance: JSON.stringify(provenance),
      metadata: JSON.stringify({ ...metadata, canonical_sha256: fingerprint }),
    };
    if (columns.has('valid_from')) insert.valid_from = proposal.recency.last_observed_at;
    if (columns.has('fingerprint')) insert.fingerprint = fingerprint;
    statements.push(db.prepare(`INSERT INTO memories (${Object.keys(insert).join(',')})
      SELECT ${Object.keys(insert).map(() => '?').join(',')}
      WHERE ${snapshotMatches} AND c.status='PENDING')=?
        AND NOT EXISTS (SELECT 1 FROM memories WHERE ${active} AND ${digest}=?)`)
      .bind(...Object.values(insert), ...snapshot, ...values, fingerprint));
    target = `${digest}=? AND kind=? AND content=? AND source=? AND confidence=? AND provenance=? AND metadata=?`;
    params = [fingerprint, proposal.kind, proposal.content, insert.source, insert.confidence, insert.provenance, insert.metadata];
  }

  const fact = `SELECT id FROM memories WHERE ${active} AND ${target}`;
  const ids = candidates.map(row => row.id);
  statements.push(db.prepare(`UPDATE memory_candidates SET status='CONFIRMED'
    WHERE id IN (${ids.map(() => '?').join(',')}) AND status='PENDING'
      AND ${snapshotMatches} AND c.status IN ('PENDING','CONFIRMED'))=?
      AND EXISTS (${fact})`).bind(...ids, ...snapshot, ...values, ...params));
  // Assert *inside* the D1 transaction so a silently ignored write cannot
  // commit a half-confirmed group. SQLite lazily evaluates the failure branch.
  statements.push(db.prepare(`SELECT CASE WHEN COUNT(*)=1 THEN MIN(id)
      ELSE json('MEMORY_CONFIRM_CHANGED') END AS id FROM memories
      WHERE ${active} AND ${target} AND ${snapshotMatches} AND c.status='CONFIRMED')=?`)
    .bind(...values, ...params, ...snapshot));
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    if (/malformed JSON/i.test(String(error?.cause?.message || error?.message))) {
      requireValue(false, 'MEMORY_CONFIRM_CHANGED', 409);
    }
    throw error; // An ambiguous acknowledgement must not trigger a retry.
  }
  requireValue(Array.isArray(results) && results.length === statements.length
    && results.every(r => r && r.success !== false), 'MEMORY_CONFIRM_WRITE_FAILED', 503);
  const rows = results.at(-1).results;
  requireValue(rows?.length === 1 && rows[0].id != null, 'MEMORY_CONFIRM_CHANGED', 409);
  const changed = existing ? 0 : results[0].meta?.changes;
  requireValue(changed === 0 || changed === 1, 'MEMORY_CONFIRM_WRITE_FAILED', 503);
  return { memoryId: rows[0].id, created: changed === 1 };
}

/** Existing memories table. New inferred facts enter memory_candidates, never confirmed directly. */
export function createMemoryService(db, { semanticProvider = null } = {}) {
  return port('memory',methods,{

    async confirm({candidateIds = [], kind = 'fact', contradictionIds = []} = {}) {
      const ids = boundedUniqueStrings(candidateIds, 33);
      const conflictIds = boundedUniqueStrings(contradictionIds, 33);
      requireValue(ids.length <= 32 && conflictIds.length <= 32, 'MEMORY_CONFIRM_GROUP_LIMIT', 400);
      requireValue(ids.length > 0, 'MEMORY_CANDIDATE_IDS_REQUIRED', 400);
      requireValue(typeof kind === 'string' && kind.trim().length > 0 && kind.length <= 120, 'MEMORY_KIND_INVALID', 400);

      const placeholders = ids.map(() => '?').join(',');
      const candidateResult = await db.prepare(`SELECT id,conversation_id,message_id,content,confidence,source,status,created_at
        FROM memory_candidates WHERE id IN (${placeholders}) ORDER BY created_at ASC,id ASC`).bind(...ids).all();
      const candidates = candidateResult?.results || [];
      requireValue(candidates.length === ids.length, 'MEMORY_CANDIDATE_NOT_FOUND', 404);

      const now = Date.now();
      requireValue(candidates.every(row => ['PENDING','CONFIRMED'].includes(row.status)
        && Number.isFinite(row.created_at) && row.created_at <= now), 'MEMORY_CANDIDATE_NOT_CONFIRMABLE', 409);
      const { compiled, window, matches } = await compileActive(db,
        candidates.map(row => ({ ...row, kind: kind.trim() })), now);
      requireValue(compiled.rejected_count === 0 && compiled.proposal_count === 1, 'MEMORY_CONFIRM_REQUIRES_ONE_CANONICAL_FACT', 409);
      const proposal = compiled.proposals[0];

      let conflicts = [];
      if (conflictIds.length) {
        const conflictPlaceholders = conflictIds.map(() => '?').join(',');
        const result = await db.prepare(`SELECT id,kind,content,confidence,source,provenance,metadata,created_at
          FROM memories WHERE id IN (${conflictPlaceholders})`).bind(...conflictIds).all();
        conflicts = result?.results || [];
        requireValue(conflicts.length === conflictIds.length, 'MEMORY_CONTRADICTION_NOT_FOUND', 404);
      }

      const evidence = candidates.map(row => Object.freeze({
        candidate_id: row.id,
        conversation_id: row.conversation_id,
        message_id: row.message_id,
        source: row.source,
        observed_at: Number(row.created_at || 0),
        confidence: Number(row.confidence || 0),
        fragment: String(row.content || '').slice(0, 2000),
      }));
      const provenance = {
        version: 2,
        compiler: 'mel-memory-compiler',
        candidate_ids: proposal.provenance.candidate_ids,
        conversation_ids: proposal.provenance.conversation_ids,
        message_ids: proposal.provenance.message_ids,
        sources: proposal.provenance.sources,
        observations: proposal.provenance.observations,
        evidence,
      };
      const contradictionSnapshot = conflicts.map(row => ({
        id: row.id,
        kind: row.kind,
        content: String(row.content || '').slice(0, 2000),
        confidence: Number(row.confidence || 0),
        source: row.source || null,
        created_at: Number(row.created_at || 0),
      }));

      const metadata = {
        learning_class: 'archive_confirmed',
        confidence_policy: proposal.confidence_policy,
        quality: proposal.quality,
        recency: proposal.recency,
        topics: proposal.topics,
        contradictions: contradictionSnapshot,
      };
      const { memoryId, created } = await persistConfirmation(db, {
        candidates, proposal, provenance, metadata, window, existing: matches[0], now,
      });

      return Object.freeze({
        created,
        memory_id: memoryId,
        action: created ? 'CREATED' : 'REUSED_EXISTING',
        content: proposal.content,
        kind: proposal.kind,
        confidence: proposal.confidence,
        provenance,
        contradictions: contradictionSnapshot,
        candidate_ids: ids,
      });
    },

    async findConflicts({id}) {
      requireValue(id !== undefined && id !== null, 'MEMORY_ID_REQUIRED', 400);
      const row = await db.prepare('SELECT id,metadata FROM memories WHERE id=?').bind(id).first();
      requireValue(row, 'MEMORY_NOT_FOUND', 404);
      const metadata = parseJsonObject(row.metadata);
      const ids = boundedUniqueStrings((metadata.contradictions || []).map(item => typeof item === 'object' ? item?.id : item), 32);
      if (!ids.length) return { memory_id: row.id, conflict_ids: [], conflicts: [] };
      const placeholders = ids.map(() => '?').join(',');
      const result = await db.prepare(`SELECT id,kind,content,confidence,source,provenance,metadata,created_at
        FROM memories WHERE id IN (${placeholders})`).bind(...ids).all();
      return { memory_id: row.id, conflict_ids: ids, conflicts: result?.results || [] };
    },


    async search({query,limit=12}) {
      requireValue(typeof query === 'string' && Number.isInteger(limit) && limit>0 && limit<=100);
      const { active, values } = await activeMemoryWindow(db);
      return (await db.prepare(`SELECT * FROM memories WHERE instr(lower(COALESCE(content,'')),lower(?)) > 0 AND ${active}
        ORDER BY importance DESC, created_at DESC, id DESC LIMIT ?`).bind(query,...values,limit).all()).results;
    },

    async retrieve({
      owner,
      query,
      limit = 12,
      sources = ['archive_messages','conversations','memories','knowledge_artifacts'],
      filters = {},
      semantic = true,
    }) {
      requireValue(typeof owner === 'string' && owner.trim().length > 0, 'AUTH_REQUIRED', 401);
      requireValue(typeof query === 'string' && query.trim().length > 0 && query.length <= 12000, 'INVALID_QUERY', 400);
      requireValue(Number.isInteger(limit) && limit > 0 && limit <= 100, 'INVALID_LIMIT', 400);
      requireValue(Array.isArray(sources) && sources.length > 0, 'INVALID_SOURCES', 400);
      requireValue(filters && typeof filters === 'object' && !Array.isArray(filters), 'INVALID_FILTERS', 400);

      const ragPromise = RAGService.searchHybrid(db, owner, query, {
        sources,
        limit: Math.min(100, Math.max(limit * 2, limit)),
        filters,
        semanticProvider: semantic ? semanticProvider : null,
      });
      const collectorPromise = sources.includes('archive_messages') && !Object.keys(filters).length
        ? RAGService.searchCollector(db, owner, query, { limit: Math.min(100, Math.max(limit * 2, limit)) })
            .catch(() => ({ results: [], total: null, partial: true, retrieval: 'collector-lexical' }))
        : Promise.resolve({ results: [], total: 0, retrieval: 'collector-filtered-through-hybrid' });
      const [rag, collector] = await Promise.all([ragPromise, collectorPromise]);

      const rows = [];
      const seen = new Set();
      for (const row of [...(rag.results || []), ...(collector.results || [])]) {
        const table = String(row?.source || row?.provenance?.table || 'unknown');
        const id = String(row?.id || row?.provenance?.id || '');
        const key = table + ':' + id;
        if (!id || seen.has(key)) continue;
        seen.add(key);
        rows.push(row);
      }
      rows.sort((a, b) => Number(b?.rank_score || b?.similarity || 0) - Number(a?.rank_score || a?.similarity || 0)
        || Number(b?.timestamp || 0) - Number(a?.timestamp || 0));
      const results = rows.slice(0, limit);

      const failed = new Set(rag.failed_sources || []);
      if (collector.partial) failed.add('archive_messages');
      const partial = failed.size > 0;
      const unavailable = partial && !results.length && sources.every(source=>failed.has(source));
      return {
        results,
        total: unavailable ? null : results.length,
        partial,
        failed_sources: [...failed].sort(),
        status: unavailable ? 'UNAVAILABLE' : partial ? 'PARTIAL' : 'COMPLETE',
        ...(partial ? {warning: 'Recherche incomplète. Sources indisponibles ou partielles : ' + [...failed].sort().join(', ')} : {}),
        retrieval: rag.retrieval === 'hybrid-exact-lexical-semantic'
          ? 'unified-operational-memory-hybrid'
          : 'unified-operational-memory',
        semantic_status: rag.semantic_status || 'DISABLED',
        filters_applied: rag.filters || filters,
        sources_consulted: [...sources],
        evidence_counts: {
          archive: results.filter(row => (row?.source || row?.provenance?.table) === 'archive_messages').length,
          memories: results.filter(row => (row?.source || row?.provenance?.table) === 'memories').length,
          knowledge: results.filter(row => (row?.source || row?.provenance?.table) === 'knowledge_artifacts').length,
          conversations: results.filter(row => (row?.source || row?.provenance?.table) === 'conversations').length,
        },
        rag,
        collector,
      };
    },

    async consolidate({limit=100} = {}) {
      requireValue(Number.isInteger(limit) && limit > 0 && limit <= 500, 'MEMORY_CONSOLIDATE_LIMIT_INVALID', 400);
      const now = Date.now();
      const pending = await db.prepare(`SELECT id,conversation_id,message_id,content,confidence,source,status,created_at
        FROM memory_candidates WHERE status='PENDING' AND created_at<=? ORDER BY created_at,id LIMIT ?`).bind(now, limit).all();
      requireValue(pending?.success !== false && Array.isArray(pending?.results), 'MEMORY_READ_FAILED', 503);
      return (await compileActive(db, pending.results, now)).compiled;
    },

    async getProvenance({id}) {
      const row=await db.prepare('SELECT id,source,provenance,metadata,confidence FROM memories WHERE id=?').bind(id).first();
      requireValue(row,'MEMORY_NOT_FOUND',404);
      return row;
    }
  });
}
