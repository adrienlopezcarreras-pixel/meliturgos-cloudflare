// VIA ONE read-only discovery. Catalog entries never confer permissions or executable routes.
function validateInventory(value) {
  if (!value || value.schema !== "via.one.capability-inventory.v1" || !Number.isSafeInteger(value.revision) || value.revision < 1 || value.complete !== false || !Array.isArray(value.entries)) throw new TypeError("VIA_INVENTORY_INVALID");
  const ids = new Set();
  for (const e of value.entries) {
    if (!e || typeof e.id !== "string" || !/^[a-z][a-zA-Z0-9._-]{1,127}$/.test(e.id) || ids.has(e.id) || typeof e.title !== "string" || !e.title.trim() || typeof e.module !== "string" || !e.module.trim() || typeof e.notes !== "string" || e.launch !== null || e.qualification !== null) throw new TypeError("VIA_ENTRY_INVALID");
    if (e.status === "source_identified") {
      if (!e.source || typeof e.source.path !== "string" || !e.source.path.startsWith("src/") || !/^[a-f0-9]{40}$/.test(e.source.blob_sha) || typeof e.source.symbol !== "string" || !e.source.symbol.trim()) throw new TypeError("VIA_SOURCE_INVALID");
    } else if (e.status !== "inventory_pending" || e.source !== null) throw new TypeError("VIA_STATE_INVALID");
    ids.add(e.id);
  }
  return true;
}

function normalizeSearch(value) { return value.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().trim(); }

function searchInventory(inventory, query = "", options = {}) {
  validateInventory(inventory);
  if (typeof query !== "string" || query.length > 512 || !options || typeof options !== "object") throw new TypeError("VIA_SEARCH_INVALID");
  const terms=normalizeSearch(query).split(/\s+/).filter(Boolean);
  return inventory.entries.filter(e => {
    if (options.module !== undefined && e.module !== options.module) return false;
    if (options.status !== undefined && e.status !== options.status) return false;
    const hay=normalizeSearch([e.id,e.title,e.module].join(" "));
    return terms.every(t=>hay.includes(t));
  }).map(e=>({id:e.id,title:e.title,module:e.module,status:e.status,launchable:false,reason:"VIA_RUNTIME_NOT_QUALIFIED"}));
}

function summarizeInventory(inventory) {
  validateInventory(inventory);
  const groups = new Map();
  for (const e of inventory.entries) {const g=groups.get(e.module)||{module:e.module,total:0,identified:0,pending:0};g.total++;g[e.status==="source_identified"?"identified":"pending"]++;groups.set(e.module,g);}
  return {total:inventory.entries.length,identified:inventory.entries.filter(e=>e.status==="source_identified").length,pending:inventory.entries.filter(e=>e.status==="inventory_pending").length,launchable:0,complete:false,modules:[...groups.values()]};
}

export { validateInventory, searchInventory, summarizeInventory };
