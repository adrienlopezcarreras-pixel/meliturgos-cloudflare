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

test('bus accepts only an opaque ID and verifies an externally signed grant from server storage', async () => {
  const sha='a'.repeat(40),path='src/modules/example.js',testPath='tests/example.test.mjs',goal='inspect selected source';
  const content=Buffer.from('export const x = 1;\n');
  const {createHash,generateKeyPairSync,sign}=await import('node:crypto');
  const digest=value=>createHash('sha256').update(value).digest('hex');
  const blob=createHash('sha1').update('blob '+content.length+'\0').update(content).digest('hex');
  const plan={schema:'mel.module-lab.reviewed-plan/v1',module_id:'example',source_sha:sha,
    changes:[{path,blob_sha:blob}],tests:[{path:testPath,blob_sha:blob}]};
  const planBytes=Buffer.from(JSON.stringify(plan));
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const der=keys.publicKey.export({type:'spki',format:'der'});
  const issued=Date.now()-1000;
  // Independent signer implementation uses the documented fixed tuple, not
  // the production signing-bytes helper.
  const grant={grant_id:'fixture-1',key_sha256:digest(der),owner:'adrien',repository:'owner/repo',
    branch:'main',source_sha:sha,goal_sha256:digest(goal),
    inspection_sha256:digest(JSON.stringify(['mel.module-lab.selected-files.v1','owner/repo','main',
      sha,'SELECTED_FILES_ONLY',content.length*2,[[path,blob,content.length],[testPath,blob,content.length]]])),
    execution_policy:'DEFAULT',module_id:'example',test_plan_sha256:digest(planBytes),
    issued_at:issued,expires_at:issued+60000};
  const signature=sign('sha256',Buffer.from(JSON.stringify(['mel.module-lab.generation-admission.v1',
    ...Object.values(grant)])),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
  const bytes=Buffer.from(JSON.stringify({grant,signature}));
  const calls=[];
  const bus=createDefaultCapabilityBus({
    env:{MELITURGOS_USER:'adrien',MEL_DEPLOYED_GIT_SHA:sha,MEL_GITHUB_REPOSITORY:'owner/repo',
      MEL_DEPLOYED_GIT_BRANCH:'main',MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI:der.toString('base64'),
      MODULE_LAB_AUTHORIZATION_STORE:{get:async k=>{calls.push(k);const data=k.includes('/review-plan/')?planBytes:bytes;return {size:data.length,body:new Response(data).body};}},
      AI:{run:()=>assert.fail('no model')}},
    fetchImpl:async url=>url.endsWith('/commits/'+sha)?Response.json({sha}):
      Response.json({type:'file',encoding:'base64',path:url.includes('/contents/'+testPath)?testPath:path,sha:blob,size:content.length,content:content.toString('base64')})
  });
  const input={goal,inspection_paths:[path,testPath],authorization_id:'fixture-1'};
  await assert.rejects(bus.execute('evolution.preflight',{goal,authorization_id:'fixture-1'},context),
    {code:'MODULE_LAB_GRANT_INSPECTION_REQUIRED'});
  await assert.rejects(bus.execute('evolution.preflight',{...input,grant},context));
  assert.equal(calls.length,0);
  const r=await bus.execute('evolution.preflight',input,context);
  assert.equal(r.authorization_proof.signature_verified,true);
  assert.equal(r.authorization_proof.grant_consumed,false);
  assert.equal(r.code_generation_allowed,false);
  assert.equal(r.activation_allowed,false);
  assert.equal(r.authorization_proof.reviewed_plan_verified,true);
  assert.deepEqual(r.authorization_proof.reviewed_plan,plan);
  assert.deepEqual(calls,['module-lab/admission/v1/fixture-1.json','module-lab/review-plan/v1/'+digest(planBytes)+'.json']);
});
