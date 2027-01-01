import { evolutionKey, proposeEvolution, transitionEvolution, evolutionSnapshot, hasEvolutionDeliveryProof } from './evolution-inbox.js';

// Schema is applied by the release migration; never created as a side effect of a read.
const CREATE = `CREATE TABLE IF NOT EXISTS mel_evolution_items (
 owner_scope TEXT NOT NULL,
 id TEXT NOT NULL,
 canonical_title TEXT NOT NULL,
 payload TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY (owner_scope, id),
 UNIQUE (owner_scope, canonical_title)
)`;
const ARCHIVE = `CREATE TABLE IF NOT EXISTS mel_evolution_initial_archive (
 archive_id TEXT PRIMARY KEY,
 source_sha TEXT NOT NULL CHECK (length(source_sha) = 40),
 verified_count INTEGER NOT NULL CHECK (verified_count >= 0),
 total_count INTEGER NOT NULL CHECK (total_count >= verified_count),
 proof_reference TEXT NOT NULL,
 closed_at TEXT NOT NULL
)`;
const ARCHIVE_IMMUTABLE_UPDATE = `CREATE TRIGGER IF NOT EXISTS mel_evolution_archive_no_update BEFORE UPDATE ON mel_evolution_initial_archive BEGIN SELECT RAISE(ABORT, 'ARCHIVE_IMMUTABLE'); END`;
const ARCHIVE_IMMUTABLE_DELETE = `CREATE TRIGGER IF NOT EXISTS mel_evolution_archive_no_delete BEFORE DELETE ON mel_evolution_initial_archive BEGIN SELECT RAISE(ABORT, 'ARCHIVE_IMMUTABLE'); END`;
function database(db) {
 if (!db || typeof db.prepare !== 'function') throw new Error('EVOLUTION_D1_REQUIRED');
 return db;
}
function ownerScope(owner) {
 if (typeof owner !== 'string' || !owner.trim() || owner.length > 200) throw new Error('EVOLUTION_OWNER_REQUIRED');
 return owner.trim();
}
// IDs become lowercase inside supervised job identifiers. Enforce owner-scoped
// case-insensitive uniqueness at the database level so concurrent writers cannot
// create ABC and abc and permanently block autonomy.
export async function enforceEvolutionIdCaseIndex(db) {
 const store=database(db);
 const duplicate=await store.prepare('SELECT a.id FROM mel_evolution_items a JOIN mel_evolution_items b ON a.owner_scope = b.owner_scope AND lower(a.id) = lower(b.id) AND a.id <> b.id LIMIT 1').first();
 if (duplicate) throw new Error('EVOLUTION_CASE_COLLISION_MIGRATION_REQUIRED');
 const result=await store.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_mel_evolution_owner_id_nocase ON mel_evolution_items(owner_scope,lower(id))').run();
 if (result?.success === false) throw new Error('EVOLUTION_ID_CASE_INDEX_FAILED');
}
export async function initializeEvolutionStorage(db) {
 const store=database(db);
 for(const sql of [CREATE,
  'CREATE INDEX IF NOT EXISTS idx_mel_evolution_owner_updated ON mel_evolution_items(owner_scope,updated_at DESC)',
  ARCHIVE,ARCHIVE_IMMUTABLE_UPDATE,ARCHIVE_IMMUTABLE_DELETE]) {
  await store.prepare(sql).run();
 }
 await enforceEvolutionIdCaseIndex(store);
}
// Creating the loader never interprets a missing DB as an empty queue.
// The supervisor catches the actual read failure and reports UNAVAILABLE.
export function createRuntimeEvolutionLoader(env = {}) {
 return () => listEvolutionItems(env?.DB, String(env?.MELITURGOS_USER || 'owner'));
}

export async function listEvolutionItems(db, owner) {
 const scope=ownerScope(owner);
 const result=await database(db).prepare('SELECT payload,revision FROM mel_evolution_items WHERE owner_scope = ? ORDER BY id').bind(scope).all();
 if (!result || !Array.isArray(result.results)) throw new Error('EVOLUTION_STORAGE_READ_FAILED');
 return result.results.map(row => {
  const item=JSON.parse(row.payload);
  if (!Number.isSafeInteger(row.revision) || row.revision<1) throw new Error('EVOLUTION_STORAGE_REVISION_INVALID');
  return {...item,revision:row.revision,...(item.gap?{active_version:activeCompetenceVersion(item)}:{})};
 });
}
export async function saveEvolutionProposal(db, owner, proposal) {
 const scope=ownerScope(owner);
 database(db);
 if (!proposal || !String(proposal.id||'').trim() || !evolutionKey(proposal.title)) throw new Error('EVOLUTION_INVALID_PROPOSAL');
 const candidate=proposeEvolution([],proposal).item;
 return insertProposal(db,scope,candidate);
}
async function insertProposal(db,scope,candidate) {
 const key=evolutionKey(candidate.title);
 const existing=await db.prepare('SELECT id FROM mel_evolution_items WHERE owner_scope = ? AND canonical_title = ?').bind(scope,key).first();
 if (existing) return {created:false,duplicate_of:existing.id};
 const idExisting=await db.prepare('SELECT id FROM mel_evolution_items WHERE owner_scope = ? AND lower(id) = lower(?)').bind(scope,candidate.id).first();
 if (idExisting) {
  // A concurrent insert may have committed between the two lookups.
  const collision=await db.prepare('SELECT id FROM mel_evolution_items WHERE owner_scope = ? AND canonical_title = ?').bind(scope,key).first();
  if (collision) return {created:false,duplicate_of:collision.id};
  throw new Error('EVOLUTION_DUPLICATE_ID');
 }
 try {
  const inserted=await db.prepare('INSERT INTO mel_evolution_items (owner_scope,id,canonical_title,payload) VALUES (?,?,?,?)').bind(scope,candidate.id,key,JSON.stringify(candidate)).run();
  if (!inserted?.success || inserted.meta?.changes!==1) throw new Error('EVOLUTION_STORAGE_WRITE_FAILED');
  return {created:true,item:candidate};
 } catch(error) {
  const collision=await db.prepare('SELECT id FROM mel_evolution_items WHERE owner_scope = ? AND canonical_title = ?').bind(scope,key).first();
  if (collision) return {created:false,duplicate_of:collision.id};
  const idCollision=await db.prepare('SELECT id FROM mel_evolution_items WHERE owner_scope = ? AND lower(id) = lower(?)').bind(scope,candidate.id).first();
  if (idCollision) throw new Error('EVOLUTION_DUPLICATE_ID');
  throw error;
 }
}
export async function changeEvolutionStatus(db, owner, id, expectedRevision, next, proof=null) {
 const scope=ownerScope(owner);
 database(db);
 if (!Number.isInteger(expectedRevision) || expectedRevision<1) throw new Error('EVOLUTION_INVALID_REVISION');
 const row=await db.prepare('SELECT payload,revision FROM mel_evolution_items WHERE owner_scope = ? AND id = ?').bind(scope,id).first();
 if (!row) throw new Error('EVOLUTION_ITEM_NOT_FOUND');
 if (row.revision!==expectedRevision) throw new Error('EVOLUTION_CONFLICT');
 const updated=transitionEvolution(JSON.parse(row.payload),next,{proof});
 const write=await db.prepare('UPDATE mel_evolution_items SET payload = ?, revision = revision + 1, updated_at = CURRENT_TIMESTAMP WHERE owner_scope = ? AND id = ? AND revision = ?')
  .bind(JSON.stringify(updated),scope,id,expectedRevision).run();
 if (!write?.success || write.meta?.changes!==1) throw new Error('EVOLUTION_CONFLICT');
 return {item:updated,revision:expectedRevision+1};
}
export async function readInitialArchive(db) {
 const row=await database(db).prepare('SELECT archive_id,source_sha,verified_count,total_count,proof_reference,closed_at FROM mel_evolution_initial_archive ORDER BY closed_at DESC,archive_id DESC LIMIT 1').first();
 if (!row) return null;
 const sha=String(row.source_sha||'');
 if (!/^[a-f0-9]{40}$/.test(sha) || !String(row.archive_id||'').trim() || !String(row.proof_reference||'').trim() || !String(row.closed_at||'').trim() ||
     !Number.isSafeInteger(row.total_count) || row.total_count<1 ||
     !Number.isSafeInteger(row.verified_count) || row.verified_count!==row.total_count) {
  throw new Error('EVOLUTION_ARCHIVE_INVALID');
 }
 return Object.freeze({archive_id:row.archive_id,source_sha:sha,proof_reference:row.proof_reference,closed_at:row.closed_at,total:row.total_count,verified:row.verified_count});
}
export async function getEvolutionDashboard(db, owner, initial, incidents=null) {
 const items=await listEvolutionItems(db,owner);
 const archive=await readInitialArchive(db);
 const verifiedInitial=archive?{total:archive.total,verified:archive.verified}:initial;
 const snapshot=evolutionSnapshot({initial:verifiedInitial,items,incidents});
 return Object.freeze({...snapshot,initial_scope:archive?'ARCHIVED_VERIFIED':'CURRENT_REGISTRY_NOT_ARCHIVED',archive:archive??null});
}

// MEL-MANIFEST-09. Measurements describe a proposed improvement. They are
// separate from the independent CI and delivery evidence of the finished work.
function versionLabel(value) {
 if (value==null || value==='') return null;
 if (typeof value!=='string' || !/^[a-z0-9][a-z0-9._+-]{0,47}$/i.test(value)) throw new Error('EVOLUTION_GAP_VERSION_INVALID');
 return value;
}

export async function openEvolutionFromMeasuredGap(db, owner, gap = {}) {
 const scope=ownerScope(owner);
 database(db);
 const evidence=[];
 if (Array.isArray(gap?.evidence)) for (const row of gap.evidence.slice(0,10)) {
  const metric=typeof row?.metric==='string'?row.metric.trim():'';
  if (!/^[a-z0-9][a-z0-9._:-]{0,79}$/i.test(metric) || !Number.isFinite(row.measured)) continue;
  if (row.expected!==undefined && (!Number.isFinite(row.expected) || row.measured===row.expected)) continue;
  evidence.push({metric,measured:row.measured,...(row.expected===undefined?{}:{expected:row.expected})});
 }
 if (!evidence.length) throw new Error('EVOLUTION_GAP_EVIDENCE_REQUIRED');
 const capability=typeof gap.capability==='string'?gap.capability.trim():'';
 if (!/^[a-z0-9][a-z0-9._:-]{0,159}$/i.test(capability)) throw new Error('EVOLUTION_GAP_CAPABILITY_REQUIRED');
 const previous=versionLabel(gap.current_version), next=versionLabel(gap.next_version);
 if (next && previous===next) throw new Error('EVOLUTION_GAP_VERSION_INVALID');
 const title=`Combler l'écart mesuré de ${capability}`+(next?` vers ${next}`:'');
 const key=evolutionKey(title);
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
 const suffix=Array.from(new Uint8Array(bytes).slice(0,10),b=>b.toString(16).padStart(2,'0')).join('');
 const slug=evolutionKey(capability).replace(/ /g,'-').slice(0,40);
 const priority=typeof gap.priority==='string' && /^P[0-3]$/.test(gap.priority)?gap.priority:'P2';
 const proposal=proposeEvolution([],{id:`GAP-${slug}-${suffix}`.toUpperCase(),title,origin:'audit',priority}).item;
 const goal=typeof gap.goal==='string'?gap.goal.trim().slice(0,240):'';
 const item={...proposal,gap:{capability,evidence,...(goal?{goal}:{})},previous_version:previous,next_version:next};
 // No second update: a competing review must never lose its status, and a
 // process interruption cannot leave an empty proposal awaiting evidence.
 return insertProposal(db,scope,item);
}

export function activeCompetenceVersion(item) {
 const previous=item?.previous_version || null;
 if (item?.status!=='DONE_VERIFIED' || !item.next_version || !Array.isArray(item.evidence)) return previous;
 return hasEvolutionDeliveryProof(item.evidence.at(-1)) ? item.next_version : previous;
}

// Server composition only. Never deserialize executable code from D1.
// The approved adapter and its exact build revision come from the caller.
export async function registerVerifiedEvolution(db, context, bus, { id, revision, sha, record, execute } = {}) {
 const { authorize } = await import('../security/permissions.js');
 authorize(['capabilities.manage'], context);
 const row = await database(db).prepare(
   'SELECT payload,revision FROM mel_evolution_items WHERE owner_scope = ? AND id = ?'
 ).bind(ownerScope(context.owner),id).first();
 if (!row || !Number.isSafeInteger(revision) || revision < 1 || row.revision !== revision)
   throw new Error('EVOLUTION_CONFLICT');
 const item = JSON.parse(row.payload);
 const proof = item.evidence?.at(-1);
 if (item.id !== id || item.status !== 'DONE_VERIFIED' || !hasEvolutionDeliveryProof(proof) ||
     proof.sha !== sha || !item.gap?.evidence?.length || !item.next_version ||
     item.next_version !== record?.version || !record?.id || item.gap.capability !== record.id ||
     record.enabled !== true || typeof execute !== 'function')
   throw new Error('EVOLUTION_DELIVERY_NOT_VERIFIED');
 // discover validates the policy and refuses name collisions atomically.
 return bus.discover(record, execute);
}
