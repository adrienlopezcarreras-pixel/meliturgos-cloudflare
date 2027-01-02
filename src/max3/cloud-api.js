import { cloudBranches, matchesCloudRunner } from './cloud-runner.js';
import { authorizeGitHubActionsOidcRequest } from '../security/github-actions-oidc.js';
import { cloudStopReason, cloudStep } from './cloud.js';
import { cloudPlan } from './cloud-plan.js';

export async function cloudRequest(request, env) {
  const reply = (status, code=200) => Response.json(status,{status:code,headers:{'cache-control':'no-store'}});
  if (request.method !== 'POST') return reply({status:'DENIED'},405);
  const auth = await authorizeGitHubActionsOidcRequest(request,env,{
    allowedWorkflowBranches:cloudBranches,allowedWorkflows:['max3-cloud.yml'],allowedEvents:['schedule','workflow_dispatch'],
    audience:'mel-max3-cloud-v1',
  });
  const actor = auth.identity;
  if (!auth.ok || !matchesCloudRunner(actor, env.MEL_GITHUB_REPOSITORY))
    return reply({status:'DENIED'},403);
  const sha = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? MEL_DEPLOYED_GIT_SHA : env.MEL_DEPLOYED_GIT_SHA;
  const { getAutonomyControl, autonomyControlCasValues } = await import('../evolution/autonomy-control.js');
  const body = await request.json().catch(()=>null);
  let control = await getAutonomyControl(env.DB);
  if (actor.sha === sha && cloudStopReason(env,control,sha) === 'AWAITING_OWNER_LAUNCH' &&
      control.max_remembered && body?.action === 'claim') {
    if (!request.headers.get('x-mel-github-read-token'))
      return reply({status:'STOPPED',reason:'RELEASE_PROOF_REQUIRED'});
    const {continueAfterRelease} = await import('./release-continuity.js');
    const {getAutonomyLaunchReadiness} = await import('../evolution/launch-readiness.js');
    const {readMaintenanceFence} = await import('../maintenance/maintenance-gate.js');
    const {setAutonomyControl} = await import('../evolution/autonomy-control.js');
    const resume = await continueAfterRelease({env, control, sha,
      runId:typeof MEL_MAX3_RELEASE_RUN_ID === 'undefined' ? 0 : MEL_MAX3_RELEASE_RUN_ID,
      version:typeof MEL_MAX3_OWNER_GENERATION === 'undefined' ? 0 : MEL_MAX3_OWNER_GENERATION,
      token:request.headers.get('x-mel-github-read-token'), readFence:readMaintenanceFence,
      readiness:getAutonomyLaunchReadiness, save:setAutonomyControl, read:getAutonomyControl});
    if (!resume.control) return reply({status:'STOPPED',reason:resume.reason});
    control = resume.control;
  }
  const reason = cloudStopReason(env,control,sha);
  if (reason) return reply({status:'STOPPED',reason});
  if (actor.sha !== sha) return reply({status:'STOPPED',reason:'RUNNER_SHA_MISMATCH'});
  if (!body || (body.action !== 'claim' && body.version !== control.owner_control_version))
    return reply({status:'DENIED'},409);
  const plan=cloudPlan();
  const result = await cloudStep(env.DB,actor,{...body,version:control.owner_control_version},
    autonomyControlCasValues(control,{exact:true}),plan.map(t=>t.id),Date.now(),plan.filter(t=>t.canEdit).map(t=>t.id));
  return reply(result,result.status==='DENIED'?409:200);
}
