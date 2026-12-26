export function councilOperationalCatalog() {
  return { operations: [], removed: true, code: 'COUNCIL_REMOVED' };
}
export function councilRecommendationRequest() {
  return { ok: false, execute: false, activate: false, authorized: false, status: 'REMOVED', code: 'COUNCIL_REMOVED' };
}
