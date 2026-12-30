import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { devNull as osNull, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditEditContract, validAuditReplacement } from './audit-edit-contracts.js';

// Git for Windows accepts /dev/null, but rejects the Win32 device path
// returned by node:os. Keep hooks and global config isolated on both hosts.
const devNull = process.platform === 'win32' ? '/dev/null' : osNull;
const execFileAsync = promisify(execFile);
const commitTrailer = 'Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>';
const signerPattern = /^(?:SHA256:[A-Za-z0-9+/]{43}|[A-F0-9]{40}|[A-F0-9]{64})$/;
const referenceTest = fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs', import.meta.url));
const fail = code => { throw Object.assign(new Error(code), { code }); };

// Candidate tests are executable repository code. They do not need the
// worker's credentials, signing-agent environment or user configuration.
// This is environment separation, not a filesystem/network sandbox.
const TEST_ENV_KEYS=new Set(['PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','LANG','LC_ALL','LC_CTYPE','TZ']);
async function command(program, args, cwd, { trim = true, testProcess = false } = {}) {
  let profile;
  try {
    let env;
    if(testProcess){
      profile=await mkdtemp(path.join(tmpdir(),'max3-test-profile-'));
      env=Object.fromEntries(Object.entries(process.env).filter(([key])=>TEST_ENV_KEYS.has(process.platform==='win32'?key.toUpperCase():key)));
      for(const key of ['CI','GITHUB_ACTIONS'])if(['true','1'].includes(process.env[key]))env[key]=process.env[key];
      Object.assign(env,{ HOME:profile, USERPROFILE:profile, APPDATA:profile, LOCALAPPDATA:profile,
        XDG_CONFIG_HOME:profile, XDG_CACHE_HOME:profile, XDG_DATA_HOME:profile,
        TMP:profile,TEMP:profile,TMPDIR:profile,GIT_CONFIG_NOSYSTEM:'1',
        GIT_CONFIG_GLOBAL:path.join(profile,'gitconfig'),GIT_TERMINAL_PROMPT:'0' });
    }else{
      // Git-specific environment can redirect object databases, refs, config
      // and signing/transport commands even when all argv are explicit.
      // Scope the effective Git configuration to this repository; retain
      // the separately provisioned OpenPGP home (when applicable).
      env=Object.fromEntries(Object.entries(process.env).filter(([key])=> {
        const name=key.toUpperCase();
        return !name.startsWith('GIT_') && !name.startsWith('SSH_') &&
          !['NODE_TEST_CONTEXT','NODE_OPTIONS','NODE_PATH'].includes(name);
      }));
      Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:devNull,
        GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never'});
    }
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
  } finally {
    if(profile)await rm(profile,{recursive:true,force:true});
  }
}

// Only the Companion command handler may supply the authority callback.
export async function executeMax3AuditEdit({ repoRoot, repository, branch, baseSha, workerSha,
  commandId, proposal, roadmapId, expectedSignerFingerprint, assertAuthority } = {}) {
  if (typeof assertAuthority !== 'function') fail('MAX3_AUTHORITY_CALLBACK_REQUIRED');
  const contract=auditEditContract(roadmapId);
  if (!contract) fail('MAX3_GIT_INPUT_INVALID');
  const {path:target,before,commitTitle,tests,testPaths}=contract;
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
  if (!await validAuditReplacement(contract,proposal.after)) fail('MAX3_GIT_EDIT_INVALID');

  const git = (args, cwd = repoRoot, options) => command('git', ['-c', `core.hooksPath=${devNull}`, ...args], cwd, options);
  let checkWorktreeRoot = null;
  const authorize = async () => {
    if (await assertAuthority() !== true) fail('MAX3_AUTHORITY_REQUIRED');
    // Authority callbacks may suspend while the filesystem changes.
    if (checkWorktreeRoot) await checkWorktreeRoot();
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
  if (!path.isAbsolute(common)) fail('MAX3_GIT_WORKTREE_ROOT_INVALID');
  const root = path.join(common, 'max3-worktrees');
  const comparable = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  // Never follow a redirected worktree root into another directory. Check
  // both the real Git common directory and its direct child, and remember
  // their filesystem identities. This is a point-in-time fence, not a
  // substitute for a native directory lease or an isolated account.
  const directoryIdentity = async directory => {
    try {
      const first = await lstat(directory, { bigint: true });
      if (!first.isDirectory() || first.isSymbolicLink() ||
          comparable(await realpath(directory)) !== comparable(directory))
        fail('MAX3_GIT_WORKTREE_ROOT_INVALID');
      const last = await lstat(directory, { bigint: true });
      if (!last.isDirectory() || last.isSymbolicLink() || first.dev !== last.dev || first.ino !== last.ino)
        fail('MAX3_GIT_WORKTREE_ROOT_INVALID');
      return { dev:last.dev, ino:last.ino };
    } catch { fail('MAX3_GIT_WORKTREE_ROOT_INVALID'); }
  };
  const commonIdentity = await directoryIdentity(common);
  try { await mkdir(root); }
  catch (error) { if (error?.code !== 'EEXIST') throw error; }
  const rootIdentity = await directoryIdentity(root);
  checkWorktreeRoot = async () => {
    for (const [directory, expected] of [[common,commonIdentity],[root,rootIdentity]]) {
      const actual = await directoryIdentity(directory);
      if (actual.dev !== expected.dev || actual.ino !== expected.ino)
        fail('MAX3_GIT_WORKTREE_ROOT_INVALID');
    }
  };
  await checkWorktreeRoot();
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
    await checkWorktreeRoot();
    await git(['worktree', 'add', '--detach', '--', verification, commitSha]);
    await checkWorktreeRoot();
    let verificationError;
    try {
      const verifiedFile = path.join(verification, ...target.split('/'));
      const verificationRoot = await realpath(verification);
      if (!(await lstat(verifiedFile)).isFile() ||
          !(await realpath(verifiedFile)).startsWith(verificationRoot + path.sep) ||
          !checkoutMatches(await readFile(verifiedFile, 'utf8')))
        fail('MAX3_GIT_PATH_INVALID');
      await authorize();
      await command(process.execPath, [referenceTest,contract.roadmapId], verification, {testProcess:true});
      for(const testPath of testPaths){
        await authorize();
        await command(process.execPath, ['--test', testPath], verification, {testProcess:true});
      }
      if (!checkoutMatches(await readFile(verifiedFile, 'utf8')) ||
          await git(['status', '--porcelain=v1', '--untracked-files=all'], verification) ||
          await git(['rev-parse', 'HEAD'], verification) !== commitSha)
        fail('MAX3_GIT_SCOPE_CHANGED');
      await authorize();
      await checkHead();
      if (await git(['rev-parse', '--verify', `${resultRef}^{commit}`]) !== commitSha)
        fail('MAX3_GIT_RECORDED_COMMIT_CHANGED');
      await verifySignature(commitSha,configuredSigner);
      await authorize();
      return { commit_sha: commitSha, base_sha: baseSha, worker_sha: workerSha,
        path: target, tests, result_ref: resultRef, roadmap_id:contract.roadmapId,
        signature_verified:true, signer_fingerprint:expectedSignerFingerprint };
    } catch (error) {
      verificationError = error;
      throw error;
    } finally {
      try { await checkWorktreeRoot(); await git(['worktree', 'remove', '--', verification]); }
      catch (error) {
        if (!verificationError) throw error;
        throw Object.assign(new Error(String(verificationError?.message || 'MAX3_GIT_RECONCILIATION_FAILED'),
          { cause: verificationError }), {
          code: verificationError?.code || 'MAX3_GIT_RECONCILIATION_FAILED',
          cleanup_code: error?.code || 'MAX3_GIT_CLEANUP_FAILED',
        });
      }
      if(!verificationError)await authorize();
    }
  }
  const worktree = path.join(root, commandId);
  try { await mkdir(worktree); }
  catch (error) {
    if (error?.code === 'EEXIST') fail('MAX3_GIT_WORKTREE_RECONCILIATION_REQUIRED');
    throw error;
  }
  await checkWorktreeRoot();
  await git(['fetch', '--no-tags', '--no-write-fetch-head', remote, ref]);
  await checkWorktreeRoot();
  await git(['worktree', 'add', '--detach', '--', worktree, baseSha]);
  await checkWorktreeRoot();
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
  await command(process.execPath, [referenceTest,contract.roadmapId], worktree, {testProcess:true});
  for(const testPath of testPaths){
    await authorize();
    await command(process.execPath, ['--test', testPath], worktree, {testProcess:true});
  }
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
  // The signer inspection may take time; recheck STOP before creating a signature.
  await authorize();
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
  await authorize();
  await git(['update-ref', '--create-reflog', resultRef, commitSha, '0'.repeat(40)]);
  // If authority disappears after creating the ref, keep the exact local
  // receipt for reconciliation and never return success under revoked authority.
  await authorize();
  await git(['worktree', 'remove', '--', worktree]);
  await authorize();
  return { commit_sha: commitSha, base_sha: baseSha, worker_sha: workerSha,
    path: target, tests, result_ref: resultRef, roadmap_id:contract.roadmapId,
    signature_verified:true, signer_fingerprint:expectedSignerFingerprint };
}

// Laboratory only. No signing configuration, network, linked worktree or
// shared object store. The snapshot is pre-positioned by the integrator.
export async function testLabGitEdit({snapshot,commandId,payload:p,assertAuthority}){
  const {labGitId,validLabGitPayload,testEvidence}=await import('./lab-git-contract.js');
  if(!labGitId(commandId)||!await validLabGitPayload(p)||!path.isAbsolute(snapshot))fail('MAX3_GIT_INPUT_INVALID');
  const check=async()=>{
    if(await assertAuthority()!==true||Date.now()>=p.owner_inference_deadline_ms)fail('MAX3_AUTHORITY_REQUIRED');
  };
  await check();
  const c=auditEditContract(p.max3_roadmap_id);
  const root=await mkdtemp(path.join(tmpdir(),'max3-audit-'));
  const work=path.join(root,'candidate');
  const git=(...args)=>command('git',['--no-replace-objects','-c','core.autocrlf=false','-c','core.hooksPath='+devNull,
    '-c','protocol.allow=never',...args],work,{testProcess:true});
  try{
    await command('git',['-c','protocol.allow=never','-c','protocol.file.allow=always','clone','--no-local',
      '--no-checkout','--no-tags','--single-branch','--branch',p.branch,'--',snapshot,work],root,{testProcess:true});
    await check();
    if(await git('rev-parse','HEAD')!==p.max3_base_sha)fail('MAX3_GIT_BASE_CHANGED');
    await git('checkout','--detach',p.max3_base_sha);
    const file=path.join(work,c.path);
    if(!(await lstat(file)).isFile()||await realpath(file)!==path.join(await realpath(work),c.path))fail('MAX3_GIT_PATH_INVALID');
    const before=await readFile(file,'utf8');
    if(before.split(c.before).length!==2)fail('MAX3_GIT_SOURCE_CHANGED');
    const after=before.replace(c.before,()=>p.proposal.after);
    await writeFile(file,after);
    await git('add','--',c.path);
    const tree=await git('write-tree');
    if(await git('diff','--cached','--name-status','--no-renames')!=='M\t'+c.path||
       await git('status','--porcelain=v1','--untracked-files=all')!=='M  '+c.path)fail('MAX3_GIT_SCOPE_CHANGED');
    const runs=[];
    for(const args of [[referenceTest,c.roadmapId],...c.testPaths.map(file=>['--test',file])]){
      await check();
      const tap=await command(process.execPath,['--test-reporter=tap',...args],work,{testProcess:true});
      const summary=/# tests (\d+)\r?\n# suites \d+\r?\n# pass (\d+)\r?\n# fail 0\r?\n# cancelled 0\r?\n# skipped 0\r?\n# todo 0\r?\n# duration_ms [\d.]+$/.exec(tap);
      if(!summary||Number(summary[1])===0||summary[1]!==summary[2])fail('MAX3_GIT_TEST_PROOF_INVALID');
      runs.push({name:c.tests[runs.length],passed:Number(summary[2]),tap_sha256:createHash('sha256').update(tap).digest('hex')});
    }
    await check();
    if(await readFile(file,'utf8')!==after||await git('write-tree')!==tree||
       await git('rev-parse','HEAD')!==p.max3_base_sha||
       await git('status','--porcelain=v1','--untracked-files=all')!=='M  '+c.path)fail('MAX3_GIT_SCOPE_CHANGED');
    await check();
    return testEvidence(commandId,p,tree,runs);
  }finally{await rm(root,{recursive:true,force:true});}
}
