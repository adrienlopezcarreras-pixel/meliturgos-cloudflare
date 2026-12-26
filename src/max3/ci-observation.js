// Read-only, independent GitHub observation. Never publishes a ref, starts a
// workflow, declares physical qualification, or grants permission to run.
import { auditContractForTask, auditProposalMatches } from './audit-edit-contracts.js';

const shaPattern=/^[a-f0-9]{40}$/;
const wait=code=>({status:code,verified:false});
const fail=code=>{throw Object.assign(Error(code),{code});};
const positiveId=value=>Number.isSafeInteger(value)&&value>0;

export function parseMax3CiPolicy(raw) {
  try {
    const list=JSON.parse(raw);
    if(!Array.isArray(list)||list.length<2||list.length>10||
       list.some(r=>!r||Object.keys(r).sort().join(',')!=='job,step,workflow_id'||
         !positiveId(r.workflow_id)||typeof r.job!=='string'||!r.job.trim()||r.job.length>150||
         typeof r.step!=='string'||!r.step.trim()||r.step.length>150)||
       new Set(list.map(r=>r.workflow_id)).size!==list.length) return null;
    return list;
  } catch{return null;}
}

// A green attempt is historical evidence, not the current state forever.
// Persist a failed or unavailable re-observation only under live authority,
// and retain the last successful observation separately without promoting it.
export function reconcileMax3CiObservation({observed,proof,repository,policy,previous,lastVerified,at=Date.now()}) {
  if(observed?.status==='MAX3_CI_AUTHORITY_REQUIRED')return null;
  const required=parseMax3CiPolicy(JSON.stringify(policy));
  // Historical greens are meaningful only for the current qualification contract.
  const matchesPolicy=workflows=>required!==null&&workflows.length===required.length&&
    required.every(rule=>workflows.some(w=>w.workflow_id===rule.workflow_id&&
      w.job===rule.job&&w.step===rule.step));
  // Both incoming successful observations and persisted historical greens
  // must be complete, receipt-bound evidence. A bare verified boolean is
  // neither a workflow attestation nor permission to complete a mission.
  const sameReceipt=value=>value?.verified===true&&value.status==='MAX3_CI_OBSERVED'&&
    value.repository===repository&&value.commit_sha===proof.commit_sha&&value.base_sha===proof.base_sha&&
    value.roadmap_id===proof.roadmap_id&&value.command_id===proof.command_id&&
    positiveId(value.observed_at)&&value.github_signature_verified===true&&
    value.signer_fingerprint_independently_verified===false&&
    value.physical_qualification_verified===false&&value.mission_completed===false&&
    Array.isArray(value.workflows)&&value.workflows.length>=2&&value.workflows.length<=10&&
    value.workflows.every(w=>w&&positiveId(w.workflow_id)&&positiveId(w.run_id)&&
      positiveId(w.run_attempt)&&positiveId(w.job_id)&&typeof w.job==='string'&&
      w.job.trim().length>0&&w.job.length<=150&&typeof w.step==='string'&&
      w.step.trim().length>0&&w.step.length<=150)&&
    ['workflow_id','run_id','job_id'].every(key=>new Set(value.workflows.map(w=>w[key])).size===value.workflows.length)&&
    matchesPolicy(value.workflows);
  const current=sameReceipt(observed)?observed:{
    status:observed?.verified===false&&/^MAX3_CI_[A-Z_]+$/.test(observed.status||'')&&
      observed.status!=='MAX3_CI_OBSERVED'?observed.status:'MAX3_CI_OBSERVATION_INVALID',
    verified:false,repository,commit_sha:proof.commit_sha,
    base_sha:proof.base_sha,roadmap_id:proof.roadmap_id,command_id:proof.command_id,
    observed_at:at,physical_qualification_verified:false,mission_completed:false,
  };
  const equivalent=(a,b)=>a&&b&&JSON.stringify({...a,observed_at:undefined})===JSON.stringify({...b,observed_at:undefined});
  const latest=equivalent(previous,current)&&positiveId(previous.observed_at)?previous:current;
  // Migrate old records with only max3_ci_observation, but never borrow
  // a green observation from another command/commit.
  const historical=latest.verified===true?latest:
    sameReceipt(previous)?previous:sameReceipt(lastVerified)?lastVerified:null;
  return {current:latest,lastVerified:historical,
    changed:latest!==previous||JSON.stringify(lastVerified??null)!==JSON.stringify(historical)};
}

export async function inspectMax3GitHubCI({repository,task,proposal,proof,policy,token,fetchImpl=fetch,
  checkAuthority=async()=>false}={}) {
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository||'')||
     !parseMax3CiPolicy(JSON.stringify(policy))||typeof token!=='string'||!token.trim())return wait('MAX3_CI_POLICY_REQUIRED');
  const contract=auditContractForTask(task);
  if(!await auditProposalMatches(contract,proposal)||!shaPattern.test(proof?.commit_sha||'')||
    !shaPattern.test(proof?.base_sha||'')||proof.commit_sha===proof.base_sha||
    proof.base_sha!==proposal.base_sha||proof.worker_sha!==proposal.worker_sha||
    proof.roadmap_id!==contract.roadmapId||proof.path!==contract.path||
    proof.signature_verified!==true||JSON.stringify(proof.tests)!==JSON.stringify(contract.tests))
    return wait('MAX3_CI_RECEIPT_INVALID');
  const repoMatches=row=>row?.full_name===repository;
  const get=async path=>{
    if(await checkAuthority()!==true)fail('MAX3_CI_AUTHORITY_REQUIRED');
    const res=await fetchImpl('https://api.github.com/repos/'+repository+'/'+path,{
      method:'GET',redirect:'manual',signal:AbortSignal.timeout(10_000),
      headers:{accept:'application/vnd.github+json','x-github-api-version':'2022-11-28',
        authorization:'Bearer '+token,'user-agent':'mel-max3-ci-observer'}});
    if(res.status===404)fail('MAX3_CI_REMOTE_UNAVAILABLE');
    if(!res.ok||res.redirected)fail('MAX3_CI_REMOTE_UNAVAILABLE');
    const reader=res.body?.getReader();
    if(!reader)fail('MAX3_CI_REMOTE_UNAVAILABLE');
    const decoder=new TextDecoder('utf-8',{fatal:true});
    let size=0,text='';
    try {
      while(true) {
        const {done,value}=await reader.read();if(done)break;
        size+=value.byteLength;
        if(size>1_500_000){await reader.cancel();fail('MAX3_CI_REMOTE_UNAVAILABLE');}
        text+=decoder.decode(value,{stream:true});
      }
      return JSON.parse(text+decoder.decode());
    } finally {reader.releaseLock();}
  };
  const readFile=async ref=>{
    const f=await get('contents/'+contract.path+'?ref='+ref);
    if(f.type!=='file'||f.path!==contract.path||f.encoding!=='base64'||
      !shaPattern.test(f.sha||'')||typeof f.content!=='string'||!Number.isSafeInteger(f.size)||f.size>180_000)
      fail('MAX3_CI_COMMIT_MISMATCH');
    const bytes=Uint8Array.from(atob(f.content.replace(/\s/g,'')),c=>c.charCodeAt(0));
    if(bytes.length!==f.size)fail('MAX3_CI_COMMIT_MISMATCH');
    return {sha:f.sha,text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)};
  };
  try {
    const commit=await get('commits/'+proof.commit_sha+'?per_page=100');
    const files=commit.files;
    if(commit.sha!==proof.commit_sha||commit.parents?.length!==1||commit.parents[0].sha!==proof.base_sha||
       commit.commit?.verification?.verified!==true||commit.commit?.verification?.reason!=='valid'||
       commit.commit?.message?.trimEnd()!==contract.commitTitle+'\n\nCo-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>'||
       !Array.isArray(files)||files.length!==1||files[0].filename!==contract.path||
       files[0].status!=='modified'||!shaPattern.test(files[0].sha||''))
      return wait('MAX3_CI_COMMIT_MISMATCH');
    const original=await readFile(proof.base_sha),edited=await readFile(proof.commit_sha);
    if(original.text.split(contract.before).length!==2||edited.sha!==files[0].sha||
       edited.text!==original.text.replace(contract.before,proposal.after))
      return wait('MAX3_CI_COMMIT_MISMATCH');
    const query='actions/runs?head_sha='+proof.commit_sha+'&per_page=100';
    const list=await get(query);
    if(!Array.isArray(list.workflow_runs)||list.total_count!==list.workflow_runs.length||list.total_count>100)
      return wait('MAX3_CI_RUNS_INCOMPLETE');
    if(list.workflow_runs.some(r=>!r||!positiveId(r.id))||
       new Set(list.workflow_runs.map(r=>r.id)).size!==list.workflow_runs.length)
      return wait('MAX3_CI_RUN_IDENTITY_INVALID');
    // Preserve every identity field used to qualify an attempt, not only
    // mutable status fields. The listing order itself is not evidence.
    const snapshot=runs=>runs.map(r=>JSON.stringify([r.id,r.workflow_id,r.run_attempt,
      r.head_sha,r.repository?.full_name,r.head_repository?.full_name,r.event,r.status,r.conclusion])).sort();
    const observations=[];
    for(const required of policy) {
      // Never use a stale successful run when a newer one is queued/failed.
      const candidates=list.workflow_runs.filter(r=>r.workflow_id===required.workflow_id);
      if(!candidates.length)return wait('MAX3_CI_RUN_MISSING');
      if(candidates.some(r=>!positiveId(r.id)||!positiveId(r.run_attempt)||r.head_sha!==proof.commit_sha||
          !repoMatches(r.repository)||!repoMatches(r.head_repository)||!['push','pull_request'].includes(r.event)))
        return wait('MAX3_CI_RUN_IDENTITY_INVALID');
      candidates.sort((a,b)=>b.id-a.id||b.run_attempt-a.run_attempt);
      const run=candidates[0];
      if(run.status!=='completed'||run.conclusion!=='success')return wait('MAX3_CI_RUN_NOT_SUCCESSFUL');
      const jobs=await get('actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
      if(!Array.isArray(jobs.jobs)||jobs.total_count!==jobs.jobs.length||jobs.total_count>100)
        return wait('MAX3_CI_JOBS_INCOMPLETE');
      const selected=jobs.jobs.filter(j=>j.name===required.job);
      const job=selected[0];
      const steps=job?.steps?.filter(s=>s.name===required.step);
      if(selected.length!==1||!positiveId(job.id)||observations.some(o=>o.job_id===job.id)||job.run_id!==run.id||
         job.head_sha!==proof.commit_sha||job.status!=='completed'||job.conclusion!=='success'||
         steps?.length!==1||steps[0].status!=='completed'||steps[0].conclusion!=='success')
        return wait('MAX3_CI_TEST_STEP_NOT_SUCCESSFUL');
      observations.push({workflow_id:required.workflow_id,run_id:run.id,run_attempt:run.run_attempt,
        job_id:job.id,job:required.job,step:required.step});
    }
    // A rerun can replace a result while fetching jobs. Re-read the run list
    // and refuse a different attempt or changed status.
    const recheck=await get(query);
    if(!Array.isArray(recheck.workflow_runs)||recheck.workflow_runs.some(r=>!r)||
       recheck.workflow_runs.length!==list.workflow_runs.length||
       JSON.stringify(snapshot(recheck.workflow_runs))!==JSON.stringify(snapshot(list.workflow_runs))||
       recheck.total_count!==list.total_count)return wait('MAX3_CI_RUNS_CHANGED');
    if(await checkAuthority()!==true)return wait('MAX3_CI_AUTHORITY_REQUIRED');
    return {status:'MAX3_CI_OBSERVED',verified:true,repository,commit_sha:proof.commit_sha,
      base_sha:proof.base_sha,roadmap_id:proof.roadmap_id,command_id:proof.command_id,
      observed_at:Date.now(),github_signature_verified:true,signer_fingerprint_independently_verified:false,
      physical_qualification_verified:false,mission_completed:false,workflows:observations};
  } catch(error){return wait(/^MAX3_CI_[A-Z_]+$/.test(error?.code||'')?error.code:'MAX3_CI_REMOTE_UNAVAILABLE');}
}
