#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createPublicKey } from 'node:crypto';
import { consumeApprovalPersistent } from './windows-signing-ledger.mjs';

// Called by scripts/sign-windows-release.ps1 immediately before the single
// signer uses the key. Exit 0 only after the approval was atomically consumed.
// The key file is PUBLIC Ed25519 SPKI PEM, not a shared HMAC secret.
// The independently provisioned owner pin and exact operation are mandatory.
const args = new Map();
try {
  const allowed = new Set(['--approval','--key-file','--ledger-dir','--artifact-sha256','--thumbprint','--source-sha','--owner-public-key-sha256','--operation','--signed-engine-sha256','--review-approval-sha256']);
  for (let i = 2; i < process.argv.length; i += 2) {
    const name=process.argv[i],value=process.argv[i+1];
    if (!allowed.has(name) || args.has(name) || !value) throw new Error('SIGNING_GATE_ARGS_INVALID');
    args.set(name,value);
  }
  const need = name => { const v = args.get(name); if (!v) throw new Error(`SIGNING_GATE_ARG_REQUIRED:${name}`); return v; };
  const rawKey=readFileSync(need('--key-file'),'utf8').trim();
  // createPublicKey can derive a public key from private PEM. Never accept
  // private material or an old symmetric HMAC key in the signing gate.
  if(rawKey.length>1024||!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/.test(rawKey))
    throw new Error('SIGNING_GATE_KEY_INVALID');
  let ownerPublicKey;
  try {ownerPublicKey=createPublicKey(rawKey);} catch {throw new Error('SIGNING_GATE_KEY_INVALID');}
  const approval=JSON.parse(readFileSync(need('--approval'),'utf8'));
  const digest=consumeApprovalPersistent(approval,{
    ledgerDir:need('--ledger-dir'),ownerPublicKey,ownerPublicKeySha256:need('--owner-public-key-sha256'),
    artifactSha256:need('--artifact-sha256'),signerThumbprint:need('--thumbprint'),sourceSha:need('--source-sha'),
    operation:need('--operation'),signedEngineSha256:args.get('--signed-engine-sha256')||'',
    reviewApprovalSha256:args.get('--review-approval-sha256')||'',
  });
  process.stdout.write(`${digest}\n`);
} catch (error) {
  process.stderr.write(`${error?.message || 'SIGNING_GATE_FAILED'}\n`);
  process.exit(1);
}
