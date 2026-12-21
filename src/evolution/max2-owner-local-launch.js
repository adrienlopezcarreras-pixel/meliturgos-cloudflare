import {candidateMode,QUALIFICATION_CONFIRM} from './max2-candidate-qualification.js';
// A manual owner dispatch is a single new launch decision for an observed
// technical post-release pause. A release, cron or chat can never mint one.
import {authorizeGitHubActionsOidcRequest} from '../security/github-actions-oidc.js';

export async function signedLocalLaunch(request,env,deployed){
  if (request.method!=='POST'||env.MEL_AUTONOMY_ENGINE!=='MAX2_ONLY'||
      env.MEL_RUNTIME_ENV==='preview'||env.MEL_PREVIEW_ISOLATED==='true'||!env.DB?.prepare||
      !/^[a-f0-9]{40}$/.test(deployed)||!request.headers.has('x-mel-github-oidc')) return null;
  const input=await request.json().catch(()=>null);
  const delivery=input?.confirm==='DELIVER_LOCAL_MAX2';
  const prepare=delivery||input?.confirm===QUALIFICATION_CONFIRM;
  if (!input||input.sha!==deployed||(prepare?!candidateMode(env):input.confirm!=='START_LOCAL_MAX2')||
      ![input.owner_version,input.revision].every(n=>Number.isSafeInteger(n)&&n>0)||
      Object.keys(input).sort().join(',')!=='confirm,owner_version,revision,sha')return null;
  const audience=[delivery?'mel-max2-owner-delivery':prepare?'mel-max2-owner-package':'mel-max2-owner-local',deployed,input.owner_version,input.revision].join('.');
  const {ok,identity:id}=await authorizeGitHubActionsOidcRequest(request,env,{
    audience,requireOwnerDispatch:true,allowedWorkflows:['max2-owner-local-launch.yml'],allowedEvents:['workflow_dispatch'],
  });
  if (!ok||id.actor!==id.repository.split('/')[0]||id.ref!=='refs/heads/main'||
      id.sha!==deployed||
      !Number.isSafeInteger(id.run_id)||id.run_id<=0) return null;
  return {sha:deployed,run:id.run_id,prepare,...(delivery?{delivery:true}:{}),body:{enabled:true,max2_one_click:true,
    max2_observed_control_version:input.owner_version,max2_observed_control_revision:input.revision}};
}
