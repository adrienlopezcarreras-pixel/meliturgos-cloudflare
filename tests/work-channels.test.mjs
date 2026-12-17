import test from 'node:test';
import assert from 'node:assert/strict';
import { saveChannelCredential, channelStatus, publishDevto, publishBluesky, blueskyPostText, serveWorkImage, WORK_DISCLOSURE_EN } from '../src/revenue/work-channels.js';
import { publishDeliverable } from '../src/revenue/work-stream.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

function memoryVault() {
  const store = new Map();
  return { async putToken({ owner, connector_id, token_set }) { store.set(owner + '|' + connector_id, token_set); }, async getToken({ owner, connector_id }) { return store.get(owner + '|' + connector_id) || null; } };
}
const env0 = () => ({ MELITURGOS_USER: 'adrien', AI: { run: async () => ({}) }, MEDIA_BUCKET: { put: async () => {}, get: async () => null } });

test('owner saves MEL\'s own dev.to and Bluesky keys into the vault; bad formats are refused', async () => {
  const vaults = memoryVault();
  const env = env0();
  assert.deepEqual(await channelStatus(env, { vaults }), { mel_page: true, image: true, devto: false, bluesky: false, bluesky_handle: null });
  await assert.rejects(saveChannelCredential(env, 'devto', { api_key: 'x' }, { vaults }), /DEVTO_API_KEY_INVALID/);
  await assert.rejects(saveChannelCredential(env, 'bluesky', { handle: 'mel.bsky.social', app_password: 'my-real-password' }, { vaults }), /BLUESKY_APP_PASSWORD_INVALID/);
  await saveChannelCredential(env, 'devto', { api_key: 'AbCdEfGhIjKlMnOpQrSt' }, { vaults });
  await saveChannelCredential(env, 'bluesky', { handle: '@MEL.bsky.social', app_password: 'abcd-efgh-ijkl-mnop' }, { vaults });
  const s = await channelStatus(env, { vaults });
  assert.equal(s.devto, true); assert.equal(s.bluesky, true); assert.equal(s.bluesky_handle, 'mel.bsky.social');
});

test('dev.to article always carries the AI/paid-task disclosure and sane tags', async () => {
  const vaults = memoryVault();
  const env = env0();
  await saveChannelCredential(env, 'devto', { api_key: 'AbCdEfGhIjKlMnOpQrSt' }, { vaults });
  let sent = null;
  const fetchImpl = async (url, init) => { sent = { url, init, body: JSON.parse(init.body) }; return Response.json({ url: 'https://dev.to/mel/knots-1abc' }, { status: 201 }); };
  const { url } = await publishDevto(env, { title: 'Knots analysis', markdown: '# Hi', tags: ['Bit-coin', 'Open Source', 'a', 'b', 'c'], imageUrl: 'https://mel.test/p/img/x.jpg' }, { vaults, fetchImpl });
  assert.equal(url, 'https://dev.to/mel/knots-1abc');
  assert.equal(sent.init.headers['api-key'], 'AbCdEfGhIjKlMnOpQrSt');
  assert.ok(sent.body.article.body_markdown.includes(WORK_DISCLOSURE_EN));
  assert.deepEqual(sent.body.article.tags, ['bitcoin', 'opensource', 'a', 'b']);
  assert.equal(sent.body.article.published, true);
});

test('Bluesky post stays under 300 characters, is labelled AI-written and links with exact byte offsets', async () => {
  const link = 'https://dev.to/mel/knots-1abc';
  const text = blueskyPostText('é'.repeat(400), link);
  assert.ok(Array.from(text).length <= 300);
  assert.match(text, /AI-written, paid task/);
  const vaults = memoryVault();
  const env = env0();
  await saveChannelCredential(env, 'bluesky', { handle: 'mel.bsky.social', app_password: 'abcd-efgh-ijkl-mnop' }, { vaults });
  let record = null;
  const fetchImpl = async (url, init) => {
    if (url.endsWith('createSession')) return Response.json({ accessJwt: 'jwt', did: 'did:plc:mel' });
    if (url.endsWith('createRecord')) { record = JSON.parse(init.body).record; return Response.json({ uri: 'at://did:plc:mel/app.bsky.feed.post/3kabc' }); }
    return new Response('{}', { status: 500 });
  };
  const { url } = await publishBluesky(env, { summary: 'Résumé élégant', link }, { vaults, fetchImpl });
  assert.equal(url, 'https://bsky.app/profile/mel.bsky.social/post/3kabc');
  const bytes = new TextEncoder().encode(record.text);
  const { byteStart, byteEnd } = record.facets[0].index;
  assert.equal(new TextDecoder().decode(bytes.slice(byteStart, byteEnd)), link);
});

test('publishing pipeline: image + dev.to + Bluesky links are appended; any failure means nothing is handed in', async () => {
  const db = sqliteD1();
  const vaults = memoryVault();
  const env = { ...env0(), DB: db, MEL_PUBLIC_ORIGIN: 'https://mel.test' };
  const mission = { id: '0x' + '1'.repeat(64), description: '# Analyse Knots and publish' };
  const assessment = { publishTargets: ['devto', 'bluesky'], needsImage: true, language: 'en' };
  const channels = { image: true, devto: true, bluesky: true };
  const calls = [];
  const ok = await publishDeliverable({
    env: { ...env, AI: { run: async (model, input) => model.includes('flux') ? { image: btoa('x'.repeat(4096)) } : { response: '{"title":"Knots","tags":["bitcoin"],"summary":"Short summary","image_prompt":"abstract knot"}' } } },
    mission, assessment, output: { content: '# Knots\n\nAnalysis.' }, channels,
    step: t => calls.push(t),
  }).catch(e => e);
  // Without stored keys the external targets fail closed.
  assert.equal(ok?.message, 'WORK_SOLVER_OUTPUT_INVALID');
  assert.ok(calls.some(t => /Publication impossible/.test(t)));
});

test('image route only serves well-formed ids', async () => {
  assert.equal((await serveWorkImage(new Request('https://mel.test/p/img/../../x.jpg'), env0())).status, 404);
  assert.equal((await serveWorkImage(new Request('https://mel.test/p/img/abcdefghijkmnpqr.jpg'), env0())).status, 404);
});

test('publishing pipeline success: image generated, dev.to article and Bluesky post, links appended to the hand-in', async () => {
  const vaults = memoryVault();
  const stored = [];
  const env = { MELITURGOS_USER: 'adrien', DB: sqliteD1(), MEL_PUBLIC_ORIGIN: 'https://mel.test',
    MEDIA_BUCKET: { put: async (key) => { stored.push(key); }, get: async () => null },
    AI: { run: async (model) => model.includes('flux') ? { image: btoa('x'.repeat(4096)) } : { response: '{"title":"Knots","tags":["bitcoin"],"summary":"Short summary","image_prompt":"abstract knot"}' } } };
  await saveChannelCredential(env, 'devto', { api_key: 'AbCdEfGhIjKlMnOpQrSt' }, { vaults });
  await saveChannelCredential(env, 'bluesky', { handle: 'mel.bsky.social', app_password: 'abcd-efgh-ijkl-mnop' }, { vaults });
  const fetchImpl = async (url) => {
    if (url === 'https://dev.to/api/articles') return Response.json({ url: 'https://dev.to/mel/knots-1abc' }, { status: 201 });
    if (url.endsWith('createSession')) return Response.json({ accessJwt: 'jwt', did: 'did:plc:mel' });
    if (url.endsWith('uploadBlob')) return Response.json({ blob: { ref: 'b' } });
    if (url.endsWith('createRecord')) return Response.json({ uri: 'at://did:plc:mel/app.bsky.feed.post/3kabc' });
    return new Response('{}', { status: 500 });
  };
  const out = await publishDeliverable({ env, mission: { id: 't', description: 'x' }, assessment: { publishTargets: ['devto', 'bluesky'], needsImage: true, language: 'en' }, output: { content: '# Knots\n\nAnalysis.' }, channels: { image: true, devto: true, bluesky: true }, deps: { vaults, fetchImpl } });
  assert.match(out.content, /Image : https:\/\/mel\.test\/p\/img\/[a-z0-9]{16}\.jpg/);
  assert.match(out.content, /Article dev\.to : https:\/\/dev\.to\/mel\/knots-1abc/);
  assert.match(out.content, /Post Bluesky : https:\/\/bsky\.app\/profile\/mel\.bsky\.social\/post\/3kabc/);
  assert.equal(stored.length, 1);
});

test('required missing publication channels or image block hand-in before external actions', async t => {
  for (const [label,assessment,channels,content] of [
    ['devto unavailable',{publishTargets:['devto']},{devto:false},'Article.'],
    ['bluesky unavailable',{publishTargets:['bluesky']},{bluesky:false},'Article.'],
    ['image unavailable',{publishTargets:['devto'],needsImage:true},{devto:true,image:false},'Article.'],
    ['HTML cannot be delivered on devto',{publishTargets:['devto']},{devto:true},'<!doctype html><html><body>Demo</body></html>'],
  ]) await t.test(label,async()=>{
    let calls=0;
    const steps=[];
    await assert.rejects(publishDeliverable({
      env:{AI:{run:async()=>{calls++;throw Error('unexpected inference');}}},
      mission:{id:'fixture',description:'Publication exercise'},assessment,channels,output:{content},
      step:s=>steps.push(s),deps:{fetchImpl:async()=>{calls++;throw Error('unexpected publication');}},
    }),/WORK_SOLVER_OUTPUT_INVALID/);
    assert.equal(calls,0);
    assert.ok(steps.some(s=>s.includes('Publication impossible')));
  });
});

test('missing required image prompt does not silently publish an incomplete deliverable', async()=>{
  let externalCalls=0;
  await assert.rejects(publishDeliverable({
    env:{AI:{run:async()=>({response:'{"title":"Article"}'})}},
    mission:{id:'fixture',description:'Publication exercise'},assessment:{publishTargets:['devto'],needsImage:true},
    channels:{devto:true,image:true},output:{content:'Article.'},
    deps:{fetchImpl:async()=>{externalCalls++;throw Error('unexpected publication');}},
  }),/WORK_SOLVER_OUTPUT_INVALID/);
  assert.equal(externalCalls,0);
});

test('an explicitly requested MEL page is not omitted when devto also succeeds', async()=>{
  const vaults=memoryVault();
  const env={...env0(),DB:sqliteD1(),MEL_PUBLIC_ORIGIN:'https://mel.test',
    AI:{run:async()=>({response:'{"title":"Article"}'})}};
  await saveChannelCredential(env,'devto',{api_key:'test-only-placeholder'},{vaults});
  const out=await publishDeliverable({
    env,mission:{id:'fixture',description:'Publish on both channels'},assessment:{publishTargets:['devto','mel_page']},
    output:{content:'# Article\n\nText.'},channels:{devto:true},
    deps:{vaults,fetchImpl:async()=>Response.json({url:'https://dev.to/mel/article'},{status:201})},
  });
  assert.match(out.content,/Article dev\.to : https:\/\/dev\.to\/mel\/article/);
  assert.match(out.content,/Lien public : https:\/\/mel\.test\/p\/[a-z0-9]{12}/);
});

test('an HTML file supplied as code for direct delivery never authorizes publication on its own',async()=>{
  let writes=0;
  const env={DB:{prepare(){writes++;throw Error('UNEXPECTED_WRITE');}}};
  const output={content:'<!doctype html><html><body>Code</body></html>'};
  const assessment={deliverable:'code',needsPublicUrl:false,publishTargets:[]};
  const result=await publishDeliverable({env,mission:{id:'fixture'},assessment,output,channels:{mel_page:true}});
  assert.equal(result,output);
  assert.equal(writes,0);
});

test('strict local mode cannot generate an external image, even if the image channel is configured',async()=>{
  let attempts=0;
  const env={MEL_INFERENCE:'LOCAL_ONLY',AI:{__melLocalPc:true,run:async()=>{attempts++;throw Error('UNEXPECTED_INFERENCE');}}};
  await assert.rejects(publishDeliverable({env,mission:{id:'fixture'},assessment:{needsImage:true},
    output:{content:'Article.'},channels:{image:true}}),/WORK_SOLVER_OUTPUT_INVALID/);
  assert.equal(attempts,0);
});
