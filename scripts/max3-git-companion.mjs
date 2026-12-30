import { execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import path from 'node:path';

const git = promisify(execFile);
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const incoming = lines[Symbol.asyncIterator]();
try {
  const first = await incoming.next();
  if (first.done || first.value.length > 16000) throw new Error('MAX3_INPUT_INVALID');
  const { repoRoot, commandId, payload } = JSON.parse(first.value);
  if (!path.isAbsolute(repoRoot || '') ||
      !/^[a-f0-9]{40}$/.test(payload?.max3_worker_sha || '')) throw new Error('MAX3_INPUT_INVALID');
  const lab=process.argv[2]==='--lab-tests-only';
  if(lab!==commandId?.startsWith('lab-command-'))throw new Error('MAX3_LAB_MODE_MISMATCH');
  // The isolated Node child has no global Git configuration. Only the two
  // checks of the administrator-owned runner need this fixed exception.
  const runner = 'C:/Program Files/MEL-MAX3/audit-runner';
  const readOptions = lab && process.platform === 'win32' &&
    repoRoot === path.win32.normalize(runner) && path.dirname(import.meta.dirname) === repoRoot
    ? ['-c', 'safe.directory=' + runner] : [];
  const head = await git('git', [...readOptions, 'rev-parse', 'HEAD'], { cwd: repoRoot, windowsHide: true });
  if (head.stdout.trim() !== payload.max3_worker_sha) throw new Error('MAX3_EXECUTOR_SHA_MISMATCH');
  await git('git', [...readOptions, 'diff', '--exit-code', payload.max3_worker_sha, '--',
    'scripts/max3-git-companion.mjs', 'scripts/max3-audit-regression.mjs', 'src/max3/local-git-executor.mjs','src/max3/audit-edit-contracts.js',...(lab?['src/max3/lab-git-contract.js','package.json']:[])],
  { cwd: repoRoot, windowsHide: true });
  // Load executable code only after checking the exact committed source of
  // both the adapter and the shared contract registry.
  const {executeMax3AuditEdit,testLabGitEdit}=await import('../src/max3/local-git-executor.mjs');
  const assertAuthority = async () => {
    console.log(JSON.stringify({ type: 'authority' }));
    const reply = await incoming.next();
    return !reply.done && reply.value === 'AUTHORIZED';
  };
  const result = lab ? await testLabGitEdit({snapshot:repoRoot,commandId,payload,assertAuthority})
    : await executeMax3AuditEdit({ repoRoot, commandId, assertAuthority,
    repository: payload.repository, branch: payload.branch, baseSha: payload.max3_base_sha,
    workerSha: payload.max3_worker_sha, proposal: payload.proposal,
    expectedSignerFingerprint:payload.max3_signer_fingerprint, roadmapId:payload.max3_roadmap_id });
  console.log(JSON.stringify({ type: 'result', action: 'sovereignty.source_control.max3_audit', ...result }));
} catch (error) {
  console.error(String(error?.code || error?.message || 'MAX3_GIT_FAILED').slice(0, 200));
  process.exitCode = 1;
} finally {
  lines.close();
}
