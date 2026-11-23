/**
 * Return the exact permissions explicitly selected by the owner.
 * Status is mandatory. Native control is optional and never implied.
 * Unknown scopes and malformed values fail closed.
 */
export function selectedCompanionScopes(form) {
  if (!form || typeof form.getAll !== 'function') return null;
  const values = form.getAll('scope');
  if (!Array.isArray(values) || !values.every(value => typeof value === 'string')) return null;
  const selected = new Set(values);
  const allowed = new Set(['companion:status', 'companion:control', 'offline_access']);
  if (!selected.has('companion:status') || [...selected].some(scope => !allowed.has(scope))) return null;
  return [...selected];
}
