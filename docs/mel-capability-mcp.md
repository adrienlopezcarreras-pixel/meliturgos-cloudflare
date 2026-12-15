# MEL — General CapabilityBus MCP

## Purpose

This is a distinct, owner-authenticated MCP resource for the registered MEL CapabilityBus inventory. It is deliberately separate from the /mcp Windows Companion surface.

## Authorization

- Production resource: https://meliturgos.adrien-lopezcarreras.workers.dev/mcp/capabilities.
- Preview resource: https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp/capabilities.
- Dedicated OAuth scope: mel:capabilities:full, issued only when MEL_CAPABILITY_MCP_OAUTH_ENABLED=true.
- OAuth tokens must belong to the configured immutable GitHub owner, target the exact resource, be unexpired and include both companion:status and mel:capabilities:full.
- The scope is never inferred from Companion desktop control or the PowerShell scope. Capability calls do not automatically grant Windows input.
- The owner OAuth consent is not remembered for this full-capability scope; a fresh explicit consent is required.

## Execution

The transport builds the permission set from the server-side CapabilityBus registry for the authenticated owner. It does not accept permissions from client arguments. Calls are delegated to the canonical MCP adapter and CapabilityBus.execute, retaining per-capability authorization, input/output schema validation, health checks, approval gates, idempotency and audit logging. Approval-gated tools still require their existing explicit capability approval; the OAuth scope itself does not bypass that gate. The MCP bridge always supplies an empty `approvedCapabilities` list and ignores caller-supplied approval headers and tool arguments; these actions remain refused until separately approved through MEL's trusted owner workflow.

Connector OAuth/API credentials are separate. A visible tool is not proof that its external provider has been connected or that its environment binding is present. Every connector must retain its own least-privilege scopes, health checks and explicit owner authorization. Missing credentials/bindings fail closed.

## Activation gates

The committed defaults are intentionally disabled:

- MEL_CAPABILITY_MCP_HTTP_ENABLED=false
- MEL_CAPABILITY_MCP_OAUTH_ENABLED=false in both the MEL Worker and wrangler.companion-auth.jsonc

Before enabling either setting in a staging environment:

1. Provision and verify the dedicated OAuth authorization Worker, its GitHub OAuth App, owner binding, KV namespace, OAuth secrets and private AUTH_SERVER service binding.
2. Run focused MCP, OAuth, permission and full candidate CI tests.
3. Enable the OAuth scope only in staging and complete a browser-bound consent using the correct owner account.
4. Verify unauthorized, wrong-owner, expired, wrong-audience and status-only tokens are refused.
5. Connect an MCP client using the exact resource URL and verify tools/list, a harmless read capability, and that an approval-gated write remains denied even with forged MCP headers; verify a separately approved write only through MEL's trusted owner workflow.
6. Verify connector health and per-service OAuth scopes independently.
7. Only then consider the HTTP resource flag. Production release remains governed by the canonical release workflow; no code change alone enables it.

The existence of this route is not proof of an active ChatGPT connection or of every provider account being authorized.
## Isolated Preview authorization Worker

The Preview OAuth worker is a separate deployment named `mel-companion-auth-preview`.
It must never share the production OAuth issuer, GitHub callback, or `OAUTH_KV` namespace.

Required Preview identity:

- Issuer: `https://mel-companion-auth-preview.adrien-lopezcarreras.workers.dev`
- Resource: `https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp`
- Capability resource: `https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp/capabilities`
- GitHub callback: `https://mel-companion-auth-preview.adrien-lopezcarreras.workers.dev/github/callback`
- `MCP_OAUTH_ISOLATED=true`; this makes discovery list only the Preview resource and excludes production/other Preview audiences.
- A newly created KV namespace dedicated to this Worker; never bind production `mel-companion-auth` KV.
- A separate GitHub OAuth App whose callback URL is exactly the Preview callback above. The existing production OAuth App has a different callback and cannot be reused for this Preview flow.

The committed Preview manifest intentionally stays fail-closed while these owner-only prerequisites are missing: `GITHUB_OAUTH_ENABLED=false`, `MEL_CAPABILITY_MCP_OAUTH_ENABLED=false`, `COMPANION_MCP_POWERSHELL_ENABLED=false`. The client ID and KV namespace ID are placeholders, and no secret is committed. A Wrangler dry-run may validate bundling but does not prove that the Worker can be deployed or authorize an owner.

Do not switch the Preview resource Worker service binding or enable its MCP HTTP/OAuth flags until the dedicated authorization Worker has been deployed and its issuer, exact audience, owner login, and KV isolation have passed the Preview contract tests. Production bindings, grants, flags and secrets remain unchanged.
