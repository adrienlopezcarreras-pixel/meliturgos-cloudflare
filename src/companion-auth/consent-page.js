/**
 * Render only untrusted OAuth client metadata as escaped text.
 * Approval is rendered only when the caller confirms that owner sign-in is
 * fully configured. Client metadata is always escaped before HTML rendering.
 */
const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  '&#' + char.charCodeAt(0) + ';');

export function consentPage(details, handle, ownerSignInEnabled = false) {
  const scopes = details.scope
    .filter(scope => ['companion:status', 'companion:control', 'offline_access'].includes(scope))
    .map(scope => {
      const required = scope === 'companion:status';
      const label = scope === 'companion:control' ? 'Allow mouse and keyboard control' :
        scope === 'offline_access' ? 'Keep this connection active (refresh token)' : 'View Companion status';
      const checked = required ? ' checked' : '';
      const disabled = required ? ' disabled' : '';
      const requiredValue = required ? '<input type="hidden" name="scope" value="companion:status">' : '';
      return '<label><input type="checkbox" name="scope" value="' + escapeHtml(scope) + '"' + checked + disabled + '> ' +
        escapeHtml(label) + (required ? ' (required)' : ' (optional; explicit opt-in)') + '</label>' + requiredValue;
    }).join('<br>');
  const publisher = details.clientDomain
    ? 'Client metadata domain: ' + escapeHtml(details.clientDomain)
    : 'Client name is self-declared and not independently verified.';
  return '<!doctype html><html lang="en"><meta charset="utf-8">' +
    '<title>MEL Companion authorization</title>' +
    '<h1>Authorize ' + escapeHtml(details.clientName) + '?</h1>' +
    '<p>' + publisher + '</p>' +
    '<p>Redirect destination: <strong>' + escapeHtml(details.redirectHost) + '</strong></p>' +
    (details.redirectIsLoopback ? '<p><strong>This request will send access to an application on this computer. Continue only if you started it.</strong></p>' : '') +
    '<p>Choose the permissions to grant:</p><div>' + scopes + '</div>' +
    '<p>Mouse and keyboard control requires a separate explicit authorization and local consent.</p>' +
    '<form method="post"><input type="hidden" name="handle" value="' + escapeHtml(handle) + '">' +
    '<button type="submit" name="decision" value="deny">Deny access</button>' +
    (ownerSignInEnabled
      ? '<button type="submit" name="decision" value="approve">Continue to GitHub sign-in</button>'
      : '<button type="submit" name="decision" value="approve" disabled>Allow (owner sign-in not configured)</button>') + '</form></html>';
}
