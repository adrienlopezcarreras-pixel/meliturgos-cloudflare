#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { consumeApprovalPersistent } from './windows-signing-ledger.mjs';

// Called by scripts/sign-windows-release.ps1 immediately before the single
// signer uses the key. Exit 0 only after the approval was atomically consumed.
// Usage: --approval <file> --key-file <file> --ledger-dir <dir>
//        --artifact-sha256 <hex64> --thumbprint <HEX40> --source-sha <hex40>
const args = new Map();
try {
  const allowed = new Set(['--approval','--key-file','--ledger-dir','--artifact-sha256','--thumbprint','--source-sha']);
  for (let i = 2; i < process.argv.length; i += 2) {
    const name=process.argv[i],value=process.argv[i+1];
    if (!allowed.has(name) || args.has(name) || !value) throw new Error('SIGNING_GATE_ARGS_INVALID');
    args.set(name,value);
  }
  const need = name => { const v = args.get(name); if (!v) throw new Error(`SIGNING_GATE_ARG_REQUIRED:${name}`); return v; };
  const rawKey = readFileSync(need('--key-file'), 'utf8').trim();
  // Buffer.from(hex) silently truncates malformed or odd-length input.
  if (!/^(?:[0-9a-fA-F]{2}){32,}$/.test(rawKey)) throw new Error('SIGNING_GATE_KEY_INVALID');
  const key = Buffer.from(rawKey, 'hex');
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
