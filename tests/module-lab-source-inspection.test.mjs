import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createGitHubCodeReader } from '../src/capabilities/github-code-capabilities.js';
import { inspectModuleLabSourcePreflight } from '../src/modules/module-lab-source-inspection.js';

const deployedSha = 'a'.repeat(40);
const path = 'src/modules/example.js';
const content = 'export const value = "réel";\n';
const bytes = Buffer.from(content);
const blob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const env = { MELITURGOS_USER: 'owner' };
const goal = 'Inspecter le module';

function fixture({ snapshotSha = deployedSha, blobSha = blob, responsePath = path, missing = false, redirect = false,
  source = content, sourcePin = deployedSha } = {}) {
  const calls = [];
  const reader = createGitHubCodeReader({ repository: 'owner/repo', branch: 'main', pinnedSha: sourcePin,
    token: 'fixture-only', fetchImpl: async (url, init) => {
      calls.push({ url, method: init?.method || 'GET', redirect: init.redirect });
      if (url.includes('/commits/')) return Response.json({ sha: snapshotSha });
      if (redirect) return new Response('', { status: 302, headers: { Location: 'https://other.invalid' } });
      if (missing) return new Response('', { status: 404 });
      return Response.json({ type: 'file', path: responsePath, size: Buffer.byteLength(source), sha: blobSha,
        encoding: 'base64', content: Buffer.from(source).toString('base64') });
    }
  });
  const inspect = options => inspectModuleLabSourcePreflight({ env, goal, paths: [path], reader, deployedSha, actor: 'owner', ...options });
  return { inspect, calls, reader };
}

test('server-pinned Module Lab read collects exact blob proof without authorizing generation or exposing code', async () => {
  const f = fixture();
  const result = await f.inspect();
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'INDEPENDENT_AUTHORIZATION_REQUIRED');
  assert.equal(result.read_inspection_status, 'INSPECTED_AWAITING_AUTHORIZATION');
  assert.equal(result.code_generation_allowed, false);
  assert.equal(result.development_allowed, false);
  assert.equal(result.activation_allowed, false);
  assert.equal(result.inspection.scope, 'SELECTED_FILES_ONLY');
  assert.equal(result.inspection.semantic_review_performed, false);
  assert.equal(result.inspection.repository_wide, false);
  assert.deepEqual(result.inspection.evidence, [{ path, blob_sha: blob, bytes: bytes.length }]);
  assert.equal(result.inspection.source_sha, deployedSha);
  assert.ok(!JSON.stringify(result).includes(content));
  assert.deepEqual(f.calls, [
    {url:'https://api.github.com/repos/owner/repo/commits/' + deployedSha, method:'GET', redirect:'manual'},
    {url:'https://api.github.com/repos/owner/repo/contents/' + path + '?ref=' + deployedSha, method:'GET', redirect:'manual'}
  ]);
});

test('wrong owner, unsafe or duplicate paths and absent/wrong pin fail before remote reads', async () => {
  const f = fixture();
  await assert.rejects(f.inspect({ actor: 'other' }), {code:'MODULE_LAB_INSPECTION_OWNER_REQUIRED'});
  for (const paths of [[], [path, path], ['src/../.env'], ['outside/example.js'], ['src/foo\\bar.js'], ['src/foo..bar.js']]) {
    await assert.rejects(f.inspect({ paths }), {code:'MODULE_LAB_INSPECTION_SCOPE_INVALID'});
  }
  await assert.rejects(f.inspect({deployedSha:''}), {code:'MODULE_LAB_INSPECTION_PIN_REQUIRED'});
  await assert.rejects(f.inspect({deployedSha:'b'.repeat(40)}), {code:'MODULE_LAB_INSPECTION_PIN_REQUIRED'});
  assert.equal(f.calls.length, 0);
});

test('wrong commit, wrong blob, changed content, missing file and redirect cannot produce a receipt', async () => {
  for (const [options, code, count] of [
    [{snapshotSha:'b'.repeat(40)}, 'CODE_APPROVED_SNAPSHOT_MISMATCH', 1],
    [{blobSha:'c'.repeat(40)}, 'MODULE_LAB_INSPECTION_BLOB_UNVERIFIED', 2],
    [{source:'changed'}, 'MODULE_LAB_INSPECTION_BLOB_UNVERIFIED', 2],
    [{responsePath:'src/swapped.js'}, 'CODE_CONTENT_UNVERIFIED', 2],
    [{missing:true}, 'CODE_READ_FAILED', 2],
    [{redirect:true}, 'CODE_REDIRECT_REJECTED', 2]
  ]) {
    const f = fixture(options);
    await assert.rejects(f.inspect(), {code});
    assert.equal(f.calls.length, count);
  }
});

test('cancellation and denied credential paths fail closed without a source receipt', async () => {
  const f = fixture();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.inspect({signal:controller.signal}), {name:'AbortError'});
  assert.equal(f.calls.length, 0);
  await assert.rejects(f.inspect({paths:['src/credentials/example.js']}), {code:'CODE_PATH_DENIED'});
  assert.equal(f.calls.length, 1); // only the immutable commit probe
});

test('raw fallback, incomplete file and unverified snapshot do not count as complete reads', async () => {
  const f = fixture();
  const base = { ...f.reader, approvedSnapshot: async () => ({
    remote_verified:true, pinned:true, sha:deployedSha, repository:'owner/repo', branch:'main'
  }) };
  for (const source of [
    {path, repository:'owner/repo', branch:'main', content, sha:'"raw-etag"'},
    {path, repository:'owner/repo', branch:'main', content, sha:blob, partial:true},
    {path, repository:'owner/repo', branch:'other', content, sha:blob},
  ]) {
    await assert.rejects(f.inspect({reader:{...base, read:async()=>source}}),
      {code:'MODULE_LAB_INSPECTION_BLOB_UNVERIFIED'});
  }
  await assert.rejects(f.inspect({reader:{ ...base, approvedSnapshot:async()=>({remote_verified:false}) }}),
    {code:'MODULE_LAB_INSPECTION_SNAPSHOT_MISMATCH'});
});

test('total inspection budget remains bounded across multiple full files', async () => {
  const f = fixture();
  const large = 'x'.repeat(150_000);
  const largeBytes = Buffer.from(large);
  const largeSha = createHash('sha1').update('blob ' + largeBytes.length + '\0').update(largeBytes).digest('hex');
  let reads = 0;
  const reader = { ...f.reader, approvedSnapshot: async () => ({
    remote_verified:true, pinned:true, sha:deployedSha, repository:'owner/repo', branch:'main'
  }), read:async path => { reads++; return {path, repository:'owner/repo', branch:'main', content:large, sha:largeSha}; } };
  await assert.rejects(f.inspect({reader,paths:Array.from({length:8},(_,i)=>'src/file'+i+'.js')}),
    {code:'MODULE_LAB_INSPECTION_BUDGET_EXCEEDED'});
  assert.equal(reads, 5);
});
