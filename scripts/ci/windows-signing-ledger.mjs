import { closeSync, fsyncSync, mkdirSync, openSync, writeSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { consumeApproval } from './windows-signing-approval.mjs';

// Durable anti-replay for per-operation signing approvals. Each nonce is one
// file created with O_EXCL ("wx"): the filesystem arbitrates concurrent
// consumers, so exactly one wins, and the record survives a restart. A claim
// file that exists, even empty because the process died mid-write, counts as
// consumed (fail closed). A revoked nonce is refused before it can be claimed.
// The ledger must live outside the signing account's write access.

const reject = code => { throw new Error(code); };
const NONCE = /^[0-9a-f]{32,64}$/;

function paths(ledgerDir, nonce) {
  if (!NONCE.test(nonce || '')) reject('SIGNING_APPROVAL_NONCE_INVALID');
  return { consumed: join(ledgerDir, 'consumed'), revoked: join(ledgerDir, 'revoked') };
}

export function revokeApproval(nonce, { ledgerDir, now = Date.now() }) {
  const { revoked } = paths(ledgerDir, nonce);
  mkdirSync(revoked, { recursive: true });
  try {
    const fd = openSync(join(revoked, nonce), 'wx');
    try { writeSync(fd, JSON.stringify({ nonce, revoked_at: new Date(now).toISOString() })); fsyncSync(fd); } finally { closeSync(fd); }
  } catch (error) { if (error?.code !== 'EEXIST') throw error; }
}

export function consumeApprovalPersistent(approval, { ledgerDir, now = Date.now(), ...expected }) {
  const { consumed, revoked } = paths(ledgerDir, approval?.nonce);
  // Validation uses a throwaway set: the durable claim below is the only burn.
  const digest = consumeApproval(approval, { ...expected, now, consumed: new Set() });
  if (existsSync(join(revoked, approval.nonce))) reject('SIGNING_APPROVAL_REVOKED');
  mkdirSync(consumed, { recursive: true });
  let fd;
  try { fd = openSync(join(consumed, approval.nonce), 'wx'); } catch (error) {
    if (error?.code === 'EEXIST') reject('SIGNING_APPROVAL_REPLAYED');
    throw error;
  }
  try {
    writeSync(fd, JSON.stringify({ nonce: approval.nonce, digest, artifact_sha256: approval.artifact_sha256, source_sha: approval.source_sha, consumed_at: new Date(now).toISOString() }));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  return digest;
}

/** Read-only integrity report. Interrupted or corrupt claims stay consumed; they are only reported. */
export function verifyLedger(ledgerDir) {
  const report = { consumed: 0, interrupted: [], corrupt: [], revoked: 0 };
  const list = sub => { try { return readdirSync(join(ledgerDir, sub)); } catch (error) { if (error?.code === 'ENOENT') return []; throw error; } };
  for (const name of list('consumed')) {
    report.consumed += 1;
    if (!NONCE.test(name)) { report.corrupt.push(name); continue; }
    const text = readFileSync(join(ledgerDir, 'consumed', name), 'utf8');
    if (!text) { report.interrupted.push(name); continue; }
    try {
      const record = JSON.parse(text);
      if (record.nonce !== name || !/^[0-9a-f]{64}$/.test(record.digest || '')) report.corrupt.push(name);
    } catch { report.interrupted.push(name); }
  }
  report.revoked = list('revoked').length;
  return report;
}
