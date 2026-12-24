import { configuredPowerShellPrincipal, POWERSHELL_SCOPE, POWERSHELL_RESOURCE } from '../companion-auth/powershell-scope.js';
import { readCompanionStatusFromD1 } from './companion-mcp-d1-status.js';
import { submitPowerShellForMcp, lookupPowerShellForMcp, submitCopilotPowerShellProbeForMcp, lookupCopilotPowerShellProbeForMcp } from './computer-companion-api.js';
import { handleCompanionMcp } from './companion-mcp-readonly.js';
import { verifyConfiguredCompanionOAuthOwner } from './companion-mcp-oauth.js';
import { isCopilotCredential, verifyCopilotCredential } from './companion-mcp-copilot-auth.js';
import { companionMcpProtectedResourceMetadata } from './companion-mcp-metadata.js';
import {
  observeCompanionForMcp,
  proposeCompanionActionForMcp,
  awaitCompanionProposalForMcp,
  haltCompanionForMcp
} from './companion-mcp-control.js';
import { dispatchMelCapabilityMcp, MEL_CAPABILITY_MCP_SCOPE } from './mel-capability-mcp.js';
import { copilotPowerShellProbeScope } from '../security/permission-broker.js';

/**
 * The sole public-facing MCP surface for the existing Windows Companion.
 * OAuth validates the ChatGPT owner identity; the companion:control scope is
 * independently required before any PC-control tools are advertised.
 *
 * No Companion process, Worker, desktop agent or click protocol is created here.
 */
export async function handleAuthenticatedCompanionMcp(
  request,
  env,
  verifyOwner = verifyConfiguredCompanionOAuthOwner,
  callbacks = {}
) {
  if (typeof verifyOwner !== 'function') {
    return Response.json({ error: 'OAUTH_VERIFIER_NOT_CONFIGURED' }, { status: 503 });
  }
  let identity = null;
  const copilotCredential = isCopilotCredential(request);
  try {
    identity = copilotCredential
      ? await verifyCopilotCredential(request, env)
      : await verifyOwner(request, env);
  } catch {
    identity = null;
  }
  const verified = identity?.authenticated === true && identity?.owner === true;
  if (copilotCredential) {
    console.info(JSON.stringify({ event: 'companion_mcp_copilot_auth', outcome: verified ? 'accepted' : 'denied' }));
  }

  // The preview can expose status and discovery, but must never advertise
  // desktop input tools even when the GitHub owner has the control scope.
  const controlAuthorized = verified &&
    env?.COMPANION_MCP_DESKTOP_ENABLED !== 'false' &&
    Array.isArray(identity?.scopes) &&
    identity.scopes.includes('companion:control');

  if (!verified) {
    let resource;
    try { resource = new URL(env?.MCP_RESOURCE_URL); } catch { resource = null; }
    if (!resource || resource.protocol !== 'https:' || resource.username ||
        resource.password || resource.hash || !resource.pathname.endsWith('/mcp')) {
      return Response.json({ error: 'MCP_OAUTH_NOT_CONFIGURED' }, { status: 503 });
    }
    const metadataUrl = new URL('/.well-known/oauth-protected-resource' + resource.pathname, resource.origin);
    return Response.json({ error: 'UNAUTHORIZED' }, {
      status: 401,
      headers: {
        'Cache-Control': 'no-store',
        'WWW-Authenticate': 'Bearer resource_metadata="' + metadataUrl.toString() + '"'
      }
    });
  }

  // Match the exact resource required by the command and result adapters.
  const powerShellAuthorized = verified && request.url === env?.MCP_RESOURCE_URL && env?.COMPANION_MCP_POWERSHELL_ENABLED === 'true' &&
    identity.scopes?.includes('companion:powershell') && !!identity.powerShellPrincipal;
  const powerShellProbeWaitAuthorized = verified && copilotCredential &&
    request.url === env?.MCP_RESOURCE_URL && !!copilotPowerShellProbeScope(env, 'wait') &&
    !!configuredPowerShellPrincipal(env);
  const powerShellProbeExecAuthorized = verified && copilotCredential && !!identity.credentialId &&
    request.url === env?.MCP_RESOURCE_URL && !!copilotPowerShellProbeScope(env, 'exec') &&
    !!configuredPowerShellPrincipal(env);
  // Never challenge ordinary requests for optional privileges. Only a denied
  // explicit call can signal insufficient_scope to a step-up capable client.
  const challengeAllowed = !powerShellAuthorized && request.url === POWERSHELL_RESOURCE &&
    Array.isArray(identity.scopes) && identity.scopes.includes('companion:status') &&
    !identity.scopes.includes(POWERSHELL_SCOPE) && configuredPowerShellPrincipal(env);
  const handlers = {
    powerShellChallenge: challengeAllowed ? () => {
      const scopes = ['companion:status', ...(controlAuthorized ? ['companion:control'] : []), POWERSHELL_SCOPE];
      const metadata = new URL('/.well-known/oauth-protected-resource/mcp', POWERSHELL_RESOURCE);
      return 'Bearer error="insufficient_scope", scope="' + scopes.join(' ') + '", resource_metadata="' + metadata.href + '"';
    } : undefined,
    authorizedOwner: true,
    controlAuthorized,
    powerShellAuthorized,
    powerShellProbeWaitAuthorized,
    powerShellProbeExecAuthorized,
    ...(powerShellAuthorized ? {
      powerShellExec: args => submitPowerShellForMcp(request,env,args),
      powerShellWait: args => lookupPowerShellForMcp(request,env,args)
    } : {
      ...(powerShellProbeExecAuthorized ? { powerShellExec: args => submitCopilotPowerShellProbeForMcp(request,env,args) } : {}),
      ...(powerShellProbeWaitAuthorized ? { powerShellWait: args => lookupCopilotPowerShellProbeForMcp(request,env,args) } : {})
    }),
    readStatus: () => readCompanionStatusFromD1(env),
    expectedOrigin: env?.MCP_ALLOWED_ORIGIN || undefined,
    ...(controlAuthorized ? {
      observe: callbacks.observe || (args => observeCompanionForMcp(env, args)),
      act: callbacks.act || (args => proposeCompanionActionForMcp(env, args)),
      awaitProposal: callbacks.awaitProposal || (args => awaitCompanionProposalForMcp(env, args)),
      halt: callbacks.halt || (args => haltCompanionForMcp(env, args))
    } : {})
  };
  // A token may intentionally consent to both MEL capabilities and Companion
  // tools. Publish one MCP inventory while retaining each tool's original
  // execution boundary and authorization checks.
  // The MEL adapter rebuilds the internal Companion request without forwarding
  // the already-verified bearer token to this in-process handler.
  // Each transport response retains the MCP version negotiated by the client.
  // Origin and Fetch Metadata checks are enforced inside the MEL dispatcher too.
  // PowerShell and MEL OAuth providers are independent unless both scopes are requested.
  // The standard provider remains limited to the shared status/control/refresh scopes.
  if (verified && env?.MEL_CAPABILITY_MCP_ENABLED === 'true' &&
      Array.isArray(identity?.scopes) &&
      identity.scopes.includes(MEL_CAPABILITY_MCP_SCOPE)) {
    return dispatchMelCapabilityMcp(
      request, env, identity,
      companionRequest => handleCompanionMcp(companionRequest, handlers)
    );
  }
  return handleCompanionMcp(request, handlers);
}

/** HTTPS endpoint dispatcher. It remains opt-in in the canonical Worker router. */
export async function dispatchCompanionMcp(request, env, verifyOwner = verifyConfiguredCompanionOAuthOwner, callbacks = {}) {
  const configuredResource = env?.MCP_RESOURCE_URL;
  let resource;
  try { resource = new URL(configuredResource); } catch {
    return Response.json({ error: 'MCP_NOT_CONFIGURED' }, { status: 503 });
  }
  if (resource.protocol !== 'https:' || resource.username || resource.password ||
      resource.hash || !resource.pathname.endsWith('/mcp'))
    return Response.json({ error: 'MCP_NOT_CONFIGURED' }, { status: 503 });
  const url = new URL(request.url);
  if (url.origin !== resource.origin)
    return Response.json({ error: 'MCP_WRONG_ORIGIN' }, { status: 404 });
  if (url.pathname === resource.pathname)
    return handleAuthenticatedCompanionMcp(request, env, verifyOwner, callbacks);
  if (url.pathname === '/.well-known/oauth-protected-resource' ||
      url.pathname === '/.well-known/oauth-protected-resource' + resource.pathname)
    return companionMcpProtectedResourceMetadata(env);
  return Response.json({ error: 'MCP_NOT_FOUND' }, { status: 404 });
}

/**
 * Stable exported handler name retained for the existing src/index.js router.
 * It now dispatches the four control tools to the existing Companion queue.
 */
export async function dispatchCompanionMcpWithSignedProposals(request, env) {
  return dispatchCompanionMcp(request, env);
}
