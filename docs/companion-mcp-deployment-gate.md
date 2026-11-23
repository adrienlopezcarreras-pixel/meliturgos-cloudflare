# MEL COMPANION MCP — deployment gate (read-only)

**Current state: NOT DEPLOYED. No PC control.** This PR adds a read-only status tool only. It does not expose an HTTP route, provision an OAuth issuer, or change the installed Windows Companion/VIA.

## Before mounting an endpoint

1. Run `node --test tests/companion-mcp-*.test.mjs` on Node.js 22 and review GitHub Actions results. Do not merge on an unverified test run.
2. Configure a trusted OAuth 2.0 authorization server that supports HTTPS token introspection (RFC 7662), and arrange authorization-code + PKCE for ChatGPT. The authorization server must issue access tokens for this MCP resource and include `active`, `sub`, `iss`, `aud`, and `exp` in introspection responses.
3. Configure the Cloudflare Worker secrets `MCP_OAUTH_CLIENT_ID`, `MCP_OAUTH_CLIENT_SECRET`, `MCP_OAUTH_OWNER_SUB`, `MCP_OAUTH_AUDIENCE`, `MCP_OAUTH_ISSUER`, `MCP_OAUTH_INTROSPECTION_URL`. Store client secrets in secret storage, never source control. `MCP_ALLOWED_ORIGIN` is optional defense-in-depth; do not treat Origin as authentication.
4. Mount `handleAuthenticatedCompanionMcp(request, env)` **only** at an explicitly designated HTTPS MCP endpoint, after verifying the route is not reachable via any alternate bypass. Add protected-resource metadata and OAuth authorization-server discovery compatible with the ChatGPT connector.
5. Test 401 for missing/invalid/expired/cross-owner tokens, valid owner status, stale/offline device status, rate limits, and that sensitive fields and command history never appear.
6. Verify the actual production D1 binding and schema. No `windows.input.click` or keyboard tool is included. A signed, locally consented command channel with independent result verification is a separate phase.

## Rollback

Disable the MCP route first. Existing `/api/computer/v1/*` endpoints and the installed COMPANION must remain unchanged.

## Current blocking items

- CI execution has not been observed.
- No OAuth authorization server has been configured or tested.
- No HTTPS MCP route or discovery endpoint has been mounted or deployed.
- No real PC mouse/keyboard action has been executed.

## Verified integration point (2026-11-23)

The deployed Worker entrypoint is `src/index.js` (canonical core handler); the retired root `worker.js` is inert. Existing Windows Companion routes are handled by `maybeHandleComputerApi` imported from `src/devices/computer-companion-api.js`. The MCP dispatcher exists at `src/devices/companion-mcp-integration.js` but is deliberately not imported into the canonical Worker entrypoint.

Do **not** insert an unauthenticated fallback route into `src/router.js` or mount a public MCP endpoint solely because unit tests pass. Before wiring the canonical Worker, provision and independently validate the OAuth issuer and all required Worker secrets, add resource discovery and WWW-Authenticate challenge behavior, and run a real end-to-end OAuth client test. Keep the old Companion API routing unchanged.
