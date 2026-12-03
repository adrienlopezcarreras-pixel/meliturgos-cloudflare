// Parse only evidence from a trusted relay job log supplied by the caller.
// This helper does not fetch logs, dispatch work, or mutate D1.
export function matchRelayAcceptance(candidate, logs, { repository, relayRunId, now = Date.now() } = {}) {
  if (!candidate?.id || !repository || !Number.isSafeInteger(relayRunId) || relayRunId <= 0 ||
      !Number.isFinite(candidate.claimed_at) || typeof logs !== 'string' || logs.length > 2000000) return null;
  const prefix = 'GITHUB_RELAY_ACCEPTANCE_EVIDENCE ';
  const matches = [];
  for (const line of logs.split(/\r?\n/)) {
    // GitHub's job log may prefix each output line with an ISO timestamp.
    const clean = line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+/, '');
    if (!clean.startsWith(prefix)) continue;
    let proof;
    try { proof = JSON.parse(clean.slice(prefix.length)); } catch { continue; }
    if (!proof || proof.job_id !== candidate.id) continue;
    const time = Date.parse(proof.dispatched_at);
    if (proof.repository !== repository || proof.relay_run_id !== relayRunId ||
        proof.workflow !== candidate.workflow || proof.ref !== candidate.ref ||
        proof.http_status !== 204 || !Number.isFinite(time) ||
        time < candidate.claimed_at || time > now) return null;
    matches.push({accepted:true,http_status:204,repository,workflow:candidate.workflow,
      ref:candidate.ref,relay_run_id:relayRunId,dispatched_at:proof.dispatched_at,
      transport:'github-actions-oidc-worker',recovered_from:'relay-job-log'});
  }
  // Reject ambiguous multiple acceptance records, even if identical.
  return matches.length === 1 ? matches[0] : null;
}

// Restrict log retrieval to completed canonical relay runs, never arbitrary workflows.
export function selectRelayLogRuns(runs, { repository, currentRunId, now = Date.now(), limit = 8 } = {}) {
  if (!Array.isArray(runs) || typeof repository !== 'string' || !repository) return [];
  const bound = Number.isSafeInteger(limit) ? Math.min(8, Math.max(0, limit)) : 8;
  const seen = new Set();
  return runs.filter(run => {
    const id = run?.id;
    const time = Date.parse(run?.created_at);
    if (!Number.isSafeInteger(id) || id <= 0 || id === currentRunId ||
        run.path !== '.github/workflows/github-action-relay.yml' ||
        run.head_branch !== 'main' || run.repository?.full_name !== repository ||
        run.head_repository?.full_name !== repository ||
        !['schedule','workflow_dispatch'].includes(run.event) ||
        run.status !== 'completed' || !Number.isFinite(time) || time > now ||
        now-time > 24*60*60*1000 || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).sort((a,b) => Date.parse(b.created_at)-Date.parse(a.created_at) || b.id-a.id)
    .slice(0,bound).map(run=>run.id);
}
