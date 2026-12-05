# Companion mission lease — security contract (proposal)

Status: design proposal only. No runtime enforcement is introduced by this document.

## Context

The current signed-proposal queue is device-scoped. `computer_signed_proposals` stores nonce, device_id, action, payload_json, issued_at, expires_at and status. The MCP control path separately provides idempotency keyed by owner_id, computer_id and caller-supplied idempotency_key.

This prevents some duplicate and concurrent device operations, but it does not establish which VIA mission owns the Windows-control slot. A caller-supplied `mission_id` is not proof of mission identity.

## Non-negotiable trust boundary

Do not treat a mission name, mission_id, priority, or lease token supplied by an ordinary MCP tool argument as authenticated identity. The current MCP control path authenticates the account owner, not one of the six mission agents independently. Therefore a mission lease cannot safely be enforced until a trusted orchestrator issues a mission-scoped capability and the proposal path validates it server-side.

Do not infer mission identity from prompt text, conversation title, user-provided strings, or a caller-supplied header.

## Required model

A future D1 lease record should be unique per device and contain at least:

- device_id (unique active lease key)
- mission_id (allowlisted canonical mission identifier)
- lease_id (random opaque identifier)
- capability_hash (hash only; never persist the bearer capability)
- issued_at, expires_at, heartbeat_at
- state (ACTIVE, RELEASING, EXPIRED, REVOKED)
- release_reason and audit timestamps

A proposal must carry a lease reference and a mission-scoped capability. The Worker must verify, in the same atomic database operation that inserts the signed proposal, that:

1. the capability hash matches the active lease for this device;
2. mission_id and lease_id match the active lease;
3. the lease has not expired and its heartbeat is fresh;
4. the device is online, interactive, not halted, and owner remote-control consent remains enabled;
5. no other active lease exists for the device.

The native Companion must revalidate the lease immediately before showing/accepting local confirmation and again before input injection. A lease check performed only when queueing a proposal is insufficient.

## Lifecycle

- Acquire: only the trusted VIA orchestrator may acquire a lease, using a server-authenticated orchestration identity unavailable to ordinary mission tools.
- Renew: heartbeat extends the lease only within a bounded maximum lifetime; no indefinite renewal.
- Release: explicit release after the native action is terminal and receipt state is reconciled.
- Expire: stale heartbeat expires the lease; expiration does not replay or retry an uncertain action.
- STOP/revoke: owner STOP revokes all leases and pending/claimed/authorized proposals for the device.
- Recovery: an outcome-uncertain proposal blocks new Windows control until receipt reconciliation or explicit owner resolution.

## Required tests before implementation can be enabled

- Two missions racing for one device: exactly one lease wins.
- Wrong mission, wrong device, wrong lease_id and wrong capability: rejected.
- Expired lease and stale heartbeat: rejected.
- Lease expiry between queue, native confirmation and execution: rejected before input.
- Owner STOP during each lifecycle stage: lease and proposals revoked.
- Duplicate idempotency key: no second proposal.
- Lost receipt after authorization: no automatic replay.
- Migration compatibility with existing proposal rows.
- Native Windows PowerShell 5.1 and release-payload parity tests.

## Rollout gates

1. Implement migration and pure lease-policy tests.
2. Implement atomic acquire/renew/release operations with owner and orchestrator authorization.
3. Enforce lease validation in MCP submission and Worker proposal creation.
4. Enforce lease validation in native Companion before execution.
5. Run Linux contract CI and Windows PowerShell 5.1 CI.
6. Deploy only behind a disabled-by-default feature flag.
7. Qualify against a real paired Windows device before enabling.

## Current decision

The existing code does not provide an independently authenticated identity for each mission. Until the orchestrator-to-Worker trust mechanism exists, the mission lease remains design-only. Do not add a freely caller-selectable `mission_id` field and describe it as an exclusive lock; that would be cosmetic, not a security boundary.
