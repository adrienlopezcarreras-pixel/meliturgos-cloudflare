import { WorkerEntrypoint } from 'cloudflare:workers';
import { hasMatchingGrant, rememberConsentOptions } from './remember-consent.js';
import { consentPage } from './consent-page.js';
import { POWERSHELL_SCOPE, powerShellAuthorizationAllowed } from './powershell-scope.js';
import { githubAuthorizationUrl } from './github-authorize.js';
import { exchangeGitHubCode } from './github-exchange.js';
import { verifyGitHubOwner } from './github-owner.js';
import { githubLoginReady } from './github-ready.js';
import { createGitHubPkcePair } from './github-pkce.js';
import { AuthorizationError, OAuthAuthorizationServer, authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider';

import { TEACHER_SCOPE, teacherOAuthConfig, teacherAuthorizationAllowed, activeTeacherAccess, validateDedicatedTeacherToken } from './teacher-review-oauth.js';

const DEFAULT_RESOURCE = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const DEFAULT_PREVIEW_RESOURCE = 'https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp';
const DEFAULT_ISSUER = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';

const baseScopes = ['companion:status', 'companion:control', 'offline_access'];
const MEL_CAPABILITY_MCP_LEGACY_SCOPE = 'mel:capabilities';
const MEL_CAPABILITY_MCP_SCOPE = 'mel:capabilities:full';
const DEFAULT_CAPABILITY_RESOURCE = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp/capabilities';
const DEFAULT_PREVIEW_CAPABILITY_RESOURCE = 'https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp/capabilities';

function oauthFor(env) {
  if(env?.MEL_TEACHER_OAUTH_ONLY==='true'){
    const cfg=teacherOAuthConfig(env);
    if(!cfg)throw new Error('TEACHER_OAUTH_NOT_CONFIGURED');
    return new OAuthAuthorizationServer({issuer:cfg.issuer,resources:[cfg.audience],
      scopesSupported:[TEACHER_SCOPE,'offline_access'],clientIdMetadataDocumentEnabled:true});
  }
  const resource = env?.MCP_RESOURCE_URL || DEFAULT_RESOURCE;
  const issuer = env?.MCP_OAUTH_ISSUER || DEFAULT_ISSUER;
  const isolated = env?.MCP_OAUTH_ISOLATED === 'true';
  const previewResource = isolated ? null : (env?.MCP_PREVIEW_RESOURCE_URL || DEFAULT_PREVIEW_RESOURCE);
  const capabilityResource = env?.MEL_CAPABILITY_MCP_RESOURCE_URL || DEFAULT_CAPABILITY_RESOURCE;
  const previewCapabilityResource = isolated ? null :
    (env?.MEL_CAPABILITY_MCP_PREVIEW_RESOURCE_URL || DEFAULT_PREVIEW_CAPABILITY_RESOURCE);
  const resources = [...new Set([resource, previewResource].filter(Boolean))];
  const capabilityResources = [...new Set([
    resource, previewResource, capabilityResource, previewCapabilityResource
  ].filter(Boolean))];
  const oauth = new OAuthAuthorizationServer({ issuer, resources, scopesSupported: baseScopes, clientIdMetadataDocumentEnabled: true });
  const powerShellOAuth = new OAuthAuthorizationServer({ issuer, resources, scopesSupported: [...baseScopes, POWERSHELL_SCOPE], clientIdMetadataDocumentEnabled: true });
  const legacyCapabilityOAuth = new OAuthAuthorizationServer({ issuer, resources, scopesSupported: [...baseScopes, MEL_CAPABILITY_MCP_LEGACY_SCOPE], clientIdMetadataDocumentEnabled: true });
  const legacyCapabilityPowerShellOAuth = new OAuthAuthorizationServer({ issuer, resources, scopesSupported: [...baseScopes, MEL_CAPABILITY_MCP_LEGACY_SCOPE, POWERSHELL_SCOPE], clientIdMetadataDocumentEnabled: true });
  const capabilityOAuth = new OAuthAuthorizationServer({ issuer, resources: capabilityResources, scopesSupported: [...baseScopes, MEL_CAPABILITY_MCP_SCOPE], clientIdMetadataDocumentEnabled: true });
  const powerShellCapabilityOAuth = new OAuthAuthorizationServer({ issuer, resources: capabilityResources, scopesSupported: [...baseScopes, POWERSHELL_SCOPE, MEL_CAPABILITY_MCP_SCOPE], clientIdMetadataDocumentEnabled: true });
  const legacyCapabilityEnabled = env?.MEL_CAPABILITY_MCP_ENABLED === 'true';
  const capabilityEnabled = env?.MEL_CAPABILITY_MCP_OAUTH_ENABLED === 'true';
  const powerShellEnabled = env?.COMPANION_MCP_POWERSHELL_ENABLED === 'true';
  if (capabilityEnabled && powerShellEnabled) return powerShellCapabilityOAuth;
  if (capabilityEnabled) return capabilityOAuth;
  if (legacyCapabilityEnabled && powerShellEnabled) return legacyCapabilityPowerShellOAuth;
  if (legacyCapabilityEnabled) return legacyCapabilityOAuth;
  return powerShellEnabled ? powerShellOAuth : oauth;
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
    const resource = this.env?.MCP_RESOURCE_URL || DEFAULT_RESOURCE;
    const teacherOnly=this.env?.MEL_TEACHER_OAUTH_ONLY==='true';
    if(teacherOnly&&!teacherOAuthConfig(this.env))return new Response('Teacher OAuth configuration invalid',{status:503});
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
        if (teacherOnly?!teacherAuthorizationAllowed(this.env,original):original.scope.includes(TEACHER_SCOPE)||!powerShellAuthorizationAllowed(this.env, original)) {
          headers.set('Location', authorizationErrorRedirect(original, 'invalid_scope'));
          headers.set('Cache-Control', 'no-store');
          return new Response(null, { status: 302, headers });
        }
        if (original.scope.includes(MEL_CAPABILITY_MCP_LEGACY_SCOPE) &&
            this.env.MEL_CAPABILITY_MCP_ENABLED !== 'true') {
          headers.set('Location', authorizationErrorRedirect(original, 'invalid_scope'));
          headers.set('Cache-Control', 'no-store');
          return new Response(null, { status: 302, headers });
        }
        if (original.scope.includes(MEL_CAPABILITY_MCP_SCOPE) &&
            this.env.MEL_CAPABILITY_MCP_OAUTH_ENABLED !== 'true') {
          headers.set('Location', authorizationErrorRedirect(original, 'invalid_scope'));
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
        if (!(error instanceof AuthorizationError)) throw error;
        return new Response(error.description, { status: 400, headers: { 'Cache-Control': 'no-store' } });
      }
    }
    if (url.pathname === '/authorize') {
      const api = oauth.getOAuthApi(this.env);
      if (request.method === 'POST') {
        const form = await request.formData();
        const powerShellDecision = form.get('decision') === 'approve-powershell';
        if (form.getAll('decision').length !== 1 || form.getAll('handle').length !== 1)
          return new Response('Ambiguous consent', { status: 400 });
        if (form.get('decision') === 'approve' || powerShellDecision) {
          if (!githubLoginReady(this.env)) return new Response('Owner authentication is not configured', { status: 503 });
          try {
            // The grant scope is stored behind the browser-bound consent handle.
            // Avoid remembered consent while the optional full-capability scope is enabled.
            const remember = teacherOnly || powerShellDecision || this.env.MEL_CAPABILITY_MCP_OAUTH_ENABLED === 'true' || this.env.MEL_CAPABILITY_MCP_ENABLED === 'true'
              ? undefined : await rememberConsentOptions(this.env);
            const approved = await api.approveConsent(request, String(form.get('handle') || ''), { remember });
            const capabilityScopeRequested = approved.request.scope.includes(MEL_CAPABILITY_MCP_SCOPE);
            const legacyCapabilityScopeRequested = approved.request.scope.includes(MEL_CAPABILITY_MCP_LEGACY_SCOPE);
            if (legacyCapabilityScopeRequested && this.env.MEL_CAPABILITY_MCP_ENABLED !== 'true')
              return new Response('Legacy MEL capabilities permission is unavailable', { status: 403 });
            if (capabilityScopeRequested && this.env.MEL_CAPABILITY_MCP_OAUTH_ENABLED !== 'true')
              return new Response('MEL capabilities permission is unavailable', { status: 403 });
            if (approved.request.scope.includes(POWERSHELL_SCOPE) !== powerShellDecision)
              return new Response('Consent does not match request', { status: 403 });
            if (teacherOnly?!teacherAuthorizationAllowed(this.env,approved.request):approved.request.scope.includes(TEACHER_SCOPE)||!approved.request.scope.includes('companion:status')) {
              return new Response('Companion status permission is required', {
                status: 400, headers: approved.headers
              });
            }
            if (!powerShellAuthorizationAllowed(this.env, approved.request)) {
              return new Response('PowerShell permission is unavailable', { status: 403, headers: approved.headers });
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
      if (teacherOnly?!teacherAuthorizationAllowed(this.env,authRequest):authRequest.scope.includes(TEACHER_SCOPE)||!authRequest.scope.includes('companion:status')) {
        return Response.redirect(authorizationErrorRedirect(authRequest, 'invalid_scope'), 302);
      }
      if (!powerShellAuthorizationAllowed(this.env, authRequest)) {
        return Response.redirect(authorizationErrorRedirect(authRequest, 'invalid_scope'), 302);
      }
      if (this.env.COMPANION_MCP_POWERSHELL_ENABLED === 'true' && authRequest.resource === resource) {
        console.info('companion_oauth_request', authRequest.scope.includes(POWERSHELL_SCOPE)
          ? 'powershell_requested' : 'powershell_not_requested');
      }
      const legacyCapabilityScopeRequested = authRequest.scope.includes(MEL_CAPABILITY_MCP_LEGACY_SCOPE);
      if (legacyCapabilityScopeRequested && this.env.MEL_CAPABILITY_MCP_ENABLED !== 'true') {
        return Response.redirect(authorizationErrorRedirect(authRequest, 'invalid_scope'), 302);
      }
      const capabilityScopeRequested = authRequest.scope.includes(MEL_CAPABILITY_MCP_SCOPE);
      if (capabilityScopeRequested && this.env.MEL_CAPABILITY_MCP_OAUTH_ENABLED !== 'true') {
        return Response.redirect(authorizationErrorRedirect(authRequest, 'invalid_scope'), 302);
      }
      if (!teacherOnly && !authRequest.scope.includes(POWERSHELL_SCOPE) && githubLoginReady(this.env) &&
          !legacyCapabilityScopeRequested && !capabilityScopeRequested && url.searchParams.get('prompt') !== 'consent') {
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

  async validateTeacherToken(token) {
    if(!teacherOAuthConfig(this.env))return null;
    try{return await validateDedicatedTeacherToken({env:this.env,oauth:oauthFor(this.env),token});}catch{return null;}
  }

  async validateTeacherGrant(subject,grantId,tokenId) {
    if(!teacherOAuthConfig(this.env))return null;
    try{return await activeTeacherAccess({env:this.env,api:oauthFor(this.env).getOAuthApi(this.env),subject,grantId,tokenId});}catch{return null;}
  }

  validateToken(resourceUrl, token) {
    if(this.env?.MEL_TEACHER_OAUTH_ONLY==='true')return null;
    return oauthFor(this.env).validateToken(resourceUrl, token, this.env);
  }
}
