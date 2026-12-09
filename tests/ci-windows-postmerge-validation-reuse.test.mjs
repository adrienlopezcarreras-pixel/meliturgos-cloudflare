import test from 'node:test';
import assert from 'node:assert/strict';
import {findPriorWindowsValidation,validationOnlyPaths} from '../scripts/ci/windows-postmerge-validation-reuse.mjs';
const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare',sha='a'.repeat(40),before='b'.repeat(40),head='c'.repeat(40),qualified='d'.repeat(40),tree='e'.repeat(40);
const repo={full_name:repository};
const ok={status:'completed',conclusion:'success'};
function fixture(){
 const commit={sha,tree:{sha:tree},parents:[{sha:before}]};
 const pr={number:1,merged_at:'2026-12-09',state:'closed',merge_commit_sha:sha,base:{ref:'main',repo},head:{sha:head,repo}};
 const run={...ok,id:9,run_attempt:1,event:'pull_request',path:'.github/workflows/windows-release-build.yml',head_sha:head,repository:repo,head_repository:repo};
 const job={...ok,name:'package',run_id:9,steps:['Prove exact checkout','Parse PowerShell sources','Build unsigned package','Verify release package','Prove archive metadata matches the packaged SHA','Upload Windows release artifacts'].map(name=>({...ok,name}))};
 const artifact={name:'MEL-Windows-pull_request-1.2.3-'+qualified,expired:false,size_in_bytes:100};
 const merge={sha:qualified,tree:{sha:tree},parents:[{sha:before},{sha:head}]};
 const page=(k,x)=>({total_count:1,[k]:[x]});
 const fetchImpl=async url=>{
  let value;
  const path=url.split('/repos/'+repository)[1];
  if(path==='/git/commits/'+sha)value=commit;
  else if(path.startsWith('/commits/'+sha+'/pulls?'))value=[pr];
  else if(path.startsWith('/actions/workflows/windows-release-build.yml/runs?'))value=page('workflow_runs',run);
  else if(path.startsWith('/actions/runs/9/attempts/1/jobs?'))value=page('jobs',job);
  else if(path.startsWith('/actions/runs/9/artifacts?'))value=page('artifacts',artifact);
  else if(path==='/git/commits/'+qualified)value=merge;
  else throw Error('unexpected '+path);
  return {ok:true,json:async()=>value};
 };
 return {args:{event:'push',branch:'main',changed:[...validationOnlyPaths],sha,before,repository,token:'fixture',fetchImpl},commit,pr,run,job,artifact,merge};
}
test('exact merged PR tree may skip CI-only unsigned package rebuild without asserting a new artifact',async()=>{
 const f=fixture();
 const r=await findPriorWindowsValidation(f.args);
 assert.equal(r.reused,true);assert.equal(r.qualified_sha,qualified);assert.equal(r.main_sha,sha);assert.equal(r.package_created,false);
});
test('manual, product, mixed and ambiguous changes always build',async()=>{
 for(const patch of [{event:'workflow_dispatch'},{event:'pull_request'},{branch:'other'},{changed:[]},{changed:['assets/MEL-Computer-Companion.ps1']},{changed:[...validationOnlyPaths,'src/index.js']},{token:''}]){
  const f=fixture();assert.equal((await findPriorWindowsValidation({...f.args,...patch})).reused,false);
 }
});
test('missing, skipped, changed-tree, different-base or foreign evidence always builds',async()=>{
 for(const change of [f=>f.merge.tree.sha='f'.repeat(40),f=>f.merge.parents[0].sha='f'.repeat(40),f=>f.pr.merge_commit_sha=head,f=>f.run.head_repository={full_name:'foreign/repo'},f=>f.job.steps[2].conclusion='skipped',f=>f.artifact.expired=true,f=>f.args.fetchImpl=async()=>({ok:false})]){
  const f=fixture();change(f);assert.equal((await findPriorWindowsValidation(f.args)).reused,false);
 }
});
