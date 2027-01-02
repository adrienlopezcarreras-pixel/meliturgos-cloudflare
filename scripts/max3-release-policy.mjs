import {readFileSync} from 'node:fs';
import {cloudEnabled} from '../src/max3/cloud.js';
import {releaseBranch} from '../src/max3/cloud-runner.js';
import {releaseHealthy} from '../src/max3/release-continuity.js';

const repository = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const candidate = 'candidate/mel-clean-autonomy';
const policyRef = 'release/mel-hardware-v0.1.0';
const controlUrl = 'https://meliturgos.adrien-lopezcarreras.workers.dev/api/gen2/autonomy/control?max3_cloud=1';
const exact = s => /^[0-9a-f]{40}$/.test(s || '');

export function policyContext(env) {
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === repository &&
    env.GITHUB_REF === 'refs/heads/main' && exact(env.GITHUB_SHA) && !!env.GH_TOKEN &&
    cloudEnabled(JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8')).vars);
}

async function currentControl(fetchImpl) {
  const response = await fetchImpl(controlUrl,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
  return response.ok ? response.json() : null;
}

export async function promotionReady(api, sha, fetchImpl=fetch) {
  if (!exact(sha)) return false;
  const c = await currentControl(fetchImpl);
  if (c?.ok !== true || c.cloud_ready !== true || c.paused !== false || c.max_autonomy !== true ||
      c.owner_stopped !== false || c.max_remembered !== true || c.repairing !== false ||
      c.repair_state_invalid !== false || !exact(c.launch_approved_sha) ||
      (c.deployed_sha && c.deployed_sha !== c.launch_approved_sha)) return false;
  if ((await api('/branches/'+candidate))?.commit?.sha !== sha) return false;
  const runs = await api('/actions/workflows/full-candidate-ci.yml/runs?head_sha='+sha+'&per_page=100');
  const run = runs?.workflow_runs?.find(r => r.head_branch === candidate);
  if (run?.status !== 'completed' || run.conclusion !== 'success' || run.head_sha !== sha ||
      run.head_repository?.full_name !== repository || run.path !== '.github/workflows/full-candidate-ci.yml' ||
      !['workflow_dispatch','push'].includes(run.event) || !Number.isSafeInteger(run.id)) return false;
  const page = await api('/actions/runs/'+run.id+'/jobs?per_page=100');
  return Array.isArray(page?.jobs) && page.total_count === page.jobs.length &&
    page.jobs.filter(j=>j.name==='full-suite' && j.status==='completed' && j.conclusion==='success').length === 1;
}

// A deployment can finish after main advanced. Keep the wake pointer on
// the verified *serving* commit, independent of the next promotion pointer.
export async function reconcileWake(api,token,fetchImpl=fetch) {
  const c = await currentControl(fetchImpl);
  const sha = c?.deployed_sha;
  if (c?.ok !== true || !exact(sha) || !c.release_run_id || c.owner_stopped !== false ||
      c.max_remembered !== true || c.repairing !== false || c.repair_state_invalid !== false) return;
  const pending = c.paused === true && c.source==='release-launch-bootstrap' &&
    c.reason==='NEW_RELEASE_AWAITING_OWNER_LAUNCH';
  if (!pending && !(c.cloud_ready===true && c.launch_approved_sha===sha)) return;
  const pointer = '/git/refs/heads/'+releaseBranch;
  const previous = (await api('/git/ref/heads/'+releaseBranch))?.object?.sha;
  if (!exact(previous) || (!pending && previous===sha)) return;
  if (!await releaseHealthy({runId:c.release_run_id,sha,token,fetchImpl,
      pausedAt:pending ? c.updated_at : null,checkPause:pending})) return;
  if (previous !== sha) {
    await api(pointer,{method:'PATCH',payload:{sha,force:false}});
    if ((await api('/git/ref/heads/'+releaseBranch))?.object?.sha !== sha) throw Error('MAX3_WAKE_POINTER_CHANGED');
  }
  if (!pending) return;
  const path = '/actions/workflows/max3-cloud.yml';
  const recent = await api(path+'/runs?per_page=30');
  if (!Array.isArray(recent?.workflow_runs) || recent.workflow_runs.some(r=>
    r.event!=='pull_request' && (r.status!=='completed' ||
    (r.head_sha===sha && Date.now()-Date.parse(r.created_at)<5*60000)))) return;
  const ref = (await api('/branches/main'))?.commit?.sha===sha ? 'main' : releaseBranch;
  await api(path+'/dispatches',{method:'POST',payload:{ref,inputs:{}}});
}

export async function verifyDispatch(env,fetchImpl=fetch) {
  if (!policyContext(env) || env.GITHUB_EVENT_NAME!=='workflow_dispatch' || env.EXPECTED_SHA!==env.GITHUB_SHA ||
      env.RELEASE_BRANCH!==policyRef || env.APPROVAL!=='AUTONOMOUS_POLICY' || env.AUTONOMOUS_DISPATCH!=='true')
    throw Error('INVALID_MAX3_AUTONOMOUS_DISPATCH');
  async function api(path) {
    const response=await fetchImpl('https://api.github.com/repos/'+repository+path,{
      redirect:'error',headers:{authorization:'Bearer '+env.GH_TOKEN},signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw Error('MAX3_RELEASE_READ_FAILED');
    return response.json();
  }
  for (const name of ['main',policyRef]) {
    const branch=await api('/branches/'+name);
    if (branch.protected!==true || branch.commit?.sha!==env.EXPECTED_SHA) throw Error('PROTECTED_RELEASE_SHA_CHANGED');
  }
  if (!await promotionReady(api,env.EXPECTED_SHA,fetchImpl)) throw Error('MAX3_PROMOTION_NOT_READY');
}
