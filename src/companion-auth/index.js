import { WorkerEntrypoint } from 'cloudflare:workers';
import { AuthorizationError, OAuthAuthorizationServer } from '@cloudflare/workers-oauth-provider';

const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const issuer = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';

const oauth = new OAuthAuthorizationServer({
  issuer,
  resources: [resource],
  scopesSupported: ['companion:status', 'companion:control', 'offline_access'],
  clientIdMetadataDocumentEnabled: true
});

/**
 * Initial secure bootstrap: OAuth discovery/token/revocation are delegated
 * to Cloudflare's maintained provider. Authorization deliberately denies
 * until a separately audited owner sign-in and consent flow is installed.
 * Never auto-approve the owner or grant control on the basis of a cookie.
 */
const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  '&#' + char.charCodeAt(0) + ';');

function consentPage(details, handle) {
  const scopes = details.scope.map(scope =>
    '<li>' + escapeHtml(scope) + '</li>').join('');
  const publisher = details.clientDomain
    ? 'Verified client domain: ' + escapeHtml(details.clientDomain)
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
    '<button type="submit" name="decision" value="approve" disabled>Allow (owner sign-in not configured)</button></form></html>';
}

export default class CompanionAuthorizationWorker extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/authorize') {
      const api = oauth.getOAuthApi(this.env);
      if (request.method === 'POST') {
        const form = await request.formData();
        if (form.get('decision') !== 'deny')
          return new Response('Owner authentication is not configured', { status: 503, headers: { 'Cache-Control': 'no-store' } });
        try {
          const denied = await api.denyConsent(request, String(form.get('handle') || ''));
          return new Response(null, { status: 302, headers: denied.headers });
        } catch (error) {
          if (!(error instanceof AuthorizationError)) throw error;
          return new Response(error.description, { status: 400, headers: { 'Cache-Control': 'no-store' } });
        }
      }
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      let authRequest;
      try {
        authRequest = await api.parseAuthRequest(request);
      } catch (error) {
        if (!(error instanceof AuthorizationError)) throw error;
        if (error.redirectTo) return Response.redirect(error.redirectTo, 302);
        return new Response(error.description, { status: 400, headers: { 'Cache-Control': 'no-store' } });
      }
      const details = await api.describeConsent(authRequest);
      const consent = await api.beginConsent(authRequest);
      consent.headers.set('Content-Type', 'text/html; charset=utf-8');
      consent.headers.set('Cache-Control', 'no-store');
      return new Response(consentPage(details, consent.handle), { headers: consent.headers });
    }
    return oauth.fetch(request, this.env, this.ctx);
  }

  validateToken(resourceUrl, token) {
    return oauth.validateToken(resourceUrl, token, this.env);
  }
}
