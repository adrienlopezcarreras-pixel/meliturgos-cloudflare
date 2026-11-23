# MEL Companion MCP — Cloudflare-native OAuth design (not deployed)

## Decision

Use the maintained `@cloudflare/workers-oauth-provider` **1.x split-Worker API** rather than treating Cloudflare Zero Trust's MCP Server Portal as an OAuth issuer. Cloudflare's MCP Portal is a downstream MCP client/governance layer. It does not itself implement the missing upstream MEL authorization server.

Reference: https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/

## Proposed components

- **New dedicated auth Worker**: `OAuthAuthorizationServer` with issuer equal to its public HTTPS URL, resource exactly `https://meliturgos.adrien-lopezcarreras.workers.dev/mcp`, supported scopes `companion:status` and `companion:control`. Bind a **new** `OAUTH_KV` namespace. Implement `/authorize` with owner sign-in and an explicit per-client consent screen. Prefer Cloudflare Access as the upstream *identity check*, not as the MCP authorization server. Do not auto-grant `companion:control`.
- **Existing MEL Worker**: mount an `OAuthResourceServer` at `/mcp` using a Service Binding to the auth Worker. Validate resource, token, owner subject, and required scopes before passing a request to the existing MCP handler. Preserve the current fail-closed feature flags and all unrelated MEL routes.
- **Windows COMPANION**: keep the existing native local-consent gate, queue signing, replay protection, and independent result verification. A successful OAuth authorization must never itself perform a click.

## Legacy migration note

The earlier RFC 7662 introspection verifier remains in the source only as a separately selected legacy mode. The current PR implementation uses Cloudflare's split-Worker provider and the private `AUTH_SERVER.validateToken(resource, token)` Service Binding. Do not configure both approaches together or copy legacy introspection credentials into the new Worker setup.

## Required integration gates

1. Implement the new auth Worker, KV binding, sign-in, client consent, CSRF/state checks, and code+PKCE; verify OAuth discovery, authorization, token issuance, revocation and audience binding.
2. Add the MEL Service Binding, replace the current introspection dependency behind the existing owner authorization contract, and preserve status-only versus control-scope separation.
3. Unit and integration tests: wrong subject, audience, resource, issuer, expired/revoked tokens, missing scope, denied consent, replay, owner stop, offline device; test no other MEL routes change.
4. Deploy **auth Worker first** in staging, then MEL staging. Confirm protected-resource metadata, unauthenticated 401, authorized status, refused status-only proposal, and explicit-control proposal.
5. Only after a staging end-to-end test, review production rollout, Cloudflare MCP Portal registration, and ChatGPT connection. Keep the existing VIA Windows binary unchanged unless a verified native defect demands a separate change.

## Do not do yet

- Do not click **Save and connect server** in Zero Trust MCP Servers.
- Do not set `COMPANION_MCP_HTTP_ENABLED=true` in production before staging acceptance. Preserve the existing native production `COMPANION_SIGNED_PROPOSALS_ENABLED` release policy; keep that flag false in preview.
- Do not create a Cloudflare Access bypass or choose unauthenticated MCP.
- Do not claim the first Windows click has been performed.

Cloudflare references:
- https://github.com/cloudflare/workers-oauth-provider
- https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/

## Verified 1.x validation contract

Cloudflare's current resource-server documentation defines the private `validateToken(resource, token)` return as `{ props, audience, expiresAt?, scope?, userId?, clientId? } | null`. **Identity is `userId` at the top level**, not an arbitrary HTTP header or `props.userId`; `scope` is a string array and `audience` is the exact MCP resource. The adapter in `src/devices/companion-mcp-oauth.js` intentionally requires an explicit future `expiresAt` even though the library's general contract permits its omission. This is MEL's stricter policy.

`MCP_OAUTH_ISSUER` is a local configuration precondition, **not an issuer claim independently verified by the Service Binding response**. Trust in the issuer comes from provisioning `AUTH_SERVER` to the intended authorization Worker and configuring that Worker's fixed issuer and resources. Audit the Wrangler Service Binding and deployment before activation; a wrong binding must never be treated as a trusted issuer.

Reference: https://github.com/cloudflare/workers-oauth-provider/blob/main/docs/resource-servers.md

## Current bootstrap status — 23 November 2026

The current PR branch contains the separate authorization Worker, browser-bound consent, GitHub owner verification by immutable numeric user ID, GitHub OAuth authorization-code exchange with PKCE S256, and the Cloudflare provider dependency pinned to `1.2.4` in both package manifest and lockfile.

The MEL resource Worker declares the private `AUTH_SERVER` Service Binding targeting `mel-companion-auth`. MEL validates tokens through `AUTH_SERVER.validateToken(resource, token)`. The binding belongs on the MEL resource Worker. The owner subject is aligned as `github%3A325292704` in callback verification and MEL top-level/preview configuration.

The auth Worker configuration still contains placeholders for its dedicated KV namespace ID and GitHub OAuth Client ID. The matching `GITHUB_OAUTH_CLIENT_SECRET` must be provisioned as a Cloudflare Worker secret; the Client ID, owner ID, and exact callback URL are public Wrangler variables. The login and MCP/proposal activation flags remain disabled.

CI has not yet confirmed successful OAuth bootstrap, MCP read-only, or proposal-contract runs on the latest branch head. No Wrangler dry-run, staging authorization exchange, staging deployment, or real Windows click is confirmed. The split-Worker scaffold must not be treated as an operational connection.



## Separate native proposal capability from MCP exposure

The synchronized `main` branch already enables the native signed-proposal protocol in production with local consent, current heartbeat, STOP/revocation, per-device signing and one-use authorization gates. The OAuth/MCP integration must preserve this existing behavior. The new MCP HTTP route remains separately disabled until staging acceptance. Preview keeps both the MCP HTTP and native signed-proposal flags false.
