import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCapabilityBus } from '../src/capabilities/default-bus.js';

const context = { owner: 'adrien', permissions: [], requestId: 'test' };

test('evolution preflight routes optional source inspection through the exact server-pinned reader', async () => {
  const sha = 'a'.repeat(40);
  const path = 'src/modules/example.js';
  const content = Buffer.from('export const x = 1;\n');
  const {createHash} = await import('node:crypto');
  const blob = createHash('sha1').update('blob ' + content.length + '\0').update(content).digest('hex');
  const calls = [];
  const bus = createDefaultCapabilityBus({
    env: { MELITURGOS_USER: 'adrien', MEL_DEPLOYED_GIT_SHA: sha, MEL_GITHUB_REPOSITORY: 'owner/repo',
      MEL_DEPLOYED_GIT_BRANCH: 'main', AI: {run:async()=>assert.fail('preflight must not call a model')} },
    fetchImpl: async (url, init) => {
      calls.push(url);
      assert.equal(init.redirect, 'manual');
      if (url.endsWith('/commits/' + sha)) return Response.json({sha});
      assert.ok(url.endsWith('/contents/' + path + '?ref=' + sha));
      return Response.json({type:'file', encoding:'base64', path, sha:blob, size:content.length, content:content.toString('base64')});
    },
  });
  const input = { goal:'inspect selected source', inspection_paths:[path] };
  await assert.rejects(bus.execute('evolution.preflight', input, {...context,owner:'another'}), {code:'MODULE_LAB_INSPECTION_OWNER_REQUIRED'});
  assert.equal(calls.length, 0);
  const result = await bus.execute('evolution.preflight', input, context);
  assert.equal(result.ok, false);
  assert.equal(result.code_generation_allowed, false);
  assert.equal(result.read_inspection_status, 'INSPECTED_AWAITING_AUTHORIZATION');
  assert.equal(result.inspection.source_sha, sha);
  assert.deepEqual(result.inspection.evidence, [{path,blob_sha:blob,bytes:content.length}]);
  assert.equal(calls.length, 2);
});
