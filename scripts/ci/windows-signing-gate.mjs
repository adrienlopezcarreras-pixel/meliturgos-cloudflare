#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { consumeApprovalPersistent } from './windows-signing-ledger.mjs';

// Called by scripts/sign-windows-release.ps1 immediately before the single
// signer uses the key. Exit 0 only after the approval was atomically consumed.
// Usage: --approval <file> --key-file <file> --ledger-dir <dir>
//        --artifact-sha256 <hex64> --thumbprint <HEX40> --source-sha <hex40>
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
try {
  const need = name => { const v = args.get(name); if (!v) throw new Error(`SIGNING_GATE_ARG_REQUIRED:${name}`); return v; };
  const key = Buffer.from(readFileSync(need('--key-file'), 'utf8').trim(), 'hex');
  const approval = JSON.parse(readFileSync(need('--approval'), 'utf8'));
  const digest = consumeApprovalPersistent(approval, {
    ledgerDir: need('--ledger-dir'), key,
    artifactSha256: need('--artifact-sha256'), signerThumbprint: need('--thumbprint'), sourceSha: need('--source-sha'),
  });
  process.stdout.write(`${digest}\n`);
} catch (error) {
  process.stderr.write(`${error?.message || 'SIGNING_GATE_FAILED'}\n`);
  process.exit(1);
}
