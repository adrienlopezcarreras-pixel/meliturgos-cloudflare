# Copilot Cloud — Companion MCP authentication

Observed startup error: `remote MCP authentication required` for the configured production MCP endpoint. Configuration saved successfully; no tool invocation succeeded.

## Implementation checklist

- [ ] Inspect existing OAuth issuer and resource validation; prefer existing supported service credentials if available.
- [ ] If needed, implement dedicated revocable, expiring, audience-bound service credentials, disabled by default, with explicit owner authorization and hashed secret storage. Never reuse ChatGPT credentials or expose signing keys.
- [ ] Restrict initial scope to `mel_companion_status`; enforce tool authorization server-side on every call, not merely discovery. Deny PowerShell and desktop actions until separately authorized and qualified.
- [ ] Preserve OAuth, owner stop, device authorization and audit controls. Reject expired, revoked, wrong-audience and insufficient-scope credentials. Do not log secrets.
- [ ] Verify GitHub Copilot Cloud secret substitution and document exact configuration for the protected copilot environment. No secret values in Git.
- [ ] Test authentication and authorization, OAuth non-regression, revocation and failure paths. Qualify actual Copilot status invocation before enabling further tools.

Production endpoint: https://meliturgos.adrien-lopezcarreras.workers.dev/mcp

No implementation, credential issuance, production deployment or qualification is claimed by this document. No production changes before review and explicit authorization.
