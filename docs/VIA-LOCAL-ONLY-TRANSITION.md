# VIA — transition 3 missions : MEL & MAX / LOCAL_ONLY

Owner order 2026-12-08. Candidate contracts only. This file is a handoff for 01 VIA COMPANION, 02 VIA MEL & MAX, 03 VIA ONE and Suivi VIA SUPERVISION (exceptional assistance). No new supervisor, no new scheduler, no new permanent conversation.

## Boundaries
- SUPERVISION LITE owns its local registry, deterministic operations, intelligent relaunch, history/drafts, BACKUP/WATCHDOG and coordination. It must not depend on MAX2 cloud inference, D1, Codex or paid APIs to analyze conversations. Prefer the already installed local Ollama daemon at http://127.0.0.1:11434. Browser assistance only when authorized and within applicable limits; a substantive new response is required before another relaunch.
- MAX2 retains the canonical MEL mission, owner approval, maintenance and lease fences. Existing PC green mode selects LOCAL_ONLY; the signed Work-DAG pins this policy. No cloud fallback in this lane. Existing cloud-only services retain their separate controls.
- COMPANION owns Windows execution and resource admission. Strict inference requires the authenticated engine heartbeat local_only_ollama_contract=v1, explicit local compute consent and fresh telemetry. Older engines must be refused before enqueue, and again at claim. The candidate engine release is 1.5.42; coordinate the exact SHA/version before any publication.
- VIA ONE integrates the shared registry without a duplicate supervisor.

## Shared strict-local contract
- Ollama daemon status GET /api/status must return a real boolean cloud.disabled=true. Missing status, old daemon, malformed answer, unavailable local model, disabled consent or expired request => WAIT. Do not start installation, pull models, change profile or restart Ollama automatically.
- Cloud disable is configured by the owner using Ollama server.json disable_ollama_cloud=true or OLLAMA_NO_CLOUD=1 followed by restart. Reference: https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features
- For strictly local requests, use only installed, profile-compatible local models; reject remote_host/remote_model and cloud tags. For localhost HTTP refuse proxy/redirects. Returned result must prove backend=ollama-localhost, network_scope=localhost-only and ollama_cloud_disabled=true. This is daemon/device evidence, not independent network or billing proof.
- SUPERVISION LITE must additionally keep requests and journal on the owner's PC, CPU target 15% (not an exact utilization cap), GPU only with consent. It must retain deterministic actions when AI is unavailable, and queue AI-dependent tasks instead of falling back. Do not route the local supervisor through the Worker D1 queue just because MAX2 uses it.
- MAX2 records the command id, device, session and exact plan digest in the CAS Work-DAG before dispatch. If outcome is uncertain, observe the same command; never submit a new one. Recovery consumes one bounded tick. No provider invocation or activation is authorized by a preflight result.

## Qualification still required
CI on exact head; Windows installed version and daemon status proof; local inference with CPU/GPU telemetry; before/after neurons and bonus unchanged; no paid or remote AI transport; interruption/restart and duplicate prevention; explicit owner authorization; canonical GEN2-42 bridge claim/package, CI and completion evidence. Production deployment and merge remain blocked until the established approval process. The SUPERVISION LITE executable is developed in Suivi VIA SUPERVISION, not this PR. No chat delivery is asserted by committing this handoff.
