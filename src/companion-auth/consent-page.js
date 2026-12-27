/**
 * Render only untrusted OAuth client metadata as escaped text.
 * Approval is rendered only when the caller confirms that owner sign-in is
 * fully configured. Client metadata is always escaped before HTML rendering.
 */
const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  '&#' + char.charCodeAt(0) + ';');

export function consentPage(details, handle, ownerSignInEnabled = false) {
  const powerShell = details.scope.includes('companion:powershell');
  const labels = new Map([
    ['companion:status', 'View Companion status'],
    ['companion:control', 'Allow mouse and keyboard control'],
    ['companion:powershell', 'Submit PowerShell commands on an authorized Windows computer'],
    ['mel:capabilities', 'Use MEL tools allowed by your configured owner permissions and per-tool approval rules'],
    ['mel:teacher:review', 'Read only the assigned pinned review files and submit an advisory technical review; no Windows control or release authority'],
    ['offline_access', 'Keep this connection active (refresh token)']
  ]);
  const scopes = details.scope
    .filter(scope => labels.has(scope))
    .map(scope => '<li>' + escapeHtml(labels.get(scope)) + '</li>')
    .join('');
  const publisher = details.clientDomain
    ? 'Client metadata domain: ' + escapeHtml(details.clientDomain)
    : 'Client name is self-declared and not independently verified.';
  return '<!doctype html><html lang="en"><meta charset="utf-8">' +
    '<title>MEL Companion authorization</title>' +
    '<h1>Authorize ' + escapeHtml(details.clientName) + '?</h1>' +
    '<p>' + publisher + '</p>' +
    '<p>Redirect destination: <strong>' + escapeHtml(details.redirectHost) + '</strong></p>' +
    (details.redirectIsLoopback ? '<p><strong>This request will send access to an application on this computer. Continue only if you started it.</strong></p>' : '') +
    '<form method="post"><input type="hidden" name="handle" value="' + escapeHtml(handle) + '">' +
    '<p>Continuing authorizes these permissions:</p><ul>' + scopes + '</ul>' +
    (details.scope.includes('companion:control') ? '<p>Mouse and keyboard control also requires local consent on Windows.</p>' : '') +
    (details.scope.includes('companion:powershell') ? '<p><strong>PowerShell may change files and system settings. This permission does not override the local opt-in, device-specific Permission Broker grant, or emergency stop.</strong></p>' : '') +
    '<button type="submit" name="decision" value="deny">Deny access</button>' +
    (ownerSignInEnabled
      ? (powerShell
        ? '<button type="submit" name="decision" value="approve-powershell">Authorize PowerShell and continue to GitHub</button>'
        : '<button type="submit" name="decision" value="approve">Authorize and continue to GitHub</button>')
      : '<button type="submit" name="decision" value="approve" disabled>Allow (owner sign-in not configured)</button>') + '</form></html>';
}
