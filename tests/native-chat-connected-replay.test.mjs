import test from 'node:test';
import assert from 'node:assert/strict';
import { handleNativeChat } from '../src/api/native-chat.js';
import { createConversationService } from '../src/conversations/conversation-service.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

function request(text = 'Lis mes mails Gmail', conversation = 'connected-replay', id = 'owner-message-1') {
  return new Request('https://mel.example/api/chat', {
    method: 'POST',
    headers: { authorization: 'Basic ' + btoa('test:test-only'), 'content-type': 'application/json' },
    body: JSON.stringify({ text, conversation_id: conversation, client_message_id: id }),
  });
}

test('a completed connected read replays its archived response without any model, provider or archive duplicate', async () => {
  const DB = sqliteD1();
  try {
    const service = createConversationService({ DB });
    const metadata = { client_message_id: 'owner-message-1' };
    await service.archiveMessage({ conversationId:'connected-replay', role:'user', content:'Lis mes mails Gmail', metadata });
    await service.archiveMessage({ conversationId:'connected-replay', role:'assistant', content:'gmail.messages.search : échec — GMAIL_AUTH_REQUIRED', metadata, capabilitiesUsed:[] });
    let called = 0;
    const forbidden = async () => { called += 1; throw new Error('NO_MODEL_OR_PROVIDER_ON_REPLAY'); };
    const env = { DB, MELITURGOS_USER:'test', MELITURGOS_PASSWORD:'test-only', AI:{ run:forbidden }, MEL_PLATFORM_FETCH:forbidden, MEL_GITHUB_FETCH:forbidden };
    const response = await handleNativeChat(request(), env);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    assert.equal(data.replayed, true);
    assert.match(data.text, /GMAIL_AUTH_REQUIRED/);
    assert.deepEqual(data.tool_results, []);
    assert.deepEqual(data.capability_used, []);
    assert.equal(called, 0);
    assert.equal((await service.getMessages('connected-replay')).length, 2);
    const conflict = await handleNativeChat(request('Lis mon agenda'), env);
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, 'CLIENT_MESSAGE_ID_CONFLICT');
    assert.equal(called, 0);
  } finally { DB.close(); }
});

test('a partial turn and another conversation cannot be mistaken for a completed read receipt', async () => {
  const DB = sqliteD1();
  try {
    const service = createConversationService({ DB });
    const metadata = { client_message_id:'owner-message-1' };
    await service.archiveMessage({ conversationId:'connected-replay', role:'user', content:'Lis mes mails Gmail', metadata });
    assert.equal(await service.getArchivedTurn('connected-replay', 'owner-message-1'), null);
    await service.archiveMessage({ conversationId:'connected-replay', role:'assistant', content:'Lecture archivée', metadata });
    assert.equal(await service.getArchivedTurn('different-conversation', 'owner-message-1'), null);
    assert.equal(await service.getArchivedTurn('connected-replay', 'different-message'), null);
  } finally { DB.close(); }
});

test('a completed connected read lookup failure stops before models and providers', async () => {
  const DB = sqliteD1();
  try {
    await createConversationService({ DB }).migrate();
    const prepare = DB.prepare.bind(DB);
    DB.prepare = sql => {
      if (sql.includes('AND id IN (?, ?)')) throw new Error('database unavailable');
      return prepare(sql);
    };
    let calls = 0;
    const response = await handleNativeChat(request(), { DB, MELITURGOS_USER:'test', MELITURGOS_PASSWORD:'test-only', AI:{ async run() { calls += 1; } } });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'CHAT_REPLAY_LOOKUP_FAILED');
    assert.equal(calls, 0);
  } finally { DB.close(); }
});


test('a completed connected tool response renders human text instead of raw tool-call JSON', async () => {
  const DB = sqliteD1();
  try {
    const service = createConversationService({ DB });
    const metadata = { client_message_id:'owner-message-1' };
    await service.archiveMessage({ conversationId:'connected-replay', role:'user', content:'Lis mes mails Gmail', metadata });
    await service.archiveMessage({
      conversationId:'connected-replay', role:'assistant',
      content:'Gmail : aucun message trouvé dans la boîte de réception.',
      metadata, capabilitiesUsed:['gmail.messages.search'],
    });
    const response = await handleNativeChat(request(), {
      DB, MELITURGOS_USER:'test', MELITURGOS_PASSWORD:'test-only',
      AI:{ async run() { throw new Error('MODEL_MUST_NOT_RUN'); } },
    });
    assert.equal(response.status,200);
    const result = await response.json();
    assert.equal(result.replayed,true);
    assert.match(result.text,/Gmail : aucun message/);
    assert.doesNotMatch(result.text,/"(?:tool_calls|function_call|arguments|tool_results)"\s*:/);
    assert.doesNotMatch(result.text,/^\s*[\[{]/);
  } finally { DB.close(); }
});

// MEL-MANIFEST-08: five Gmail reads from a real receipt, or the exact error.
async function gmailBus({ fetchImpl, token = 'token' }) {
  const { CapabilityBus } = await import('../src/capabilities/capability-bus.js');
  const { registerGoogleWorkspaceCapabilities } = await import('../src/capabilities/google-workspace-capabilities.js');
  const bus = new CapabilityBus();
  registerGoogleWorkspaceCapabilities(bus, { env: { MEL_OWNER_PERSONAL_AGENT: 'true', MELITURGOS_USER: 'owner' }, resolveAccessToken: async () => token, fetchImpl });
  return bus;
}
const gmailContext = { owner: 'owner', permissions: ['google.gmail.read'] };

test('a Gmail search renders five messages from the real API receipt', async () => {
  const ids = ['m1', 'm2', 'm3', 'm4', 'm5'];
  const bus = await gmailBus({ fetchImpl: async (url) => {
    const target = String(url);
    if (target.includes('/messages?')) return Response.json({ messages: ids.map(id => ({ id, threadId: 't-' + id })) });
    const id = target.match(/\/messages\/([^?]+)/)[1];
    return Response.json({ snippet: 'aperçu ' + id, labelIds: ['UNREAD'], payload: { headers: [
      { name: 'Subject', value: 'Sujet ' + id }, { name: 'From', value: 'a@b.c' }, { name: 'Date', value: 'Fri, 31 Oct 2026' }] } });
  } });
  const result = await bus.execute('gmail.messages.search', { query: 'in:inbox', limit: 5 }, gmailContext);
  const output = result.output || result.result || result;
  assert.equal(output.count, 5);
  assert.equal(output.rendered, 5);
  assert.deepEqual(output.messages.map(m => m.subject), ids.map(id => 'Sujet ' + id));
});

test('a missing Gmail account and a network error are never a successful read and keep their exact code', async () => {
  const noAccount = await gmailBus({ token: '', fetchImpl: async () => { throw new Error('must not call Gmail without a token'); } });
  await assert.rejects(() => noAccount.execute('gmail.messages.search', { query: 'in:inbox' }, gmailContext),
    error => error.code === 'CAPABILITY_UNAVAILABLE' && /GMAIL_AUTH_REQUIRED/.test(String(error.reason)));
  const offline = await gmailBus({ fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(() => offline.execute('gmail.messages.search', { query: 'in:inbox' }, gmailContext), /GMAIL_SEARCH_FAILED_NETWORK/);
  const partial = await gmailBus({ fetchImpl: async (url) => String(url).includes('/messages?')
    ? Response.json({ messages: [{ id: 'm1', threadId: 't1' }] })
    : new Response('', { status: 500 }) });
  const result = await partial.execute('gmail.messages.search', { query: 'in:inbox' }, gmailContext);
  const output = result.output || result.result || result;
  assert.equal(output.rendered, 0, 'a message without readable headers is not rendered');
  assert.equal(output.messages[0].metadata_error, 'GMAIL_METADATA_FAILED');
});

test('Google discussion and negation do not dispatch, polite mail reads keep their limit', async () => {
  const {inferConnectedDataCapability: one, inferConnectedReadPlan: many} = await import('../src/api/native-chat-connectors.js');
  for (const text of ['Ne lis pas mes mails Gmail', 'Comment consulter mon agenda ?', 'Explique Google Drive et Gmail']) {
    assert.equal(one(text), null);
    assert.deepEqual(many(text), []);
  }
  assert.deepEqual(one('Bonjour, peux-tu me lire mes cinq derniers mails Gmail ?'),
    {id:'gmail.messages.search', input:{query:'newer_than:30d', limit:5}});
  assert.deepEqual(many('Lis Gmail, Google Agenda et Google Drive').map(x=>x.id),
    ['gmail.messages.search','calendar.events.read','drive.files.list']);
});

test('missing or mismatched metadata is partial, duplicate identifiers are invalid', async () => {
  const {connectorReadsFactualAnswer} = await import('../src/api/native-chat-connectors.js');
  let duplicate = false;
  const bus = await gmailBus({fetchImpl: async url => {
    if (String(url).includes('/messages?')) return Response.json({messages:[{id:'one'},{id:duplicate?'one':'two'}]});
    return Response.json(String(url).includes('/one?') ? {} :
      {id:'other',payload:{headers:[{name:'Subject',value:'PRIVATE'}]}});
  }});
  const read = () => bus.execute('gmail.messages.search',{query:'in:inbox'},gmailContext);
  const result = await read();
  assert.equal(result.rendered,0);
  assert.ok(result.messages.every(m=>m.metadata_error==='GMAIL_METADATA_FAILED_INVALID_RESPONSE'));
  const answer = connectorReadsFactualAnswer([{capability:'gmail.messages.search',status:'SUCCEEDED',result}]);
  assert.match(answer,/0\/2/);
  assert.doesNotMatch(answer,/PRIVATE/);
  duplicate = true;
  await assert.rejects(read,/GMAIL_SEARCH_FAILED_INVALID_RESPONSE/);
});

test('three Google reads use GET, retain incomplete Drive and replay one atomic turn',async t=>{
  const DB=sqliteD1();
  t.after(()=>DB.close());
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init={})=>{
    const path=new URL(url).pathname;
    calls.push([path,init.method||'GET']);
    if(path.endsWith('/messages'))return Response.json({messages:[{id:'m1'}]});
    if(path.endsWith('/messages/m1'))return Response.json({id:'m1',payload:{headers:[{name:'Subject',value:'PRIVATE_MAIL'}]}});
    if(path.endsWith('/events'))return Response.json({items:[{id:'e1',summary:'PRIVATE_EVENT'}]});
    if(path.endsWith('/files'))return Response.json({files:[{id:'f1',name:'PRIVATE_FILE'}],incompleteSearch:true});
    return Response.json({id:'primary'});
  });
  const env={DB,MEL_OWNER_PERSONAL_AGENT:'true',MELITURGOS_USER:'owner',
    MEL_OAUTH_ENCRYPTION_KEY_ID:'fixture',MEL_OAUTH_ENCRYPTION_KEY_B64:Buffer.alloc(32,7).toString('base64')};
  const {createD1OAuthVaults}=await import('../src/connectors/d1-oauth-vault.js');
  const vault=createD1OAuthVaults(env);
  for (const connector_id of ['gmail','google-calendar','google-drive']) {
    await vault.putToken({owner:'owner',connector_id,token_set:{access_token:'fixture'}});
  }
  const send=async()=> (await handleNativeChat(request('Lis Gmail, Google Agenda et Google Drive','joint'),env,{authorized:true})).json();
  const data=await send();
  assert.equal(data.archive_saved,true);
  assert.deepEqual(data.tool_results.map(r=>r.status),['SUCCEEDED','SUCCEEDED','SUCCEEDED'], JSON.stringify([calls,data.tool_results]));
  assert.equal(new Set(data.tool_results.map(r=>r.execution_id)).size,3);
  assert.match(data.text,/Gmail.*1 message[\s\S]*Agenda.*1 événement[\s\S]*Drive.*1 fichier.*partiels/);
  assert.doesNotMatch(data.text,/PRIVATE/);
  const count=calls.length;
  assert.ok(count>=4 && calls.every(([,method])=>method==='GET'));
  assert.equal((await send()).replayed,true);
  assert.equal(calls.length,count);
  assert.equal((await createConversationService({DB}).getMessages('joint')).length,2);
});
