// Fixed VIA ONE 6.0.13 evidence, one case per protected operator store.
// Running this file from a console can only open a pending case or check its binding.
// The external host owns the authenticated directory and the record transport.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectEvidence } from './via-review-evidence.mjs';
import { beginReview } from './via-review-session.mjs';
import { openRegister } from './via-decision-register.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
function check(ok) { if (!ok) throw new Error('VIA_AUTHORITY_CASE'); }

function readLocal(path) {
  check(typeof path === 'string' && isAbsolute(path) && resolve(path) === path &&
    realpathSync.native(path) === path);
  const meta = lstatSync(path);
  check(meta.isFile() && meta.nlink === 1 && meta.size > 0 && meta.size <= 65536);
  const bytes = readFileSync(path);
  check(bytes.length === meta.size);
  return bytes;
}

// Reconstruct the documentary report using #4432. The case identifier belongs
// to the original exchange. Replaying the observations checks structure and
// evidence, not the identity or discretion of any worker.
function deriveCase({ directory, hostPath, reportPath, supplementPath }) {
  check([directory, hostPath].every(p => typeof p === 'string' && isAbsolute(p)));
  const readFacts = () => inspectEvidence(directory, hostPath);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(readLocal(reportPath)).replace(/\r?\n$/, '');
  const source = JSON.parse(text);
  check(typeof source?.case_id === 'string' && /^[a-f0-9]{48}$/.test(source.case_id));
  const session = beginReview(readFacts);
  const { review } = session.submitWorker(JSON.stringify({
    schema: 'via.gpt.observations.v1', case_id: session.task.case_id,
    facts_sha256: source.facts_sha256, priorities: source.worker_priorities,
  }));
  check(review.facts.host_bytes_checked && review.facts.resources_checked === 33 &&
    JSON.stringify({ ...review, case_id: source.case_id }) === text);
  return {
    schema: 'via.authority.case.v1', operation: 'VIA_HOST_ONLY', version: '6.0.13',
    case_id: source.case_id, report_sha256: hash(text), facts_sha256: review.facts_sha256,
    manifest_sha256: review.facts.manifest_sha256, host_sha256: review.facts.host_sha256,
    engine_sha256: review.facts.engine_sha256, source_sha: review.facts.source_sha,
    // Optional supplemental observations are bound as bytes, never trusted declarations.
    supplement_sha256: supplementPath === undefined ? null : hash(readLocal(supplementPath)),
  };
}

export function openViaAuthority({ directory, hostPath, reportPath, supplementPath,
  path, create = false, currentPolicy }) {
  // Creating SQLite files in an inventoried tree would change the very
  // evidence we just checked. Reject the location before opening anything.
  check([path, directory, hostPath].every(p => typeof p === 'string' && isAbsolute(p)));
  const parent = realpathSync.native(dirname(path));
  for (const root of [directory, dirname(hostPath)]) {
    const rel = relative(realpathSync.native(root), parent);
    check(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel));
  }
  const criteria = { directory, hostPath, reportPath, supplementPath };
  const dossier = Object.freeze(deriveCase(criteria));
  const binding = value => hash(JSON.stringify(value));
  const readBinding = () => {
    const actual = binding(deriveCase(criteria));
    check(actual === binding(dossier));
    return actual;
  };
  const registry = openRegister({ path, create, readBinding, currentPolicy });
  return Object.freeze({
    dossier, status: registry.status, close: registry.close,
    // The operator retains the original privately. Only its digest and
    // the signed decision event are held in the local journal.
    submit(line, record) {
      check(typeof line === 'string' && Buffer.byteLength(line) <= 2048 &&
        Buffer.isBuffer(record) && record.length > 0 && record.length <= 65536 &&
        JSON.parse(line)?.record_sha256 === hash(record));
      return registry.accept(line);
    },
  });
}

function main(args) {
  const [action, path, directory, hostPath, reportPath, supplementPath] = args;
  check((args.length === 5 || args.length === 6) && (action === 'init' || action === 'inspect'));
  const service = openViaAuthority({ directory, hostPath, reportPath, supplementPath,
    path, create: action === 'init' });
  try {
    process.stdout.write(JSON.stringify({ dossier: service.dossier, register: service.status() }) + '\n');
  } finally { service.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch {
    process.stdout.write(JSON.stringify({ state: 'UNAVAILABLE', signing_authorized: false,
      release_authorized: false, activation_authorized: false }) + '\n');
    process.exitCode = 2;
  }
}
