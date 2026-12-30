# Private Module Lab transport (qualification only)

The coordinator supports an explicit operator-selected transport:
`MODULE_LAB_ISOLATED_TRANSPORT_MODE=private-fetch-v1` with
`MODULE_LAB_ISOLATED_GENERATOR` bound to a dedicated private service exposing
`fetch`. The existing trusted object/RPC mode remains the default when the
mode is absent. An unknown mode or missing binding refuses execution. There is
no provider, RPC, or shell fallback.

The service must compose its own `createModuleLabIsolatedGenerator` with
its independent pinned reader, owner-control/ledger bindings, approved local
adapter and signature trust anchor, then wrap it with
`createModuleLabPrivateEndpoint({generator, authorize})`. Route the private
service binding to that endpoint only; do not expose public routes or a
workers.dev address. The required `authorize(Request)` function must use
the independently authenticated transport/job authority and current
owner control. The URL and request digest are not authentication. Never
implement authorize as an unconditional true in operational composition.
The generator independently validates the signed plan and performs its
durable one-shot dispatch CAS after authorization.

Protocol: POST JSON to the fixed internal URL
`https://module-lab.internal/v1/generate`, maximum 5 MiB in either direction,
request SHA-256 correlated in the response header. Other paths, malformed
bodies, unauthorized callers and unconfirmed responses fail closed.
Admission is bounded at 15 seconds; the generation is additionally bounded
by the signed grant expiry (maximum 15 minutes). Caller abort is propagated
where the transport supports it. The coordinator independently polls STOP
and persists revocation if the response is unconfirmed; neither an abort
nor a timeout proves that a remote model stopped. No automatic replay.
No model output authorizes tests, activation or release.

This code does not configure a live service binding, owner authorizer, key,
local inference transport or flag. A qualification environment must exercise
the actual independently authenticated service binding, distinct stores,
signing trust, authorized MiMo adapter, STOP/deadline and late/missing receipt
conditions before the flags can be enabled in operation. The local Fetch
Request/Response and SQLite tests are not proof of those physical conditions.
