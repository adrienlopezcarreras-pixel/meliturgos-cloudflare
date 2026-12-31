import { authorizeGitHubActionsOidcRequest } from '../security/github-actions-oidc.js';
import { cloudReady, cloudStep } from './cloud.js';
import { cloudPlan } from './cloud-plan.js';

export async function cloudRequest(request, env) {
  const reply = (status, code=200) => Response.json(status,{status:code,headers:{'cache-control':'no-store'}});
  if (request.method !== 'POST') return reply({status:'DENIED'},405);
  const auth = await authorizeGitHubActionsOidcRequest(request,env,{
    allowedWorkflows:['max3-cloud.yml'],allowedEvents:['schedule','workflow_dispatch'],
    audience:'mel-max3-cloud-v1',
  });
  const actor = auth.identity;
  if (!auth.ok || actor.ref !== 'refs/heads/main' || !Number.isSafeInteger(actor.run_id) ||
      actor.run_id <= 0 || actor.repository !== env.MEL_GITHUB_REPOSITORY)
    return reply({status:'DENIED'},403);
  const sha = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? MEL_DEPLOYED_GIT_SHA : env.MEL_DEPLOYED_GIT_SHA;
  const { getAutonomyControl, autonomyControlCasValues } = await import('../evolution/autonomy-control.js');
  const control = await getAutonomyControl(env.DB);
  if (!cloudReady(env,control,sha) || actor.sha !== sha) return reply({status:'STOPPED'});
  const body = await request.json().catch(()=>null);
  if (!body || (body.action !== 'claim' && body.version !== control.owner_control_version))
    return reply({status:'DENIED'},409);
  const result = await cloudStep(env.DB,actor,{...body,version:control.owner_control_version},
    autonomyControlCasValues(control,{exact:true}),cloudPlan().map(t=>t.id));
  return reply(result,result.status==='DENIED'?409:200);
}
