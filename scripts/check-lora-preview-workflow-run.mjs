#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const EXPECTED_PREVIEW_BRANCH = 'candidate/mel-clean-autonomy';
const REPOSITORY = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const WORKFLOW = 'deploy-candidate-preview';

function isPreviewRun(run, sha) {
  return Number.isSafeInteger(run?.id) && run.id > 0
    && run.repository?.full_name === REPOSITORY
    && run.head_repository?.full_name === REPOSITORY
    && run.name === WORKFLOW
    && run.path === `.github/workflows/${WORKFLOW}.yml`
    && run.head_sha === sha
    && run.head_branch === EXPECTED_PREVIEW_BRANCH
    && (run.event === 'push' || run.event === 'workflow_dispatch')
    && (run.display_title === WORKFLOW ||
      (run.event === 'workflow_dispatch' && run.display_title === 'preview-registry-maintenance'))
    && typeof run.status === 'string' && run.status.length > 0
    && (run.status === 'completed'
      ? typeof run.conclusion === 'string' && run.conclusion.length > 0
      : run.conclusion === null)
    && typeof run.updated_at === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(run.updated_at)
    && Number.isFinite(Date.parse(run.updated_at));
}

// A deployed exact SHA is not a sufficient proof: the same deployment can
// fail its isolated D1/ShardVault/autonomy validation after Worker upload.
export function assessLoraPreviewWorkflowRun(body, expectedSha) {
  const sha = typeof expectedSha === 'string' ? expectedSha.toLowerCase() : '';
  if (!/^[0-9a-f]{40}$/.test(sha)) return { ok: false, code: 'LORA_PREVIEW_EXPECTED_SHA_INVALID' };
  // The API request is scoped to the workflow, branch and SHA. Never discard an
  // unexpected row or use a partial page to fall back to an older success.
  const invalid = { ok: false, code: 'LORA_PREVIEW_WORKFLOW_EVIDENCE_INVALID' };
  const runs = body?.workflow_runs;
  if (!Array.isArray(runs) || body.total_count !== runs.length ||
      !runs.every(run => isPreviewRun(run, sha)) ||
      new Set(runs.map(run => run.id)).size !== runs.length) return invalid;
  if (!runs.length) return { ok: false, code: 'LORA_PREVIEW_WORKFLOW_NOT_FOUND' };
  const latest = runs.reduce((a, b) => a.id > b.id ? a : b);
  // Registry maintenance skips the checks required by the collector.
  if (latest.display_title !== WORKFLOW) return invalid;
  if (latest.status === 'completed' && latest.conclusion !== 'success') {
    // Failure, cancellation and timed-out runs are terminal for this exact
    // run/SHA. Waiting for 43 minutes cannot turn them into proof of success.
    // Keep the outcome bounded; never echo workflow log contents.
    return { ok: false, code: 'LORA_PREVIEW_WORKFLOW_TERMINAL_FAILURE', run_id: latest.id };
  }
  const pending = runs.find(run => run.status !== 'completed');
  if (pending) {
    return { ok: false, code: 'LORA_PREVIEW_WORKFLOW_NOT_SUCCESSFUL', run_id: pending.id };
  }
  // A re-run retains its original ID. Conflicting or tied completion order
  // cannot establish which validation belongs to the current deployment.
  if (runs.some(run => run !== latest && Date.parse(run.updated_at) >= Date.parse(latest.updated_at))) return invalid;
  return { ok: true, code: 'LORA_PREVIEW_WORKFLOW_SUCCESS_VERIFIED', run_id: latest.id, sha };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const body = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const result = assessLoraPreviewWorkflowRun(body, process.argv[3]);
    // Only non-sensitive verdict metadata; never print API response body.
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 2;
  } catch {
    // Both gates consume stdout as JSON, including when GitHub returned a
    // truncated response. Keep the verdict readable without exposing the body.
    console.log(JSON.stringify({ ok: false, code: 'LORA_PREVIEW_WORKFLOW_PROOF_READ_FAILED' }));
    process.exitCode = 2;
  }
}
