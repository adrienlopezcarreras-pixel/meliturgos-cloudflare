import { WorkerEntrypoint } from 'cloudflare:workers';
import { consentPage } from './consent-page.js';
import { selectedCompanionScopes } from './consent-scopes.js';
import { githubAuthorizationUrl } from './github-authorize.js';
import { exchangeGitHubCode } from './github-exchange.js';
import { verifyGitHubOwner } from './github-owner.js';
import { githubLoginReady } from './github-ready.js';
import { createGitHubPkcePair } from './github-pkce.js';
import { AuthorizationError, OAuthAuthorizationServer, authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider';

const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const previewResource = 'https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp';
const issuer = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';

const oauth = new OAuthAuthorizationServer({
  issuer,
  resources: [resource, previewResource],
  scopesSupported: ['companion:status', 'companion:control', 'offline_access'],
  clientIdMetadataDocumentEnabled: true
});

/**
 * OAuth discovery, token and revocation endpoints are delegated to Cloudflare's
 * maintained provider. Grants are issued only after browser-bound consent and
 * successful verification of the configured GitHub owner account.
 */
export default class CompanionAuthorizationWorker extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/github/callback') {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      if (!githubLoginReady(this.env)) {
        console.warn('companion_oauth_callback', 'github_sign_in_disabled');
        return new Response('Owner sign-in disabled', { status: 503 });
      }
      const api = oauth.getOAuthApi(this.env);
      let stage = 'upstream_state';
      try {
        const { request: original, data, headers } = await api.finishUpstream(request);
        if (url.searchParams.has('error')) {
          console.warn('companion_oauth_callback', 'github_returned_error');
          headers.set('Location', authorizationErrorRedirect(original, 'access_denied'));
          headers.set('Cache-Control', 'no-store');
          return new Response(null, { status: 302, headers });
        }
        stage = 'github_token_exchange';
        const token = await exchangeGitHubCode(url.searchParams.get('code'), data?.codeVerifier, this.env);
        stage = 'github_owner_verification';
        const owner = token && await verifyGitHubOwner(token, this.env);
        if (!owner) {
          console.warn('companion_oauth_callback', token ? 'github_owner_unverified' : 'github_token_exchange_failed');
          headers.set('Location', authorizationErrorRedirect(original, 'access_denied'));
          headers.set('Cache-Control', 'no-store');
          return new Response(null, { status: 302, headers });
        }
        stage = 'authorization_completion';
        const { redirectTo } = await api.completeAuthorization({
          request: original, userId: owner.userId, metadata: {},
          scope: original.scope, props: { ownerVerified: true }
        });
        headers.set('Location', redirectTo);
        console.info('companion_oauth_callback', 'authorization_code_issued');
        headers.set('Cache-Control', 'no-store');
        return new Response(null, { status: 302, headers });
      } catch (error) {
        console.warn('companion_oauth_callback', stage, error instanceof AuthorizationError ? 'rejected' : 'unexpected_failure');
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
            const requestedScopes = selectedCompanionScopes(form);
            if (!requestedScopes) {
              return new Response('Invalid or incomplete permission selection', {
                status: 400, headers: { 'Cache-Control': 'no-store' }
              });
            }
            const approved = await api.approveConsent(request, String(form.get('handle') || ''), {
              scope: requestedScopes
            });
            const pkce = await createGitHubPkcePair();
            const upstream = await api.beginUpstream(approved.request, {
              data: { codeVerifier: pkce.verifier },
              headers: approved.headers
            });
            const destination = githubAuthorizationUrl(upstream.state, pkce.challenge, this.env);
            if (!destination) return new Response('GitHub OAuth configuration invalid', { status: 503 });
            upstream.headers.set('Location', destination);
            upstream.headers.set('Cache-Control', 'no-store');
            return new Response(null, { status: 302, headers: upstream.headers });
          } catch (error) {
            if (!(error instanceof AuthorizationError)) throw error;
            return new Response(error.description, { status: 400, headers: { 'Cache-Control': 'no-store' } });
          }
        }
        if (form.get('decision') !== 'deny') return new Response('Invalid decision', { status: 400 });
        try {
          const denied = await api.denyConsent(request, String(form.get('handle') || ''));
          denied.headers.set('Cache-Control', 'no-store');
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
