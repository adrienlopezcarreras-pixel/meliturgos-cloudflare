# MAX2 local recovery — P0

## Acceptance checklist
- [ ] Measure effective model context and reserve output tokens; do not infer capacity from PC load.
- [ ] Split oversized approved plans into bounded, dependency-aware tasks; retrieve only relevant code excerpts.
- [ ] Preserve MAX2_ROADMAP_PLAN_CONTEXT guard; route overflow to bounded decomposition rather than repeating identical requests.
- [ ] Persist checkpoints, validated diffs and receipts; resume idempotently after interruptions.
- [ ] Detect repeated failures and switch strategy with bounded retry/backoff; honor owner stop.
- [ ] Validate GitHub response schema, distinguish transient/permanent failures, reconcile uncertain writes before replay.
- [ ] Require actual diff and correlated candidate SHA before claiming code written.
- [ ] Analyze technical receipts automatically within existing permissions, with secret redaction.
- [ ] Integrate with real MAX2 runtime and MEL CORE; no simulated success.
- [ ] Regression tests for 7B context overflow, repeated failures, restart, GitHub malformed responses, no-op packages, owner stop.
- [ ] Exact-head CI and runtime evidence before merge.

Related: #4398. Keep this branch independent of the activity-panel repair.

## MEL Windows-assisted GPT consultation
- [ ] MEL can use authorized Windows Companion UI control to open or select a GPT chat, submit a scoped technical question and capture the answer with provenance.
- [ ] Require explicit owner-enabled external consultation; never use GPT as a hidden fallback for MAX2 LOCAL_ONLY inference. Redact secrets and minimize shared code and data.
- [ ] Correlate question, answer, mission and candidate SHA; treat GPT advice as untrusted until locally verified. Prevent duplicate sends, respect owner stop and handle timeout or unavailable UI without claiming success.
- [ ] Test the actual Windows interaction and receipt path, including refusal, interruption and recovery.

### Automatic consultation trigger
- [ ] Whenever MEL identifies an unresolved question during an authorized mission, automatically initiate Windows-assisted GPT consultation without requiring a new manual instruction for each question, provided the owner has enabled this mode. This applies to planning, implementation, diagnosis, verification and follow-up questions, not just failures. Reuse an existing correlated answer for an identical question; queue distinct questions, honor stop and permission boundaries, and verify answers before acting. In LOCAL_ONLY mode, report consultation unavailable rather than bypass policy.

## Final integration evidence

- C45.1–C45.5 add a Companion `sovereignty.ai.context-preflight` action, Ollama `/api/show` and `/api/chat` template/model evidence, and an exact worker/D1 correlation path. The preflight call measures `prompt_eval_count` from the pinned chat template with `num_predict=0`; it does not infer exactness from PC CPU load or post-inference output alone.
- C45.1 also pins Ollama v0.40.25 and `LLAMA_CPP_VERSION`/`llama.cpp b13494`, applies Ollama's compatibility patch, and provides a Windows compile probe. It does not claim ABI or vocabulary-only qualification until the compiled executable is run against the production GGUF and DLL.
- C46/C47 keep terminal coder failures on a bounded, exact-received strategy: the runtime persists a redacted diagnostic, may enqueue an explicitly owner-authorized ChatGPT consultation, and may requeue with a different bounded strategy. It never replays an identical command or uses external advice as a hidden LOCAL_ONLY fallback.
- C48 exposes `max2_consultation_state` and `max2_consultation_queue` in mission activity; external consultation remains disabled until `MEL_MAX2_EXTERNAL_CONSULTATION_ENABLED=true` is owner-authorized.
- C45.6 preserves historical two-model fixtures and V8 single-coder fixtures; synthetic local replies now carry correlated context evidence rather than weakening context budgets.
- C45.7 requires one authorized Windows/Ollama execution on `qwen2.5-coder:7b` with the complete manifest digest and a real `context_length`/`prompt_eval_count` result. No physical qualification is claimed until that evidence is attached.
- C45–C48 add a fail-closed production integration/status surface; no module grants merge or deployment.
- C49 requires replaying this branch against the existing MAX2 runtime suite and checking PR #4398 compatibility.
- C50–C51 remain unverified until exact-head CI and an authorized Windows runtime qualification exist.
- C52 is not review-ready until those runtime and CI proofs are attached.
