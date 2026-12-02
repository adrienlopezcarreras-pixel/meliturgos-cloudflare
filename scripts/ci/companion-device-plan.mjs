// CI routing only; no credentials or deployment. Paths are relative to the repository.
export const suites = [
  {
    "name": "mel-device-01-files-apps-ci",
    "paths": [
      "src/devices/computer-use.js",
      "src/devices/computer-companion-api.js",
      "src/capabilities/computer-runtime-capabilities.js",
      "assets/MEL-Computer-Setup.ps1",
      "dist/MEL-Computer-Setup.ps1",
      "assets/MEL-Computer-Companion.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "tests/gen2/mel-device-01-files-apps.test.mjs",
      "tests/gen2/computer-use.test.mjs",
      "tests/computer-companion-api.test.mjs",
      ".github/workflows/mel-device-01-files-apps-ci.yml"
    ],
    "tests": [
      "tests/gen2/mel-device-01-files-apps.test.mjs",
      "tests/gen2/computer-use.test.mjs",
      "tests/computer-companion-api.test.mjs"
    ],
    "full": true
  },
  {
    "name": "mel-device-02-power-control-ci",
    "paths": [
      "src/devices/computer-companion-api.js",
      "assets/MEL-Computer-Companion.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "tests/mel-device-02-power-control.test.mjs",
      ".github/workflows/mel-device-02-power-control-ci.yml"
    ],
    "tests": [
      "tests/mel-device-02-power-control.test.mjs",
      "tests/computer-companion-api.test.mjs"
    ],
    "full": false
  },
  {
    "name": "hardware-lab-ci",
    "paths": [
      "src/devices/waveshare-terminal-api.js",
      "src/devices/computer-*.js",
      "src/capabilities/computer-runtime-capabilities.js",
      "src/api/native-chat.js",
      "src/api/voice-transcribe.js",
      "src/pages/full-interface-v2.js",
      "dist/MEL-*.ps1",
      "tests/*terminal*.test.mjs",
      "tests/*computer*.test.mjs",
      "tests/voice-internal-device.test.mjs",
      ".github/workflows/publish-waveshare-firmware.yml",
      "tools/mini-updater/verify-previous-release.mjs",
      ".github/workflows/hardware-lab-ci.yml"
    ],
    "tests": [
      "tests/waveshare-terminal-api.test.mjs",
      "tests/waveshare-terminal-owner-routes.test.mjs",
      "tests/full-interface-terminal.test.mjs",
      "tests/computer-companion-api.test.mjs",
      "tests/native-chat-computer-intent.test.mjs",
      "tests/full-interface-computer.test.mjs",
      "tests/voice-internal-device.test.mjs",
      "tests/gen2/computer-use.test.mjs",
      "tests/site-hardening-cleanup.test.mjs",
      "tests/ci-validation-policy.test.mjs"
    ],
    "full": false
  },
  {
    "name": "companion-proposal-contract",
    "paths": [
      "src/devices/computer-companion-api.js",
      "tests/companion-proposal-capabilities.test.mjs",
      "tests/computer-companion-api.test.mjs",
      ".github/workflows/companion-proposal-contract.yml"
    ],
    "tests": [
      "tests/computer-companion-api.test.mjs",
      "tests/companion-proposal-capabilities.test.mjs"
    ],
    "full": false
  },
  {
    "name": "companion-mcp-readonly",
    "paths": [
      "src/devices/companion-mcp-*.js",
      "src/devices/computer-companion-api.js",
      "src/index.js",
      "tests/companion-mcp-*.test.mjs",
      "tools/mel-companion-mcp.mjs",
      "tests/mel-companion-mcp.test.mjs",
      "tests/computer-companion-api.test.mjs",
      "tests/helpers/sqlite-d1.mjs",
      "tests/fixtures/mel-mcp-*.mjs",
      ".github/workflows/companion-mcp-readonly.yml"
    ],
    "tests": [
      "tests/mel-companion-mcp.test.mjs",
      "tests/companion-mcp-*.test.mjs",
      "tests/computer-companion-api.test.mjs"
    ],
    "full": false
  }
];
export const sharedPaths = [
  ".github/workflows/companion-device-contracts-ci.yml",
  "scripts/ci/companion-device-plan.mjs",
  "tests/ci-companion-device-plan.test.mjs",
  "package.json",
  "package-lock.json",
  "scripts/runtime-security-gate.mjs",
  "scripts/check-syntax.mjs",
  "scripts/run-tests.mjs"
];

export function pathMatches(pattern, filename) {
 // Existing legacy globs use only single stars, matching within one path segment.
 const literal = pattern.split('*').map(part => part.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')).join('[^/]*');
 return new RegExp('^'+literal+'$').test(filename);
}

export function selectPlan(changed, {manual=false, files=[]}={}) {
 if (!Array.isArray(changed) || changed.some(p=>typeof p!=='string')) throw new TypeError('changed paths must be strings');
 const all = manual || changed.length===0 || changed.some(p=>sharedPaths.some(g=>pathMatches(g,p)));
 const selected = suites.filter(s=>all||changed.some(p=>s.paths.some(g=>pathMatches(g,p))));
 // An unexpected trigger must not silently produce a green, empty validation.
 const active = selected.length ? selected : suites;
 const tests = new Set();
 for(const suite of active) {
  for(const pattern of suite.tests) {
   if(pattern.includes('*')) {
    const matches=files.filter(p=>pathMatches(pattern,p));
    if(!matches.length) throw new Error('test pattern has no tracked matches: '+pattern);
    for(const file of matches) tests.add(file);
   } else tests.add(pattern);
  }
 }
 return {suites:active.map(s=>s.name),tests:[...tests].sort(),full:manual||active.some(s=>s.full)};
}
