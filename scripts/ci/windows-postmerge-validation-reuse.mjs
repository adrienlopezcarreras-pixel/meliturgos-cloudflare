// Reuse a qualification, never an old package or signed release.
// Only reviewed CI-only merges with identical full Git trees can qualify.
export const validationOnlyPaths = [".github/workflows/windows-release-build.yml","scripts/ci/windows-validation-plan.mjs","tests/ci-windows-validation-plan.test.mjs","scripts/ci/windows-postmerge-validation-reuse.mjs","tests/ci-windows-postmerge-validation-reuse.test.mjs"];
const workflow='.github/workflows/windows-release-build.yml';
const shaOk=s=>/^[a-f0-9]{40}$/.test(s||'')&&!/^0+$/.test(s);
const success=x=>x?.status==='completed'&&x?.conclusion==='success';
const pos=n=>Number.isSafeInteger(n)&&n>0;
const complete=(x,k)=>Array.isArray(x?.[k])&&x.total_count===x[k].length;
const required=['Prove exact checkout','Parse PowerShell sources','Build unsigned package','Verify release package','Prove archive metadata matches the packaged SHA','Upload Windows release artifacts'];
export async function findPriorWindowsValidation({event,branch,changed,sha,before,repository,token,fetchImpl=fetch}={}){
 const no=reason=>({reused:false,reason});
 if(event!=='push'||branch!=='main'||repository!=='adrienlopezcarreras-pixel/meliturgos-cloudflare'||!token||!shaOk(sha)||!shaOk(before)||!Array.isArray(changed)||!changed.length||changed.some(p=>!validationOnlyPaths.includes(p)))return no('NOT_ISOLATED_MAIN_VALIDATION_CHANGE');
 const root='https://api.github.com/repos/'+repository;
 async function get(path){
  const res=await fetchImpl(root+path,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!res?.ok)throw Error('READ_FAILED');
  return res.json();
 }
 try{
  const [main,prs]=await Promise.all([get('/git/commits/'+sha),get('/commits/'+sha+'/pulls?per_page=100')]);
  if(main?.sha!==sha||!shaOk(main.tree?.sha)||main.parents?.[0]?.sha!==before||!Array.isArray(prs))return no('MAIN_COMMIT_UNVERIFIED');
  const matched=prs.filter(p=>p?.merged_at&&p.state==='closed'&&p.merge_commit_sha===sha&&p.base?.ref==='main'&&p.base?.repo?.full_name===repository&&p.head?.repo?.full_name===repository&&shaOk(p.head.sha)&&pos(p.number));
  if(matched.length!==1)return no('MERGED_PR_UNVERIFIED');
  const pr=matched[0];
  const list=await get('/actions/workflows/windows-release-build.yml/runs?event=pull_request&head_sha='+pr.head.sha+'&per_page=100');
  if(!complete(list,'workflow_runs'))return no('RUN_LIST_INCOMPLETE');
  const runs=list.workflow_runs.filter(r=>success(r)&&r.path===workflow&&r.event==='pull_request'&&r.head_sha===pr.head.sha&&r.repository?.full_name===repository&&r.head_repository?.full_name===repository&&pos(r.id)&&pos(r.run_attempt)).sort((a,b)=>b.id-a.id);
  for(const run of runs.slice(0,3)){
   const jobs=await get('/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
   if(!complete(jobs,'jobs'))continue;
   const packages=jobs.jobs.filter(j=>j.name==='package');
   if(packages.length!==1||!success(packages[0])||packages[0].run_id!==run.id||!Array.isArray(packages[0].steps)||!required.every(name=>{const steps=packages[0].steps.filter(s=>s.name===name);return steps.length===1&&success(steps[0]);}))continue;
   const artifacts=await get('/actions/runs/'+run.id+'/artifacts?per_page=100');
   if(!complete(artifacts,'artifacts'))continue;
   for(const a of artifacts.artifacts){
    const checked=a.name?.match(/^MEL-Windows-pull_request-\d+\.\d+\.\d+-([a-f0-9]{40})$/)?.[1];
    if(!shaOk(checked)||a.expired!==false||!pos(a.size_in_bytes))continue;
    const commit=await get('/git/commits/'+checked);
    // PR qualification checked the synthetic merge commit, not the PR head.
    // Same parent base and full tree; never reuse on a rebased or changed tree.
    if(commit?.sha!==checked||commit.tree?.sha!==main.tree.sha||commit.parents?.length!==2||commit.parents[0].sha!==before||commit.parents[1].sha!==pr.head.sha)continue;
    return {reused:true,reason:'IDENTICAL_TREE_PR_QUALIFICATION_ONLY',main_sha:sha,qualified_sha:checked,tree:main.tree.sha,run_id:run.id,pr:pr.number,package_created:false};
   }
  }
  return no('EXACT_TREE_EVIDENCE_UNAVAILABLE');
 }catch{return no('GITHUB_EVIDENCE_UNAVAILABLE');}
}
