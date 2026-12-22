#!/usr/bin/env bash
# Shared read-only MAX2 qualification; run from the exact source checkout.
set -euo pipefail
SHA="${1:?expected source SHA required}"
[[ "$SHA" =~ ^[a-f0-9]{40}$ ]]
test "$(git rev-parse HEAD)" = "$SHA"
npm ci --ignore-scripts --no-audit --no-fund
# Qualify the autonomous learning loop without provider bypasses.
env -u MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS npm run test:max2:learning
env -u MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS node --test tests/gen2/max2-shared-checkpoint-lab.test.mjs tests/gen2/max2-mock-dispatch-lab.test.mjs tests/gen2/max2-bridge-handoff-contract-lab.test.mjs tests/gen2/max2-runtime-neuron-entry.test.mjs tests/gen2/max2-workdag-receipt-contract-lab.test.mjs tests/gen2/max2-mission-evidence-join-lab.test.mjs tests/gen2/max2-runtime-admission-preflight-lab.test.mjs tests/gen2/max2-worker-budget-cap-read.test.mjs tests/gen2/max2-runtime-binding-guard.test.mjs tests/gen2/max2-runtime-candidate-admission.test.mjs tests/gen2/max2-bounded-workdag-executor.test.mjs tests/gen2/max2-d1-workdag-cas-store.test.mjs tests/gen2/max2-runtime-lease-fence.test.mjs tests/gen2/max2-local-only-workdag.test.mjs tests/work-dag-resume.test.mjs tests/gen2/max2-local-only-contract.test.mjs tests/gen2/max2-provider-journal.test.mjs tests/gen2/max2-local-step.test.mjs tests/gen2/max2-local-teacher-review.test.mjs tests/gen2/periodic-atomic-dispatch-d1.test.mjs tests/gen2/max2-policy.test.mjs tests/gen2/max2-snapshot.test.mjs tests/gen2/max2-owner-cutover.test.mjs tests/gen2/max2-local-mentor.test.mjs tests/gen2/max2-one-click.test.mjs
env -u MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS node --test tests/max2-adaptive-model-selector.test.mjs tests/max2-coder-digest-isolation.test.mjs
env MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS=1 node --test tests/autonomy-api.test.mjs tests/autonomy-implementation-planner.test.mjs tests/runtime-teacher-bridge.test.mjs tests/public-teacher-work.test.mjs
env -u MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS node --test tests/gen2/max2-preteacher-admission.test.mjs tests/github-code-head-fallback.test.mjs tests/max2-cutover-readonly-evidence.test.mjs
# Compile only; never deploy, activate or claim live evidence.
test "$(git rev-parse HEAD)" = "$SHA"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
env -u MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS CI=true WRANGLER_SEND_METRICS=false CLOUDFLARE_API_TOKEN='' CLOUDFLARE_API_KEY='' CLOUDFLARE_ACCOUNT_ID='' \
  ./node_modules/.bin/wrangler deploy --dry-run --config wrangler.jsonc --outdir "$OUT" \
    --define "MEL_DEPLOYED_GIT_SHA:'${SHA}'"
test -n "$(find "$OUT" -type f -name '*.js' -print -quit)"
(cd "$OUT" && find . -type f -print0 | sort -z | xargs -0 sha256sum)
echo "MAX2_WORKER_DRY_RUN_OK source_sha=$SHA deployed=false live_proof=false"
