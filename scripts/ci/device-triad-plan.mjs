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
