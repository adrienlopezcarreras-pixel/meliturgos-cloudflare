# MEL Capability MCP bridge — owner access

## What this adds

The separate CapabilityBus MCP resource exposes the real MEL Gen2 CapabilityBus through the dedicated OAuth scope `mel:capabilities:full`. The legacy scope `mel:capabilities` is distinct and must not be used for this resource.

This is not a second tool implementation and does not copy ChatGPT credentials. It composes the existing runtime with `createMcpCapabilityAdapter`; tool execution still crosses the canonical CapabilityBus.

## Authorization layers

All of these must succeed:

1. The dedicated authorization Worker has `MEL_CAPABILITY_MCP_OAUTH_ENABLED=true` and advertises `mel:capabilities:full`.
2. The MEL resource Worker has both `MEL_CAPABILITY_MCP_HTTP_ENABLED=true` and `MEL_CAPABILITY_MCP_OAUTH_ENABLED=true`; its `AUTH_SERVER` binding targets the dedicated authorization Worker.
3. The caller has a valid owner token for the exact existing `MCP_RESOURCE_URL`, including `companion:status` and the explicitly consented `mel:capabilities:full` scope.
4. MEL owner identity is configured.
5. The individual capability is enabled and healthy, and its declared permissions are present in `CAPABILITY_PERMISSIONS` or the already-defined `MEL_OWNER_PERSONAL_AGENT=true` policy.
6. Existing capability schema validation, approval policy, audit, connector health and provider-specific authorization succeed.

The scope is not a wildcard grant and does not confer `companion:control` or `companion:powershell`. Those remain distinct OAuth scopes. A capability with a required per-call approval is not automatically approved by OAuth. The MCP bridge always supplies an empty `approvedCapabilities` list and ignores caller-supplied approval headers; those operations remain refused until separately approved through MEL's trusted owner workflow.

## Safe activation procedure

The committed production and Preview defaults keep `MEL_CAPABILITY_MCP_HTTP_ENABLED=false` and `MEL_CAPABILITY_MCP_OAUTH_ENABLED=false`; the legacy `MEL_CAPABILITY_MCP_ENABLED` flag remains a separate compatibility gate. This documentation change does not change any live production Worker variables, secrets, OAuth grants, Windows local consent, Permission Broker records, STOP, or the Companion installation.

Before activation, deploy the exact reviewed source to a staging environment and run:

- OAuth discovery with the feature disabled: `mel:capabilities` must not be advertised.
- OAuth discovery with the feature enabled on both Workers: the scope must be advertised.
- Consent denial and owner mismatch: both must fail.
- Authenticated status-only token: no MEL CapabilityBus tools.
- Owner token with only `mel:capabilities`: MCP tools list/call is allowed, but each tool remains subject to CapabilityBus checks.
- The bridge never accepts per-capability approval from MCP request headers or tool arguments. OAuth scope and possession of the owner token cannot self-approve a protected operation.
- Missing runtime permission, unhealthy capability, and explicit approval requirement: execution must be refused.
- Feature-flag rollback: remove `mel:capabilities:full` from authorization-provider discovery and close the resource HTTP/OAuth flags while preserving existing Companion status/control and PowerShell policy.

The two Workers are separately configured; enabling the flag on only one side must not be treated as a successful rollout.

## Endpoint and protocol

The bridge shares the existing HTTPS resource URL configured by `MCP_RESOURCE_URL`. It accepts JSON-RPC POST bodies only, has no GET/SSE streaming path, enforces the 256 KiB body limit while streaming (not after full buffering), applies same-site Origin/Fetch Metadata checks, and sets `Cache-Control: no-store`.

MEL tools are registered from the runtime at request time. The adapter exposes no owner tokens, provider credentials or secret bindings. No new external account permission is created by this code.

## Access inventory

The CapabilityBus includes a non-destructive `access.audit` tool that reads permissions and connector state without modifying credentials, grants or account data. A client can call it with `{"probe_pipedream":false}` for a no-network snapshot, or omit the option to request a read-only Pipedream connected-app status probe. The report separates:

- effective owner permissions and the personal-agent policy switch;
- OAuth client configuration from stored provider connection state;
- connected Pipedream apps and healthy account count;
- GitHub and Cloudflare configuration presence;
- MCP feature-flag and OAuth-resource readiness, with PowerShell and desktop-control scopes reported separately;
- registered CapabilityBus count, permission blocks and approval-required count.

It does not return tokens, client secrets, passwords or account IDs. A configured OAuth client is not proof of a connected account or successful provider API call.

The existing production MEL configuration sets `MEL_OWNER_PERSONAL_AGENT=true` and `CAPABILITY_PERMISSIONS=browser.control`. The personal-agent policy adds owner permissions for Gmail read/draft/send, Calendar and Tasks read/write/delete, Google Drive read/write/delete, Microsoft mail read/send/move, Microsoft files read/write/delete, roadmap write and D1 read. This bridge does not add those permissions; it exposes the effective policy already configured in MEL. Individual capabilities remain subject to their own provider connection and runtime health.

## Live platform access checks

The Gen2 `access.audit` capability optionally accepts `probe_platform_access: true`. It performs only bounded HTTPS GET requests:

- GitHub: `GET /user` and `GET /repos/{owner}/{repo}`; returns authenticated identity status, repository access and the API's push/admin permission booleans when present.
- Cloudflare: token verification, account read, and Workers Scripts list read for the configured account. This proves token activity and the specific read endpoints only; it does not prove deployment or write permissions.

Responses are reduced to boolean/status fields. No provider response body, account identifier, token, or secret is returned. Request bodies are never sent. Redirects are disabled, requests time out, and response bodies are bounded to 256 KiB. Set `probe_platform_access: false` or omit the flag for a configuration-only report with no GitHub/Cloudflare network calls.

These probes are not a substitute for attempting a real write in an approved staging environment. Write access must not be inferred from a valid token or read access.

## Limits

This provides parity with MEL's *currently configured and authorized CapabilityBus*, not automatic parity with every ChatGPT connector. A service that is not connected/configured in MEL remains unavailable. Disabling the MEL flag leaves the existing Companion status/control/PowerShell routes available according to their own scopes; it does not switch them off. Per-capability permissions and approval policies remain authoritative. Credential setup, external OAuth consent and production deployment are separate release steps.

## MEL owner access audit

The Gen2 runtime also registers `access.audit`, a non-destructive diagnostic that reports:

- the effective owner permission set after `CAPABILITY_PERMISSIONS` and `MEL_OWNER_PERSONAL_AGENT` are applied;
- Google, Microsoft and Yahoo connector credential status, granted scopes, expiry and refreshability from MEL's own encrypted D1 OAuth vault;
- live Pipedream connected-app names and healthy account count when `probe_pipedream=true`;
- GitHub and Cloudflare configuration flags, Companion binding readiness, and CapabilityBus entries blocked by missing permissions or unavailable providers.

It does not return OAuth access/refresh tokens, client secrets, passwords, account IDs or raw provider responses. It does not create, refresh, rewrite or revoke a credential or Permission Broker grant. A first read of an existing D1 vault may issue idempotent `CREATE TABLE IF NOT EXISTS` schema initialization; no token or grant rows are written. Use `probe_pipedream=false` for a no-network snapshot.

A configured OAuth client secret or stored token is not proof that the external provider currently accepts an API request. This audit reports credential presence/last-known state; provider-specific health probes and actual operations are separate evidence. A Pipedream account is marked connected only when the live accounts endpoint returns it as healthy.

The diagnostic is available through the Gen2 runtime as `access.audit` and, after owner OAuth consent, through the MCP inventory. It does not change `MEL_CAPABILITY_MCP_HTTP_ENABLED`, `MEL_CAPABILITY_MCP_OAUTH_ENABLED`, or activate the new MCP scope.



## Correct scope and staged activation contract — 15 December 2026

The general CapabilityBus scope is exactly `mel:capabilities:full` (see `src/devices/mel-capability-mcp-oauth.js` and `src/companion-auth/index.js`). The legacy `mel:capabilities` scope is separate and is not accepted by the new resource verifier.

Keep the production resource closed until the following independently verified states exist:

- **Issuer stage:** `MEL_CAPABILITY_MCP_OAUTH_ENABLED=true` on `mel-companion-auth`; the issuer must advertise `mel:capabilities:full`. Preserve the live `COMPANION_MCP_POWERSHELL_ENABLED` and desktop/control scopes exactly; do not reuse a PowerShell release stage as approval for the CapabilityBus scope.
- **Resource stage:** `MEL_CAPABILITY_MCP_HTTP_ENABLED=true` and `MEL_CAPABILITY_MCP_OAUTH_ENABLED=true` on `meliturgos`, with the exact `MEL_CAPABILITY_MCP_RESOURCE_URL`, `MCP_OAUTH_ISSUER`, `MCP_OAUTH_OWNER_SUB`, `MCP_OAUTH_VALIDATION_MODE=service-binding`, and `AUTH_SERVER` service binding.
- **Fresh consent:** an owner token must target the exact capability resource and contain both `companion:status` and `mel:capabilities:full`. Previously issued status/desktop/PowerShell tokens do not acquire this scope.
- **Execution:** the authenticated MCP inventory is not proof of provider access. Each capability still passes its own effective permissions, connection status, health, schema, idempotency and separate approval requirements.

The canonical defaults in `wrangler.jsonc` and `wrangler.companion-auth.jsonc` remain closed. A merge, dry-run, public discovery response, token request or HTTP 401/404 is not a production activation receipt.
