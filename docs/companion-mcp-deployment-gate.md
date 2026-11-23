# MEL COMPANION MCP — deployment gate (status + gated signed proposals)

**Current state: NOT DEPLOYED. No confirmed PC control.** This PR implements a read-only status tool and a separately authorized `mel_companion_propose` tool that queues a signed action for native confirmation. It includes an opt-in HTTP route in the canonical Worker, but does not provision an OAuth issuer, enable the route in production, or change the installed Windows Companion/VIA. Queuing a proposal is not evidence that a click occurred.

## Before mounting an endpoint

1. Run `node --test tests/companion-mcp-*.test.mjs` on Node.js 22 and review GitHub Actions results. Do not merge on an unverified test run.
2. Configure a trusted OAuth 2.0 authorization server that supports HTTPS token introspection (RFC 7662), and arrange authorization-code + PKCE for ChatGPT. The authorization server must issue access tokens for this MCP resource and include `active`, `sub`, `iss`, `aud`, and `exp` in introspection responses.
3. Configure the Cloudflare Worker secrets `MCP_OAUTH_CLIENT_ID`, `MCP_OAUTH_CLIENT_SECRET`, `MCP_OAUTH_OWNER_SUB`, `MCP_OAUTH_AUDIENCE`, `MCP_OAUTH_ISSUER`, `MCP_OAUTH_INTROSPECTION_URL`. Store client secrets in secret storage, never source control. `MCP_ALLOWED_ORIGIN` is optional defense-in-depth; do not treat Origin as authentication.
4. Only after OAuth and relay validation, enable the existing `dispatchCompanionMcpWithSignedProposals(request, env)` mount in `src/index.js` at the designated HTTPS MCP endpoint using `COMPANION_MCP_HTTP_ENABLED=true`. The dispatcher enforces owner introspection and `companion:control` before signed proposals. Verify the deployed URL, protected-resource metadata, the issuer's OAuth authorization-server discovery and ChatGPT compatibility; no alternate bypass is permitted.
5. Test 401 for missing/invalid/expired/cross-owner tokens; prove `companion:status` alone cannot call `mel_companion_propose`; verify the signed queue rejects disabled/offline/halted/unconsented devices, and confirm no tokens, command history or device secrets leak. Test rate limits and expiry/replay handling.
6. Verify the production D1 binding, signing key, proposal table and `COMPANION_SIGNED_PROPOSALS_ENABLED` flag. `windows.input.click` and bounded navigation keys are proposals only: the Windows Companion must locally confirm, authorize once and report a signed receipt. A receipt is a device assertion, not independent visual verification.

## Rollback

Disable the MCP route first. Existing `/api/computer/v1/*` endpoints and the installed COMPANION must remain unchanged.

## Current blocking items

- CI confirmed on commit `120f8d9`: `cloudflare-api-relay`, `Companion proposal contract`, and `Companion MCP read-only CI` all passed (GitHub Actions runs `45163813181`, `45163812997`, and `45163812971`). These are automated tests, not live OAuth or Windows-input verification.
- No OAuth authorization server has been configured or tested. The existing `src/connectors/oauth2-pkce-runtime.js` is an OAuth **client** for outbound connectors, not an authorization server for ChatGPT. Reusing it does not remove the need for a trusted issuer with introspection and authorization-code + PKCE.
- The Worker has an opt-in route behind `COMPANION_MCP_HTTP_ENABLED=true`, but the flag has not been enabled or deployed; OAuth discovery and production end-to-end testing remain outstanding.
- No real PC mouse/keyboard action has been independently observed or verified.
- No production MCP mount has been enabled; do not interpret passing unit tests as permission to deploy.

## Verified integration point (2026-11-23)

The deployed Worker entrypoint is `src/index.js` (canonical core handler); the retired root `worker.js` is inert. Existing Windows Companion routes are handled by `maybeHandleComputerApi` imported from `src/devices/computer-companion-api.js`. The MCP dispatcher is imported by `src/index.js` behind the disabled-by-default `COMPANION_MCP_HTTP_ENABLED` flag. The opt-in path bypasses generic HTTP auth only to run dedicated OAuth resource-server verification; it does not grant control without the verified `companion:control` scope.

Do **not** insert an unauthenticated fallback route into `src/router.js` or enable `COMPANION_MCP_HTTP_ENABLED` solely because unit tests pass. The canonical Worker routing and protected-resource metadata are already implemented behind the opt-in flag. Before enabling them, provision and independently validate the OAuth issuer and all required Worker secrets, verify WWW-Authenticate challenge behavior and OAuth discovery with a real ChatGPT client, and run an end-to-end test. Keep the old Companion API routing unchanged.



## OAuth architecture update — 23 November 2026

The new draft PR uses Cloudflare's split-Worker OAuth provider, not the legacy RFC 7662 introspection setup described in the earlier checklist above. For this implementation:

1. Deploy the dedicated `mel-companion-auth` Worker only after its KV namespace ID, GitHub OAuth App Client ID, and Cloudflare secret `GITHUB_OAUTH_CLIENT_SECRET` are provisioned.
2. Configure `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OWNER_USER_ID`, and `GITHUB_OAUTH_REDIRECT_URI` as public Wrangler variables. Do not store these as secrets. Keep the client secret exclusively in Cloudflare secret storage.
3. The MEL resource Worker owns the private `AUTH_SERVER` Service Binding targeting `mel-companion-auth`. It validates tokens with `AUTH_SERVER.validateToken(resource, token)`; do not configure the new path with RFC 7662 introspection credentials.
4. Keep `GITHUB_OAUTH_ENABLED`, `COMPANION_MCP_HTTP_ENABLED`, and `COMPANION_SIGNED_PROPOSALS_ENABLED` disabled until the staging browser, resource-token, proposal and native-confirmation gates pass.

The current auth KV ID and GitHub Client ID are placeholders. OAuth/MCP/proposal CI has not yet completed successfully on the latest branch head. This update documents source configuration only; it is not a deployment record or proof of a live OAuth connection.
