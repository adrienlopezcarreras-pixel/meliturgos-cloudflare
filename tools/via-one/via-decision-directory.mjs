// Operator process only. The independently administered volume is provisioned
// outside this module. Neither a request nor the documentary worker picks it.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { openViaAuthority } from './via-decision-authority.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const max = 8192;
function check(ok) { if (!ok) throw new Error('VIA_DIRECTORY_INVALID'); }
function fields(obj, names) {
  check(obj && Object.getPrototypeOf(obj) === Object.prototype &&
    JSON.stringify(Object.keys(obj)) === JSON.stringify(names));
}

// Canonical compact UTF-8 only. Bound the read even if the file grows.
function read(root, name) {
  const path = join(root, name);
  check(realpathSync.native(path) === path && lstatSync(path).isFile());
  const fd = openSync(path, 'r');
  try {
    const meta = fstatSync(fd);
    check(meta.isFile() && meta.nlink === 1 && meta.size > 0 && meta.size <= max);
    const bytes = Buffer.alloc(meta.size + 1);
    check(readSync(fd, bytes) === meta.size);
    const raw = bytes.subarray(0, meta.size);
    const value = JSON.parse(raw.toString('utf8'));
    check(Buffer.from(JSON.stringify(value)).equals(raw));
    return { value, hash: sha(raw) };
  } finally { closeSync(fd); }
}

function identity(id, encoded, fingerprint) {
  check(typeof encoded === 'string' && digest(fingerprint));
  const der = Buffer.from(encoded, 'base64');
  check(der.toString('base64') === encoded && sha(der) === fingerprint);
  const key = createPublicKey({ format: 'der', type: 'spki', key: der });
  check(key.asymmetricKeyType === 'ed25519' &&
    key.export({ format: 'der', type: 'spki' }).equals(der));
  return { id, key, fingerprint };
}

function checkMount(root) {
  check(typeof root === 'string' && isAbsolute(root) && resolve(root) === root &&
    realpathSync.native(root) === root && lstatSync(root).isDirectory());
}

// The register calls this twice per enrolled transaction. No stale fallback.
// The protected head, not the signed document alone, sets the current revision.
export function operatorPolicyReader(root, caseSha256) {
  check(digest(caseSha256));
  checkMount(root);
  return () => {
    try {
      const { value: head } = read(root, 'current.json');
      if (head === null) return null;
      fields(head, ['schema', 'case_sha256', 'revision', 'document_sha256',
        'issuer_sha256', 'reviewer_sha256', 'owner_sha256', 'separationVerified', 'revoked']);
      check(head.schema === 'via.authority.head.v1' && head.case_sha256 === caseSha256 &&
        Number.isSafeInteger(head.revision) && head.revision > 0 &&
        head.separationVerified === true && head.revoked === false &&
        digest(head.document_sha256) && digest(head.owner_sha256));
      const { value, hash } = read(root, head.document_sha256 + '.json');
      check(hash === head.document_sha256);
      fields(value, ['schema', 'scope', 'case_sha256', 'revision', 'validFrom', 'validUntil',
        'issuerId', 'issuerSpki', 'reviewerId', 'reviewerSpki', 'reviewerKind',
        'preparerId', 'signerId', 'ownerId', 'ownerKeySha256', 'documentaryWorkerId', 'signature']);
      const { signature, ...body } = value;
      check(body.schema === 'via.authority.directory.v1' && body.scope === 'VIA_ONE_6013_HOST_REVIEW' &&
        body.case_sha256 === caseSha256 && body.revision === head.revision &&
        body.ownerKeySha256 === head.owner_sha256 &&
        typeof signature === 'string' && /^[0-9a-f]{128}$/.test(signature));
      const issuer = identity(body.issuerId, body.issuerSpki, head.issuer_sha256);
      const reviewer = identity(body.reviewerId, body.reviewerSpki, head.reviewer_sha256);
      check(verify(null, Buffer.from(JSON.stringify(body)), issuer.key, Buffer.from(signature, 'hex')));
      const { scope, revision, validFrom, validUntil, preparerId, signerId, ownerId,
        ownerKeySha256, documentaryWorkerId, reviewerKind } = body;
      // The register checks the roles, separation, dates and event chain.
      return { scope, revision, validFrom, validUntil, issuer, reviewer: { ...reviewer, kind: reviewerKind },
        preparerId, signerId, ownerId, ownerKeySha256, documentaryWorkerId,
        separationVerified: head.separationVerified, revoked: head.revoked };
    } catch { throw new Error('VIA_DIRECTORY_UNAVAILABLE'); }
  };
}

function outside(a, b) {
  const rel = relative(a, b);
  return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
}

// All paths are fixed by the host. A null mount means no operator is enrolled.
export function openViaOperator({ directory, hostPath, reportPath, supplementPath, path, create = false }, root) {
  let reader = () => null;
  if (root !== null) {
    checkMount(root);
    const inputs = [directory, dirname(hostPath), dirname(reportPath), dirname(path)];
    if (supplementPath !== undefined) inputs.push(dirname(supplementPath));
    for (const dir of inputs.map(p => realpathSync.native(p))) {
      check(outside(root, dir) && outside(dir, root));
    }
  }
  const service = openViaAuthority({ directory, hostPath, reportPath, supplementPath, path, create,
    currentPolicy: () => reader() });
  try {
    if (root !== null) reader = operatorPolicyReader(root, sha(JSON.stringify(service.dossier)));
    return service;
  } catch (e) { service.close(); throw e; }
}
