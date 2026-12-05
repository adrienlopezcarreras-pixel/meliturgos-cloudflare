# Companion Windows — mission lease integration gate

Status: **NOT INTEGRATED / NOT DEPLOYED**. This document maps the existing Worker behavior to the draft mission-lease SQL. It is not a native execution certificate.

## Verified Worker entry points (source inspection)

- `src/devices/computer-companion-api.js` defines `submitSignedProposalBody`, which accepts Windows actions including `windows.input.click`, `windows.input.type`, and `windows.window.activate`. A valid proposal is **not** presently tied to `companion_mission_leases`.
- `revokeOpenCompanionProposals` changes `PENDING` and `CLAIMED` to `REVOKED`, but changes `AUTHORIZED_ONCE` to `REVOKED_AFTER_AUTHORIZATION`. Authorization may have preceded native execution.
- `deviceProposalReceipt` checks the device's owner halt, remote access, fresh heartbeat, interactive Windows session, strict receipt schema, timestamp, and device HMAC. A signed receipt is a device claim, not independent evidence that the Windows command queue is empty.
- Existing proposal table `computer_signed_proposals` contains `nonce,device_id,action,payload_json,issued_at,expires_at,status`. It has no mission ID or lease ID. Therefore a mission-specific audit cannot be reconstructed from these rows alone.

## Mandatory gates before enabling real exclusive Windows control

1. **Trusted mission identity.** The server must issue and authenticate a mission-scoped capability bound to a single lease, device and expiry. Never trust a browser-supplied `mission_id` or treat account OAuth as proof of individual mission identity.
2. **Atomic admission.** Before persisting or authorizing any Windows proposal, the trusted Worker must check an ACTIVE, unexpired lease with matching mission capability and device, and reject on absent/RELEASING/expired lease. Preserve the existing owner STOP, interactive session, device pairing and remote-access consent checks. The draft SQL templates are not yet wired to these paths.
3. **Proposal provenance.** Persist a lease ID or an equivalent immutable binding with every accepted proposal, including its one-use authorization. Do not retroactively label legacy proposals as belonging to a mission.
4. **Native stop acknowledgement.** Windows Companion must stop accepting new commands, drain/cancel its input execution queue, report outstanding commands and identify the final executed receipt. A MAC or zero count without a trusted native queue barrier is insufficient.
5. **Reconciliation.** Compare all proposals authorized before STOP with independently verified native receipts and the final native barrier. Treat `REVOKED_AFTER_AUTHORIZATION`, missing receipts, unverified execution and ambiguous ordering as unresolved. Keep the device in RELEASING.
6. **Terminal transition.** Only a separately reviewed, authenticated, replay-safe and atomic server-side finalizer may mark the old lease terminal after all gates pass. `companion-mission-lease-release.sql` and `companion-mission-lease-owner-stop-finalize.sql` intentionally remain no-ops.
7. **Production evidence.** Demonstrate real Windows behavior with two competing missions, interrupted network, delayed receipts, owner STOP during input execution, and restart/recovery. Require recorded receipts and no overlap before claiming control works.

## Non-goals and current truth

The read-only six-mission inventory reports D1 reservation state only. It cannot verify that any ChatGPT conversation is open, detect red/stalled tabs, relaunch a conversation, or grant Windows input. A successful GitHub CI run qualifies these isolated contracts only. Do not merge/deploy this feature or claim Windows supervision is operational until the above gates have real integration tests and native evidence.


## Integration sequence and rollback (review checklist)

1. Deploy D1 migrations 0020, 0021, 0022 and 0023 in dependency order to a **staging** database. Confirm existing proposals are retained and cannot be assigned retroactively to a mission.
2. Introduce a server-issued, cryptographically authenticated mission capability **before** accepting any mission-scoped proposal. The existing account owner session and a request-provided mission ID are insufficient. Keep the legacy proposal route separate until the new trust boundary is proven.
3. At proposal creation, atomically persist the proposal and immutable mission binding; reject any failure without leaving a claimable orphan. Verify idempotency and rollback behavior under concurrent requests. D1 cross-statement atomicity must be demonstrated, not assumed.
4. In the native polling path `deviceNextProposal`, preserve sign-before-claim, version/window/context checks, competing-claim exclusion, owner STOP and abort-before-delivery rollback. Integrate the guarded claim as a single atomic transition, not as a read-then-write authorization.
5. In `deviceProposalState`, replace the live one-use update only after the new atomic authorization includes all current owner/device gates and trusted lease provenance. A read-only admission result is never sufficient to authorize Windows input.
6. Owner STOP must quarantine the lease and revoke open proposals, without releasing the device when an `AUTHORIZED_ONCE` command may still be executing. Never infer quiescence from a signed receipt alone.
7. Qualify Windows-native STOP barrier, final receipt reconciliation and replay-proof finalizer before allowing a second mission to acquire the device.
8. Feature rollout must be explicitly opt-in and fail closed. On missing migration, D1 error, stale heartbeat or unavailable capability verifier, **deny mission-mode input**, rather than falling back to legacy unscoped control. Rollback must disable new mission-mode admissions and preserve existing quarantine/nonce audit records.

**Review warning:** a mission lease cannot safely be grafted onto only the SQL authorization step. The proposal's creation, native claim, pre-input authorization, receipt and STOP lifecycle must share one immutable provenance chain.
