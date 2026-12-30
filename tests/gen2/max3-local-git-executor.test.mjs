import { preEditSource } from '../helpers/max3-pre-edit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { executeMax3AuditEdit } from '../../src/max3/local-git-executor.mjs';
import {copyArchitectureMissionSources,copyDevelopmentMissionSources,copyLifeMissionSources,copyBackupProofMissionSources,copyDeepAuditMissionSources,copyManifestReadinessMissionSources,copyDomainAuditMissionSources} from '../helpers/max3-architecture-fixture.mjs';
import { auditEditContract, auditContractForTask } from '../../src/max3/audit-edit-contracts.js';
import { makeFixtureSigner } from '../helpers/max3-git-signing-fixture.mjs';

const originalLine = 'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS);';
const correctedLine = 'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS && time(row?.created_at) <= now);';
const backupBefore='const backup = time(lastBackupAt);';
const backupAfter='const backup = time(lastBackupAt) <= now ? time(lastBackupAt) : 0;';
const commandId = '12345678-1234-1234-1234-123456789abc';
const run = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function fixture(t, { failTest = false, mutateTest = false, outcomeSource = false, architectureSource = false, developmentSource = false, lifeSource = false, backupProofSource = false, deepAuditSource = false, manifestReadinessSource = false, domainSource = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'max3-git-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo'), remote = path.join(root, 'remote.git');
  await mkdir(repo);
  run(root, 'init', '--bare', remote);
  run(repo, 'init', '-b', 'candidate/test');
  run(repo, 'config', 'user.name', 'Test');
  run(repo, 'config', 'user.email', 'test@localhost');
  await mkdir(path.join(repo, 'src/diagnostics'), { recursive: true });
  await mkdir(path.join(repo, 'tests'));
  await writeFile(path.join(repo, 'package.json'), '{"type":"module"}\n');
  await writeFile(path.join(repo, 'src/diagnostics/domain-audit.js'), `
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const time = value => value;
export function auditChat(events, { now }) {
  ${originalLine}
  return week.length ? [{ code: 'CHAT_RAW_TOOL_CALL_SHOWN',
    evidence_refs: week.map(row => ({ id: row.id })) }] : [];
}
const DAY_MS=24*60*60*1000;
export function auditCore({lastBackupAt}={}, {now=Date.now()}={}) {
  const findings=[];
  ${backupBefore}
  if(lastBackupAt===undefined)return findings;
  if(!backup || now-backup>3*DAY_MS) findings.push({code:'BACKUP_STALE',detail:backup?'ancienne sauvegarde':'aucune sauvegarde enregistrée'});
  return findings;
}
`);
  await writeFile(path.join(repo, 'tests/domain-audit.test.mjs'),
    `import test from 'node:test'; import assert from 'node:assert/strict'; import { writeFileSync } from 'node:fs'; test('existing', () => { ${mutateTest ? "writeFileSync('src/diagnostics/domain-audit.js', 'tampered');" : ''} assert.equal(${failTest ? 'false' : 'true'}, true); });\n`);
  if(outcomeSource) {
    for(const file of ['src/diagnostics/outcome-loop.js','src/diagnostics/self-audit-supervisor.js','tests/outcome-loop.test.mjs'])
      await cp(new URL('../../'+file,import.meta.url),path.join(repo,file));
  }
  if(architectureSource) await copyArchitectureMissionSources(repo);
  if(developmentSource) await copyDevelopmentMissionSources(repo);
  if(lifeSource) await copyLifeMissionSources(repo);
  if(backupProofSource) await copyBackupProofMissionSources(repo);
  if(deepAuditSource) await copyDeepAuditMissionSources(repo);
  if(manifestReadinessSource) await copyManifestReadinessMissionSources(repo);
  if(domainSource) await copyDomainAuditMissionSources(repo);
  const task = outcomeSource ? 'MEL-AUDIT-07' : architectureSource ? 'MEL-AUDIT-04'
    : lifeSource ? 'MEL-LIFE-01' : backupProofSource ? 'MEL-MANIFEST-04'
    : deepAuditSource ? 'MEL-MANIFEST-05' : manifestReadinessSource ? 'MEL-MANIFEST-01'
    : domainSource ? 'MEL-AUDIT-03' : null;
  for (const id of developmentSource ? ['MEL-AUDIT-02', 'MEL-AUDIT-06'] : task ? [task] : []) {
    const file = auditEditContract(id).path;
    await writeFile(path.join(repo, file), preEditSource(file));
  }
  run(repo, 'add', '.');
  run(repo, 'commit', '-m', 'fixture');
  const baseSha = run(repo, 'rev-parse', 'HEAD');
  run(repo, 'remote', 'add', 'fixture', remote);
  run(repo, 'push', 'fixture', 'candidate/test');
  run(repo, 'config', `url.${pathToFileURL(remote).href}.insteadOf`, 'https://github.com/test/repo.git');
  const signer=await makeFixtureSigner(root,repo);
  return { repo, remote, baseSha, root, signer };
}

function options(f, assertAuthority = async () => true) {
  return { repoRoot: f.repo, repository: 'test/repo', branch: 'candidate/test', baseSha: f.baseSha,
    workerSha: 'a'.repeat(40), commandId, roadmapId:'MEL-AUDIT-03', assertAuthority, expectedSignerFingerprint:f.signer.fingerprint,
    proposal: { base_sha: f.baseSha, worker_sha: 'a'.repeat(40),
      path: 'src/diagnostics/domain-audit.js', before: originalLine, after: correctedLine } };
}

test('MAX3 adapter tests the scoped edit before committing directly on the expected base', async t => {
  const f = await fixture(t);
  const result = await executeMax3AuditEdit(options(f));
  assert.equal(run(f.repo, 'rev-parse', `${result.result_ref}^`), f.baseSha);
  assert.equal(run(f.repo, 'rev-parse', result.result_ref), result.commit_sha);
  assert.deepEqual(result.tests, ['max3-audit-regression', 'domain-audit']);
  assert.equal(result.signature_verified,true);
  assert.equal(result.signer_fingerprint,f.signer.fingerprint);
  assert.equal(run(f.repo,'show','-s','--format=%G?%n%GF',result.commit_sha),`G\n${f.signer.fingerprint}`);
  assert.deepEqual(run(f.repo, 'diff-tree', '--no-commit-id', '--name-only', '-r', result.commit_sha).split('\n'),
    ['src/diagnostics/domain-audit.js']);
  assert.ok((await readFile(path.join(f.repo, 'src/diagnostics/domain-audit.js'), 'utf8')).includes(originalLine));
  assert.equal(run(f.repo, 'rev-parse', 'HEAD'), f.baseSha);
  const reconciled = await executeMax3AuditEdit(options(f));
  assert.deepEqual(reconciled, result);
  assert.equal(run(f.repo, 'rev-parse', result.result_ref), result.commit_sha);
  assert.equal(run(f.repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
});

test('MAX3 refuses a recorded ref that is not the authorized edit', async t => {
  const f = await fixture(t);
  run(f.repo, 'update-ref', `refs/max3/${commandId}`, f.baseSha);
  await assert.rejects(executeMax3AuditEdit(options(f)), { code: 'MAX3_GIT_RECORDED_COMMIT_INVALID' });
  assert.equal(run(f.repo, 'rev-parse', `refs/max3/${commandId}`), f.baseSha);
});

test('MAX3 reconciles a recorded result while the interrupted worktree remains', async t => {
  const f = await fixture(t);
  const result = await executeMax3AuditEdit(options(f));
  const worktree = path.join(f.repo, '.git', 'max3-worktrees', commandId);
  run(f.repo, 'worktree', 'add', '--detach', worktree, result.commit_sha);
  assert.deepEqual(await executeMax3AuditEdit(options(f)), result);
  assert.equal(run(worktree, 'rev-parse', 'HEAD'), result.commit_sha);
  assert.equal(run(f.repo, 'rev-parse', result.result_ref), result.commit_sha);
});

test('MAX3 reconciles a recorded commit with Windows-style checkout conversion', async t => {
  const f = await fixture(t);
  run(f.repo, 'config', 'core.autocrlf', 'true');
  const result = await executeMax3AuditEdit(options(f));
  assert.deepEqual(await executeMax3AuditEdit(options(f)), result);
  assert.equal(run(f.repo, 'rev-parse', result.result_ref), result.commit_sha);
});

test('MAX3 preserves an unrecorded worktree rather than creating a second commit', async t => {
  const f = await fixture(t);
  const worktree = path.join(f.repo, '.git', 'max3-worktrees', commandId);
  await mkdir(path.dirname(worktree), { recursive: true });
  run(f.repo, 'worktree', 'add', '--detach', worktree, f.baseSha);
  const file = path.join(worktree, 'src/diagnostics/domain-audit.js');
  await writeFile(file, (await readFile(file, 'utf8')).replace(originalLine, correctedLine));
  run(worktree, 'add', 'src/diagnostics/domain-audit.js');
  run(worktree, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'interrupted');
  const commit = run(worktree, 'rev-parse', 'HEAD');
  await assert.rejects(executeMax3AuditEdit(options(f)), { code: 'MAX3_GIT_WORKTREE_RECONCILIATION_REQUIRED' });
  assert.equal(run(worktree, 'rev-parse', 'HEAD'), commit);
  assert.equal(run(f.repo, 'for-each-ref', '--format=%(refname)', `refs/max3/${commandId}`), '');
});

test('MAX3 refuses a recorded commit with extra changes in the permitted file', async t => {
  const f = await fixture(t);
  const file = path.join(f.repo, 'src/diagnostics/domain-audit.js');
  await writeFile(file, (await readFile(file, 'utf8')).replace(originalLine, correctedLine) + '\n// extra\n');
  run(f.repo, 'add', 'src/diagnostics/domain-audit.js');
  run(f.repo, 'commit', '-m', 'forged');
  const forged = run(f.repo, 'rev-parse', 'HEAD');
  run(f.repo, 'update-ref', `refs/max3/${commandId}`, forged);
  await assert.rejects(executeMax3AuditEdit(options(f)), { code: 'MAX3_GIT_RECORDED_COMMIT_INVALID' });
  assert.equal(run(f.repo, 'rev-parse', `refs/max3/${commandId}`), forged);
});

test('MAX3 rechecks tests before accepting a recorded commit', async t => {
  const f = await fixture(t, { failTest: true });
  const file = path.join(f.repo, 'src/diagnostics/domain-audit.js');
  await writeFile(file, (await readFile(file, 'utf8')).replace(originalLine, correctedLine));
  run(f.repo, 'add', 'src/diagnostics/domain-audit.js');
  run(f.repo, 'commit', '-S', '-m', 'fix(audit): exclude future chat events',
    '-m','Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>');
  const commit = run(f.repo, 'rev-parse', 'HEAD');
  run(f.repo, 'update-ref', `refs/max3/${commandId}`, commit);
  await assert.rejects(executeMax3AuditEdit(options(f)), { code: 'MAX3_LOCAL_COMMAND_FAILED' });
  assert.equal(run(f.repo, 'rev-parse', `refs/max3/${commandId}`), commit);
});

test('MAX3 rejects a test that changes the recorded source during reconciliation', async t => {
  const f = await fixture(t, { mutateTest: true });
  const file = path.join(f.repo, 'src/diagnostics/domain-audit.js');
  await writeFile(file, (await readFile(file, 'utf8')).replace(originalLine, correctedLine));
  run(f.repo, 'add', 'src/diagnostics/domain-audit.js');
  run(f.repo, 'commit', '-S', '-m', 'fix(audit): exclude future chat events',
    '-m','Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>');
  const commit = run(f.repo, 'rev-parse', 'HEAD');
  run(f.repo, 'update-ref', `refs/max3/${commandId}`, commit);
  await assert.rejects(executeMax3AuditEdit(options(f)),
    { code: 'MAX3_GIT_SCOPE_CHANGED', cleanup_code: 'MAX3_LOCAL_COMMAND_FAILED' });
  assert.equal(run(f.repo, 'rev-parse', `refs/max3/${commandId}`), commit);
});

test('MAX3 refuses to reconcile a recorded commit after authority is revoked', async t => {
  const f = await fixture(t);
  const result = await executeMax3AuditEdit(options(f));
  await assert.rejects(executeMax3AuditEdit(options(f, async () => false)), { code: 'MAX3_AUTHORITY_REQUIRED' });
  assert.equal(run(f.repo, 'rev-parse', result.result_ref), result.commit_sha);
});

test('MAX3 does not run two reconciliations of the same command concurrently', async t => {
  const f = await fixture(t);
  const result = await executeMax3AuditEdit(options(f));
  let release, started, checks = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { started = resolve; });
  const first = executeMax3AuditEdit(options(f, async () => {
    if (++checks === 3) { started(); await gate; }
    return true;
  }));
  try {
    await ready;
    await assert.rejects(executeMax3AuditEdit(options(f)), { code: 'MAX3_GIT_RECONCILIATION_WORKTREE_EXISTS' });
  } finally { release(); }
  assert.deepEqual(await first, result);
});

test('MAX3 adapter refuses a concurrent remote update before applying the edit', async t => {
  const f = await fixture(t);
  let checks = 0;
  const authority = async () => {
    if (++checks !== 2) return true;
    await writeFile(path.join(f.repo, 'concurrent.txt'), 'new commit\n');
    run(f.repo, 'add', 'concurrent.txt');
    run(f.repo, 'commit', '-m', 'concurrent');
    run(f.repo, 'push', 'fixture', 'candidate/test');
    return true;
  };
  await assert.rejects(executeMax3AuditEdit(options(f, authority)), { code: 'MAX3_GIT_BASE_CHANGED' });
  const worktree = path.join(f.repo, '.git', 'max3-worktrees', commandId);
  assert.ok((await readFile(path.join(worktree, 'src/diagnostics/domain-audit.js'), 'utf8')).includes(originalLine));
});

test('MAX3 adapter never commits after a failed test or revoked authority', async t => {
  for (const reason of ['test', 'revoke']) {
    const f = await fixture(t, { failTest: reason === 'test' });
    let checks = 0;
    const authority = async () => {
      if (++checks === 5 && reason === 'revoke') throw new Error('REVOKED');
      return true;
    };
    await assert.rejects(executeMax3AuditEdit(options(f, authority)));
    const worktree = path.join(f.repo, '.git', 'max3-worktrees', commandId);
    assert.equal(run(worktree, 'rev-parse', 'HEAD'), f.baseSha);
  }
});

test('MAX3 adapter refuses missing authority and extra code before creating a worktree', async t => {
  const f = await fixture(t);
  await assert.rejects(executeMax3AuditEdit(options(f, async () => false)), { code: 'MAX3_AUTHORITY_REQUIRED' });
  const forged = options(f);
  forged.proposal.after += '\nprocess.exit(0);';
  await assert.rejects(executeMax3AuditEdit(forged), { code: 'MAX3_GIT_EDIT_INVALID' });
  assert.equal(run(f.repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
});

test('MAX3 adapter refuses a remote update after tests and before the commit', async t => {
  const f = await fixture(t);
  let checks = 0;
  const authority = async () => {
    if (++checks === 5) {
      await writeFile(path.join(f.repo, 'concurrent.txt'), 'new commit\n');
      run(f.repo, 'add', 'concurrent.txt');
      run(f.repo, 'commit', '-m', 'concurrent');
      run(f.repo, 'push', 'fixture', 'candidate/test');
    }
    return true;
  };
  await assert.rejects(executeMax3AuditEdit(options(f, authority)), { code: 'MAX3_GIT_BASE_CHANGED' });
  const worktree = path.join(f.repo, '.git', 'max3-worktrees', commandId);
  assert.equal(run(worktree, 'rev-parse', 'HEAD'), f.baseSha);
});

test('MAX3 refuses altered staged bytes even after the tests passed', async t => {
  const f = await fixture(t);
  let checks = 0;
  const authority = async () => {
    if (++checks === 5) {
      const file = path.join(f.repo, '.git', 'max3-worktrees', commandId, 'src/diagnostics/domain-audit.js');
      await writeFile(file, (await readFile(file, 'utf8')) + '\n// unauthorized after tests\n');
    }
    return true;
  };
  await assert.rejects(executeMax3AuditEdit(options(f, authority)), { code: 'MAX3_GIT_STAGED_TREE_INVALID' });
  assert.equal(run(f.repo, 'for-each-ref', '--format=%(refname)', `refs/max3/${commandId}`), '');
  assert.equal(run(path.join(f.repo, '.git', 'max3-worktrees', commandId), 'rev-parse', 'HEAD'), f.baseSha);
});

test('MAX3 rechecks owner authority after staging and before creating a commit', async t => {
  const f = await fixture(t);
  let checks = 0;
  await assert.rejects(executeMax3AuditEdit(options(f, async () => ++checks !== 6)),
    { code: 'MAX3_AUTHORITY_REQUIRED' });
  assert.equal(run(f.repo, 'for-each-ref', '--format=%(refname)', `refs/max3/${commandId}`), '');
  assert.equal(run(path.join(f.repo, '.git', 'max3-worktrees', commandId), 'rev-parse', 'HEAD'), f.baseSha);
});

test('MAX3 rechecks owner STOP after signer verification and before the signature side effect', async t => {
  const f = await fixture(t);
  let checks = 0;
  await assert.rejects(executeMax3AuditEdit(options(f, async () => ++checks !== 7)),
    { code: 'MAX3_AUTHORITY_REQUIRED' });
  assert.equal(run(f.repo, 'for-each-ref', '--format=%(refname)', `refs/max3/${commandId}`), '');
  const worktree = path.join(f.repo, '.git', 'max3-worktrees', commandId);
  assert.equal(run(worktree, 'rev-parse', 'HEAD'), f.baseSha);
  assert.equal(run(worktree, 'diff', '--cached', '--name-only'), 'src/diagnostics/domain-audit.js');
});

test('MAX3 refuses a candidate update after commit and before recording the result ref', async t => {
  const f = await fixture(t);
  let checks = 0;
  const authority = async () => {
    if (++checks === 8) {
      await writeFile(path.join(f.repo, 'concurrent.txt'), 'new commit\n');
      run(f.repo, 'add', 'concurrent.txt');
      run(f.repo, 'commit', '-m', 'concurrent');
      run(f.repo, 'push', 'fixture', 'candidate/test');
    }
    return true;
  };
  await assert.rejects(executeMax3AuditEdit(options(f, authority)), { code: 'MAX3_GIT_BASE_CHANGED' });
  assert.equal(run(f.repo, 'for-each-ref', '--format=%(refname)', `refs/max3/${commandId}`), '');
  const worktree = path.join(f.repo, '.git', 'max3-worktrees', commandId);
  assert.notEqual(run(worktree, 'rev-parse', 'HEAD'), f.baseSha);
  assert.equal(run(worktree, 'rev-parse', 'HEAD^'), f.baseSha);
});

test('Companion child executes through the stdin authority protocol', async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.repo, 'scripts'));
  await mkdir(path.join(f.repo, 'src/max3'));
  for (const file of ['scripts/max3-git-companion.mjs', 'scripts/max3-audit-regression.mjs',
    'src/max3/local-git-executor.mjs','src/max3/audit-edit-contracts.js']) {
    await writeFile(path.join(f.repo, file), await readFile(new URL(`../../${file}`, import.meta.url)));
  }
  run(f.repo, 'add', 'scripts', 'src/max3');
  run(f.repo, 'commit', '-m', 'worker fixture');
  const workerSha = run(f.repo, 'rev-parse', 'HEAD');
  await mkdir(path.join(f.repo, 'node_modules'));
  await cp(new URL('../../node_modules/acorn', import.meta.url), path.join(f.repo, 'node_modules/acorn'), { recursive: true });
  const input = options(f);
  input.workerSha = workerSha;
  input.proposal.worker_sha = workerSha;
  const payload = { repository: input.repository, branch: input.branch, max3_base_sha: input.baseSha,
    max3_worker_sha: workerSha, proposal: input.proposal, max3_signer_fingerprint:f.signer.fingerprint, max3_roadmap_id:'MEL-AUDIT-03' };
  const child = spawn(process.execPath, [path.join(f.repo, 'scripts/max3-git-companion.mjs')],
    { cwd: f.repo, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  const output = createInterface({ input: child.stdout });
  let checks = 0, result, stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => { stderr += data; });
  child.stdin.write(JSON.stringify({ repoRoot: f.repo, commandId, payload }) + '\n');
  for await (const line of output) {
    const message = JSON.parse(line);
    if (message.type === 'authority') { checks++; child.stdin.write('AUTHORIZED\n'); }
    else if (message.type === 'result') result = message;
  }
  const code = await closed;
  assert.equal(code, 0, stderr);
  assert.ok(checks >= 5);
  assert.equal(result.action, 'sovereignty.source_control.max3_audit');
  assert.equal(run(f.repo, 'rev-parse', `${result.result_ref}^`), f.baseSha);
});

test('MAX3 refuses missing or mismatched signer before creating any worktree or ref',async t=>{
  const f=await fixture(t);
  await assert.rejects(executeMax3AuditEdit({...options(f),expectedSignerFingerprint:undefined}),{code:'MAX3_GIT_SIGNER_REQUIRED'});
  const other='SHA256:'+'x'.repeat(43);
  await assert.rejects(executeMax3AuditEdit({...options(f),expectedSignerFingerprint:other}),{code:'MAX3_GIT_SIGNER_MISMATCH'});
  assert.equal(run(f.repo,'worktree','list','--porcelain').match(/^worktree /gm).length,1);
  assert.equal(run(f.repo,'for-each-ref','--format=%(refname)',`refs/max3/${commandId}`),'');
});

test('MAX3 refuses an exact but unsigned recorded commit',async t=>{
  const f=await fixture(t);
  const file=path.join(f.repo,'src/diagnostics/domain-audit.js');
  await writeFile(file,(await readFile(file,'utf8')).replace(originalLine,correctedLine));
  run(f.repo,'add','src/diagnostics/domain-audit.js');
  run(f.repo,'commit','--no-gpg-sign','-m','fix(audit): exclude future chat events',
    '-m','Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>');
  const sha=run(f.repo,'rev-parse','HEAD');
  run(f.repo,'update-ref',`refs/max3/${commandId}`,sha);
  await assert.rejects(executeMax3AuditEdit(options(f)),{code:'MAX3_GIT_SIGNATURE_INVALID'});
  assert.equal(run(f.repo,'rev-parse',`refs/max3/${commandId}`),sha);
});

test('MAX3 refuses a different signing key before attempting to sign',async t=>{
  const f=await fixture(t), original=f.signer;
  const other=await makeFixtureSigner(f.root,f.repo,'other-signing');
  // Keep the approved fingerprint but select a different local key.
  run(f.repo,'config','max3.signerFingerprint',original.fingerprint);
  assert.notEqual(other.fingerprint,original.fingerprint);
  await assert.rejects(executeMax3AuditEdit(options(f)),{code:'MAX3_GIT_SIGNER_MISMATCH'});
  assert.equal(run(f.repo,'worktree','list','--porcelain').match(/^worktree /gm).length,1);
});

test('MAX3 refuses a valid signed exact edit without the required co-author',async t=>{
  const f=await fixture(t);
  const file=path.join(f.repo,'src/diagnostics/domain-audit.js');
  await writeFile(file,(await readFile(file,'utf8')).replace(originalLine,correctedLine));
  run(f.repo,'add','src/diagnostics/domain-audit.js');
  run(f.repo,'commit','-S','-m','fix(audit): exclude future chat events');
  const sha=run(f.repo,'rev-parse','HEAD');
  assert.equal(run(f.repo,'show','-s','--format=%G?',sha),'G');
  run(f.repo,'update-ref',`refs/max3/${commandId}`,sha);
  await assert.rejects(executeMax3AuditEdit(options(f)),{code:'MAX3_GIT_SIGNATURE_INVALID'});
});

test('MAX3 rechecks the configured signer after the staging authority callback',async t=>{
  const f=await fixture(t);
  let checks=0;
  await assert.rejects(executeMax3AuditEdit(options(f,async ()=>{
    if(++checks===6)run(f.repo,'config','max3.signerFingerprint','SHA256:'+'y'.repeat(43));
    return true;
  })),{code:'MAX3_GIT_SIGNER_MISMATCH'});
  assert.equal(run(path.join(f.repo,'.git','max3-worktrees',commandId),'rev-parse','HEAD'),f.baseSha);
  assert.equal(run(f.repo,'for-each-ref','--format=%(refname)',`refs/max3/${commandId}`),'');
});

test('MAX3 also creates and verifies a real OpenPGP signature with an exact disposable key', {skip:process.platform==='win32'}, async t=>{
  const f=await fixture(t);
  const home=path.join(f.root,'gnupg');
  await mkdir(home,{mode:0o700});
  const old=process.env.GNUPGHOME;
  process.env.GNUPGHOME=home;
  const gpg=(...args)=>execFileSync('gpg',args,{cwd:f.root,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  try {
    try {
      gpg('--batch','--pinentry-mode','loopback','--passphrase','','--quick-generate-key','MAX3 CI <max3@localhost>','ed25519','sign','1d');
    } catch (error) {
      // The local sandbox can forbid the agent socket. Hosted Linux CI
      // must run the real fixture and cannot skip a failed key generation.
      if(process.env.GITHUB_ACTIONS!=='true' && /No agent running/.test(String(error.stderr))) {
        t.skip('Local environment cannot start gpg-agent; hosted CI required');
        return;
      }
      throw error;
    }
    const fp=gpg('--batch','--with-colons','--list-secret-keys').split('\n').find(row=>row.startsWith('fpr:')).split(':')[9];
    assert.match(fp,/^[A-F0-9]{40}$/);
    run(f.repo,'config','gpg.format','openpgp');
    run(f.repo,'config','user.signingkey',fp);
    run(f.repo,'config','max3.signerFingerprint',fp);
    const result=await executeMax3AuditEdit({...options(f),expectedSignerFingerprint:fp});
    assert.equal(result.signer_fingerprint,fp);
    assert.equal(run(f.repo,'show','-s','--format=%G?%n%GF',result.commit_sha),`G\n${fp}`);
    assert.deepEqual(await executeMax3AuditEdit({...options(f),expectedSignerFingerprint:fp}),result);
  } finally {
    try { execFileSync('gpgconf',['--kill','gpg-agent'],{cwd:f.root,stdio:'ignore'}); } finally {
      if(old===undefined)delete process.env.GNUPGHOME;else process.env.GNUPGHOME=old;
    }
  }
});

test('MAX3 rejects an exact signed edit by a different but locally trusted key',async t=>{
  const f=await fixture(t);
  const original=f.signer, other=await makeFixtureSigner(f.root,f.repo,'other-signing');
  const file=path.join(f.repo,'src/diagnostics/domain-audit.js');
  await writeFile(file,(await readFile(file,'utf8')).replace(originalLine,correctedLine));
  run(f.repo,'add','src/diagnostics/domain-audit.js');
  run(f.repo,'commit','-S','-m','fix(audit): exclude future chat events',
    '-m','Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>');
  const sha=run(f.repo,'rev-parse','HEAD');
  await writeFile(original.allowed,(await readFile(original.allowed,'utf8'))+(await readFile(other.allowed,'utf8')));
  run(f.repo,'config','gpg.ssh.allowedSignersFile',original.allowed);
  run(f.repo,'config','user.signingkey',original.key);
  run(f.repo,'config','max3.signerFingerprint',original.fingerprint);
  assert.equal(run(f.repo,'show','-s','--format=%G?%n%GF',sha),`G\n${other.fingerprint}`);
  run(f.repo,'update-ref',`refs/max3/${commandId}`,sha);
  await assert.rejects(executeMax3AuditEdit(options(f)),{code:'MAX3_GIT_SIGNATURE_INVALID'});
  assert.equal(run(f.repo,'rev-parse',`refs/max3/${commandId}`),sha);
});

test('MAX3 executes and reconciles the distinct MEL-AUDIT-05 backup contract in a signed Git worktree',async t=>{
  const f=await fixture(t);
  const input={...options(f),roadmapId:'MEL-AUDIT-05'};
  input.proposal={...input.proposal,before:backupBefore,after:backupAfter};
  const result=await executeMax3AuditEdit(input);
  assert.equal(result.roadmap_id,'MEL-AUDIT-05');
  assert.deepEqual(result.tests,['max3-audit-backup-regression','domain-audit']);
  assert.equal(result.signature_verified,true);
  assert.equal(run(f.repo,'rev-parse',result.result_ref+'^'),f.baseSha);
  const source=run(f.repo,'show',result.commit_sha+':src/diagnostics/domain-audit.js');
  assert.ok(source.includes(backupAfter));
  assert.ok(source.includes(originalLine),'the other contract was untouched');
  assert.deepEqual(await executeMax3AuditEdit(input),result);
  // A result ref for a different roadmap contract cannot be reconciled.
  await assert.rejects(executeMax3AuditEdit(options(f)),{code:'MAX3_GIT_RECORDED_COMMIT_INVALID'});
});

test('MAX3 cannot use a valid edit from another roadmap contract or an arbitrary patch',async t=>{
  const f=await fixture(t);
  const other={...options(f),roadmapId:'MEL-AUDIT-05'};
  await assert.rejects(executeMax3AuditEdit(other),{code:'MAX3_GIT_INPUT_INVALID'});
  other.proposal={...other.proposal,before:backupBefore,after:'const backup = now;'};
  await assert.rejects(executeMax3AuditEdit(other),{code:'MAX3_GIT_EDIT_INVALID'});
  await assert.rejects(executeMax3AuditEdit({...options(f),roadmapId:'MEL-LIFE-01'}),{code:'MAX3_GIT_INPUT_INVALID'});
  assert.equal(run(f.repo,'worktree','list','--porcelain').match(/^worktree /gm).length,1);
});

test('contract registry metadata loads without installed parser, but edits fail closed',async t=>{
  const isolated=await mkdtemp(path.join(os.tmpdir(),'max3-contract-no-deps-'));
  t.after(()=>rm(isolated,{recursive:true,force:true}));
  const file=path.join(isolated,'registry.mjs');
  await cp(new URL('../../src/max3/audit-edit-contracts.js',import.meta.url),file);
  const registry=await import(pathToFileURL(file));
  const contract=registry.auditEditContract('MEL-AUDIT-05');
  assert.equal(contract.roadmapId,'MEL-AUDIT-05');
  assert.equal(await registry.validAuditReplacement(contract,backupAfter),false);
  assert.equal(await registry.auditProposalMatches(contract,{path:contract.path,before:backupBefore,after:backupAfter}),false);
});

for(const roadmapId of ['MEL-AUDIT-03','MEL-AUDIT-05']) test(`MAX3 ${roadmapId} runs the actual domain audit source and unchanged existing suite in signed Git`,async t=>{
  const f=await fixture(t,{domainSource:true});
  const contract=auditEditContract(roadmapId);
  const input={...options(f),roadmapId,
    proposal:{...options(f).proposal,path:contract.path,before:contract.before,after:contract.expected}};
  const original=await readFile(path.join(f.repo,contract.path),'utf8');
  assert.equal(await readFile(path.join(f.repo,'tests/domain-audit.test.mjs'),'utf8'),
    await readFile(new URL('../domain-audit.test.mjs',import.meta.url),'utf8'));
  const failure=roadmapId==='MEL-AUDIT-03'?'future chat events do not produce weekly findings':'future backup evidence is invalid';
  assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs',import.meta.url)),roadmapId],
    {cwd:f.repo,encoding:'utf8',stdio:'pipe'}),error=>error.status!==0&&String(error.stdout).includes(failure)&&String(error.stdout).includes('AssertionError'));
  const result=await executeMax3AuditEdit(input);
  assert.equal(result.roadmap_id,roadmapId);
  assert.deepEqual(result.tests,contract.tests);
  assert.equal(result.signature_verified,true);
  assert.equal(result.signer_fingerprint,f.signer.fingerprint);
  assert.equal(run(f.repo,'show','-s','--format=%G?%n%GF',result.commit_sha),`G\n${f.signer.fingerprint}`);
  assert.equal(run(f.repo,'diff-tree','--no-commit-id','--name-only','-r',result.commit_sha),contract.path);
  assert.equal(await readFile(path.join(f.repo,contract.path),'utf8'),original);
  assert.equal(run(f.repo,'rev-parse',result.result_ref+'^'),f.baseSha);
  assert.deepEqual(await executeMax3AuditEdit(input),result);
});

test('MAX3 applies the third contract to the real outcome-loop source, runs its regression and exact existing tests, then reconciles',async t=>{
  const f=await fixture(t,{outcomeSource:true});
  const contract=auditEditContract('MEL-AUDIT-07');
  const input={...options(f),roadmapId:contract.roadmapId,
    proposal:{...options(f).proposal,path:contract.path,before:contract.before,after:contract.expected}};
  const original=await readFile(path.join(f.repo,contract.path),'utf8');
  assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs',import.meta.url)),contract.roadmapId],
    {cwd:f.repo,encoding:'utf8',stdio:'pipe'}),error=>error.status!==0&&String(error.stdout).includes('malformed findings cannot enter the repair queue'));
  const result=await executeMax3AuditEdit(input);
  assert.equal(result.roadmap_id,contract.roadmapId);
  assert.deepEqual(result.tests,['max3-audit-outcome-regression','outcome-loop']);
  assert.equal(result.signature_verified,true);
  assert.equal(run(f.repo,'diff-tree','--no-commit-id','--name-only','-r',result.commit_sha),contract.path);
  assert.equal((await readFile(path.join(f.repo,contract.path),'utf8')),original);
  assert.equal(run(f.repo,'rev-parse',result.result_ref+'^'),f.baseSha);
  assert.deepEqual(await executeMax3AuditEdit(input),result);
  await assert.rejects(executeMax3AuditEdit(options(f)),{code:'MAX3_GIT_RECORDED_COMMIT_INVALID'});
});

test('fourth MAX3 contract requires both roadmap suites and runs them on the actual architecture source',async t=>{
  const f=await fixture(t,{architectureSource:true});
  const contract=auditEditContract('MEL-AUDIT-04');
  const task={roadmapId:contract.roadmapId,files:[contract.path,...contract.testPaths],tests:contract.testPaths};
  assert.equal(auditContractForTask(task),contract);
  assert.equal(auditContractForTask({...task,tests:task.tests.slice(0,1)}),null);
  assert.equal(auditContractForTask({...task,files:task.files.slice(0,2)}),null);
  const input={...options(f),roadmapId:contract.roadmapId,
    proposal:{...options(f).proposal,path:contract.path,before:contract.before,after:contract.expected}};
  const original=await readFile(path.join(f.repo,contract.path),'utf8');
  assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs',import.meta.url)),contract.roadmapId],
    {cwd:f.repo,encoding:'utf8',stdio:'pipe'}),error=>error.status!==0&&String(error.stdout).includes('identity read failure must not overwrite'));
  const result=await executeMax3AuditEdit(input);
  assert.deepEqual(result.tests,['max3-audit-architecture-regression','architecture-audit','ui-production-audit']);
  assert.equal(result.signature_verified,true);
  assert.equal(run(f.repo,'diff-tree','--no-commit-id','--name-only','-r',result.commit_sha),contract.path);
  assert.equal(await readFile(path.join(f.repo,contract.path),'utf8'),original);
  assert.equal(run(f.repo,'rev-parse',result.result_ref+'^'),f.baseSha);
  assert.deepEqual(await executeMax3AuditEdit(input),result);
});

test('fourth contract refuses a failure in its second required suite and publishes no result ref',async t=>{
  const f=await fixture(t,{architectureSource:true});
  const contract=auditEditContract('MEL-AUDIT-04');
  const testFile=path.join(f.repo,contract.testPaths[1]);
  await writeFile(testFile,(await readFile(testFile,'utf8'))+"\ntest('fixture second suite fails',()=>assert.fail('second suite failed'));\n");
  run(f.repo,'add',contract.testPaths[1]);run(f.repo,'commit','-m','fixture failing second suite');
  f.baseSha=run(f.repo,'rev-parse','HEAD');run(f.repo,'push','fixture','candidate/test');
  const input={...options(f),roadmapId:contract.roadmapId,
    proposal:{...options(f).proposal,path:contract.path,before:contract.before,after:contract.expected}};
  await assert.rejects(executeMax3AuditEdit(input),{code:'MAX3_LOCAL_COMMAND_FAILED'});
  assert.equal(run(f.repo,'for-each-ref','--format=%(refname)','refs/max3/'+commandId),'');
});

for(const roadmapId of ['MEL-AUDIT-02','MEL-AUDIT-06']) test(`MAX3 ${roadmapId} applies the reviewed edit to the real source and reconciles every required test`,async t=>{
  const f=await fixture(t,{developmentSource:true});
  const contract=auditEditContract(roadmapId);
  const task={roadmapId,files:[contract.path,...contract.testPaths],tests:contract.testPaths};
  assert.equal(auditContractForTask(task),contract);
  assert.equal(auditContractForTask({...task,tests:task.tests.slice(0,-1)}),null);
  const input={...options(f),roadmapId,
    proposal:{...options(f).proposal,path:contract.path,before:contract.before,after:contract.expected}};
  const original=await readFile(path.join(f.repo,contract.path),'utf8');
  assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs',import.meta.url)),roadmapId],
    {cwd:f.repo,encoding:'utf8',stdio:'pipe'}),error=>error.status!==0&&String(error.stdout).includes(roadmapId==='MEL-AUDIT-02'?'invalid clocks cannot create a weekly report':'conflicting catalog task declarations'));
  const result=await executeMax3AuditEdit(input);
  assert.deepEqual(result.tests,contract.tests);
  assert.equal(result.signature_verified,true);
  assert.equal(run(f.repo,'diff-tree','--no-commit-id','--name-only','-r',result.commit_sha),contract.path);
  assert.equal(await readFile(path.join(f.repo,contract.path),'utf8'),original);
  assert.equal(run(f.repo,'rev-parse',result.result_ref+'^'),f.baseSha);
  assert.deepEqual(await executeMax3AuditEdit(input),result);
});

test('candidate suites receive no ambient worker/signing secrets and use a disposable profile on execution and reconciliation',async t=>{
  const f=await fixture(t);
  const names=['MEL_GITHUB_TOKEN','MAX3_LAB_PAIRING_SECRET','GITHUB_TOKEN','OPENAI_API_KEY','AWS_ACCESS_KEY_ID','MELITURGOS_PASSWORD'];
  const old=Object.fromEntries(names.map(name=>[name,process.env[name]]));
  for(const name of names)process.env[name]='fixture-only-not-a-real-secret';
  t.after(()=>{for(const name of names)if(old[name]===undefined)delete process.env[name];else process.env[name]=old[name];});
  const file=path.join(f.repo,'tests/domain-audit.test.mjs');
  await writeFile(file,(await readFile(file,'utf8'))+ `
import path from 'node:path'; import os from 'node:os';
test('candidate environment is isolated',()=>{
  for(const name of ${JSON.stringify(names)}) assert.equal(process.env[name],undefined,name);
  assert.match(path.basename(os.homedir()),/^max3-test-profile-/);
  assert.equal(process.env.HOME,process.env.USERPROFILE);
  assert.equal(process.env.TMPDIR,process.env.HOME);
  assert.equal(process.env.GIT_CONFIG_NOSYSTEM,'1');
  assert.equal(path.dirname(process.env.GIT_CONFIG_GLOBAL),process.env.HOME);
  writeFileSync(path.join(process.env.HOME,'fixture-profile-marker'),'disposable');
});\n`);
  run(f.repo,'add','tests/domain-audit.test.mjs');run(f.repo,'commit','-m','candidate env contract');
  f.baseSha=run(f.repo,'rev-parse','HEAD');run(f.repo,'push','fixture','candidate/test');
  const result=await executeMax3AuditEdit(options(f));
  assert.deepEqual(await executeMax3AuditEdit(options(f)),result);
  for(const name of names)assert.equal(process.env[name],'fixture-only-not-a-real-secret');
});

test('owner revocation at final publication gate leaves an unrecorded committed worktree without result ref',async t=>{
  const f=await fixture(t);
  let checks=0;
  await assert.rejects(executeMax3AuditEdit(options(f,async()=>++checks!==9)),{code:'MAX3_AUTHORITY_REQUIRED'});
  assert.equal(run(f.repo,'for-each-ref','--format=%(refname)','refs/max3/'+commandId),'');
  const worktree=path.join(f.repo,'.git','max3-worktrees',commandId);
  assert.equal(run(worktree,'rev-parse','HEAD^'),f.baseSha);
  await assert.rejects(executeMax3AuditEdit(options(f)),{code:'MAX3_GIT_WORKTREE_RECONCILIATION_REQUIRED'});
});

test('revocation after local ref creation cannot return success; exact receipt can be reconciled without a duplicate commit',async t=>{
  const f=await fixture(t);
  let checks=0;
  await assert.rejects(executeMax3AuditEdit(options(f,async()=>++checks!==10)),{code:'MAX3_AUTHORITY_REQUIRED'});
  const ref='refs/max3/'+commandId;
  const sha=run(f.repo,'rev-parse',ref);
  assert.equal(run(f.repo,'rev-parse',ref+'^'),f.baseSha);
  await assert.rejects(executeMax3AuditEdit(options(f,async()=>false)),{code:'MAX3_AUTHORITY_REQUIRED'});
  assert.equal((await executeMax3AuditEdit(options(f))).commit_sha,sha);
  assert.equal(run(f.repo,'rev-parse',ref),sha);
});

test('reconciliation rechecks owner authority after final signature verification and preserves the exact ref',async t=>{
  const f=await fixture(t);
  const result=await executeMax3AuditEdit(options(f));
  let checks=0;
  await assert.rejects(executeMax3AuditEdit(options(f,async()=>++checks!==6)),{code:'MAX3_AUTHORITY_REQUIRED'});
  assert.equal(run(f.repo,'rev-parse',result.result_ref),result.commit_sha);
  assert.deepEqual(await executeMax3AuditEdit(options(f)),result);
});


test('MAX3 MEL-LIFE-01 fixes inherited survival facts in real Git without changing the owner pause rules',async t=>{
  const f=await fixture(t,{lifeSource:true});
  const contract=auditEditContract('MEL-LIFE-01');
  assert.equal(auditContractForTask({roadmapId:contract.roadmapId,files:[contract.path,...contract.testPaths],tests:contract.testPaths}),contract);
  const input={...options(f),roadmapId:contract.roadmapId,
    proposal:{...options(f).proposal,path:contract.path,before:contract.before,after:contract.expected}};
  const original=await readFile(path.join(f.repo,contract.path),'utf8');
  assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs',import.meta.url)),contract.roadmapId],
    {cwd:f.repo,encoding:'utf8',stdio:'pipe'}),error=>error.status!==0&&String(error.stdout).includes('inherited recovery signals cannot dispatch'));
  const result=await executeMax3AuditEdit(input);
  assert.deepEqual(result.tests,contract.tests);
  assert.equal(result.signature_verified,true);
  assert.equal(run(f.repo,'diff-tree','--no-commit-id','--name-only','-r',result.commit_sha),contract.path);
  assert.equal(await readFile(path.join(f.repo,contract.path),'utf8'),original);
  assert.deepEqual(await executeMax3AuditEdit(input),result);
});


test('MAX3 MEL-MANIFEST-04 requires complete restore proof and runs the exact predeploy suite in signed Git',async t=>{
  const f=await fixture(t,{backupProofSource:true});
  const contract=auditEditContract('MEL-MANIFEST-04');
  const task={roadmapId:contract.roadmapId,files:[contract.path,...contract.testPaths],tests:contract.testPaths};
  assert.equal(auditContractForTask(task),contract);
  assert.equal(auditContractForTask({...task,tests:[]}),null);
  const input={...options(f),roadmapId:contract.roadmapId,
    proposal:{...options(f).proposal,path:contract.path,before:contract.before,after:contract.expected}};
  const original=await readFile(path.join(f.repo,contract.path),'utf8');
  assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs',import.meta.url)),contract.roadmapId],
    {cwd:f.repo,encoding:'utf8',stdio:'pipe'}),error=>error.status!==0&&String(error.stdout).includes('restore proof cannot omit mandatory tables'));
  const result=await executeMax3AuditEdit(input);
  assert.deepEqual(result.tests,contract.tests);
  assert.equal(result.signature_verified,true);
  assert.equal(run(f.repo,'diff-tree','--no-commit-id','--name-only','-r',result.commit_sha),contract.path);
  assert.equal(await readFile(path.join(f.repo,contract.path),'utf8'),original);
  assert.equal(run(f.repo,'rev-parse',result.result_ref+'^'),f.baseSha);
  assert.deepEqual(await executeMax3AuditEdit(input),result);
});


test('MAX3 MEL-MANIFEST-05 counts real audit reports and refuses unfinished stress in signed Git',async t=>{
  const f=await fixture(t,{deepAuditSource:true});
  const contract=auditEditContract('MEL-MANIFEST-05');
  const task={roadmapId:contract.roadmapId,files:[contract.path,...contract.testPaths],tests:contract.testPaths};
  assert.equal(auditContractForTask(task),contract);
  assert.equal(auditContractForTask({...task,tests:[]}),null);
  const input={...options(f),roadmapId:contract.roadmapId,
    proposal:{...options(f).proposal,path:contract.path,before:contract.before,after:contract.expected}};
  const original=await readFile(path.join(f.repo,contract.path),'utf8');
  assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs',import.meta.url)),contract.roadmapId],
    {cwd:f.repo,encoding:'utf8',stdio:'pipe'}),error=>error.status!==0&&String(error.stdout).includes('deep counters use the actual completed runtime capability report'));
  const result=await executeMax3AuditEdit(input);
  assert.deepEqual(result.tests,contract.tests);
  assert.equal(result.signature_verified,true);
  assert.equal(run(f.repo,'diff-tree','--no-commit-id','--name-only','-r',result.commit_sha),contract.path);
  assert.equal(await readFile(path.join(f.repo,contract.path),'utf8'),original);
  assert.equal(run(f.repo,'rev-parse',result.result_ref+'^'),f.baseSha);
  assert.deepEqual(await executeMax3AuditEdit(input),result);
});

test('MAX3 MEL-MANIFEST-01 refuses software proof as physical acceptance in signed Git',async t=>{
  const f=await fixture(t,{manifestReadinessSource:true});
  const contract=auditEditContract('MEL-MANIFEST-01');
  const task={roadmapId:contract.roadmapId,files:[contract.path,...contract.testPaths],tests:contract.testPaths};
  assert.equal(auditContractForTask(task),contract);
  assert.equal(auditContractForTask({...task,tests:[]}),null);
  const input={...options(f),roadmapId:contract.roadmapId,
    proposal:{...options(f).proposal,path:contract.path,before:contract.before,after:contract.expected}};
  const original=await readFile(path.join(f.repo,contract.path),'utf8');
  assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL('../../scripts/max3-audit-regression.mjs',import.meta.url)),contract.roadmapId],
    {cwd:f.repo,encoding:'utf8',stdio:'pipe'}),error=>error.status!==0&&String(error.stdout).includes('software proof cannot satisfy physical acceptance'));
  const result=await executeMax3AuditEdit(input);
  assert.deepEqual(result.tests,contract.tests);
  assert.equal(result.signature_verified,true);
  assert.equal(run(f.repo,'diff-tree','--no-commit-id','--name-only','-r',result.commit_sha),contract.path);
  assert.equal(await readFile(path.join(f.repo,contract.path),'utf8'),original);
  assert.equal(run(f.repo,'rev-parse',result.result_ref+'^'),f.baseSha);
  assert.deepEqual(await executeMax3AuditEdit(input),result);
});

test('MAX3 rejects a linked worktree root before creating a checkout or result', async t => {
  const f=await fixture(t);
  const external=path.join(f.root,'outside-worktrees');
  await mkdir(external);
  await symlink(external,path.join(f.repo,'.git','max3-worktrees'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(executeMax3AuditEdit(options(f)),{code:'MAX3_GIT_WORKTREE_ROOT_INVALID'});
  assert.deepEqual(await readdir(external),[]);
  assert.equal(run(f.repo,'for-each-ref','--format=%(refname)',`refs/max3/${commandId}`),'');
});

test('MAX3 rejects a substituted worktree root during reconciliation', async t => {
  const f=await fixture(t);
  const result=await executeMax3AuditEdit(options(f));
  const root=path.join(f.repo,'.git','max3-worktrees');
  const external=path.join(f.root,'outside-reconcile');
  await mkdir(external);
  await rename(root,root+'.original');
  await symlink(external,root,process.platform==='win32'?'junction':'dir');
  await assert.rejects(executeMax3AuditEdit(options(f)),{code:'MAX3_GIT_WORKTREE_ROOT_INVALID'});
  assert.deepEqual(await readdir(external),[]);
  assert.equal(run(f.repo,'rev-parse',result.result_ref),result.commit_sha);
});

test('MAX3 rejects a different directory substituted during an authority callback', async t => {
  const f=await fixture(t);
  const root=path.join(f.repo,'.git','max3-worktrees');
  let calls=0;
  await assert.rejects(executeMax3AuditEdit(options(f,async()=>{
    if(++calls===2){
      await rename(root,root+'.original');
      await mkdir(root);
    }
    return true;
  })),{code:'MAX3_GIT_WORKTREE_ROOT_INVALID'});
  assert.deepEqual(await readdir(root),[]);
  assert.ok((await readFile(path.join(root+'.original',commandId,'src/diagnostics/domain-audit.js'),'utf8')).includes(originalLine));
  assert.equal(run(f.repo,'for-each-ref','--format=%(refname)',`refs/max3/${commandId}`),'');
});


test('MAX3 Git execution and reconciliation ignore inherited repository and config overrides',async t=>{
  const f=await fixture(t);
  const hostile={
    GIT_COMMON_DIR:path.join(f.root,'nonexistent-common'),
    GIT_OBJECT_DIRECTORY:path.join(f.root,'nonexistent-objects'),
    GIT_CONFIG_COUNT:'1',
    GIT_CONFIG_KEY_0:'gpg.format',
    GIT_CONFIG_VALUE_0:'x509',
    GIT_CONFIG_GLOBAL:path.join(f.root,'foreign-config'),
    GIT_SSH_COMMAND:'false',
    SSH_AUTH_SOCK:path.join(f.root,'foreign-agent'),
  };
  await writeFile(hostile.GIT_CONFIG_GLOBAL,'[core]\n\tbare = true\n');
  const previous=Object.fromEntries(Object.keys(hostile).map(k=>[k,process.env[k]]));
  let result;
  try {
    Object.assign(process.env,hostile);
    result=await executeMax3AuditEdit(options(f));
    assert.deepEqual(await executeMax3AuditEdit(options(f)),result);
    for(const [k,v] of Object.entries(hostile))assert.equal(process.env[k],v);
  } finally {
    for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;
  }
  assert.equal(result.signer_fingerprint,f.signer.fingerprint);
  assert.equal(run(f.repo,'rev-parse',result.result_ref),result.commit_sha);
  assert.equal(run(f.repo,'rev-parse','HEAD'),f.baseSha);
});
