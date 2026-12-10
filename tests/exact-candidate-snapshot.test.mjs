import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { materializeExactCandidate } from '../src/dev/exact-candidate-snapshot.js';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'via-exact-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo'), destination = path.join(root, 'stage');
  await fs.mkdir(repo); await fs.mkdir(destination);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.email', 'fixture@localhost'); git('config', 'user.name', 'fixture');
  await fs.writeFile(path.join(repo, 'source.txt'), 'approved\n');
  await fs.writeFile(path.join(repo, 'binary.bin'), Buffer.from([0, 255, 13, 10, 128]));
  await fs.writeFile(path.join(repo, '.env'), 'fixture-only');
  git('add', '.'); git('commit', '-qm', 'approved');
  return { repo, destination, git, sha: git('rev-parse', 'HEAD') };
}

test('dirty and staged files cannot replace approved bytes; binary and excluded files', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.repo, 'source.txt'), 'dirty');
  f.git('add', 'source.txt');
  await fs.writeFile(path.join(f.repo, 'source.txt'), 'dirty again');
  await fs.writeFile(path.join(f.repo, 'untracked.txt'), 'unapproved');
  const r = await materializeExactCandidate({ ...f, exclude: p => p === '.env' });
  assert.equal(r.files, 2);
  assert.equal(await fs.readFile(path.join(f.destination, 'source.txt'), 'utf8'), 'approved\n');
  assert.deepEqual(await fs.readFile(path.join(f.destination, 'binary.bin')), Buffer.from([0, 255, 13, 10, 128]));
  assert.deepEqual((await fs.readdir(f.destination)).sort(), ['binary.bin', 'source.txt']);
});
test('old commit is pinned even after HEAD changes', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.repo, 'source.txt'), 'new commit');
  f.git('add', '.'); f.git('commit', '-qm', 'new');
  await materializeExactCandidate(f);
  assert.equal(await fs.readFile(path.join(f.destination, 'source.txt'), 'utf8'), 'approved\n');
});
test('nonempty destination is preserved', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.destination, 'existing'), 'evidence');
  await assert.rejects(materializeExactCandidate(f), { code: 'CANDIDATE_STAGE_NOT_EMPTY' });
  assert.equal(await fs.readFile(path.join(f.destination, 'existing'), 'utf8'), 'evidence');
});
test('invalid or unknown commit fails closed', async t => {
  const f = await fixture(t);
  await assert.rejects(materializeExactCandidate({ ...f, sha: 'HEAD' }), { code: 'CANDIDATE_TREE_SHA_INVALID' });
  await assert.rejects(materializeExactCandidate({ ...f, sha: 'a'.repeat(40) }), { code: 'CANDIDATE_GIT_READ_FAILED' });
  assert.deepEqual(await fs.readdir(f.destination), []);
});
test('committed symlink is rejected before materialization', async t => {
  const f = await fixture(t);
  const oid = f.git('rev-parse', 'HEAD:source.txt');
  f.git('update-index', '--add', '--cacheinfo', '120000,' + oid + ',link');
  f.git('commit', '-qm', 'symlink');
  await assert.rejects(materializeExactCandidate({ ...f, sha: f.git('rev-parse', 'HEAD') }), { code: 'CANDIDATE_TREE_ENTRY_UNSUPPORTED' });
  assert.deepEqual(await fs.readdir(f.destination), []);
});
test('case-colliding paths are refused even on a case-sensitive filesystem', async t => {
  const f = await fixture(t);
  const oid = f.git('rev-parse', 'HEAD:source.txt');
  // Construct an ambiguous tree deliberately, even on a case-insensitive Windows runner.
  f.git('config', 'core.ignorecase', 'false');
  f.git('update-index', '--add', '--cacheinfo', '100644,' + oid + ',SOURCE.txt');
  f.git('commit', '-qm', 'collision');
  const names = f.git('ls-tree', '--name-only', 'HEAD').split('\n');
  assert.ok(names.includes('source.txt') && names.includes('SOURCE.txt'));
  await assert.rejects(materializeExactCandidate({ ...f, sha: f.git('rev-parse', 'HEAD') }), { code: 'CANDIDATE_TREE_PATH_COLLISION' });
  assert.deepEqual(await fs.readdir(f.destination), []);
});
