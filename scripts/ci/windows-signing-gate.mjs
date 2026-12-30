#!/usr/bin/env node
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { createPublicKey } from 'node:crypto';
import { consumeApprovalPersistent } from './windows-signing-ledger.mjs';
import { publisherRotationFingerprint } from './windows-signing-approval.mjs';

// Called by scripts/sign-windows-release.ps1 immediately before the single
// signer uses the key. Exit 0 only after the approval was atomically consumed.
// The key file is PUBLIC Ed25519 SPKI PEM, not a shared HMAC secret.
// The independently provisioned owner pin and exact operation are mandatory.
// Read only a bounded regular single-link file. Compare the identity of
// the opened handle with the inspected entry and never log parser/OS input.
// This supplements independent ACLs; it cannot protect an untrusted writer
// on an ancestor directory or replace the externally pinned owner key.
function readInput(path,limit,code){
  let fd;
  try{
    const before=lstatSync(path,{bigint:true});
    const acceptable=st=>st.isFile()&&st.nlink===1n&&st.size>0n&&st.size<=BigInt(limit);
    if(!acceptable(before))throw Error(code);
    const flags=constants.O_RDONLY|(process.platform==='win32'?0:(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
    fd=openSync(path,flags);
    const opened=fstatSync(fd,{bigint:true});
    const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
    if(!acceptable(opened)||!same(before,opened))throw Error(code);
    const buffer=Buffer.alloc(limit+1);
    let offset=0;
    while(offset<buffer.length){
      const size=readSync(fd,buffer,offset,buffer.length-offset,null);
      if(!size)break;
      offset+=size;
    }
    const after=fstatSync(fd,{bigint:true});
    if(offset!==Number(opened.size)||offset>limit||!acceptable(after)||!same(opened,after))throw Error(code);
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,offset));
  }catch{throw Error(code);}
  finally{if(fd!==undefined)closeSync(fd);}
}
const args = new Map();
try {
  const allowed = new Set(['--approval','--key-file','--ledger-dir','--artifact-sha256','--thumbprint','--source-sha','--owner-public-key-sha256','--operation','--signed-engine-sha256','--review-approval-sha256','--previous-signer-thumbprint','--previous-host-sha256','--via-host-review','--receipt-format']);
  for (let i = 2; i < process.argv.length; i += 2) {
    const name=process.argv[i],value=process.argv[i+1];
    if (!allowed.has(name) || args.has(name) || !value) throw new Error('SIGNING_GATE_ARGS_INVALID');
    args.set(name,value);
  }
  const need = name => { const v = args.get(name); if (!v) throw new Error(`SIGNING_GATE_ARG_REQUIRED:${name}`); return v; };
  const receiptFormat=args.get('--receipt-format');
  if(receiptFormat!==undefined&&receiptFormat!=='validity-v1')throw Error('SIGNING_GATE_ARGS_INVALID');
  const rawKey=readInput(need('--key-file'),1024,'SIGNING_GATE_KEY_INVALID').trim();
  // createPublicKey can derive a public key from private PEM. Never accept
  // private material or an old symmetric HMAC key in the signing gate.
  if(rawKey.length>1024||!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/.test(rawKey))
    throw new Error('SIGNING_GATE_KEY_INVALID');
  let ownerPublicKey;
  try {ownerPublicKey=createPublicKey(rawKey);} catch {throw new Error('SIGNING_GATE_KEY_INVALID');}
  const approvalText=readInput(need('--approval'),4096,'SIGNING_GATE_APPROVAL_INVALID');
  let approval;
  try{approval=JSON.parse(approvalText);}catch{throw Error('SIGNING_GATE_APPROVAL_INVALID');}
  const operation=need('--operation');
  const artifactSha256=need('--artifact-sha256'),signerThumbprint=need('--thumbprint'),sourceSha=need('--source-sha');
  const host=operation==='VIA_HOST_ONLY';
  if(host!==args.has('--via-host-review'))throw Error('SIGNING_GATE_ARGS_INVALID');
  const viaHostReview=host?readInput(need('--via-host-review'),4096,'SIGNING_GATE_VIA_REVIEW_INVALID'):undefined;
  const rotation=operation==='ROTATE_ENGINE_ONLY';
  if(rotation?args.has('--review-approval-sha256')||args.has('--signed-engine-sha256'):
    args.has('--previous-signer-thumbprint')||args.has('--previous-host-sha256'))
    throw Error('SIGNING_GATE_ARGS_INVALID');
  const reviewApprovalSha256=rotation?publisherRotationFingerprint({
    previousSignerThumbprint:need('--previous-signer-thumbprint'),previousHostSha256:need('--previous-host-sha256'),
    signerThumbprint,artifactSha256,sourceSha,
  }):args.get('--review-approval-sha256')||'';
  const digest=consumeApprovalPersistent(approval,{
    ledgerDir:need('--ledger-dir'),ownerPublicKey,ownerPublicKeySha256:need('--owner-public-key-sha256'),
    artifactSha256,signerThumbprint,sourceSha,
    operation,viaHostReview,signedEngineSha256:args.get('--signed-engine-sha256')||'',reviewApprovalSha256,
  });
  // Only report the window from the verified and durably consumed object,
  // never from a second read of the caller-controlled approval file.
  process.stdout.write(receiptFormat==='validity-v1'?
    `${digest}|${Date.parse(approval.issued_at)}|${Date.parse(approval.expires_at)}\n`:`${digest}\n`);
} catch (error) {
  const code=error?.message;
  const safe=typeof code==='string'&&/^SIGNING_(?:GATE|APPROVAL)_[A-Z_]+(?::--[a-z0-9-]+)?$/.test(code);
  process.stderr.write(`${safe?code:'SIGNING_GATE_FAILED'}\n`);
  process.exit(1);
}
