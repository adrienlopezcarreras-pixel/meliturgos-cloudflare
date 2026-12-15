# ImmediateActivation.v2 — signed BEFORE / AFTER attestation

Date: 14 December 2026  
Scope: native Companion response codec for the dedicated local action transport.

## Protocol separation

The request remains `via.companion.local-action.immediate-request.v2`. The two non-terminal signed responses use:

`via.companion.local-action.immediate-attestation.v2`

The terminal response remains the separate `via.companion.local-action.immediate-receipt.v2` and is valid only after the native journal has durably read back terminal evidence. The read-only status and historical receipt consultation pipes are not action transports.

## Fixed signed canonical field order

The attestation canonical content is exactly 23 ASCII lines plus a final LF:

1. protocol
2. phase (`BEFORE` or `AFTER`)
3. challenge
4. action_id
5. attempt (always 1)
6. payload_sha256
7. target_sha256
8. context_sha256
9. outcome
10. token_sha256
11. receipt_sha256
12. observation_sha256
13. effect_verified
14. native_nonce
15. consent_revision
16. pid
17. session
18. process_creation_filetime
19. client_sha256
20. native_sha256
21. engine_sha256
22. mode (`LOCAL_ONLY`)
23. issued_unix_ms

The wire frame is a single bounded ASCII JSON object plus LF. The `signature` property contains the 64-byte P-256/P1363 signature as lowercase hexadecimal. Signature input is SHA-256 of the exact canonical bytes. The native attestation encoder requires a separately approved `VIA.Companion.ImmediateAttestation.v2` key via `OpenApprovedAttestationKey`. It checks the independently supplied client, attestation, receipt and status public pins against protected files; the three key purposes must remain distinct. No key is created, exported, adopted or rotated. An explicit attended Companion entry point, `--provision-local-action-attestation-key`, now requires selection of the same approved client and confirmation of this independent purpose. The writer is create-only and refuses existing or orphaned keys and files. Live provisioning and trusted registration of the new public pins remain separate from package qualification; an existing status-only approval is not an attestation approval.

## Phase rules

### BEFORE
Allowed outcomes are `READY`, `NOT_ADMITTED_BUSY`, `NOT_ADMITTED_UNAVAILABLE`, and `NOT_ADMITTED_DENIED`.

For `READY`, `token_sha256` must equal the prepared `context_sha256`. For a refusal, token, receipt, observation and native-nonce fields are empty, consent revision is zero, and `effect_verified` is false. BEFORE is observation-only and never creates an admission.

### TRY_ONCE
Uses the existing signed `ImmediateReceipt.v2` terminal receipt schema. A successful response is emitted only after the existing native producer has admitted the exact prepared action and committed/read back its terminal evidence. Busy/unavailable/denied are legal only with explicit `never_admitted=true`.

### AFTER
Allowed outcome is `POST_OBSERVED`. It must bind the same challenge, action, attempt, payload, target and context; the exact terminal receipt digest; the same native nonce and positive consent revision; and an independent post-effect observation digest. `effect_verified` must be true. The observation digest must differ from both the prepared context digest and terminal receipt digest. This response is not a substitute for actually performing the independent observation.

## Golden vectors

- BEFORE canonical SHA-256: `fd5f09b552c05732ebdd54a6744c8c07f4036505ec00aaf4f08f36f25b2433d8`
- AFTER canonical SHA-256: `c27684e194265fb0f78e33763eb5949bd22846a710037aef14de464357a47885`

The Windows smoke test asserts both vectors and verifies a synthetic CNG P1363 signature using a fixture-only key.

## Production integration boundary

This document and codec do not register or start the action listener. A production adapter must still retain the authenticated LITE peer/process identity, original PowerShell engine thread and original lane handle; revalidate owner consent/revocation, STOP, target and all binary pins at admission; call `BeginPreparedFields` exactly once; execute only the fixed attended action; call `CompleteObservedActivation` on the same thread; read back the durable terminal; sign only the verified result; and independently verify the AFTER observation. Any timeout or uncertain write/read is terminal for that action and must never be replayed.

No action is dispatched by these codecs.