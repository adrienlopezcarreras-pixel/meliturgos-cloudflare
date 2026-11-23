import { WorkerEntrypoint } from 'cloudflare:workers';
import { consentPage } from './consent-page.js';
import { githubAuthorizationUrl } from './github-authorize.js';
import { exchangeGitHubCode } from './github-exchange.js';
import { verifyGitHubOwner } from './github-owner.js';
import { githubLoginReady } from './github-ready.js';
import { AuthorizationError, OAuthAuthorizationServer, authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider';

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
export default class CompanionAuthorizationWorker extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/github/callback') {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      if (!githubLoginReady(this.env)) return new Response('Owner sign-in disabled', { status: 503 });
      const api = oauth.getOAuthApi(this.env);
      try {
        const { request: original, headers } = await api.finishUpstream(request);
        if (url.searchParams.has('error')) {
          headers.set('Location', authorizationErrorRedirect(original, 'access_denied'));
          return new Response(null, { status: 302, headers });
        }
        const token = await exchangeGitHubCode(url.searchParams.get('code'), this.env);
        const owner = token && await verifyGitHubOwner(token, this.env);
        if (!owner) {
          headers.set('Location', authorizationErrorRedirect(original, 'access_denied'));
          return new Response(null, { status: 302, headers });
        }
        const { redirectTo } = await api.completeAuthorization({
          request: original, userId: owner.userId, metadata: {},
          scope: original.scope, props: { ownerVerified: true }
        });
        headers.set('Location', redirectTo);
        return new Response(null, { status: 302, headers });
      } catch (error) {
        if (!(error instanceof AuthorizationError)) throw error;
        return new Response(error.description, { status: 400, headers: { 'Cache-Control': 'no-store' } });
      }
    }
    if (url.pathname === '/authorize') {
      const api = oauth.getOAuthApi(this.env);
      if (request.method === 'POST') {
        const form = await request.formData();
        if (form.get('decision') === 'approve') {
          if (!githubLoginReady(this.env)) return new Response('Owner authentication is not configured', { status: 503 });
          try {
            const requestedScopes = new Set(form.getAll('scope').map(String));
            const allowedScopes = new Set(['companion:status', 'companion:control']);
            if (!requestedScopes.has('companion:status') ||
                [...requestedScopes].some(scope => !allowedScopes.has(scope))) {
              return new Response('Invalid or incomplete permission selection', {
                status: 400, headers: { 'Cache-Control': 'no-store' }
              });
            }
            const approved = await api.approveConsent(request, String(form.get('handle') || ''), {
              scope: [...requestedScopes]
            });
            const upstream = await api.beginUpstream(approved.request, { headers: approved.headers });
            const destination = githubAuthorizationUrl(upstream.state, this.env);
            if (!destination) return new Response('GitHub OAuth configuration invalid', { status: 503 });
            upstream.headers.set('Location', destination);
            return new Response(null, { status: 302, headers: upstream.headers });
          } catch (error) {
            if (!(error instanceof AuthorizationError)) throw error;
            return new Response(error.description, { status: 400, headers: { 'Cache-Control': 'no-store' } });
          }
        }
        if (form.get('decision') !== 'deny') return new Response('Invalid decision', { status: 400 });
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
      return new Response(consentPage(details, consent.handle, githubLoginReady(this.env)), { headers: consent.headers });
    }
    return oauth.fetch(request, this.env, this.ctx);
  }

  validateToken(resourceUrl, token) {
    return oauth.validateToken(resourceUrl, token, this.env);
  }
}
