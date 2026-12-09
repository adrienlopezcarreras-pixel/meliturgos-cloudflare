# VIA local observation client transport v1 — coordination candidate

Dedicated Windows local named pipe: `\\.\pipe\VIA.Companion.LocalObservation.v1`. Not the status, receipt or private engine pipe. One exchange only per connection; no retries, action commands, cloud or spool. **This candidate implements the bounded handler, codec and attended listener. The Go adapter must be aligned with the corrected scope field before activation. Do not install/activate an intermediate build.**

## Request

Int32 little-endian positive byte length (1–4096) then compact printable ASCII JSON, exact field order below, no whitespace outside strings, no escapes or extra keys. All fields are strings. Example is illustrative; timestamps/identities must be retained live.

```json
{"protocol":"via.companion.local-observation-client.v1","ticket":{"ticket_id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","mission":"COMPANION","url":"https://chatgpt.com/c/00000000-0000-0000-0000-000000000001","issued_unix_ms":"1000","expires_unix_ms":"2000"},"window":{"hwnd":"10","pid":"20","thread":"30","session":"2","creation_filetime":"123"},"scope_revision":"7","desktop_pid":"100","desktop_creation_filetime":"456","engine_pid":"200","engine_creation_filetime":"789"}
```

Ticket and partial preview envelope unchanged from #3680/LITE agreement 7563072469. Request generation is independently retained by LITE before dispatch and must match actual server and child before admission. The positive canonical decimal string scope_revision is required after window and before desktop_pid. It must equal the independently retained attended scope before admission, be passed unchanged into TryBeginRead and match the exact lease at dispatch and delivery. A request missing this field or carrying a previous revision is rejected, with no legacy fallback. Ticket expiry exclusive, <=30 seconds. Client checks actual named-pipe server PID, creation FILETIME, session, SID and approved binary SHA256 before sending and after reading, using retained handles. Server checks kernel peer PID/session, impersonated SID, actual peer hash and attended scope, independently captures foreground HWND/PID/thread/session/FILETIME, and rechecks before delivery. No fields alone establish authority. Same-account compromise is outside this trust model.

## Response

Int32 LE length (1–400000) then ASCII JSON object, exactly these string keys (order not authoritative): protocol = via.companion.local-observation-client-result.v1, outcome, ticket_id, mission, url, scope_revision, desktop_pid, desktop_creation_filetime, engine_pid, engine_creation_filetime, preview_b64, sha256. Exact ticket and generation required. Outcome PARTIAL_PREVIEW_DRAINED: nonempty base64 of existing UTF8 LF preview (<=262144 bytes), lowercase SHA256 of decoded bytes. Outcome REFUSED_DRAINED: both content fields empty. Outcome UNCERTAIN_NOT_DRAINED: both empty, retains veto. Unbound/unauthorized/malformed requests get no result frame. EOF, timeout, malformed frame, wrong generation, unverified peer never establish drainage. Server encodes after synchronous read handler returns; client must verify post-read peer and independently settle its own I/O before consuming result. Server keeps connection for bounded close observation; extra bytes never dispatch. No automatic replay. Revoked or stale preview may only be downgraded to refusal if exact drain was established.

No persistent recovery query yet; after ambiguous loss, retain ticket and fence until authenticated proof of exact handler termination and engine drainage, or independently retained double process exit plus settled client I/O. A new process PID, expiry or scope revocation is not that proof. Preview is never COMPLETE, never imported as LastResponse, and does not authorize actions or inference.

## Attended listener

The existing local tray approval dialog alone starts the protected listener after selecting the approved LITE binary and exact mission URLs. The dialog displays scope revision and desktop/engine PID/FILETIME for independently retained client configuration. No listener on startup, no remote activation. One background worker waits on connection, revocation or the original monotonic 60-minute deadline; no idle polling. It accepts one client transaction at a time. Revocation signals the listener; active I/O is bounded and the exact engine fence is not cleared by listener exit. New scope creation is refused until prior listener cleanup and any pending lease drainage. No automatic reactivation. Unexpected listener failure revokes only its own scope. No persistent recovery endpoint yet.

## Qualification

Existing smoke fixtures cover parser/correlation/downgrade; actual interactive named pipe, Go interoperability, owner-only listener lifecycle, revocation during I/O and loss/recovery, signed installation, CPU and zero-cloud proof remain mandatory. No new workflow or grant. This document proposes the one dedicated outer transport for reconciliation with LITE; no concurrent content format.

## Revocation ordering

The scope lock serializes the start of the engine dispatch and of a positively drained preview write with local scope revocation. Each exact lease can start each write at most once; a newer admission invalidates the previous delivery. An expired or revoked scope cannot start either write. No waiting for I/O, hashing or UIA under the scope lock. Already initiated writes cannot be recalled: an exception or timeout after initiation is ambiguous, not evidence that no bytes were transferred. A refusal frame without preview may be sent only if no preview write was started and the exact drain was already proven. Client post-read validation and physical revocation-race qualification remain mandatory.
