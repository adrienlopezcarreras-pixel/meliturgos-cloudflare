// A database installed from Gen2 has valid_from/valid_until and requires
// created_at. The chat-created table has revoked_at. Inspect before writing:
// a failed acknowledgement is never permission for another INSERT.
export async function activeMemoryWindow(db, now = Date.now(), initialize = null) {
  const inspect = async () => {
    const info = await db.prepare('PRAGMA table_info(memories)').all();
    if (info?.success === false || !Array.isArray(info?.results)) throw Error('MEMORY_SCHEMA_UNAVAILABLE');
    return new Set(info.results.map(row => String(row.name).toLowerCase()));
  };
  let columns = await inspect();
  if (!columns.size && initialize && await initialize()) columns = await inspect();
  if (!columns.has('content')) throw Error('MEMORY_SCHEMA_UNAVAILABLE');
  const filters = [], values = [];
  if (columns.has('revoked_at')) filters.push('revoked_at IS NULL');
  if (columns.has('valid_from')) {
    filters.push('(valid_from IS NULL OR valid_from <= ?)');
    values.push(now);
  }
  if (columns.has('valid_until')) {
    filters.push('(valid_until IS NULL OR valid_until > ?)');
    values.push(now);
  }
  return { columns, active: filters.join(' AND ') || '1', values };
}
