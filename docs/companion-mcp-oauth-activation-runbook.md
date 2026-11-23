# MEL COMPANION MCP — OAuth activation runbook

**Not an activation record.** Keep `COMPANION_MCP_HTTP_ENABLED` disabled until every gate below passes. No Windows reinstall is part of this runbook.

## 1. Select an issuer

Use a trusted OAuth 2.0 authorization server that supports Authorization Code + PKCE for the ChatGPT client, HTTPS discovery, and RFC 7662 access-token introspection. Confirm that introspection returns `active`, `sub`, `iss`, `aud`, `exp`, and `scope` for the actual access token. Do not substitute MEL's outbound `OAuth2PkceRuntime`: it is a client, not a token issuer.

Configure two distinct resource permissions: `companion:status` and `companion:control`. Restrict the resource audience to MEL's Companion MCP resource, and ensure the subject is the expected owner. Grant control only with explicit owner consent. Verify that the issuer advertises compatible authorization and token endpoints and supports the ChatGPT client registration model.

## 2. Cloudflare Worker configuration (private)

| Binding | Meaning |
| --- | --- |
| `MCP_RESOURCE_URL` | Exact HTTPS MCP URL, ending in `/mcp` |
| `MCP_OAUTH_ISSUER` | Issuer URL matching introspection's `iss` exactly |
| `MCP_OAUTH_INTROSPECTION_URL` | Trusted HTTPS RFC 7662 endpoint |
| `MCP_OAUTH_CLIENT_ID` | Client ID authorized to introspect access tokens |
| `MCP_OAUTH_CLIENT_SECRET` | Secret for token introspection; store as a Cloudflare secret |
| `MCP_OAUTH_OWNER_SUB` | Exact owner subject from issuer |
| `MCP_OAUTH_AUDIENCE` | Expected resource audience from introspection |
| `MCP_ALLOWED_ORIGIN` | Optional origin defense; **not** an authentication method |

Do not paste secrets into GitHub, issues, chat, or screenshots. Do not turn on `COMPANION_MCP_HTTP_ENABLED` or `COMPANION_SIGNED_PROPOSALS_ENABLED` yet.

## 3. Non-destructive checks

1. Confirm HTTPS issuer discovery and its authorization/token endpoints using the actual issuer.
2. Confirm that `MCP_RESOURCE_URL` matches the deployed Worker origin and MCP path.
3. With a staging route and no token, expect HTTP 401 with a `WWW-Authenticate` header pointing to protected-resource metadata. If the route is not configured, expect HTTP 503 rather than a public MCP endpoint.
4. Fetch `/.well-known/oauth-protected-resource/mcp` and check the resource and issuer against the intended values.
5. Test a valid **status-only** token: status may be read, but `mel_companion_propose` must be refused.
6. Test a token with both scopes and matching subject, audience, issuer, expiry: the proposal tool may become available; this does **not** authorize immediate native input.
7. Confirm expired, future-dated, revoked, wrong-subject, wrong-audience, and wrong-issuer tokens are rejected.
8. Verify D1 queue bindings, signing keys, replay protection, owner consent, session presence, and the Windows COMPANION native confirmation path.

## 4. Controlled enablement

Only after these checks pass, enable `COMPANION_MCP_HTTP_ENABLED=true` in the intended environment. Enable signed proposals only after the native relay and owner consent are independently verified. Register the actual HTTPS MCP URL in ChatGPT's connector settings and complete OAuth consent there.

Start with status. Then submit one harmless, explicitly approved native action and independently observe the Windows result. A queued proposal or signed receipt alone is **not** proof of a real click.

## 5. Immediate rollback

Disable `COMPANION_MCP_HTTP_ENABLED` first. Disable `COMPANION_SIGNED_PROPOSALS_ENABLED` if the signed queue is suspect. Preserve existing `/api/computer/v1/*` and the installed VIA/COMPANION binaries.
