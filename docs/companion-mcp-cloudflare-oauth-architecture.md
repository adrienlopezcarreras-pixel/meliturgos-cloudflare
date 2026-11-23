# MEL Companion MCP — Cloudflare-native OAuth design (not deployed)

## Decision

Use the maintained `@cloudflare/workers-oauth-provider` **1.x split-Worker API** rather than treating Cloudflare Zero Trust's MCP Server Portal as an OAuth issuer. Cloudflare's MCP Portal is a downstream MCP client/governance layer. It does not itself implement the missing upstream MEL authorization server.

Reference: https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/

## Proposed components

- **New dedicated auth Worker**: `OAuthAuthorizationServer` with issuer equal to its public HTTPS URL, resource exactly `https://meliturgos.adrien-lopezcarreras.workers.dev/mcp`, supported scopes `companion:status` and `companion:control`. Bind a **new** `OAUTH_KV` namespace. Implement `/authorize` with owner sign-in and an explicit per-client consent screen. Prefer Cloudflare Access as the upstream *identity check*, not as the MCP authorization server. Do not auto-grant `companion:control`.
- **Existing MEL Worker**: mount an `OAuthResourceServer` at `/mcp` using a Service Binding to the auth Worker. Validate resource, token, owner subject, and required scopes before passing a request to the existing MCP handler. Preserve the current fail-closed feature flags and all unrelated MEL routes.
- **Windows COMPANION**: keep the existing native local-consent gate, queue signing, replay protection, and independent result verification. A successful OAuth authorization must never itself perform a click.

## Migration hazard

The current PR's `src/devices/companion-mcp-oauth.js` validates tokens through an **HTTPS RFC 7662 introspection endpoint** using `MCP_OAUTH_INTROSPECTION_URL`, `MCP_OAUTH_CLIENT_ID`, and `MCP_OAUTH_CLIENT_SECRET`. The Cloudflare 1.x split design instead validates tokens through `AUTH_SERVER.validateToken(resource, token)` on a **Service Binding**. It is **not compatible by configuration alone**. A separate, tested adapter or replacement of the verification boundary is necessary before enabling the MCP route. Do not set placeholder introspection secrets or turn on the flags to make the UI connect.

## Required integration gates

1. Implement the new auth Worker, KV binding, sign-in, client consent, CSRF/state checks, and code+PKCE; verify OAuth discovery, authorization, token issuance, revocation and audience binding.
2. Add the MEL Service Binding, replace the current introspection dependency behind the existing owner authorization contract, and preserve status-only versus control-scope separation.
3. Unit and integration tests: wrong subject, audience, resource, issuer, expired/revoked tokens, missing scope, denied consent, replay, owner stop, offline device; test no other MEL routes change.
4. Deploy **auth Worker first** in staging, then MEL staging. Confirm protected-resource metadata, unauthenticated 401, authorized status, refused status-only proposal, and explicit-control proposal.
5. Only after a staging end-to-end test, review production rollout, Cloudflare MCP Portal registration, and ChatGPT connection. Keep the existing VIA Windows binary unchanged unless a verified native defect demands a separate change.

## Do not do yet

- Do not click **Save and connect server** in Zero Trust MCP Servers.
- Do not set `COMPANION_MCP_HTTP_ENABLED=true` or `COMPANION_SIGNED_PROPOSALS_ENABLED=true` in production.
- Do not create a Cloudflare Access bypass or choose unauthenticated MCP.
- Do not claim the first Windows click has been performed.

Cloudflare references:
- https://github.com/cloudflare/workers-oauth-provider
- https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/

## Verified 1.x validation contract

Cloudflare's current resource-server documentation defines the private `validateToken(resource, token)` return as `{ props, audience, expiresAt?, scope?, userId?, clientId? } | null`. **Identity is `userId` at the top level**, not an arbitrary HTTP header or `props.userId`; `scope` is a string array and `audience` is the exact MCP resource. The adapter in `src/devices/companion-mcp-oauth.js` intentionally requires an explicit future `expiresAt` even though the library's general contract permits its omission. This is MEL's stricter policy.

`MCP_OAUTH_ISSUER` is a local configuration precondition, **not an issuer claim independently verified by the Service Binding response**. Trust in the issuer comes from provisioning `AUTH_SERVER` to the intended authorization Worker and configuring that Worker's fixed issuer and resources. Audit the Wrangler Service Binding and deployment before activation; a wrong binding must never be treated as a trusted issuer.

Reference: https://github.com/cloudflare/workers-oauth-provider/blob/main/docs/resource-servers.md

## Bootstrap audit — incomplete implementation (2026-11-23)

The initial source scaffold exists at `src/companion-auth/index.js`, with a separate `wrangler.companion-auth.jsonc`. **Neither is deployable yet.** The root `package.json` does not depend on `@cloudflare/workers-oauth-provider`, and the auth Wrangler file contains an explicit placeholder KV namespace ID. Do not deploy or set feature flags based on the scaffold.

Before a deployable build, install a vetted 1.x release of the provider and commit the lockfile, create the dedicated KV namespace, replace the placeholder, and implement an actual owner identity and explicit per-client consent flow. Cloudflare documents the necessary `OAUTH_KV` binding and `global_fetch_strictly_public` compatibility flag for Client ID Metadata Documents; this flag is not currently present in the auth Wrangler configuration.

The authorization Worker currently returns HTTP 503 for `/authorize` by design. No OAuth grant can be completed. The resource Worker also lacks its `AUTH_SERVER` service binding. This is a deliberately non-operational scaffold, not a completed feature.

Official reference: https://github.com/cloudflare/workers-oauth-provider#quick-start



## Superseding implementation status — 23 November 2026

This section supersedes the earlier bootstrap-audit statements above where they conflict with the current PR head.

- The root `package.json` and lockfile pin `@cloudflare/workers-oauth-provider` to `1.2.4`.
- A separate authorization Worker exists at `src/companion-auth/index.js`; it performs browser-bound consent, GitHub owner verification by immutable numeric user ID, GitHub authorization-code exchange with PKCE S256, and provider authorization completion.
- The MEL resource Worker declares the private `AUTH_SERVER` Service Binding to `mel-companion-auth`. The binding belongs on the MEL resource Worker, which calls `AUTH_SERVER.validateToken(resource, token)`.
- The authorization subject is aligned as `github%3A325292704` in the auth callback and MEL top-level/preview configuration.
- The Client ID and callback URI are public Wrangler variables. Only `GITHUB_OAUTH_CLIENT_SECRET` is a required Cloudflare Worker secret.
- The authorization Worker's KV namespace ID and GitHub OAuth Client ID remain placeholders. `GITHUB_OAUTH_ENABLED` remains false. The MCP HTTP and signed-proposal feature flags remain disabled.
- OAuth bootstrap, MCP read-only and proposal-contract CI have not yet produced successful job results on the current branch head. No Wrangler dry-run, staging OAuth exchange, staging deployment, or real Windows click is confirmed.

The old RFC 7662 introspection verifier remains in the source only as a separately selected legacy mode. It is not the configured Service Binding mode for this implementation. Do not configure the new path with introspection client credentials or treat the source scaffold as deployed.
