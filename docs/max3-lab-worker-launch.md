# MAX3 isolated one-shot command worker

This is a pre-release launch contract, not evidence of physical qualification or a deployment command.

## Separation and preconditions

The Companion laboratory SID, the worker SID and ordinary production SID must be distinct standard-user identities. The owner approval and release signing keys remain separate from both. The worker must already have an independently ACL-qualified private NTFS root `%LOCALAPPDATA%\MEL-Max3-Lab\worker`; the launcher refuses missing or ambiguous files and does not create accounts, permissions, a command database, keys, or a startup task.

Expected worker files:

- `max3-lab-command.sqlite`: exact previously provisioned command database, including the canonical pending assignment, consent, and owner release fence. The database is not a copy of production.
- `launch-manifest.json`: public UTF-8 bytes, independently pinned by SHA-256. Schema `mel.max3.lab-worker-launch.v1`, exactly `schema`, `binding`, `databasePath`, `approval`, `ownerPublicKeyPem`, `supervisorPublicKeyPem`. The two public SPKI pins are independent inputs, not chosen from the manifest. The Ed25519 approval is the existing exact, bounded one-mission approval contract.
- `worker-transport-key.dpapi`: only the DPAPI ciphertext of the 32-byte transport key under the worker's CurrentUser identity. Entropy is SHA-256 of UTF-8 `mel.max3.lab-worker-transport/v1|<worker SID>|<native scope SHA-256>`. The plaintext digest must match the signed approval. A secure, separately qualified enrollment must supply the same transport key to the lab engine bootstrap; do not copy private keys or use a production token.
- `code-inventory.json`: public UTF-8 inventory, independently SHA-256 pinned. Schema `mel.max3.lab-worker-code.v1`; `files` is an array of objects with `path` (relative slash-separated canonical path) and lowercase `sha256`. Include the exact runtime code tree and dependencies, including `package.json` and `scripts/max3-lab-command-worker.mjs`. No aliases or extra files. Source/package provenance and independent pin distribution remain release gates.
- `code\`: the inventoried runtime and dependencies. `tmp\`: worker-private temporary directory.

The Windows launcher is `scripts/max3-lab-start-worker.ps1`. Its explicit inputs are the three SIDs and five independently obtained SHA-256 pins: launch manifest, owner public key, supervisor public key, Node binary, and code inventory. The launcher checks the current Windows SID and administrator group, private ACLs, regular single-link files through opened handles, pins and inventory, and awaits the exact native named pipe without connecting. It passes the manifest and DPAPI-unwrapped key only by redirected stdin to the exact pinned system Node executable. The environment is reset. It does not expose a credential in command arguments or logs. Any failure terminates the owned worker and refuses automatic replay.

The Companion supervisor uses its separate reserved one-shot entry. The worker performs the real native proof and verifies the owner signature, consumes the approval in the command DB, and opens only the fixed loopback listener. A pipe's availability is not authorization. Consent, source, model and STOP remain enforced on every request. One approval is never reused.

## Evidence and limits

The Node worker exits successfully only after its listener stops and a fresh DB handle confirms the exact command, consumed approval, plan hash, result proof and deadline. It emits only a `mel.max3.lab-worker-database-receipt.v1` with identifiers, hashes, status and time; not the model output or key. This proves an observed committed database result, **not** by itself a successful delivery to the engine, native stop, physical independence or local inference.

A successful physical qualification additionally needs the same source/package pins, independent owner action and key custody, the actual engine receipt and confirmed native process/job termination, local journal state, real MiMo inference, and the prescribed STOP/recovery tests. The hosted worker fixtures use disposable identities and synthetic inference. The new launcher neither installs nor provisions the required accounts or credentials.


The hosted Windows positive-engine fixture is separate from physical qualification. It requires the staged distributed PowerShell script to exit successfully in the native job, the CNG supervisor to confirm termination, and the engine's encrypted intent and result journal to be reconciled. The disposable worker uses an ephemeral owner approval with explicitly synthetic test credentials, starts a loopback-only fake Ollama endpoint, checks exactly one chat and the exact local model/digest in the real SQLite result, and requires native listener shutdown before the independent worker receipt. Both fixture markers are mandatory. The fixture does not install a model, download weights, use a real owner key, or prove physical inference, installation or deployment.


## Fresh native resource evidence

The native supervisor's first challenge still uses the original 64-byte scope/nonce request and 384-byte RSA proof. An explicit acknowledgement byte 7 requests a separate 24-byte little-endian resource sample followed by a 384-byte RSA signature, domain-separated from the ordinary admission confirmation (acknowledgement 6). The signed sample contains the observation timestamp, measured CPU permille, physical free RAM in MiB, and AC-line state; the remaining bytes must be zero. CPU is measured over a bounded 150 ms interval and unknown memory/power status fails closed. The worker verifies scope, nonce, RSA public pin, exact length, reserved bytes and freshness. A lost or invalid sample cannot authorize an operation.

Only the native listener uses that proof to refresh the isolated device's measured telemetry and engine-liveness fields on readiness, claim and running control. Its database update is fenced by existing consent, the exact approved plan and command, absence of another running laboratory command and the original STOP/revocation gate. The full canonical command authority still applies afterwards. The lab worker does not infer a production job count or GPU capacity; GPU is unavailable and the laboratory count derives only from the isolated DB. No HTTP body may elevate compute consent, profile or resource measurements. A CPU threshold or battery refusal is not an invitation to reduce the gate.

For a real installed model the selected profile must fit its exact declared model size, and the engine also requires the reported model size plus a 1024 MiB reserve in physical free RAM. A synthetic fixture model size proves only the software path. The current physical preflight must be repeated before a mission; free memory and owner permission can change. Run-once exit classes 21–27 and 29 report only a bounded failure category (startup, journal, readiness, transport, command, receipt, compute or unknown), never arbitrary exception text.
