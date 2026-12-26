import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { devNull } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

const execFileAsync = promisify(execFile);
const target = 'src/diagnostics/domain-audit.js';
const before = 'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS);';
const expected = 'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS && time(row?.created_at) <= now);';
const commitTitle = 'fix(audit): exclude future chat events';
const commitTrailer = 'Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>';
const signerPattern = /^(?:SHA256:[A-Za-z0-9+/]{43}|[A-F0-9]{40}|[A-F0-9]{64})$/;
const referenceTest = fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs', import.meta.url));
const fail = code => { throw Object.assign(new Error(code), { code }); };
const ast = source => JSON.stringify(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }),
  (key, value) => ['start', 'end', 'raw'].includes(key) ? undefined : value);
const expectedAst = ast(expected);

async function command(program, args, cwd, { trim = true } = {}) {
  try {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    delete env.GIT_INDEX_FILE;
    const result = await execFileAsync(program, args, {
      cwd, timeout: 110_000, maxBuffer: 1024 * 1024,
      env,
      windowsHide: true,
    });
    return trim ? result.stdout.trimEnd() : result.stdout;
  } catch (error) {
    throw Object.assign(new Error('MAX3_LOCAL_COMMAND_FAILED'), {
      code: 'MAX3_LOCAL_COMMAND_FAILED', exit_code: error.code,
      stderr: String(error.stderr || '').slice(0, 4000),
    });
  }
}

// Only the Companion command handler may supply the authority callback.
export async function executeMax3AuditEdit({ repoRoot, repository, branch, baseSha, workerSha,
  commandId, proposal, expectedSignerFingerprint, assertAuthority } = {}) {
  if (typeof assertAuthority !== 'function') fail('MAX3_AUTHORITY_CALLBACK_REQUIRED');
  if (typeof repoRoot !== 'string' || !path.isAbsolute(repoRoot) ||
      !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository || '') ||
      !/^candidate\/[A-Za-z0-9._/-]+$/.test(branch || '') ||
      branch.includes('..') || branch.includes('//') || branch.endsWith('/') ||
      !/^[a-f0-9]{40}$/.test(baseSha || '') || !/^[a-f0-9]{40}$/.test(workerSha || '') ||
      !/^[a-f0-9-]{36}$/.test(commandId || '') ||
      proposal?.base_sha !== baseSha || proposal?.worker_sha !== workerSha ||
      proposal?.path !== target || proposal?.before !== before ||
      typeof proposal?.after !== 'string' || proposal.after.length > 500)
    fail('MAX3_GIT_INPUT_INVALID');
  try { if (ast(proposal.after) !== expectedAst) fail('MAX3_GIT_EDIT_INVALID'); }
  catch { fail('MAX3_GIT_EDIT_INVALID'); }

  const git = (args, cwd = repoRoot, options) => command('git', ['-c', `core.hooksPath=${devNull}`, ...args], cwd, options);
  const authorize = async () => {
    if (await assertAuthority() !== true) fail('MAX3_AUTHORITY_REQUIRED');
  };
  const remote = `https://github.com/${repository}.git`;
  const ref = `refs/heads/${branch}`;
  const resultRef = `refs/max3/${commandId}`;
  const checkHead = async () => {
    const value = await git(['ls-remote', '--exit-code', remote, ref]);
    if (value !== `${baseSha}\t${ref}`) fail('MAX3_GIT_BASE_CHANGED');
  };
  // Verify Git objects, not just the checkout. Clean filters, index changes,
  // file modes or a concurrent writer can change the bytes Git will record.
  const verifyTree = async (treeish, code) => {
    if (await git(['diff', '--name-status', '--no-renames', baseSha, treeish, '--']) !== `M\t${target}`)
      fail(code);
    const mode = async revision => {
      const entry = await git(['ls-tree', revision, '--', target]);
      return /^(100644|100755) blob [a-f0-9]{40}\t/.exec(entry)?.[1];
    };
    const baseMode = await mode(baseSha);
    if (!baseMode || await mode(treeish) !== baseMode) fail(code);
    const original = await git(['show', `${baseSha}:${target}`], repoRoot, { trim: false });
    const recorded = await git(['show', `${treeish}:${target}`], repoRoot, { trim: false });
    if (original.split(before).length !== 2 || recorded !== original.replace(before, proposal.after))
      fail(code);
    return recorded;
  };
  // The worker's pinned fingerprint is independent of the model's proposal.
  // Local configuration must explicitly opt in to that exact key; never
  // select the ambient default key or fall back to an unsigned commit.
  const signer = async () => {
    if (typeof expectedSignerFingerprint !== 'string' || expectedSignerFingerprint !== expectedSignerFingerprint.trim() || !signerPattern.test(expectedSignerFingerprint))
      fail('MAX3_GIT_SIGNER_REQUIRED');
    let format, key, approved;
    try {
      [format,key,approved] = await Promise.all(['gpg.format','user.signingkey','max3.signerFingerprint']
        .map(name => git(['config','--local','--get-all',name])));
    } catch { fail('MAX3_GIT_SIGNER_CONFIGURATION_REQUIRED'); }
    if (approved !== expectedSignerFingerprint || !key || /[\r\n\0]/.test(key))
      fail('MAX3_GIT_SIGNER_MISMATCH');
    if (format === 'ssh' && expectedSignerFingerprint.startsWith('SHA256:')) {
      // Inspect a local key's public fingerprint before signing. An absolute
      // key path outside the editable repository is required.
      if (!path.isAbsolute(key)) fail('MAX3_GIT_SIGNER_CONFIGURATION_REQUIRED');
      let canonical, repo;
      try { [canonical,repo] = await Promise.all([realpath(key),realpath(repoRoot)]); }
      catch { fail('MAX3_GIT_SIGNER_CONFIGURATION_REQUIRED'); }
      const relative=path.relative(repo,canonical);
      if (relative === '' || (!relative.startsWith('..'+path.sep) && relative !== '..' && !path.isAbsolute(relative)))
        fail('MAX3_GIT_SIGNER_CONFIGURATION_REQUIRED');
      let info;
      try { info = await command('ssh-keygen',['-E','sha256','-lf',canonical],repoRoot); }
      catch { fail('MAX3_GIT_SIGNER_CONFIGURATION_REQUIRED'); }
      if (/^[0-9]+ (SHA256:[A-Za-z0-9+/]{43}) /.exec(info)?.[1] !== expectedSignerFingerprint)
        fail('MAX3_GIT_SIGNER_MISMATCH');
      return {format,key:canonical};
    }
    if (format === 'openpgp' && /^[A-F0-9]{40,64}$/.test(expectedSignerFingerprint) &&
        (key === expectedSignerFingerprint || key === expectedSignerFingerprint+'!'))
      return {format,key:expectedSignerFingerprint+'!'};
    fail('MAX3_GIT_SIGNER_CONFIGURATION_REQUIRED');
  };
  const verifySignature = async (sha, configuredSigner) => {
    if (JSON.stringify(await signer()) !== JSON.stringify(configuredSigner))
      fail('MAX3_GIT_SIGNER_MISMATCH');
    try {
      await git(['-c',`gpg.format=${configuredSigner.format}`,'verify-commit',sha]);
      const summary=await git(['-c',`gpg.format=${configuredSigner.format}`,
        'show','--no-show-signature','-s','--format=%G?%n%GF%n%B',sha]);
      if (summary !== `G\n${expectedSignerFingerprint}\n${commitTitle}\n\n${commitTrailer}`)
        fail('MAX3_GIT_SIGNATURE_INVALID');
    } catch { fail('MAX3_GIT_SIGNATURE_INVALID'); }
  };
  await authorize();
  const configuredSigner=await signer();
  await checkHead();
  const common = await git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const root = path.join(common, 'max3-worktrees');
  await mkdir(root, { recursive: true });
  if (await git(['for-each-ref', '--format=%(refname)', resultRef])) {
    const commitSha = await git(['rev-parse', '--verify', `${resultRef}^{commit}`]);
    if (!/^[a-f0-9]{40}$/.test(commitSha) ||
        await git(['rev-list', '--parents', '-n', '1', commitSha]) !== `${commitSha} ${baseSha}`)
      fail('MAX3_GIT_RECORDED_COMMIT_INVALID');
    const committed = await verifyTree(commitSha, 'MAX3_GIT_RECORDED_COMMIT_INVALID');
    await verifySignature(commitSha,configuredSigner);
    const checkoutMatches = text => text === committed || text === committed.replace(/\r?\n/g, '\r\n');
    await authorize();
    const verification = path.join(root, `${commandId}-verify`);
    try { await mkdir(verification); }
    catch (error) {
      if (error?.code === 'EEXIST') fail('MAX3_GIT_RECONCILIATION_WORKTREE_EXISTS');
      throw error;
    }
    await git(['worktree', 'add', '--detach', '--', verification, commitSha]);
    let verificationError;
    try {
      const verifiedFile = path.join(verification, ...target.split('/'));
      const verificationRoot = await realpath(verification);
      if (!(await lstat(verifiedFile)).isFile() ||
          !(await realpath(verifiedFile)).startsWith(verificationRoot + path.sep) ||
          !checkoutMatches(await readFile(verifiedFile, 'utf8')))
        fail('MAX3_GIT_PATH_INVALID');
      await authorize();
      await command(process.execPath, [referenceTest], verification);
      await authorize();
      await command(process.execPath, ['--test', 'tests/domain-audit.test.mjs'], verification);
      if (!checkoutMatches(await readFile(verifiedFile, 'utf8')) ||
          await git(['status', '--porcelain=v1', '--untracked-files=all'], verification) ||
          await git(['rev-parse', 'HEAD'], verification) !== commitSha)
        fail('MAX3_GIT_SCOPE_CHANGED');
      await authorize();
      await checkHead();
      if (await git(['rev-parse', '--verify', `${resultRef}^{commit}`]) !== commitSha)
        fail('MAX3_GIT_RECORDED_COMMIT_CHANGED');
      await verifySignature(commitSha,configuredSigner);
      return { commit_sha: commitSha, base_sha: baseSha, worker_sha: workerSha,
        path: target, tests: ['max3-audit-regression', 'domain-audit'], result_ref: resultRef,
        signature_verified:true, signer_fingerprint:expectedSignerFingerprint };
    } catch (error) {
      verificationError = error;
      throw error;
    } finally {
      try { await git(['worktree', 'remove', '--', verification]); }
      catch (error) {
        if (!verificationError) throw error;
        throw Object.assign(new Error(String(verificationError?.message || 'MAX3_GIT_RECONCILIATION_FAILED'),
          { cause: verificationError }), {
          code: verificationError?.code || 'MAX3_GIT_RECONCILIATION_FAILED',
          cleanup_code: error?.code || 'MAX3_GIT_CLEANUP_FAILED',
        });
      }
    }
  }
  const worktree = path.join(root, commandId);
  try { await mkdir(worktree); }
  catch (error) {
    if (error?.code === 'EEXIST') fail('MAX3_GIT_WORKTREE_RECONCILIATION_REQUIRED');
    throw error;
  }
  await git(['fetch', '--no-tags', '--no-write-fetch-head', remote, ref]);
  await git(['worktree', 'add', '--detach', '--', worktree, baseSha]);
  const file = path.join(worktree, ...target.split('/'));
  const rootPath = await realpath(worktree);
  if (!(await lstat(file)).isFile() || !(await realpath(file)).startsWith(rootPath + path.sep))
    fail('MAX3_GIT_PATH_INVALID');
  const original = await readFile(file, 'utf8');
  if (original.split(before).length !== 2) fail('MAX3_GIT_SOURCE_CHANGED');
  const changed = original.replace(before, proposal.after);

  await authorize();
  await checkHead();
  await writeFile(file, changed, 'utf8');
  await authorize();
  await command(process.execPath, [referenceTest], worktree);
  await authorize();
  await command(process.execPath, ['--test', 'tests/domain-audit.test.mjs'], worktree);
  if (await readFile(file, 'utf8') !== changed) fail('MAX3_GIT_TEST_MODIFIED_SOURCE');
  const status = await git(['status', '--porcelain=v1', '--untracked-files=all'], worktree);
  if (status !== ` M ${target}`) fail('MAX3_GIT_SCOPE_CHANGED');
  await authorize();
  await checkHead();
  await git(['add', '--', target], worktree);
  const stagedTree = await git(['write-tree'], worktree);
  await verifyTree(stagedTree, 'MAX3_GIT_STAGED_TREE_INVALID');
  await authorize();
  if (JSON.stringify(await signer()) !== JSON.stringify(configuredSigner))
    fail('MAX3_GIT_SIGNER_MISMATCH');
  await git(['-c', 'user.name=MEL MAX3', '-c', 'user.email=max3@localhost',
    '-c',`gpg.format=${configuredSigner.format}`, 'commit', `-S${configuredSigner.key}`,
    '-m', commitTitle, '-m', commitTrailer], worktree);
  const commitSha = await git(['rev-parse', 'HEAD'], worktree);
  if (await git(['rev-list', '--parents', '-n', '1', commitSha], worktree) !== `${commitSha} ${baseSha}`)
    fail('MAX3_GIT_PARENT_MISMATCH');
  if (await git(['rev-parse', `${commitSha}^{tree}`], worktree) !== stagedTree)
    fail('MAX3_GIT_COMMITTED_TREE_INVALID');
  await verifyTree(commitSha, 'MAX3_GIT_COMMITTED_TREE_INVALID');
  await verifySignature(commitSha,configuredSigner);
  await authorize();
  // A candidate can change while the local commit is being created. Preserve
  // the detached worktree for reconciliation rather than expose a stale result.
  await checkHead();
  await git(['update-ref', '--create-reflog', resultRef, commitSha, '0'.repeat(40)]);
  await git(['worktree', 'remove', '--', worktree]);
  return { commit_sha: commitSha, base_sha: baseSha, worker_sha: workerSha,
    path: target, tests: ['max3-audit-regression', 'domain-audit'], result_ref: resultRef,
    signature_verified:true, signer_fingerprint:expectedSignerFingerprint };
}
