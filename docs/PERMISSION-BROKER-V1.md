# Permission Broker V1

## Delivered on this branch

- Authenticated owner-only page: `/permission-center`.
- D1-backed grant inventory: `GET /api/permissions/v1/grants`.
- Explicit grant creation: `POST /api/permissions/v1/grants`.
- Revocation: `POST /api/permissions/v1/grants/:id/revoke`.
- Authorization check: `POST /api/permissions/v1/authorize`.
- Append-only audit events in `permission_audit`.
- Idempotency key and request-hash conflict detection.
- TTL constrained to 60 seconds–30 days; enumerated scopes only; no implicit wildcard scope.
- Only `companion:powershell` is grantable in V1 because it is the only scope currently enforced at command creation, claim, and execution checkpoints. Other enum values return `PERMISSION_SCOPE_NOT_IMPLEMENTED` (501) and cannot be granted or authorized until their consumers enforce them.
- PowerShell `system.exec` submissions require an active `companion:powershell` grant bound to the exact Windows device. Existing local Companion consent and local allowlist checks remain independently mandatory.

## Authentication and owner identity

The current Worker gate uses the existing MEL operator authentication. The actor is derived from the verified Basic username (or configured MEL operator for Bearer auth); the request body cannot choose the actor. `MEL_PERMISSION_OWNER_ID` may set the canonical owner key.

This V1 does **not** claim separate Adrien and Danielle identities. The current `requireAuth` gate exposes one configured MEL operator credential. Separate owner accounts require an independently authenticated identity source and a server-side allowlist mapping; they must not be simulated by accepting an `owner` field from the browser.

## API examples

Create a short-lived Windows PowerShell grant:

```http
POST /api/permissions/v1/grants
Authorization: Basic …
Idempotency-Key: 8f9a0a9e-4e51-4e70-83d5-fd02e65c3380
Content-Type: application/json

{"scope":"companion:powershell","resource":"<computer-id>","device_id":"<computer-id>","ttl_seconds":3600}
```

Check a permission before queueing work:

```http
POST /api/permissions/v1/authorize
Content-Type: application/json

{"scope":"companion:powershell","resource":"<computer-id>","device_id":"<computer-id>"}
```

## Rollout boundary

This branch is not deployed. No production Worker, OAuth configuration, local Windows grant, or PC setting was changed. The Broker currently enforces only Companion `system.exec`/PowerShell paths. Other scopes are visible in the internal enumeration but deliberately not grantable or authorizable until MEL, VIA, browser, files, media and other consumers enforce them at every execution boundary. D1 remote-LAB and Windows exact-SHA tests are required before merge/deploy.
