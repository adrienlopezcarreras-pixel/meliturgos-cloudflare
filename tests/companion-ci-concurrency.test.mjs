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
