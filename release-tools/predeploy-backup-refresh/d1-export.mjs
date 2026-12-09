// Fail-closed logical D1 export for the ephemeral predeploy backup sidecar.
// The sidecar caps read offsets at 250_000; never silently truncate.
export const D1_PAGE_SIZE = 500;
export const MAX_ROWS_PER_TABLE = 250_000;
export const D1_TABLE_CONCURRENCY = 3;
const MEMORY_LIMIT_RE = /memory limit|too large|exceeded/i;

export async function exportD1(sidecar, sidecarJson, {
  pageSize = D1_PAGE_SIZE,
  maxRowsPerTable = MAX_ROWS_PER_TABLE,
  onProgress = () => {},
} = {}) {
  if (typeof sidecarJson !== 'function') throw new Error('D1_SIDECAR_REQUIRED');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > D1_PAGE_SIZE) throw new Error('D1_PAGE_SIZE_INVALID');
  if (!Number.isInteger(maxRowsPerTable) || maxRowsPerTable < 1 || maxRowsPerTable > MAX_ROWS_PER_TABLE) {
    throw new Error('D1_MAX_ROWS_INVALID');
  }
  const discovered = await sidecarJson(sidecar, '/d1/tables');
  if (discovered?.status !== 'D1_TABLES' || !Array.isArray(discovered.tables)) {
    throw new Error('D1_TABLE_DISCOVERY_INVALID');
  }
  if (typeof onProgress !== 'function') throw new Error('D1_PROGRESS_INVALID');
  const descriptors = discovered.tables.filter(d => {
    const name = String(d?.name || '').trim();
    return name && !name.startsWith('_cf_');
  });
  const tables = Array(descriptors.length);
  let next = 0, completed = 0, firstError = null;
  async function exportTable(descriptor) {
    const name = String(descriptor.name).trim();
    const tableRows = [];
    let offset = 0;
    // Heavy rows (dev_jobs.result_json…) made a 500-row page exceed the D1
    // memory limit and blocked every release (2026-10-24). Halve the page for
    // that table and retry the same offset; completeness checks are unchanged.
    let limit = pageSize;
    while (true) {
      const qs = new URLSearchParams({ table: name, offset: String(offset), limit: String(limit) });
      let page;
      try {
        page = await sidecarJson(sidecar, `/d1/rows?${qs.toString()}`);
      } catch (error) {
        if (limit > 1 && MEMORY_LIMIT_RE.test(String(error?.message || error))) {
          limit = Math.max(1, Math.floor(limit / 2));
          continue;
        }
        throw error;
      }
      if (page?.status !== 'D1_ROWS_PAGE' || String(page?.table || '') !== name
          || !Array.isArray(page.rows) || Number(page.offset) !== offset
          || Number(page.limit) !== limit || typeof page.has_more !== 'boolean'
          || page.rows.length > limit) {
        throw new Error(`D1_ROWS_PAGE_INVALID:${name}`);
      }
      if (page.has_more && page.rows.length !== limit) throw new Error(`D1_PAGINATION_STALLED:${name}`);
      if (tableRows.length + page.rows.length > maxRowsPerTable) throw new Error(`BACKUP_TABLE_ROW_LIMIT:${name}`);
      tableRows.push(...page.rows);
      if (page.has_more !== true) break;
      if (page.rows.length === 0) throw new Error(`D1_PAGINATION_STALLED:${name}`);
      offset += page.rows.length;
      if (offset > MAX_ROWS_PER_TABLE) throw new Error(`BACKUP_TABLE_ROW_LIMIT:${name}`);
    }
    return { name, schema: descriptor?.schema || null, rowCount: tableRows.length, rows: tableRows };
  }
  // Pages of one table remain sequential; only independent tables overlap.
  // Keep discovery order, stop scheduling on failure and drain in-flight reads.
  async function work() {
    while (!firstError && next < descriptors.length) {
      const index = next++;
      try {
        tables[index] = await exportTable(descriptors[index]);
        completed += 1;
        onProgress({ completed, total: descriptors.length, rows: tables[index].rowCount });
      } catch (error) { firstError ??= error instanceof Error ? error : new Error('D1_EXPORT_FAILED'); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(D1_TABLE_CONCURRENCY, descriptors.length) }, work));
  if (firstError) throw firstError;
  return { type: 'MEL_D1_LOGICAL_EXPORT_V1', tableCount: tables.length, tables };
}
