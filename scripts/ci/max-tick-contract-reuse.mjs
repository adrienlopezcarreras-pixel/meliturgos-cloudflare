import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPO = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const WORKFLOW = '.github/workflows/gen2-42-runtime-tick.yml';
const SHA40 = /^[0-9a-f]{40}$/i;
const REQUIRED_STEPS = ['Install exact lockfile', 'Syntax gate', 'Dev Bridge and bootstrap runtime contracts'];

// Reuse only an actual, successful test execution at the exact immutable SHA.
// A job that itself reused a proof has skipped steps and cannot vouch for it.
// Never infer proof from a green workflow, a previous SHA or a cache hit.
export async function findContractProof({ env = process.env, fetchImpl = fetch } = {}) {
  const miss = reason => ({ reuse: false, reason });
  if (env.GITHUB_REPOSITORY !== REPO || env.GITHUB_REF !== 'refs/heads/main' ||
      env.GITHUB_REF_PROTECTED !== 'true' || !SHA40.test(env.GITHUB_SHA || '') ||
      !['workflow_dispatch', 'schedule'].includes(env.GITHUB_EVENT_NAME) ||
      !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID || '')) return miss('UNTRUSTED_OR_NON_MAIN_REF');
  if (!env.GH_TOKEN) return miss('NO_READ_TOKEN');
  const headers = { Authorization: 'Bearer ' + env.GH_TOKEN, Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28' };
  const get = async route => {
    const response = await fetchImpl('https://api.github.com/repos/' + REPO + route,
      { headers, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('PROOF_READ_FAILED');
    return response.json();
  };
  try {
    const query = '/actions/workflows/gen2-42-runtime-tick.yml/runs?branch=main&head_sha=' + env.GITHUB_SHA + '&per_page=30';
    const runs = (await get(query))?.workflow_runs;
    if (!Array.isArray(runs)) return miss('INVALID_RUN_LIST');
    const candidates = runs.filter(r => Number.isSafeInteger(r.id) && String(r.id) !== env.GITHUB_RUN_ID &&
      r.head_sha === env.GITHUB_SHA && r.head_branch === 'main' && r.path === WORKFLOW &&
      r.repository?.full_name === REPO && r.head_repository?.full_name === REPO &&
      ['workflow_dispatch', 'schedule'].includes(r.event));
    // Bound the API work; if no original proof is visible, run tests normally.
    for (const run of candidates.slice(0, 5)) {
      const jobs = (await get('/actions/runs/' + run.id + '/jobs?filter=latest&per_page=100'))?.jobs;
      if (!Array.isArray(jobs)) continue;
      const job = jobs.find(j => j.name === 'contract' && j.head_sha === env.GITHUB_SHA &&
        j.status === 'completed' && j.conclusion === 'success' && Number.isSafeInteger(j.id) &&
        REQUIRED_STEPS.every(name => j.steps?.some(s => s.name === name &&
          s.status === 'completed' && s.conclusion === 'success')));
      if (job) return { reuse: true, reason: 'EXACT_SHA_CONTRACT_PROOF', run_id: run.id, job_id: job.id };
    }
    return miss('NO_ORIGINAL_EXACT_SHA_PROOF');
  } catch {
    return miss('PROOF_LOOKUP_UNAVAILABLE');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await findContractProof();
  console.log(JSON.stringify(result));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'reuse=' + result.reuse + '\n');
}
