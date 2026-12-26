import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { issueApproval, consumeApproval } from '../scripts/ci/windows-signing-approval.mjs';

const key = Buffer.alloc(32, 7);
const base = { artifactSha256: 'a'.repeat(64), signerThumbprint: 'C'.repeat(40), sourceSha: 'b'.repeat(40), nonce: 'f'.repeat(32), now: 1_000_000 };
const ctx = (o = {}) => ({ artifactSha256: base.artifactSha256, signerThumbprint: base.signerThumbprint, sourceSha: base.sourceSha, key, consumed: new Set(), now: 1_000_001, ...o });

test('an approval authorizes exactly one operation for one artifact, signer and source', () => {
  const approval = issueApproval(base, key);
  const consumed = new Set();
  assert.match(consumeApproval(approval, ctx({ consumed })), /^[0-9a-f]{64}$/);
  assert.throws(() => consumeApproval(approval, ctx({ consumed })), { message: 'SIGNING_APPROVAL_REPLAYED' });
});

test('forged, mismatched, expired or over-long approvals are refused', () => {
  const approval = issueApproval(base, key);
  assert.throws(() => consumeApproval({ ...approval, artifact_sha256: 'e'.repeat(64) }, ctx({ artifactSha256: 'e'.repeat(64) })), { message: 'SIGNING_APPROVAL_MAC_INVALID' });
  assert.throws(() => consumeApproval(approval, ctx({ artifactSha256: 'e'.repeat(64) })), { message: 'SIGNING_APPROVAL_ARTIFACT_MISMATCH' });
  assert.throws(() => consumeApproval(approval, ctx({ signerThumbprint: 'D'.repeat(40) })), { message: 'SIGNING_APPROVAL_SIGNER_MISMATCH' });
  assert.throws(() => consumeApproval(approval, ctx({ now: 1_000_000 + 11 * 60 * 1000 })), { message: 'SIGNING_APPROVAL_EXPIRED' });
  assert.throws(() => consumeApproval(approval, ctx({ key: Buffer.alloc(32, 9) })), { message: 'SIGNING_APPROVAL_MAC_INVALID' });
  assert.throws(() => issueApproval({ ...base, ttlMs: 3_600_000 }, key), { message: 'SIGNING_APPROVAL_TTL_INVALID' });
});


test('the verifier refuses weak keys and noncanonical MACs without burning a nonce', () => {
  const approval=issueApproval(base,key);
  const fields=[approval.schema,approval.artifact_sha256,approval.signer_thumbprint,approval.source_sha,approval.nonce,approval.issued_at,approval.expires_at];
  const weak=Buffer.alloc(1,7);
  const forged={...approval,mac:createHmac('sha256',weak).update(JSON.stringify(fields)).digest('hex')};
  const consumed=new Set();
  assert.throws(()=>consumeApproval(forged,ctx({key:weak,consumed})),{message:'SIGNING_APPROVAL_KEY_TOO_SHORT'});
  for(const mac of [approval.mac+'zz',approval.mac+'f',approval.mac.toUpperCase(),[approval.mac]])
    assert.throws(()=>consumeApproval({...approval,mac},ctx({consumed})),{message:'SIGNING_APPROVAL_MAC_INVALID'});
  assert.equal(consumed.size,0);
  assert.match(consumeApproval(approval,ctx({consumed})),/^[0-9a-f]{64}$/);
});

test('the actual signing gate refuses malformed key files and ambiguous command arguments before consuming',t=>{
  const dir=mkdtempSync(join(tmpdir(),'approval-gate-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const approval=issueApproval({...base,now:Date.now()},key);
  const keyFile=join(dir,'key.txt'),approvalFile=join(dir,'approval.json'),ledger=join(dir,'ledger');
  writeFileSync(approvalFile,JSON.stringify(approval));
  const args=['--approval',approvalFile,'--key-file',keyFile,'--ledger-dir',ledger,
    '--artifact-sha256',base.artifactSha256,'--thumbprint',base.signerThumbprint,'--source-sha',base.sourceSha];
  const run=(extra=[])=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/ci/windows-signing-gate.mjs',import.meta.url)),...args,...extra],{encoding:'utf8'});
  for(const raw of [key.toString('hex')+'zz',key.toString('hex')+'f']){
    writeFileSync(keyFile,raw);
    const denied=run();assert.equal(denied.status,1);assert.match(denied.stderr,/SIGNING_GATE_KEY_INVALID/);assert.equal(existsSync(ledger),false);
  }
  writeFileSync(keyFile,key.toString('hex')+'\n');
  for(const extra of [['--source-sha',base.sourceSha],['--unrecognized','x'],['--approval']]){
    const denied=run(extra);assert.equal(denied.status,1);assert.match(denied.stderr,/SIGNING_GATE_ARGS_INVALID/);assert.equal(existsSync(ledger),false);
  }
  const accepted=run();assert.equal(accepted.status,0,accepted.stderr);assert.match(accepted.stdout.trim(),/^[0-9a-f]{64}$/);
  assert.match(run().stderr,/SIGNING_APPROVAL_REPLAYED/);
});
