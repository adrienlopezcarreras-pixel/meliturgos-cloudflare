// Parse only evidence from a trusted relay job log supplied by the caller.
// This helper does not fetch logs, dispatch work, or mutate D1.
function inspectRelayAcceptance(candidate, logs, { repository, relayRunId, workerOrigin, now = Date.now() } = {}) {
  if (!candidate?.id || !repository || typeof workerOrigin !== 'string' || !workerOrigin || !Number.isSafeInteger(relayRunId) || relayRunId <= 0 ||
      !Number.isFinite(candidate.claimed_at) || typeof logs !== 'string' || logs.length > 2000000) return {ambiguous:true,match:null};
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
    if (proof.worker_origin !== workerOrigin || proof.repository !== repository || proof.relay_run_id !== relayRunId ||
        proof.workflow !== candidate.workflow || proof.ref !== candidate.ref ||
        proof.http_status !== 204 || !Number.isFinite(time) ||
        time < candidate.claimed_at || time > now) return {ambiguous:true,match:null};
    matches.push({accepted:true,http_status:204,repository,workflow:candidate.workflow,
      ref:candidate.ref,relay_run_id:relayRunId,dispatched_at:proof.dispatched_at,
      transport:'github-actions-oidc-worker',recovered_from:'relay-job-log'});
  }
  // Reject ambiguous multiple acceptance records, even if identical.
  return {ambiguous:matches.length>1,match:matches.length===1?matches[0]:null};
}

export function matchRelayAcceptance(candidate,logs,context) {
  return inspectRelayAcceptance(candidate,logs,context).match;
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

// Download one already-selected job log. Never forward the credential to storage.
// A single HTTPS redirect to GitHub's known log storage is permitted.
export async function downloadRelayJobLog({repository,jobId,token,fetchImpl=fetch}={}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '') ||
      !Number.isSafeInteger(jobId) || jobId<=0 || typeof token!=='string' || !token) return null;
  try {
    const signal=AbortSignal.timeout(20000);
    let response=await fetchImpl('https://api.github.com/repos/'+repository+'/actions/jobs/'+jobId+'/logs',{
      headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json','x-github-api-version':'2022-11-28'},
      redirect:'manual',signal
    });
    if ([301,302,303,307,308].includes(response.status)) {
      const location=new URL(response.headers.get('location') || '');
      if (location.protocol!=='https:' || location.username || location.password || location.port ||
          !(/^[a-z0-9-]+\.blob\.core\.windows\.net$/.test(location.hostname) ||
            location.hostname==='actions.githubusercontent.com' ||
            location.hostname.endsWith('.actions.githubusercontent.com'))) return null;
      response=await fetchImpl(location.href,{redirect:'error',signal});
    }
    if (response.status!==200 || !response.body) return null;
    const max=2000000;
    if (Number(response.headers.get('content-length'))>max) return null;
    const reader=response.body.getReader();
    const decoder=new TextDecoder('utf-8',{fatal:true});
    let size=0, logs='';
    try {
      while(true) {
        const {done,value}=await reader.read();
        if(done) break;
        size+=value.byteLength;
        if(size>max) return null;
        logs+=decoder.decode(value,{stream:true});
      }
      return logs+decoder.decode();
    } finally { await reader.cancel().catch(()=>{}); }
  } catch { return null; }
}

// Only the canonical relay job in the selected run may supply acceptance evidence.
export function selectRelayLogJob(jobs, runId) {
  if (!Array.isArray(jobs) || !Number.isSafeInteger(runId) || runId <= 0) return null;
  const matches = jobs.filter(job => job?.name === 'relay' && job.run_id === runId);
  if (matches.length !== 1) return null;
  const job = matches[0];
  if (!Number.isSafeInteger(job.id) || job.id <= 0 || job.status !== 'completed' ||
      !Array.isArray(job.steps)) return null;
  const steps = job.steps.filter(step => step?.name === 'Heartbeat, claim and dispatch queued GitHub actions');
  if (steps.length !== 1 || steps[0].status !== 'completed' ||
      !['success','failure','cancelled'].includes(steps[0].conclusion)) return null;
  return job.id;
}

// Assemble the recovery pipeline without any capability to re-dispatch a workflow.
// The caller provides authenticated repository reads and the existing result writer.
export async function reconcileRelayClaims({candidates,runs,repository,currentRunId,workerOrigin,token,readJobs,writeReceipt,fetchImpl=fetch,now=Date.now()}={}) {
  if (!Array.isArray(candidates) || !candidates.length) return {examined:0,recovered:0,unresolved:0};
  const claims=candidates.slice(0,50);
  const runIds=selectRelayLogRuns(runs,{repository,currentRunId,now});
  const evidence=[];
  let incomplete=false;
  for(const runId of runIds) {
    try {
      const jobId=selectRelayLogJob(await readJobs(runId),runId);
      if(!jobId) { incomplete=true; continue; }
      const logs=await downloadRelayJobLog({repository,jobId,token,fetchImpl});
      if(logs===null) { incomplete=true; continue; }
      evidence.push({runId,logs});
    } catch { incomplete=true; }
  }
  let recovered=0;
  // Do not write a receipt if any selected source could not be inspected.
  if(!incomplete) {
    for(const claim of claims) {
      const inspected=evidence.map(({runId,logs})=>inspectRelayAcceptance(claim,logs,{repository,relayRunId:runId,workerOrigin,now}));
      if(inspected.some(result=>result.ambiguous)) continue;
      const matches=inspected.map(result=>result.match).filter(Boolean);
      if(matches.length!==1) continue;
      try {
        const response=await writeReceipt({job_id:claim.id,status:'DISPATCHED',result:matches[0]});
        if(response?.ok===true && response.job?.id===claim.id && response.job?.status==='DISPATCHED') recovered++;
      } catch { /* Leave the claim unresolved; never re-dispatch. */ }
    }
  }
  return {examined:claims.length,recovered,unresolved:claims.length-recovered,incomplete};
}
