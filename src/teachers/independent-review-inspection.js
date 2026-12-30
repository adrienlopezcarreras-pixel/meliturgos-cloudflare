import { createGitHubCodeReader } from '../capabilities/github-code-capabilities.js';
import { requireValue } from '../core/contracts.js';

const EXACT_SHA = /^[a-f0-9]{40}$/i;
const REVIEW_PATH = /^(?:src|tests|scripts|docs|assets)\/[A-Za-z0-9_./-]+\.(?:[cm]?js|tsx?|jsx|json|md|txt|ya?ml|css|html|sql|sh|ps1)$/i;
const MAX_PATHS = 8;
const GIT_TRUST_FIELDS = ['MEL_GITHUB_REPOSITORY','MEL_GITHUB_BRANCH','MEL_TEACHER_BRANCH','MEL_GITHUB_TOKEN'];

// Capture only the configured identity/transport context, never emit values.
export function captureIndependentInspectionTrust(env) {
  const values = GIT_TRUST_FIELDS.map(field => env[field]);
  return () => requireValue(GIT_TRUST_FIELDS.every((field,i) => env[field] === values[i]),
    'TEACHER_QUALIFICATION_TRUST_CHANGED', 409);
}

async function verifiedBlob(file) {
  if (typeof file?.content !== 'string' || !file.content.length ||
      !EXACT_SHA.test(String(file.sha || ''))) return null;
  const encoder = new TextEncoder();
  const bytes = encoder.encode(file.content);
  const header = encoder.encode('blob ' + bytes.length + '\0');
  const input = new Uint8Array(header.length + bytes.length);
  input.set(header);
  input.set(bytes, header.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', input));
  const sha = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return sha === file.sha.toLowerCase() ? { sha, bytes: bytes.length } : null;
}

/**
 * Manual, authenticated Teacher review preparation only. A caller supplies
 * paths to inspect, never trusted findings or proof of a successful test.
 * The configured candidate's exact remote SHA and actual Git blobs must
 * match. No inference, source changes, development grant or release occurs.
 */
export async function inspectIndependentTeacherCandidate({ env = {}, job, requested, candidate, fetchImpl = fetch, signal: callerSignal } = {}) {
  callerSignal?.throwIfAborted();
  const requireCurrentTrust = captureIndependentInspectionTrust(env);
  const repository = String(env.MEL_GITHUB_REPOSITORY || 'adrienlopezcarreras-pixel/meliturgos-cloudflare');
  const branch = String(env.MEL_GITHUB_BRANCH || 'candidate/mel-clean-autonomy').trim();
  const teacherBranch = String(env.MEL_TEACHER_BRANCH || branch).trim();
  requireValue(branch.startsWith('candidate/') && teacherBranch === branch,
    'TEACHER_CANDIDATE_BRANCH_INVALID', 409);
  const sha = String(candidate?.sha || '').toLowerCase();
  requireValue(EXACT_SHA.test(sha), 'TEACHER_TARGET_SHA_REQUIRED', 422);
  requireValue(candidate?.branch === branch &&
    (candidate.repository == null || candidate.repository === repository) &&
    (job?.candidate_branch == null || job.candidate_branch === branch) &&
    (job?.optional_context?.target_sha == null ||
      String(job.optional_context.target_sha).toLowerCase() === sha),
    'TEACHER_CANDIDATE_IDENTITY_MISMATCH', 409);
  requireValue(requested?.status === 'COMPLETE' && Array.isArray(requested.evidence) &&
    requested.evidence.length >= 1 && requested.evidence.length <= MAX_PATHS,
    'CODE_INSPECTION_REQUIRED', 422);
  const paths = requested.evidence.map(item => item?.path);
  requireValue(paths.every(path => typeof path === 'string' && path.length <= 240 &&
    REVIEW_PATH.test(path) && !path.includes('..') && !path.includes('//')) &&
    new Set(paths).size === paths.length, 'TEACHER_INSPECTION_PATHS_INVALID', 422);

  const timeout = AbortSignal.timeout(30_000);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
  const guard = () => { signal.throwIfAborted(); requireCurrentTrust(); };
  const reader = createGitHubCodeReader({ repository, branch, pinnedSha: sha,
    token: String(env.MEL_GITHUB_TOKEN || ''),
    fetchImpl: async (url, init = {}) => {
      // The reader can fall back to another URL after a failed fetch. A STOP
      // must prohibit that fallback as well as later pinned reads.
      guard();
      try {
        const response = await fetchImpl(url, { ...init, signal });
        guard();
        return response;
      } catch (error) {
        guard();
        throw error;
      }
    },
  });
  const checkHead = async () => {
    guard();
    const head = await reader.head().catch(error => { guard(); throw error; });
    guard();
    requireValue(head.remote_verified === true && head.sha === sha,
      'TEACHER_CANDIDATE_HEAD_UNVERIFIED', 409);
  };
  await checkHead();
  const evidence = [];
  for (const path of paths) {
    guard();
    const file = await reader.read(path).catch(error => { guard(); throw error; });
    guard();
    const blob = await verifiedBlob(file);
    guard();
    requireValue(file.path === path && file.branch === branch && file.repository === repository && blob,
      'TEACHER_INSPECTION_BLOB_UNVERIFIED', 409);
    evidence.push({ kind: 'CODE_READ', path, sha: blob.sha, bytes: blob.bytes,
      branch, repository, source_ref: sha });
  }
  await checkHead();
  return { candidate: { repository, branch, sha }, inspection: {
    status: 'COMPLETE', candidate_sha: sha, candidate_remote_verified: true,
    candidate_head_after: sha, evidence,
  }};
}
