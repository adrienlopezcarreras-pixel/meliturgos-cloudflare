import { readRepairGitHubJson } from './repair-github-json.js';
// Read-only verification of the *current* canonical release. The caller must
// authenticate GitHub OIDC before supplying its ephemeral read-only token.
const REPOSITORY = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
export const REPAIR_RELEASE_GATES = Object.freeze([
  'deploy',
  'full-autonomy-certification',
  'post-release-health-gate / resolve',
  'post-release-health-gate / platform / activate-and-prove',
  'post-release-health-gate / connections / production-proof',
  'post-release-health-gate / workers-ai-proof-refresh / refresh',
  'post-release-health-gate / summary',
]);
const OWNER_GRANT_STEP = 'Confirm native owner grant version ';
const OWNER_CALLBACK = 'owner-start-after-native-health';

async function verifyRelease({oidc, deployedSha, token, fetchImpl=fetch, ownerVersion}={}, ownerStart=false) {
  const denied=reason=>({ok:false,status:'REPAIR_RELEASE_HEALTH_UNPROVEN',reason});
  const identity=oidc?.identity;
  if(oidc?.ok!==true || identity?.ok!==true || identity.repository!==REPOSITORY || identity.sha!==deployedSha
      || !/^[a-f0-9]{40}$/.test(String(deployedSha||''))
      || !Number.isSafeInteger(identity.run_id) || identity.run_id<=0 || !token) return denied('IDENTITY_OR_TOKEN_INVALID');
  if(ownerStart && (!Number.isSafeInteger(ownerVersion) || ownerVersion<=0 ||
      identity.event_name!=='workflow_dispatch' || identity.actor!==REPOSITORY.split('/')[0]))
    return denied('OWNER_IDENTITY_OR_VERSION_INVALID');
  const read=async (suffix,stage)=>{
    const result=await readRepairGitHubJson(`actions/runs/${identity.run_id}${suffix}`,{token,fetchImpl});
    if(!result.ok)throw new Error(`${stage}_${result.code}`);
    return result.data;
  };
  try {
    const run=await read('','RUN');
    if(run.id!==identity.run_id || run.head_sha!==deployedSha || run.repository?.full_name!==REPOSITORY
        || run.path!=='.github/workflows/deploy-cloudflare-release.yml'
        || !['push','workflow_dispatch'].includes(run.event)) return denied('RUN_METADATA_MISMATCH');
    if(ownerStart && (run.event!=='workflow_dispatch' || run.actor?.login!==identity.actor))
      return denied('OWNER_RUN_MISMATCH');
    const page=await read('/jobs?per_page=100','JOBS');
    const jobs=page.jobs;
    if(!Array.isArray(jobs) || page.total_count!==jobs.length) return denied('JOBS_INCOMPLETE');
    const gates=ownerStart?REPAIR_RELEASE_GATES.filter(name=>name!=='full-autonomy-certification'):REPAIR_RELEASE_GATES;
    if(!gates.every(name=>jobs.filter(job=>job.name===name && job.status==='completed' && job.conclusion==='success').length===1)) return denied('HEALTH_GATE_NOT_SUCCESSFUL');
    if(ownerStart){
      const deploy=jobs.find(job=>job.name==='deploy');
      const grants=deploy?.steps?.filter(step=>step.name===OWNER_GRANT_STEP+ownerVersion &&
        step.status==='completed' && step.conclusion==='success');
      const certifications=jobs.filter(job=>job.name==='full-autonomy-certification');
      const callbacks=jobs.filter(job=>job.name===OWNER_CALLBACK);
      if(grants?.length!==1 || certifications.length!==1 || certifications[0].status!=='completed' ||
          certifications[0].conclusion!=='skipped' || callbacks.length!==1 || callbacks[0].status!=='in_progress')
        return denied('OWNER_GRANT_UNPROVEN');
    }
    const current=ownerStart?OWNER_CALLBACK:'resume-verified-repair';
    const other=ownerStart?'resume-verified-repair':OWNER_CALLBACK;
    const pending=['queued','waiting','pending','requested'];
    const counterparts=jobs.filter(job=>job.name===other);
    if(counterparts.length>1 || (ownerStart && counterparts.length!==1) ||
       counterparts.some(job=>!pending.includes(job.status) && !(job.status==='completed' && job.conclusion==='skipped')))
      return denied('OTHER_JOB_NOT_SUCCESSFUL');
    if(jobs.some(job=>job.name!==current &&
      !(job.name===other && pending.includes(job.status)) &&
      (job.status!=='completed' || !['success','skipped'].includes(job.conclusion))))return denied('OTHER_JOB_NOT_SUCCESSFUL');
    return {ok:true,status:ownerStart?'OWNER_RELEASE_NATIVE_HEALTH_VERIFIED':'REPAIR_RELEASE_HEALTH_VERIFIED',run_id:run.id,sha:deployedSha};
  }catch(error){
    const code=String(error?.message||'');
    return denied(/^(RUN|JOBS)_(FETCH_FAILED|JSON_INVALID|HTTP_[0-9]{1,3})$/.test(code) ? code : 'GITHUB_READ_UNAVAILABLE');
  }
}

export async function verifyRepairRelease(options={}) {
  return verifyRelease(options);
}

export async function verifyNativeOwnerRelease(options={}) {
  return verifyRelease(options,true);
}
