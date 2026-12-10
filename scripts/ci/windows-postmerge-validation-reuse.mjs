// Reuse a qualification, never an old package or signed release.
// Package suppression is limited to CI-only merges. Parsing reuse is narrower
// than package reuse and also requires a matching runtime proof.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
export const validationOnlyPaths = [".github/workflows/windows-release-build.yml","scripts/ci/windows-validation-plan.mjs","tests/ci-windows-validation-plan.test.mjs","scripts/ci/windows-postmerge-validation-reuse.mjs","tests/ci-windows-postmerge-validation-reuse.test.mjs","tests/windows/local-store-signing.ps1"];
const workflow='.github/workflows/windows-release-build.yml';
const shaOk=s=>/^[a-f0-9]{40}$/.test(s||'')&&!/^0+$/.test(s);
const success=x=>x?.status==='completed'&&x?.conclusion==='success';
const pos=n=>Number.isSafeInteger(n)&&n>0;
const complete=(x,k)=>Array.isArray(x?.[k])&&x.total_count===x[k].length;
export function syntaxProofKey({expectedSha,git=(args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:32*1024*1024}),runtime=process,readBinary=()=>readFileSync(process.execPath),onUnavailable=()=>{}}={}){
 try{
  if(!shaOk(expectedSha)||git(['rev-parse','HEAD']).trim()!==expectedSha){onUnavailable('CHECKOUT_SHA_MISMATCH');return '';}
  const dirty=git(['status','--porcelain','--untracked-files=all','--ignored=matching','-z']).split('\0').filter(Boolean);
  if(dirty.some(entry=>entry!=='!! node_modules/')){onUnavailable('WORKTREE_NOT_CLEAN');return '';}
  if(runtime.platform!=='linux'||!/^v22\.\d+\.\d+$/.test(runtime.version)){onUnavailable('UNSUPPORTED_NODE_RUNTIME');return '';}
  const hash=createHash('sha256');
  hash.update(JSON.stringify([runtime.version,runtime.platform,runtime.arch,runtime.env?.NODE_OPTIONS||'',runtime.env?.NODE_PATH||'']));
  hash.update(readBinary());
  return hash.digest('hex');
 }catch{onUnavailable('RUNTIME_PROOF_UNAVAILABLE');return '';}
}
const localSigningFixture='tests/windows/local-store-signing.ps1';
const localSigningSteps=["Reject invalid local-store signing inputs without private key access","Verify local-store signing with disposable CI certificate"];
const required=['Prove exact checkout','Parse PowerShell sources','Build unsigned package','Verify release package','Prove archive metadata matches the packaged SHA','Upload Windows release artifacts'];
export async function findPriorWindowsValidation({event,branch,changed,sha,before,repository,token,syntaxKey=null,fetchImpl=fetch}={}){
 const no=reason=>({reused:false,reason});
 const parseOnly=typeof syntaxKey==='string'&&/^[a-f0-9]{64}$/.test(syntaxKey);
 if(syntaxKey!==null&&!parseOnly)return no('SYNTAX_RUNTIME_PROOF_INVALID');
 if(event!=='push'||branch!=='main'||repository!=='adrienlopezcarreras-pixel/meliturgos-cloudflare'||!token||!shaOk(sha)||!shaOk(before)||!Array.isArray(changed)||!changed.length||changed.some(p=>typeof p!=='string'||(!parseOnly&&!validationOnlyPaths.includes(p))))return no('NOT_ISOLATED_MAIN_VALIDATION_CHANGE');
 return verifyExactMergedPrQualification({sha,before,repository,token,fetchImpl,
  missingReason:'EXACT_TREE_EVIDENCE_UNAVAILABLE',
  jobPolicy:(jobs,run)=>hasSuccessfulQualificationJob(jobs,run,'package',changed.includes(localSigningFixture)?[...required,...localSigningSteps]:required)&&(!parseOnly||hasSuccessfulQualificationJob(jobs,run,'contract',['Repository syntax [proof '+syntaxKey+']'])),
  artifactPolicy:a=>a.name?.match(/^MEL-Windows-pull_request-\d+\.\d+\.\d+-([a-f0-9]{40})$/)?.[1],
  makeEvidence:({sha,checked,tree,run,pr})=>parseOnly?
   {reused:true,reason:'IDENTICAL_TREE_PR_SOURCE_PARSE_ONLY',main_sha:sha,qualified_sha:checked,tree,run_id:run.id,pr:pr.number,syntax_key:syntaxKey}:
   {reused:true,reason:'IDENTICAL_TREE_PR_QUALIFICATION_ONLY',main_sha:sha,qualified_sha:checked,tree,run_id:run.id,pr:pr.number,package_created:false}
 });
}

// Canonical shared evidence reader. It checks identity and provenance only;
// callers retain their own narrow eligibility and required job policies.
export async function verifyExactMergedPrQualification({sha,before,repository,token,fetchImpl=fetch,jobPolicy,artifactPolicy,makeEvidence,missingReason}={}){
 const no=reason=>({reused:false,reason});
 if(repository!=='adrienlopezcarreras-pixel/meliturgos-cloudflare'||!shaOk(sha)||!shaOk(before)||!token||typeof jobPolicy!=='function'||typeof artifactPolicy!=='function'||typeof makeEvidence!=='function')return no('CONTEXT_NOT_ELIGIBLE');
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
   if(!complete(jobs,'jobs')||!jobPolicy(jobs.jobs,run))continue;
   const artifacts=await get('/actions/runs/'+run.id+'/artifacts?per_page=100');
   if(!complete(artifacts,'artifacts'))continue;
   for(const a of artifacts.artifacts){
    const checked=artifactPolicy(a,artifacts.artifacts);
    if(!shaOk(checked)||a.expired!==false||!pos(a.size_in_bytes))continue;
    const commit=await get('/git/commits/'+checked);
    if(commit?.sha!==checked||commit.tree?.sha!==main.tree.sha||commit.parents?.length!==2||commit.parents[0].sha!==before||commit.parents[1].sha!==pr.head.sha)continue;
    return makeEvidence({sha,checked,tree:main.tree.sha,run,pr,artifact:a});
   }
  }
  return no(missingReason);
 }catch{return no('GITHUB_EVIDENCE_UNAVAILABLE');}
}
export function hasSuccessfulQualificationJob(jobs,run,name,required){
 const matches=jobs.filter(j=>j.name===name);
 return matches.length===1&&success(matches[0])&&matches[0].run_id===run.id&&Array.isArray(matches[0].steps)&&required.every(name=>{
  const steps=matches[0].steps.filter(s=>s.name===name);
  return steps.length===1&&success(steps[0]);
 });
}

/** Reuse the complete Windows/triad qualification only for an identical-tree
 * canonical merge of the narrowly enumerated server-side historical fence.
 * The PR still executes native and device contracts; this does not authorize
 * publication or reuse an executable as a package for the new commit. */
export const serverFenceOnlyPaths = [
 'src/devices/computer-companion-api.js',
 'tests/computer-companion-api.test.mjs',
 'src/devices/companion-historical-fence-registry.js',
 'tests/companion-historical-fence-registry.test.mjs',
 'src/backup/restore-service.js',
 'tests/restore-service.test.mjs',
 'prepared/MEL-FOUNDER-07.json',
 'prepared/MEL-MANIFEST-04.json'
];
export const serverFenceRequiredJobs = [
 ['contract',['Signed Windows Companion proposal contracts','Permission Broker V1 grant, authorization and revocation contracts','Companion signing migration invariants (read-only)']],
 ['package',[...required,'Verify installed PowerShell engine ACL is per-user','Exercise real PowerShell MINI firmware stage with valid and tampered images']],
 ['triad / plan',['Route exact PR or push change set']],
 ['triad / readonly-labels',['Read-only activity and native label contracts without duplicate invocations']],
 ['triad / triad / android-build-and-unit-tests',['Compile APK and run JVM unit tests (no device)']],
 ['triad / triad / firmware-protocol-stress',['Run 10000 frame and 1000 codec block cycles','Check MINI / Android / Windows integration invariants']],
 ['triad / triad / backend-companion-stress',['Backend, Companion, Android and MINI contracts','Mandatory Companion native engine, bounded pipes, version and heartbeat contracts']],
 ['triad / android / windows-maintenance-contract',['PowerShell parser proof (no ADB access)']],
 ['triad / partition / partition-preflight',['Run python3 -m py_compile tools/mini-updater/inspect_partitions.py']]
];
export async function findPriorServerFenceQualification({event,branch,changed,sha,before,repository,token,fetchImpl=fetch}={}){
 const no=reason=>({reused:false,reason});
 if(event!=='push'||branch!=='main'||!Array.isArray(changed)||!changed.includes('src/devices/computer-companion-api.js')||changed.some(p=>!serverFenceOnlyPaths.includes(p)))return no('NOT_ISOLATED_SERVER_FENCE_MERGE');
 return verifyExactMergedPrQualification({sha,before,repository,token,fetchImpl,
  missingReason:'EXACT_SERVER_FENCE_DEVICE_EVIDENCE_UNAVAILABLE',
  jobPolicy:(jobs,run)=>serverFenceRequiredJobs.every(([name,steps])=>hasSuccessfulQualificationJob(jobs,run,name,steps)),
  artifactPolicy:(a,artifacts)=>{
   const checked=a.name?.match(/^MEL-Windows-pull_request-\d+\.\d+\.\d+-([a-f0-9]{40})$/)?.[1];
   if(!shaOk(checked))return null;
   const completeArtifact=name=>artifacts.filter(x=>x.name===name&&x.expired===false&&pos(x.size_in_bytes)).length===1;
   return ['mini-triad-windows-evidence-','mini-triad-android-evidence-','mini-triad-architecture-audit-'].every(prefix=>completeArtifact(prefix+checked))?checked:null;
  },
  makeEvidence:({sha,checked,tree,run,pr})=>({reused:true,reason:'IDENTICAL_TREE_SERVER_FENCE_DEVICE_QUALIFICATION_ONLY',main_sha:sha,qualified_sha:checked,tree,run_id:run.id,pr:pr.number,package_created:false,apk_created:false})
 });
}

// Cloudflare staging of an already published signed engine is not a native
// release. Reuse only the complete exact-tree PR Windows and triad proof.
export const signedStageOnlyPaths=[
  ".github/workflows/deploy-cloudflare-release.yml",
  "scripts/stage-approved-companion-engine.py",
  "tests/companion-auth-bootstrap.test.mjs",
  "tests/mel-autonomous-release-dispatch.test.mjs",
  "tests/windows/companion-powershell-engine.ps1",
  "tests/windows/test_signed_deployment_input.py",
  "tests/windows/test_signed_release_package_inventory.py"
];

export const signedStageRequiredJobs=[
 ['contract',['Companion signing migration invariants (read-only)','Native PowerShell engine and bounded process contracts','Permission Broker V1 grant, authorization and revocation contracts']],
 ['package',[...required,'Qualify native PowerShell engine 54 cases on Windows PowerShell 5.1','Verify native receipt components in the exact packaged executable','Prove packaged PowerShell engine is complete and executable','Verify packaged MCP LOCAL_ONLY isolation on Windows','Verify installed PowerShell engine ACL is per-user','Exercise real PowerShell MINI firmware stage with valid and tampered images']],
 ['triad / plan',['Route exact PR or push change set']],
 ['triad / triad / backend-companion-stress',['Backend, Companion, Android and MINI contracts','Mandatory Companion native engine, bounded pipes, version and heartbeat contracts']],
 ['triad / triad / android-build-and-unit-tests',['Compile APK and run JVM unit tests (no device)']],
 ['triad / triad / firmware-protocol-stress',['Run 10000 frame and 1000 codec block cycles','Check MINI / Android / Windows integration invariants']]
];
export async function findPriorSignedStageQualification({event,branch,changed,sha,before,repository,token,fetchImpl=fetch}={}){
 const no=reason=>({reused:false,reason});
 if(event!=='push'||branch!=='main'||!Array.isArray(changed)||!changed.includes('scripts/stage-approved-companion-engine.py')||!changed.includes('.github/workflows/deploy-cloudflare-release.yml')||!changed.some(p=>p==='tests/windows/companion-powershell-engine.ps1'||p==='tests/windows/test_signed_release_package_inventory.py')||changed.some(p=>!signedStageOnlyPaths.includes(p)))return no('NOT_ISOLATED_SIGNED_STAGE_MERGE');
 return verifyExactMergedPrQualification({sha,before,repository,token,fetchImpl,
  missingReason:'EXACT_SIGNED_STAGE_DEVICE_EVIDENCE_UNAVAILABLE',
  jobPolicy:(jobs,run)=>signedStageRequiredJobs.every(([name,steps])=>hasSuccessfulQualificationJob(jobs,run,name,steps)),
  artifactPolicy:(a,artifacts)=>{
   const checked=a.name?.match(/^MEL-Windows-pull_request-\d+\.\d+\.\d+-([a-f0-9]{40})$/)?.[1];
   if(!shaOk(checked))return null;
   return ['mini-triad-windows-evidence-','mini-triad-android-evidence-','mini-triad-architecture-audit-'].every(prefix=>artifacts.filter(x=>x.name===prefix+checked&&x.expired===false&&pos(x.size_in_bytes)).length===1)?checked:null;
  },
  makeEvidence:({sha,checked,tree,run,pr})=>({reused:true,reason:'IDENTICAL_TREE_SIGNED_STAGE_DEVICE_QUALIFICATION_ONLY',main_sha:sha,qualified_sha:checked,tree,run_id:run.id,pr:pr.number,package_created:false,apk_created:false,release_approved:false})
 });
}
