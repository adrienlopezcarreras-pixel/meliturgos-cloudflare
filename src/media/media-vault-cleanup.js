import { expiredMediaKeys } from '../api/file-upload.js';

const MAX_SCAN_OBJECTS = 1000;
const MEDIA_PREFIXES = Object.freeze(['uploads/','computer/screenshots/']);

export async function runExpiredMediaCleanup(env = {}, options = {}) {
  const bucket = env?.MEDIA_BUCKET;
  if (!bucket || typeof bucket.list !== 'function' || typeof bucket.delete !== 'function') {
    return { ok:true, skipped:true, status:'MEDIA_BUCKET_UNAVAILABLE', scanned:0, deleted:0, prefixes:[] };
  }

  const owner = String(env.MELITURGOS_USER || 'owner');
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  const maxObjects = Math.max(1, Math.min(MAX_SCAN_OBJECTS, Number(options.maxObjects) || MAX_SCAN_OBJECTS));
  let scanned = 0;
  const eligible = [];
  const scannedPrefixes = [];
  const perPrefixBudget = Math.max(1, Math.ceil(maxObjects / MEDIA_PREFIXES.length));

  const db = env.DB;
  const checkpoints = [];
  if (db) {
    const schema = await db.prepare(`CREATE TABLE IF NOT EXISTS media_cleanup_progress (
      owner TEXT NOT NULL, prefix TEXT NOT NULL, cursor TEXT NOT NULL, PRIMARY KEY(owner,prefix)
    )`).run();
    if (schema?.success === false) throw new Error('MEDIA_PROGRESS_UNAVAILABLE');
  }
  for (const prefix of MEDIA_PREFIXES) {
    const start = db ? (await db.prepare('SELECT cursor FROM media_cleanup_progress WHERE owner=? AND prefix=?')
      .bind(owner, prefix).first())?.cursor || '' : options.cursors?.[prefix] || '';
    let cursor = start;
    let pages = 0;
    let prefixScanned = 0;
    do {
      const remaining = Math.min(maxObjects - scanned, perPrefixBudget - prefixScanned);
      if (remaining <= 0) break;
      const page = await bucket.list({
        prefix,
        limit: Math.min(1000, remaining),
        include: ['customMetadata'],
        ...(cursor ? { cursor } : {}),
      });
      if (!Array.isArray(page?.objects)) throw new Error('MEDIA_LIST_INVALID');
      const objects = page.objects;
      pages++;
      scanned += objects.length;
      prefixScanned += objects.length;
      scannedPrefixes.push(prefix);
      for (const object of objects) {
        if (String(object?.customMetadata?.owner || '') !== owner) continue;
        eligible.push(object);
      }
      if (page.truncated && (!page.cursor || page.cursor === cursor)) throw new Error('MEDIA_CURSOR_INVALID');
      cursor = page.truncated ? String(page.cursor) : '';
    } while (cursor && pages < 10 && scanned < maxObjects && prefixScanned < perPrefixBudget);
    checkpoints.push({prefix,start,cursor});
    if (scanned >= maxObjects) break;
  }

  const keys = expiredMediaKeys(eligible, now).slice(0, MAX_SCAN_OBJECTS);
  if (keys.length) await bucket.delete(keys);

  // Checkpoint only after deletion. A failed batch can be replayed safely.
  if (db) {
    for (const {prefix,start,cursor} of checkpoints) {
      if (start === cursor) continue;
      const saved = await db.prepare(`INSERT INTO media_cleanup_progress(owner,prefix,cursor) VALUES(?,?,?)
        ON CONFLICT(owner,prefix) DO UPDATE SET cursor=excluded.cursor WHERE media_cleanup_progress.cursor=?`)
        .bind(owner,prefix,cursor,start).run();
      if (saved?.success === false) throw new Error('MEDIA_PROGRESS_WRITE_FAILED');
    }
  }
  const cursors = Object.fromEntries(checkpoints.filter(c => c.cursor).map(c => [c.prefix,c.cursor]));
  return {
    has_more: Object.keys(cursors).length > 0,
    ...(db ? {} : {cursors}),
    ok:true,
    skipped:false,
    status:'MEDIA_CLEANUP_COMPLETE',
    scanned,
    deleted:keys.length,
    prefixes:[...new Set(scannedPrefixes)],
  };
}
