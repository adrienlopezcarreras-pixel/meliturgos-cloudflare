import { createMemoryService } from './memory-service.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const SOURCE_LIMIT = 12;
const QUERY_LIMIT = 6;
const RESULT_LIMIT = 20;
const sourceOf = row => row?.source || row?.provenance?.table;

// Read actual persisted evidence only. The owner is the configured runtime
// principal, never a caller-selected account. No corpus content is returned.
export async function verifyUnifiedOperationalMemory(env = {}) {
  const db = env.DB;
  if (!db?.prepare) fail('UNIFIED_MEMORY_PROOF_DB_UNAVAILABLE');
  const owner = String(env.MELITURGOS_USER || '').trim();
  if (!owner) fail('UNIFIED_MEMORY_PROOF_OWNER_REQUIRED');
  // Archive storage is provisioned lazily by the importer. Missing tables
  // are missing evidence, not a reason to create schema during a read-only proof.
  const schema = await db.prepare(`SELECT name FROM sqlite_master
    WHERE type='table' AND name IN ('memories','archive_messages','conversations')`).all();
  const tables = new Set((schema?.results || []).map(row=>row.name));
  if (!['memories','archive_messages','conversations'].every(name=>tables.has(name)))
    fail('UNIFIED_MEMORY_PROOF_INSUFFICIENT_DATA');
  const now = Date.now();
  const candidates = (await db.prepare(`SELECT id,substr(content,1,1600) AS content
    FROM memories WHERE (valid_until IS NULL OR valid_until>?)
    AND (valid_from IS NULL OR valid_from<=?) AND length(content)>0
    ORDER BY created_at DESC,id DESC LIMIT ?`).bind(now,now,SOURCE_LIMIT).all())?.results || [];
  const service = createMemoryService(db);
  const seen = new Set();
  for (const candidate of candidates) {
    // At most six distinct, ordinary lexical probes. No semantic/model call.
    const words = String(candidate.content || '').toLowerCase().match(/[\p{L}]{8,40}/gu) || [];
    const query = words.find(word=>!seen.has(word));
    if (!query) continue;
    if (seen.size >= QUERY_LIMIT) break;
    seen.add(query);
    const out = await service.retrieve({owner,query,limit:RESULT_LIMIT,
      sources:['archive_messages','memories'],semantic:false});
    if (out.retrieval !== 'unified-operational-memory' || out.semantic_status !== 'DISABLED'
      || !Array.isArray(out.results) || out.results.length > RESULT_LIMIT
      || out.total !== out.results.length) fail('UNIFIED_MEMORY_PROOF_RETRIEVAL_INVALID');
    const keys = out.results.map(row=>sourceOf(row)+':'+String(row.id || ''));
    if (new Set(keys).size !== keys.length) fail('UNIFIED_MEMORY_PROOF_DUPLICATE_RESULTS');
    const active = out.results.find(row=>sourceOf(row)==='memories'
      && row.authority==='memory_record' && String(row.id)===String(candidate.id)
      && row.provenance?.table==='memories' && String(row.provenance?.id)===String(candidate.id));
    if (!active) continue;
    const archives = out.results.filter(row=>sourceOf(row)==='archive_messages'
      && row.authority==='historical_user_message' && row.provenance?.table==='archive_messages'
      && String(row.provenance?.id)===String(row.id));
    // Legacy ownerless rows supported by retrieval cannot satisfy this proof.
    for (const archive of archives) {
      const owned = await db.prepare(`SELECT a.id FROM archive_messages a
        JOIN conversations c ON c.id=a.conversation_id WHERE a.id=? AND c.owner=?
        AND a.provenance='chatgpt_export' AND a.role='user'
        AND instr(lower(a.content),?)>0`).bind(archive.id,owner,query).first();
      if (!owned?.id) continue;
      const stillActive = await db.prepare(`SELECT id FROM memories WHERE id=?
        AND (valid_until IS NULL OR valid_until>?) AND (valid_from IS NULL OR valid_from<=?)
        AND instr(lower(content),?)>0`).bind(candidate.id,Date.now(),Date.now(),query).first();
      if (!stillActive?.id) continue;
      return {ok:true,archive_records:1,memory_records:1};
    }
  }
  fail('UNIFIED_MEMORY_PROOF_INSUFFICIENT_DATA');
}
