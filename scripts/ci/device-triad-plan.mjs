import {selectPlan as selectLinuxPlan,selectCampaigns as selectLinuxCampaigns} from './linux-contracts-plan.mjs';
// Route read-only CI by event and changed paths. Preserve existing job definitions.
export const suites = [
  {
    "name": "mini-android-windows-triad-audit",
    "pr": [
      "docs/MINI-ANDROID-WINDOWS-TRIAD-AUDIT-2026-10-10.md",
      "scripts/mini-triad-audit.mjs",
      "tests/mini-triad-protocol-stress.cpp",
      "contracts/mel-link-v2.json",
      "tests/mini-triad-protocol-contract.test.mjs",
      "tests/computer-companion-api.test.mjs",
      "src/devices/mini-maintenance-companion.js",
      "tests/mini-companion-maintenance-assess.test.mjs",
      "android-companion/**",
      ".github/workflows/android-apk-build.yml",
      ".github/workflows/android-release-build.yml",
      "windows-companion/**",
      "assets/MEL-Computer-*.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "tests/windows/companion-*.ps1",
      "tests/companion-powershell-engine-contract.test.mjs",
      "tests/companion-exec-pipe-drain.test.mjs",
      "tests/companion-heartbeat-recovery.test.mjs",
      "tests/companion-heartbeat-loopback.test.mjs",
      "tests/companion-engine-version.test.mjs",
      "tests/companion-startup-entry.test.mjs",
      "firmware/waveshare-terminal/**",
      "src/devices/computer-companion-api.js",
      "src/devices/mini-firmware-stage-companion.js",
      "tests/mini-firmware-stage-*.mjs",
      "scripts/cloudflare-api-relay-runner.mjs",
      ".github/workflows/mini-android-windows-triad-audit.yml"
    ],
    "push": [
      "docs/MINI-ANDROID-WINDOWS-TRIAD-AUDIT-2026-10-10.md",
      "scripts/mini-triad-audit.mjs",
      "tests/mini-triad-protocol-stress.cpp",
      "contracts/mel-link-v2.json",
      "tests/mini-triad-protocol-contract.test.mjs",
      "tests/computer-companion-api.test.mjs",
      "src/devices/mini-maintenance-companion.js",
      "tests/mini-companion-maintenance-assess.test.mjs",
      "android-companion/**",
      ".github/workflows/android-apk-build.yml",
      ".github/workflows/android-release-build.yml",
      "windows-companion/**",
      "assets/MEL-Computer-*.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "tests/windows/companion-*.ps1",
      "tests/companion-powershell-engine-contract.test.mjs",
      "tests/companion-exec-pipe-drain.test.mjs",
      "tests/companion-heartbeat-recovery.test.mjs",
      "tests/companion-heartbeat-loopback.test.mjs",
      "tests/companion-engine-version.test.mjs",
      "tests/companion-startup-entry.test.mjs",
      "firmware/waveshare-terminal/**",
      "src/devices/computer-companion-api.js",
      "src/devices/mini-firmware-stage-companion.js",
      "tests/mini-firmware-stage-*.mjs",
      "scripts/cloudflare-api-relay-runner.mjs",
      ".github/workflows/mini-android-windows-triad-audit.yml"
    ],
    "reusable": true
  },
  {
    "name": "android-companion-maintenance-ci",
    "pr": [
      "tools/android-companion/MEL-Android-WiFi-Pairing.ps1",
      "assets/MEL-Computer-Companion.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "src/devices/mini-firmware-stage-companion.js",
      "tests/mini-firmware-stage-companion.test.mjs",
      "src/devices/android-maintenance-companion.js",
      "src/devices/android-apk-stage-companion.js",
      "src/devices/computer-companion-api.js",
      "scripts/cloudflare-api-relay-runner.mjs",
      "tests/android-companion-maintenance.test.mjs",
      "tests/write-android-maintenance-scripts.mjs",
      ".github/workflows/android-companion-maintenance-ci.yml"
    ],
    "push": [
      "tools/android-companion/MEL-Android-WiFi-Pairing.ps1",
      "assets/MEL-Computer-Companion.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "src/devices/mini-firmware-stage-companion.js",
      "tests/mini-firmware-stage-companion.test.mjs",
      "src/devices/android-maintenance-companion.js",
      "src/devices/android-apk-stage-companion.js",
      "src/devices/computer-companion-api.js",
      "scripts/cloudflare-api-relay-runner.mjs",
      "tests/android-companion-maintenance.test.mjs",
      "tests/write-android-maintenance-scripts.mjs",
      ".github/workflows/android-companion-maintenance-ci.yml"
    ],
    "reusable": true
  },
  {
    "name": "mini-partition-preflight-ci",
    "pr": [
      "tools/mini-updater/inspect_partitions.py",
      "tests/mini-partition-python-fixtures.test.mjs",
      "tests/mini-local-readonly-preflight.test.mjs",
      "tools/mini-updater/local_readonly_preflight.py",
      "tools/mini-updater/inspect_image.py",
      "tools/mini-updater/inspect_ota_state.py",
      "tests/mini-ota-select-preflight.test.mjs",
      "tools/mini-updater/inspect_ota_backup.py",
      "tools/mini-updater/ota_backup_worker.py",
      "tools/mini-updater/plan_ota_upgrade.py",
      "tests/mini-ota-upgrade-plan.test.mjs",
      "tests/mini-ota-backup-preflight.test.mjs",
      "tests/mini-companion-owner-readonly.test.mjs",
      "tests/mini-companion-async-backup.test.mjs",
      "src/devices/mini-readonly-companion.js",
      "src/devices/mini-maintenance-companion.js",
      "src/devices/mini-firmware-stage-companion.js",
      "tests/mini-firmware-stage-companion.test.mjs",
      "tests/mini-companion-maintenance-assess.test.mjs",
      "scripts/cloudflare-api-relay-runner.mjs",
      "assets/MEL-Computer-Companion.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "src/devices/computer-companion-api.js",
      "tests/mini-firmware-image-preflight.test.mjs",
      ".github/workflows/mini-partition-preflight-ci.yml"
    ],
    "push": [
      "tools/mini-updater/inspect_partitions.py",
      "tests/mini-partition-python-fixtures.test.mjs",
      "tests/mini-local-readonly-preflight.test.mjs",
      "tools/mini-updater/local_readonly_preflight.py",
      "tools/mini-updater/inspect_image.py",
      "tools/mini-updater/inspect_ota_state.py",
      "tests/mini-ota-select-preflight.test.mjs",
      "tools/mini-updater/inspect_ota_backup.py",
      "tools/mini-updater/ota_backup_worker.py",
      "tools/mini-updater/plan_ota_upgrade.py",
      "tests/mini-ota-upgrade-plan.test.mjs",
      "tests/mini-ota-backup-preflight.test.mjs",
      "tests/mini-companion-owner-readonly.test.mjs",
      "tests/mini-companion-async-backup.test.mjs",
      "src/devices/mini-readonly-companion.js",
      "src/devices/mini-maintenance-companion.js",
      "src/devices/mini-firmware-stage-companion.js",
      "tests/mini-firmware-stage-companion.test.mjs",
      "tests/mini-companion-maintenance-assess.test.mjs",
      "scripts/cloudflare-api-relay-runner.mjs",
      "assets/MEL-Computer-Companion.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "src/devices/computer-companion-api.js",
      "tests/mini-firmware-image-preflight.test.mjs",
      ".github/workflows/mini-partition-preflight-ci.yml"
    ],
    "reusable": true
  },
  {
    "name": "windows-native-triad-phase-contract",
    "pr": [
      "windows-companion/MEL-Companion.cs",
      "tests/windows-native-triad-phase-label.test.mjs",
      ".github/workflows/windows-native-triad-phase-contract.yml"
    ],
    "push": [],
    "reusable": false
  },
  {
    "name": "windows-triad-readonly-contract",
    "pr": [
      "src/devices/computer-companion-api.js",
      "src/devices/triad-activity-readonly.js",
      "tests/companion-triad-activity-readonly.test.mjs",
      ".github/workflows/windows-triad-readonly-contract.yml"
    ],
    "push": [],
    "reusable": false
  }
];
export const sharedPaths = [
  ".github/workflows/device-triad-validation-ci.yml",
  "scripts/ci/device-triad-plan.mjs",
  "tests/ci-device-triad-plan.test.mjs"
];
export function pathMatches(pattern,path) {
 const re=pattern.split(/(\*\*|\*)/).map(x=>x==='**'?'.*':x==='*'?'[^/]*':x.replace(/[|\\{}()[\]^$+?.]/g,'\\$&')).join('');
 return new RegExp('^'+re+'$').test(path);
}
export function selectPlan(changed,{event='pull_request'}={}) {
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string'))throw new TypeError('invalid paths');
 if(!['pull_request','push','workflow_dispatch'].includes(event))throw new Error('unsupported event');
 const eligible=suites.filter(s=>event!=='push'||s.push.length);
 const all=event==='workflow_dispatch'||!changed.length||changed.some(p=>sharedPaths.includes(p));
 const matched=eligible.filter(s=>all||changed.some(p=>(event==='push'?s.push:s.pr).some(g=>pathMatches(g,p))));
 return (matched.length?matched:eligible).map(s=>s.name);
}

/** Delegate only the informational global regression, never a device test. */
export async function findTriadInformationalRegressionOwner({event,repository,headRepo,baseRef,base,head,number,changed,files,token,fetchImpl=fetch}={}){
 const no=reason=>({delegated:false,reason});
 const sha=v=>/^[a-f0-9]{40}$/.test(v||'')&&!/^0+$/.test(v);
 if(event!=='pull_request'||repository!=='adrienlopezcarreras-pixel/meliturgos-cloudflare'||headRepo!==repository||baseRef!=='main'||!sha(base)||!sha(head)||!Number.isSafeInteger(number)||number<1||!token||!Array.isArray(changed)||!changed.length||!Array.isArray(files)||!files.length)return no('CONTEXT_NOT_ELIGIBLE');
 try{
  if(!selectLinuxCampaigns(changed).linux)return no('LINUX_CAMPAIGN_NOT_SELECTED');
  const plan=selectLinuxPlan(changed,{files,baseRef});
  if(!plan.full||!plan.install||plan.ignoreScripts)return no('LINUX_FULL_REGRESSION_NOT_SELECTED');
  // Do not infer the independent gate from the planner alone: verify an actual
  // canonical workflow run registered for this exact PR head and base.
  const response=await fetchImpl('https://api.github.com/repos/'+repository+'/actions/workflows/linux-contracts-ci.yml/runs?event=pull_request&head_sha='+head+'&per_page=100',{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response?.ok)return no('LINUX_RUN_UNAVAILABLE');
  const data=await response.json();
  if(!Array.isArray(data.workflow_runs)||data.total_count!==data.workflow_runs.length)return no('LINUX_RUN_LIST_INCOMPLETE');
  const matches=data.workflow_runs.filter(r=>r.path==='.github/workflows/linux-contracts-ci.yml'&&r.event==='pull_request'&&r.head_sha===head&&r.repository?.full_name===repository&&r.head_repository?.full_name===repository&&Number.isSafeInteger(r.id)&&r.id>0&&Array.isArray(r.pull_requests)&&r.pull_requests.some(pr=>pr.number===number&&pr.head?.sha===head&&pr.base?.sha===base&&pr.base?.ref===baseRef)).sort((a,b)=>b.id-a.id);
  const run=matches[0];
  if(!run||!(['queued','in_progress'].includes(run.status)||(run.status==='completed'&&run.conclusion==='success')))return no('LINUX_RUN_NOT_ACTIVE_OR_SUCCESSFUL');
  return {delegated:true,reason:'INDEPENDENT_LINUX_FULL_GATE_REGISTERED',run_id:run.id,status:run.status,conclusion:run.conclusion??null,head,base,pr:number};
 }catch{return no('LINUX_EVIDENCE_UNAVAILABLE');}
}


// Deliberately narrow: these Windows-only source changes cannot alter the
// Android debug build itself. Cross-device contracts still run on the new SHA.
export const androidReuseWindowsOnlyPaths = [
 'assets/MEL-Computer-Companion.ps1','dist/MEL-Computer-Companion.ps1',
 'windows-companion/MEL-Companion.cs',
 'tests/windows/companion-local-status-ipc-smoke.cs',
 'tests/windows/companion-result-journal-interprocess.ps1'
];
export async function findPriorTriadAndroidQualification({event,ref,repository,sha,before,changed,token,fetchImpl=fetch}={}){
 const no=reason=>({reused:false,reason});
 const shaOk=s=>/^[a-f0-9]{40}$/.test(s||'')&&!/^0+$/.test(s);
 const success=x=>x?.status==='completed'&&x?.conclusion==='success';
 const positive=n=>Number.isSafeInteger(n)&&n>0;
 const complete=(x,k)=>Array.isArray(x?.[k])&&x.total_count===x[k].length;
 if(event!=='push'||ref!=='refs/heads/main'||repository!=='adrienlopezcarreras-pixel/meliturgos-cloudflare'||!shaOk(sha)||!shaOk(before)||!token||!Array.isArray(changed)||!changed.length||changed.some(x=>!androidReuseWindowsOnlyPaths.includes(x)))return no('NOT_WINDOWS_ONLY_MAIN_MERGE');
 const root='https://api.github.com/repos/'+repository;
 async function get(path){
  const res=await fetchImpl(root+path,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!res?.ok)throw Error('READ_FAILED');
  return res.json();
 }
 try{
  const [main,prs]=await Promise.all([get('/git/commits/'+sha),get('/commits/'+sha+'/pulls?per_page=100')]);
  if(main?.sha!==sha||!shaOk(main.tree?.sha)||main.parents?.[0]?.sha!==before||!Array.isArray(prs))return no('MAIN_COMMIT_UNVERIFIED');
  const matched=prs.filter(pr=>pr.merged_at&&pr.state==='closed'&&pr.merge_commit_sha===sha&&pr.base?.ref==='main'&&pr.base?.repo?.full_name===repository&&pr.head?.repo?.full_name===repository&&shaOk(pr.head.sha)&&positive(pr.number));
  if(matched.length!==1)return no('MERGED_PR_UNVERIFIED');
  const pr=matched[0];
  const runs=await get('/actions/workflows/windows-release-build.yml/runs?event=pull_request&head_sha='+pr.head.sha+'&per_page=100');
  if(!complete(runs,'workflow_runs'))return no('RUN_LIST_INCOMPLETE');
  const matching=runs.workflow_runs.filter(r=>success(r)&&r.path==='.github/workflows/windows-release-build.yml'&&r.event==='pull_request'&&r.head_sha===pr.head.sha&&r.repository?.full_name===repository&&r.head_repository?.full_name===repository&&positive(r.id)&&positive(r.run_attempt)).sort((a,b)=>b.id-a.id);
  for(const run of matching.slice(0,3)){
   const jobs=await get('/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
   if(!complete(jobs,'jobs'))continue;
   const required=['Install Android SDK','Compile APK and run JVM unit tests (no device)','Run actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02'];
   const android=jobs.jobs.filter(j=>j.name==='triad / triad / android-build-and-unit-tests');
   if(android.length!==1||!success(android[0])||android[0].run_id!==run.id||!Array.isArray(android[0].steps)||!required.every(name=>{const steps=android[0].steps.filter(s=>s.name===name);return steps.length===1&&success(steps[0]);}))continue;
   const artifacts=await get('/actions/runs/'+run.id+'/artifacts?per_page=100');
   if(!complete(artifacts,'artifacts'))continue;
   for(const a of artifacts.artifacts){
    const checked=a.name?.match(/^mini-triad-android-evidence-([a-f0-9]{40})$/)?.[1];
    if(!shaOk(checked)||a.expired!==false||!positive(a.size_in_bytes)||!positive(a.id))continue;
    const commit=await get('/git/commits/'+checked);
    if(commit?.sha!==checked||commit.tree?.sha!==main.tree.sha||commit.parents?.length!==2||commit.parents[0].sha!==before||commit.parents[1].sha!==pr.head.sha)continue;
    return {reused:true,reason:'IDENTICAL_TREE_ANDROID_QUALIFICATION_ONLY',main_sha:sha,qualified_sha:checked,tree:main.tree.sha,run_id:run.id,pr:pr.number,artifact_id:a.id,artifact_name:a.name,apk_created:false};
   }
  }
  return no('EXACT_ANDROID_EVIDENCE_UNAVAILABLE');
 }catch{return no('GITHUB_EVIDENCE_UNAVAILABLE');}
}
