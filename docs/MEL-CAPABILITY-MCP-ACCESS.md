# MEL Capability MCP bridge — owner access

## What this adds

The existing Companion MCP endpoint can expose the real MEL Gen2 CapabilityBus through a separate OAuth permission: `mel:capabilities`.

This is not a second tool implementation and does not copy ChatGPT credentials. It composes the existing runtime with `createMcpCapabilityAdapter`; tool execution still crosses the canonical CapabilityBus.

## Authorization layers

All of these must succeed:

1. The dedicated authorization Worker has `MEL_CAPABILITY_MCP_ENABLED=true` and offers the new scope.
2. The MEL resource Worker has the same feature flag enabled.
3. The caller has a valid owner token for the exact existing `MCP_RESOURCE_URL`, including `companion:status` and the explicitly consented `mel:capabilities` scope.
4. MEL owner identity is configured.
5. The individual capability is enabled and healthy, and its declared permissions are present in `CAPABILITY_PERMISSIONS` or the already-defined `MEL_OWNER_PERSONAL_AGENT=true` policy.
6. Existing capability schema validation, approval policy, audit, connector health and provider-specific authorization succeed.

The scope is not a wildcard grant and does not confer `companion:control` or `companion:powershell`. Those remain distinct OAuth scopes. A capability with a required per-call approval is not automatically approved by OAuth; this adapter deliberately sends an empty `approvedCapabilities` list.

## Safe activation procedure

This PR explicitly keeps `MEL_CAPABILITY_MCP_ENABLED=false` in both resource and authorization Worker configuration (including the resource preview). It does not change any live production Worker variables, secrets, OAuth grants, Windows local consent, Permission Broker records, STOP, or the Companion installation.

Before activation, deploy the exact reviewed source to a staging environment and run:

- OAuth discovery with the feature disabled: `mel:capabilities` must not be advertised.
- OAuth discovery with the feature enabled on both Workers: the scope must be advertised.
- Consent denial and owner mismatch: both must fail.
- Authenticated status-only token: no MEL CapabilityBus tools.
- Owner token with only `mel:capabilities`: MCP tools list/call is allowed, but each tool remains subject to CapabilityBus checks.
- The bridge forwards the existing trusted per-capability approval header unchanged into MEL's approval gate; no approval is inferred from OAuth.
- Missing runtime permission, unhealthy capability, and explicit approval requirement: execution must be refused.
- Feature-flag rollback: remove `mel:capabilities` from metadata and authorization provider discovery while preserving existing Companion status/control and PowerShell policy.

The two Workers are separately configured; enabling the flag on only one side must not be treated as a successful rollout.

## Endpoint and protocol

The bridge shares the existing HTTPS resource URL configured by `MCP_RESOURCE_URL`. It accepts JSON-RPC POST bodies only, has no GET/SSE streaming path, enforces the 256 KiB body limit while streaming (not after full buffering), applies same-site Origin/Fetch Metadata checks, and sets `Cache-Control: no-store`.

MEL tools are registered from the runtime at request time. The adapter exposes no owner tokens, provider credentials or secret bindings. No new external account permission is created by this code.

## Limits

This provides parity with MEL's *currently configured and authorized CapabilityBus*, not automatic parity with every ChatGPT connector. A service that is not connected/configured in MEL remains unavailable. Disabling the MEL flag leaves the existing Companion status/control/PowerShell routes available according to their own scopes; it does not switch them off. Per-capability permissions and approval policies remain authoritative. Credential setup, external OAuth consent and production deployment are separate release steps.
