import { WorkerEntrypoint } from 'cloudflare:workers';
import { hasMatchingGrant, rememberConsentOptions } from './remember-consent.js';
import { consentPage } from './consent-page.js';
import { POWERSHELL_SCOPE, powerShellAuthorizationAllowed, powerShellConsentAcknowledged } from './powershell-scope.js';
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

// The standard provider never advertises PowerShell. A separate configuration
// exposes the scope only after the operator enables this feature explicitly.
const powerShellOAuth = new OAuthAuthorizationServer({
  issuer,
  resources: [resource, previewResource],
  scopesSupported: ['companion:status', 'companion:control', 'offline_access', POWERSHELL_SCOPE],
  clientIdMetadataDocumentEnabled: true
});
function oauthFor(env) {
  return env?.COMPANION_MCP_POWERSHELL_ENABLED === 'true' ? powerShellOAuth : oauth;
}

async function continueToGitHub(api, request, env, headers, previousGrantId) {
  const pkce = await createGitHubPkcePair();
  const upstream = await api.beginUpstream(request, {
    data: { codeVerifier: pkce.verifier, previousGrantId },
    headers
  });
  const destination = githubAuthorizationUrl(upstream.state, pkce.challenge, env);
  if (!destination) return new Response('GitHub OAuth configuration invalid', { status: 503 });
  upstream.headers.set('Location', destination);
  upstream.headers.set('Cache-Control', 'no-store');
  return new Response(null, { status: 302, headers: upstream.headers });
}

/**
 * OAuth discovery, token and revocation endpoints are delegated to Cloudflare's
 * maintained provider. Grants are issued only after browser-bound consent and
 * successful verification of the configured GitHub owner account.
 */
export default class CompanionAuthorizationWorker extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url);
    const oauth = oauthFor(this.env);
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
        if (!powerShellAuthorizationAllowed(this.env, original)) {
          headers.set('Location', authorizationErrorRedirect(original, 'invalid_scope'));
          headers.set('Cache-Control', 'no-store');
          return new Response(null, { status: 302, headers });
        }
        // Consume and validate the upstream state first, then reject ambiguous
        // callbacks and any remembered path carrying PowerShell authority.
        if (url.searchParams.getAll('code').length !== 1 ||
            url.searchParams.getAll('state').length !== 1 ||
            (original.scope.includes(POWERSHELL_SCOPE) && data?.previousGrantId)) {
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
        if (data?.previousGrantId && !await hasMatchingGrant(api, original, owner.userId, data.previousGrantId)) {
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
        // Never allow an upstream exception to escape with request data.
        if (!(error instanceof AuthorizationError))
          return new Response('Owner authentication temporarily unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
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
            // The provider accepts remember options before returning the
            // validated request. In PowerShell-enabled mode, never mint a
            // remembered approval cookie for a potentially privileged request.
            const remember = this.env?.COMPANION_MCP_POWERSHELL_ENABLED === 'true'
              ? undefined : await rememberConsentOptions(this.env);
            const approved = await api.approveConsent(request, String(form.get('handle') || ''), { remember });
            if (!approved.request.scope.includes('companion:status')) {
              return new Response('Companion status permission is required', {
                status: 400, headers: approved.headers
              });
            }
            if (!powerShellAuthorizationAllowed(this.env, approved.request)) {
              return new Response('PowerShell permission is unavailable', { status: 403, headers: approved.headers });
            }
            if (!powerShellConsentAcknowledged(approved.request, form)) {
              approved.headers.set('Cache-Control', 'no-store');
              return new Response('Explicit PowerShell acknowledgement required. Restart authorization.', { status: 400, headers: approved.headers });
            }
            return await continueToGitHub(api, approved.request, this.env, approved.headers);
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
      if (!authRequest.scope.includes('companion:status')) {
        return Response.redirect(authorizationErrorRedirect(authRequest, 'invalid_scope'), 302);
      }
      if (!powerShellAuthorizationAllowed(this.env, authRequest)) {
        return Response.redirect(authorizationErrorRedirect(authRequest, 'invalid_scope'), 302);
      }
      if (!authRequest.scope.includes(POWERSHELL_SCOPE) && githubLoginReady(this.env) && url.searchParams.get('prompt') !== 'consent') {
        const remember = await rememberConsentOptions(this.env);
        if (await api.isConsentRemembered(request, authRequest, remember)) {
          const grant = await hasMatchingGrant(api, authRequest, remember.subject);
          if (grant) return continueToGitHub(api, authRequest, this.env, undefined, grant.id);
        }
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
    return oauthFor(this.env).validateToken(resourceUrl, token, this.env);
  }
}
