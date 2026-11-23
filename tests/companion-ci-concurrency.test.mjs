import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workflows = [
  '.github/workflows/companion-auth-bootstrap-ci.yml',
  '.github/workflows/companion-mcp-readonly.yml',
  '.github/workflows/companion-proposal-contract.yml'
];

test('Companion validation workflows coalesce pending runs per PR without cancelling active jobs', () => {
  for (const relative of workflows) {
    const text = readFileSync(new URL('../' + relative, import.meta.url), 'utf8');
    assert.match(text, /concurrency:\s*\n\s+group:\s*\$\{\{\s*github\.workflow\s*\}\}-\$\{\{\s*github\.event\.pull_request\.number\s*\|\|\s*github\.ref\s*\}\}/, relative);
    assert.match(text, /cancel-in-progress:\s*false/, relative);
  }
});

test('OAuth bootstrap runs on pull requests that change dependency or deploy preflight inputs', () => {
  const text = readFileSync(new URL('../.github/workflows/companion-auth-bootstrap-ci.yml', import.meta.url), 'utf8');
  const push = text.slice(text.indexOf('  push:'), text.indexOf('  pull_request:'));
  const pull = text.slice(text.indexOf('  pull_request:'), text.indexOf('  workflow_dispatch:'));
  for (const path of ['scripts/check-companion-auth-deploy.mjs', 'package.json', 'package-lock.json']) {
    assert.ok(push.includes("'" + path + "'"), 'push path missing: ' + path);
    assert.ok(pull.includes("'" + path + "'"), 'pull_request path missing: ' + path);
  }
});
