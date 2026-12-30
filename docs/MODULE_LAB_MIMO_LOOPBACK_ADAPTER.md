# Module Lab: local MiMo adapter (private Node process)

This is the concrete local inference adapter consumed by
`createModuleLabIsolatedGenerator({env,reader,generateLocal})` in
`src/modules/module-lab-isolated-generation.js`. It belongs **only** in the
independently administered laboratory Node process, after that service's
authenticated exact-plan admission and durable one-shot dispatch CAS. The
adapter is not itself an authorization gate. Do not mount it as a web endpoint,
invoke it from public chat, or run it on the owner's interactive Windows account.

Example composition (operator supplies the real independently configured
reader, store bindings, owner controls, authorization keys and private transport):

```js
import {createModuleLabMiMoLoopbackAdapter} from './module-lab-mimo-loopback.mjs';
import {createModuleLabIsolatedGenerator} from '../src/modules/module-lab-isolated-generation.js';
const generateLocal = createModuleLabMiMoLoopbackAdapter({env});
const generator = createModuleLabIsolatedGenerator({env,reader,generateLocal});
// expose ONLY through the existing authenticated private Module Lab endpoint
```

Required operator configuration in that isolated process (no values installed by
this code):

- `MODULE_LAB_MIMO_LOOPBACK_ENABLED=true`
- `MODULE_LAB_MIMO_MODEL_SHA256`: exactly 64 lowercase hex characters, the
  independently verified digest of `mimo-v2.6:9b-q4_K_M`.
- `MODULE_LAB_MIMO_LOOPBACK_PORT`: optional canonical decimal port, default
  11434. The daemon must be controlled by the same isolated laboratory
  operator; it must not be a cloud relay or proxy.

Direct Node HTTP to IPv4 127.0.0.1 only, no redirect, proxy, shell, fallback,
arbitrary model or URL, download or installation. GET /api/tags is performed
before and after the single POST /api/chat; exactly one matching tag and digest
are required. GET /api/status must explicitly report the boolean
`cloud.disabled === true` immediately before inference and after the final tag
check. Missing, malformed, false or changed status refuses the candidate;
there is no alternate route or retry. This observation is not an independent
network or billing attestation. The model must report the same tag, completed stop reason and
positive prompt/evaluation counts. This verifies consistency of the local
daemon's responses, not a cryptographic proof of the weights loaded.

The adapter recomputes Git blob SHA-1 for each exact admitted input, supplies
only the reviewed change and read-only test paths, asks for strict JSON file
replacements, then checks the exact change paths and order. The model cannot
claim test execution or activation. No file writes or tests are run here.
The prompt admission limit is deliberately conservative (8192 UTF-8 bytes
including messages); context 16384, max 4096 generated tokens. Oversized input
or truncated output is rejected rather than silently compacted. The grant's
deadline and abort signal are honored, additionally bounded by 5 minutes.
STOP destroys the local HTTP request/socket, but this alone cannot prove the
daemon physically ceased inference; a late/uncertain result is refused. No
retry within the adapter or alternate model. The outer one-shot ledger remains
responsible for revocation and prevention of replay.

## Evidence and remaining operational qualification

The dedicated tests use actual loopback TCP/HTTP, request bodies, cancellation,
deadline and close events with a controlled Ollama protocol fixture. The full
composition test also executes the actual signed-plan reservation, private Fetch
endpoint, SQLite one-shot dispatch CAS before the HTTP request, durable candidate
receipt, and duplicate refusal. No actual
Ollama inference, installed model, physical STOP, independent service account,
Cloudflare binding, or signature is asserted. Run real qualification only in
the separately approved laboratory: verify model pin and resource budget,
perform one signed grant using the actual local daemon, verify exact candidate
bytes and durable ledger, physically confirm STOP, and qualify independent
candidate/test evidence. Do not retry an ambiguous physical dispatch. No
production flag, route, installation or deployment is introduced here.
