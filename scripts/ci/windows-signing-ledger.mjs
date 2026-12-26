import { closeSync, fsyncSync, mkdirSync, openSync, writeSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { consumeApproval } from './windows-signing-approval.mjs';

// Durable anti-replay for per-operation signing approvals. Each nonce is one
// shared decision file created with O_EXCL ("wx"): the filesystem arbitrates
// consumption AND revocation. An interrupted decision is permanently blocked.
// The consumed/revoked records are retained for audit/legacy compatibility.
// The ledger requires separately protected storage and trusted writer identity.

const reject = code => { throw new Error(code); };
const NONCE = /^[0-9a-f]{32,64}$/;

function paths(ledgerDir, nonce) {
  if (!NONCE.test(nonce || '')) reject('SIGNING_APPROVAL_NONCE_INVALID');
  return { consumed: join(ledgerDir, 'consumed'), revoked: join(ledgerDir, 'revoked'), decisions: join(ledgerDir, 'decisions') };
}

// The decision file is the linearization point. It is never removed or
// reclaimed after an interruption. Neither contender may turn an incomplete
// decision into a successful operation.
function claimDecision(decisions, nonce, kind) {
  mkdirSync(decisions, { recursive: true });
  let fd;
  try { fd = openSync(join(decisions, nonce), 'wx'); }
  catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeSync(fd, JSON.stringify({nonce, kind}));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  return true;
}
function writeRecord(dir, nonce, value) {
  mkdirSync(dir, {recursive: true});
  const fd = openSync(join(dir, nonce), 'wx');
  try { writeSync(fd, JSON.stringify(value)); fsyncSync(fd); }
  finally { closeSync(fd); }
}

export function revokeApproval(nonce, { ledgerDir, now = Date.now() }) {
  const { revoked, consumed, decisions } = paths(ledgerDir, nonce);
  // Preserve old revocations; a consumed approval cannot be retroactively
  // revoked. In particular do not report success while a signer owns a claim.
  if (existsSync(join(consumed, nonce))) reject('SIGNING_APPROVAL_REVOCATION_TOO_LATE');
  if (existsSync(join(revoked, nonce))) return;
  if (!claimDecision(decisions, nonce, 'REVOKE')) {
    if (existsSync(join(consumed, nonce))) reject('SIGNING_APPROVAL_REVOCATION_TOO_LATE');
    if (existsSync(join(revoked, nonce))) return;
    reject('SIGNING_APPROVAL_DECISION_RESERVED');
  }
  // Old-format records are checked again after reservation. Mixed-version
  // writers must not be used; only this version arbitrates both operations.
  if (existsSync(join(consumed, nonce))) reject('SIGNING_APPROVAL_REVOCATION_TOO_LATE');
  if (existsSync(join(revoked, nonce))) return;
  writeRecord(revoked, nonce, {nonce, revoked_at: new Date(now).toISOString()});
}

export function consumeApprovalPersistent(approval, { ledgerDir, now = Date.now(), ...expected }) {
  const { consumed, revoked, decisions } = paths(ledgerDir, approval?.nonce);
  // Validate fully before reserving; the durable decision is the only burn.
  const digest = consumeApproval(approval, { ...expected, now, consumed: new Set() });
  const nonce = approval.nonce;
  if (existsSync(join(revoked, nonce))) reject('SIGNING_APPROVAL_REVOKED');
  if (existsSync(join(consumed, nonce))) reject('SIGNING_APPROVAL_REPLAYED');
  if (!claimDecision(decisions, nonce, 'CONSUME')) {
    if (existsSync(join(revoked, nonce))) reject('SIGNING_APPROVAL_REVOKED');
    if (existsSync(join(consumed, nonce))) reject('SIGNING_APPROVAL_REPLAYED');
    reject('SIGNING_APPROVAL_DECISION_RESERVED');
  }
  if (existsSync(join(revoked, nonce))) reject('SIGNING_APPROVAL_REVOKED');
  if (existsSync(join(consumed, nonce))) reject('SIGNING_APPROVAL_REPLAYED');
  writeRecord(consumed, nonce, {nonce, digest, artifact_sha256: approval.artifact_sha256,
    source_sha: approval.source_sha, consumed_at: new Date(now).toISOString()});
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
  const revoked = list('revoked');
  report.revoked = revoked.length;
  const consumed = list('consumed');
  for (const name of list('decisions')) {
    if (!NONCE.test(name)) { report.corrupt.push(name); continue; }
    const raw = readFileSync(join(ledgerDir, 'decisions', name), 'utf8');
    let decision;
    try { decision = JSON.parse(raw); } catch { if (!report.interrupted.includes(name)) report.interrupted.push(name); continue; }
    if (decision.nonce !== name || !['CONSUME','REVOKE'].includes(decision.kind)) {
      if (!report.corrupt.includes(name)) report.corrupt.push(name);
      continue;
    }
    const right = decision.kind === 'CONSUME' ? consumed : revoked;
    const wrong = decision.kind === 'CONSUME' ? revoked : consumed;
    if (wrong.includes(name)) { if (!report.corrupt.includes(name)) report.corrupt.push(name); }
    else if (!right.includes(name) && !report.interrupted.includes(name)) report.interrupted.push(name);
  }
  return report;
}
