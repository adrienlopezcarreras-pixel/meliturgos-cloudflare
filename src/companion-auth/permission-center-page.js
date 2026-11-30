/**
 * Owner-facing Permission Center view.
 * This module renders supplied broker data only. It never grants privileges,
 * invokes Windows commands, or modifies existing OAuth consent.
 */
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const allowedStates = new Set(['active', 'expired', 'revoked', 'pending']);
// Proposed client-side vocabulary only. Do not send these operations until the
// LAB Broker publishes and verifies its authoritative schema and signatures.
export const PERMISSION_CONTRACT_VERSION = 'MEL_PERMISSION_V1';
export const PERMISSION_OPERATIONS = Object.freeze([
  'permission.list', 'permission.request', 'permission.grant',
  'permission.revoke', 'permission.check', 'execution.submit',
  'execution.cancel', 'execution.status', 'execution.result'
]);
export function permissionCenterPage({owner, grants = [], brokerConnected = false} = {}) {
  if (!Array.isArray(grants)) throw new TypeError('grants must be an array');
  const rows = grants.map(grant => {
    // Broker payloads are untrusted: tolerate malformed entries without throwing.
    const record = grant && typeof grant === 'object' && !Array.isArray(grant) ? grant : {};
    const state = allowedStates.has(record.state) ? record.state : 'pending';
    const cells = [record.agent, record.capability, record.scope, record.expiresAt || '—', state]
      .map(value => '<td>' + escapeHtml(value) + '</td>').join('');
    return '<tr>' + cells + '</tr>';
  }).join('');
  const brokerLabel = brokerConnected === true
    ? 'connecté (état déclaré, non vérifié)' : 'non connecté';
  return '<!doctype html><html lang="fr"><meta charset="utf-8">' +
    '<title>Companion Permission Center</title>' +
    '<h1>Companion Permission Center</h1>' +
    '<p>Propriétaire : ' + escapeHtml(owner || 'Non authentifié') + '</p>' +
    '<p>Contrat préparatoire : MEL_PERMISSION_V1 (non vérifié auprès du Broker)</p>' +
    '<p>Broker : ' + brokerLabel + '</p>' +
    '<p>Lecture seule : les modifications exigent un Broker authentifié et une validation propriétaire locale.</p>' +
    '<table><thead><tr><th>Agent</th><th>Capacité</th><th>Périmètre</th><th>Expiration</th><th>État</th></tr></thead><tbody>' +
    rows + '</tbody></table>' +
    '<p>Les autorisations Companion ne contournent pas les protections Windows, UAC ou OAuth.</p>' +
    '</html>';
}
