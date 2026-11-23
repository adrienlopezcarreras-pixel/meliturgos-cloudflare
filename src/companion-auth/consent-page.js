/**
 * Render only untrusted OAuth client metadata as escaped text.
 * The approval action is deliberately unavailable until owner authentication
 * and a verified consent POST flow have been implemented.
 */
const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  '&#' + char.charCodeAt(0) + ';');

export function consentPage(details, handle, ownerSignInEnabled = false) {
  const scopes = details.scope.map(scope =>
    '<li>' + escapeHtml(scope) + '</li>').join('');
  const publisher = details.clientDomain
    ? 'Client metadata domain: ' + escapeHtml(details.clientDomain)
    : 'Client name is self-declared and not independently verified.';
  return '<!doctype html><html lang="en"><meta charset="utf-8">' +
    '<title>MEL Companion authorization</title>' +
    '<h1>Authorize ' + escapeHtml(details.clientName) + '?</h1>' +
    '<p>' + publisher + '</p>' +
    '<p>Redirect destination: <strong>' + escapeHtml(details.redirectHost) + '</strong></p>' +
    (details.redirectIsLoopback ? '<p><strong>This request will send access to an application on this computer. Continue only if you started it.</strong></p>' : '') +
    '<p>Requested permissions:</p><ul>' + scopes + '</ul>' +
    '<p>Mouse and keyboard control requires a separate explicit authorization and local consent.</p>' +
    '<form method="post"><input type="hidden" name="handle" value="' + escapeHtml(handle) + '">' +
    '<button type="submit" name="decision" value="deny">Deny access</button>' +
    (ownerSignInEnabled
      ? '<button type="submit" name="decision" value="approve">Continue to GitHub sign-in</button>'
      : '<button type="submit" name="decision" value="approve" disabled>Allow (owner sign-in not configured)</button>') + '</form></html>';
}
