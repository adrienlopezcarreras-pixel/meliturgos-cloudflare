import { inspectModuleLabRequest } from './module-development-pipeline.js';
import { validateModuleLabGrantId, verifyModuleLabAdmissionProof } from './module-lab-authorization-proof.js';

const SHA = /^[a-f0-9]{40}$/;
const MAX_FILES = 8;
const MAX_TOTAL_BYTES = 720_000;
const fail = code => { throw Object.assign(new Error(code), { code, status: 409 }); };
const validPath = value => typeof value === 'string' && value.length <= 500 &&
  /^(?:src|tests|docs)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:[cm]?js|tsx?|jsx|json|md|css|html|sql|ya?ml)$/.test(value) &&
  !value.split('/').some(part => part === '.' || part === '..') && !value.includes('..');

async function gitBlobIdentity(bytes) {
  // Git SHA-1 is used only to recompute the repository's blob identifier,
  // never as a signature or independent authorization proof.
  const header = new TextEncoder().encode('blob ' + bytes.length + '\0');
  const data = new Uint8Array(header.length + bytes.length);
  data.set(header);
  data.set(bytes, header.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', data));
  return [...digest].map(x => x.toString(16).padStart(2, '0')).join('');
}

/** An actual, scoped source-read receipt. Never an audit of code semantics,
 * proof of a repository-wide inspection or authorization to mutate anything.
 * The reader and deployed SHA come exclusively from the server composition.
 */
export async function inspectModuleLabSourcePreflight({ env, goal, paths, reader, deployedSha, actor, signal, authorizationId } = {}) {
  const owner = String(env?.MELITURGOS_USER || '');
  if (!owner || actor !== owner) fail('MODULE_LAB_INSPECTION_OWNER_REQUIRED');
  if (authorizationId !== undefined) validateModuleLabGrantId(authorizationId);
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_FILES ||
      paths.some(path => !validPath(path)) || new Set(paths).size !== paths.length)
    fail('MODULE_LAB_INSPECTION_SCOPE_INVALID');
  if (typeof deployedSha !== 'string' || !SHA.test(deployedSha) ||
      reader?.pinned_sha !== deployedSha || reader?.content_ref !== deployedSha ||
      typeof reader.approvedSnapshot !== 'function' || typeof reader.read !== 'function')
    fail('MODULE_LAB_INSPECTION_PIN_REQUIRED');

  const result = await inspectModuleLabRequest({ env, goal, signal, inspect: async () => {
    const snapshot = await reader.approvedSnapshot();
    if (snapshot?.remote_verified !== true || snapshot.pinned !== true || snapshot.sha !== deployedSha ||
        snapshot.repository !== reader.repository || snapshot.branch !== reader.branch)
      fail('MODULE_LAB_INSPECTION_SNAPSHOT_MISMATCH');
    const evidence = [];
    let total = 0;
    for (const path of paths) {
      signal?.throwIfAborted();
      // The canonical reader enforces denylisted paths and per-file bounds.
      const source = await reader.read(path);
      signal?.throwIfAborted();
      if (source?.path !== path || source.repository !== snapshot.repository || source.branch !== snapshot.branch ||
          typeof source.content !== 'string' || typeof source.sha !== 'string' || !SHA.test(source.sha) ||
          source.partial === true || (source.source_ref != null && source.source_ref !== deployedSha))
        fail('MODULE_LAB_INSPECTION_BLOB_UNVERIFIED');
      const bytes = new TextEncoder().encode(source.content);
      total += bytes.length;
      if (total > MAX_TOTAL_BYTES) fail('MODULE_LAB_INSPECTION_BUDGET_EXCEEDED');
      if (await gitBlobIdentity(bytes) !== source.sha) fail('MODULE_LAB_INSPECTION_BLOB_UNVERIFIED');
      // Deliberately return only identity and size, not raw code or excerpts.
      evidence.push({ path, blob_sha: source.sha, bytes: bytes.length });
    }
    return { status: 'COMPLETE', scope: 'SELECTED_FILES_ONLY', source_sha: deployedSha,
      repository: snapshot.repository, branch: snapshot.branch, evidence,
      total_bytes: total, semantic_review_performed: false, repository_wide: false };
  } });
  // Keep the existing negative preflight top-level verdict: legacy callers
  // must never mistake a completed read for an affirmative development gate.
  const authorization = authorizationId === undefined ? undefined : await verifyModuleLabAdmissionProof({
    env, grantId: authorizationId, owner: actor, goal: result.goal, inspection: result.inspection,
    executionPolicy: result.preflight.execution_policy || 'DEFAULT', signal
  });
  return { ...result.preflight, read_inspection_status: result.status,
    inspection: result.inspection, ...(authorization ? { authorization_proof: authorization } : {}),
    activation_allowed: false, release_gate_required: true };
}
