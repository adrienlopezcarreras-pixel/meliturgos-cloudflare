import {verifyExactMergedPrQualification,hasSuccessfulQualificationJob} from './windows-postmerge-validation-reuse.mjs';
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
      "tests/test_mel_mini_full_backup_planner.py",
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
      "tests/test_mel_mini_full_backup_planner.py",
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
export async function findTriadInformationalRegressionOwner({event,repository,headRepo,baseRef,base,head,mergeSha,number,changed,files,token,fetchImpl=fetch}={}){
 const no=reason=>({delegated:false,reason});
 const sha=v=>/^[a-f0-9]{40}$/.test(v||'')&&!/^0+$/.test(v);
 const pos=v=>Number.isSafeInteger(v)&&v>0;
 if(event!=='pull_request'||repository!=='adrienlopezcarreras-pixel/meliturgos-cloudflare'||headRepo!==repository||baseRef!=='main'||!sha(base)||!sha(head)||!sha(mergeSha)||!pos(number)||!token||!Array.isArray(changed)||!changed.length||!Array.isArray(files)||!files.length)return no('CONTEXT_NOT_ELIGIBLE');
 const root='https://api.github.com/repos/'+repository;
 async function get(path){
  const res=await fetchImpl(root+path,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!res?.ok)throw Error('READ_FAILED');
  return res.json();
 }
 try{
  if(!selectLinuxCampaigns(changed).linux)return no('LINUX_CAMPAIGN_NOT_SELECTED');
  const plan=selectLinuxPlan(changed,{files,baseRef});
  if(!plan.full||!plan.install||plan.ignoreScripts)return no('LINUX_FULL_REGRESSION_NOT_SELECTED');
  // A run's pull_requests metadata can be empty or stale. Require a completed
  // registration step from the canonical Linux job proving the actual merge
  // checkout and both parents, PR number and current attempt instead.
  const data=await get('/actions/workflows/linux-contracts-ci.yml/runs?event=pull_request&head_sha='+head+'&per_page=100');
  if(!Array.isArray(data.workflow_runs)||data.total_count!==data.workflow_runs.length)return no('LINUX_RUN_LIST_INCOMPLETE');
  const matches=data.workflow_runs.filter(r=>r.path==='.github/workflows/linux-contracts-ci.yml'&&r.event==='pull_request'&&r.head_sha===head&&r.repository?.full_name===repository&&r.head_repository?.full_name===repository&&pos(r.id)&&pos(r.run_attempt)).sort((a,b)=>b.id-a.id);
  const run=matches[0];
  if(!run||!(['queued','in_progress'].includes(run.status)||(run.status==='completed'&&run.conclusion==='success')))return no('LINUX_RUN_NOT_ACTIVE_OR_SUCCESSFUL');
  const jobPage=await get('/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
  if(!Array.isArray(jobPage.jobs)||jobPage.total_count!==jobPage.jobs.length)return no('LINUX_JOB_LIST_INCOMPLETE');
  const jobs=jobPage.jobs.filter(j=>j.name==='contracts');
  if(jobs.length!==1||jobs[0].run_id!==run.id||jobs[0].run_attempt!==run.run_attempt||!(jobs[0].status==='in_progress'||(jobs[0].status==='completed'&&jobs[0].conclusion==='success'))||!Array.isArray(jobs[0].steps))return no('LINUX_JOB_UNVERIFIED');
  const marker='Full Linux regression registered ['+[mergeSha,base,head,number].join('.')+']';
  const registration=jobs[0].steps.filter(s=>s.name===marker);
  if(registration.length!==1||registration[0].status!=='completed'||registration[0].conclusion!=='success')return no('LINUX_EXACT_CHECKOUT_REGISTRATION_UNAVAILABLE');
  return {delegated:true,reason:'INDEPENDENT_LINUX_FULL_GATE_EXACT_CHECKOUT_REGISTERED',run_id:run.id,run_attempt:run.run_attempt,status:run.status,conclusion:run.conclusion??null,head,base,merge_sha:mergeSha,pr:number};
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
 const positive=n=>Number.isSafeInteger(n)&&n>0;
 if(event!=='push'||ref!=='refs/heads/main'||repository!=='adrienlopezcarreras-pixel/meliturgos-cloudflare'||!shaOk(sha)||!shaOk(before)||!token||!Array.isArray(changed)||!changed.length||changed.some(x=>!androidReuseWindowsOnlyPaths.includes(x)))return no('NOT_WINDOWS_ONLY_MAIN_MERGE');
 return verifyExactMergedPrQualification({sha,before,repository,token,fetchImpl,
  missingReason:'EXACT_ANDROID_EVIDENCE_UNAVAILABLE',
  jobPolicy:(jobs,run)=>hasSuccessfulQualificationJob(jobs,run,'triad / triad / android-build-and-unit-tests',['Install Android SDK','Compile APK and run JVM unit tests (no device)','Run actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02']),
  artifactPolicy:a=>positive(a.id)?a.name?.match(/^mini-triad-android-evidence-([a-f0-9]{40})$/)?.[1]:null,
  makeEvidence:({sha,checked,tree,run,pr,artifact})=>({reused:true,reason:'IDENTICAL_TREE_ANDROID_QUALIFICATION_ONLY',main_sha:sha,qualified_sha:checked,tree,run_id:run.id,pr:pr.number,artifact_id:artifact.id,artifact_name:artifact.name,apk_created:false})
 });
}
