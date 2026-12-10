import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const RELEASE = 'tests/release-weekly-heavy-proofs.test.mjs';
// PR-only policy tests still need the full lane even without a main push trigger.
const POLICY = 'tests/companion-ci-concurrency.test.mjs';
export function requiresFullOAuth(paths, workflow) {
  // Only release-contract-triggered PRs are eligible for the short lane.
  if (!Array.isArray(paths) || !paths.length || !paths.includes(RELEASE) || paths.includes(POLICY)) return true;
  const section = workflow.match(/^  push:\n    branches: \[main\]\n    paths:\n((?:      - '[^'\n]+'\n)+)/m);
  if (!section) return true;
  const patterns = [...section[1].matchAll(/^      - '([^']+)'$/gm)].map(m => m[1]);
  if (!patterns.includes('.github/workflows/companion-auth-bootstrap-ci.yml') ||
      !patterns.includes('scripts/ci/companion-oauth-scope.mjs')) return true;
  // Unknown glob forms are not eligible for optimization.
  if (patterns.some(p => /[?\[\]{}!]/.test(p) || (p.includes('*') && (!p.endsWith('/**') || p.slice(0,-3).includes('*'))))) return true;
  return paths.some(path => patterns.some(p => p !== RELEASE &&
    (p.endsWith('/**') ? path.startsWith(p.slice(0,-2)) : path === p)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let full = true;
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    try {
      const base = process.env.PR_BASE_SHA;
      if (!/^[a-f0-9]{40}$/.test(base || '')) throw new Error('missing exact base');
      const paths = execFileSync('git', ['diff','--name-only','--no-renames','-z',base,'HEAD','--'], { encoding:'utf8', maxBuffer: 8*1024*1024 }).split('\0').filter(Boolean);
      full = requiresFullOAuth(paths, readFileSync('.github/workflows/companion-auth-bootstrap-ci.yml','utf8'));
    } catch (error) {
      console.warn('OAuth scope unproven; full qualification retained:', error.message);
    }
  }
  appendFileSync(process.env.GITHUB_OUTPUT, 'full='+full+'\n');
  console.log(full ? 'Full OAuth qualification' : 'Release contract only; unrelated OAuth checks not repeated');
}
