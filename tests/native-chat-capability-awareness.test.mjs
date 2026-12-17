import test from 'node:test';
import assert from 'node:assert/strict';
import { inferNativeCodeCapability, inferConnectedDataCapability, inferExplicitRegisteredCapability, buildRuntimeCapabilityManifest, applyCapabilityExecutionEvidence, connectorReadsFactualAnswer, deterministicToolReceipts } from '../src/api/native-chat.js';

test('follow-up access question reuses recent code context and path', () => {
  const recent = [
    { role: 'user', content: 'Peux-tu lire le fichier src/models/ModelRouter.js dans ton dépôt ?' },
    { role: 'assistant', content: 'Oui, je peux inspecter ce code.' }
  ];
  assert.deepEqual(
    inferNativeCodeCapability("Tu m'as dit que tu avais accès ?", recent),
    { id: 'code.read', input: { path: 'src/models/ModelRouter.js' } }
  );
});

test('follow-up access question without code context does not invent code intent', () => {
  const recent = [{ role: 'user', content: 'Tu as accès à mon calendrier ?' }];
  assert.equal(inferNativeCodeCapability("Tu m'as dit que tu avais accès ?", recent), null);
});

test('runtime capability manifest reads registry truth without probing providers', async () => {
  let listed = false;
  const runtime = {
    bus: {
      list() {
        listed = true;
        return [
          { id: 'code.read', enabled: true, health: 'HEALTHY', provider: 'github', risk: 'LOW', permissions: ['code.read'] },
          { id: 'code.search', enabled: true, health: 'DEGRADED', implementation_status: 'PARTIAL', provider: 'github', risk: 'LOW', permissions: ['code.read'] },
          { id: 'prototype', enabled: true, health: 'HEALTHY', implementation_status: 'STUB', provider: 'mel', risk: 'LOW', permissions: [] },
          { id: 'future', enabled: true, health: 'HEALTHY', implementation_status: 'NOT_IMPLEMENTED', provider: 'mel', risk: 'LOW', permissions: [] },
          { id: 'teacher.ask', enabled: false, health: 'HEALTHY', provider: 'teacher', risk: 'LOW', permissions: [] }
        ];
      }
    }
  };
  const manifest = await buildRuntimeCapabilityManifest(runtime);
  assert.equal(listed, true);
  assert.deepEqual(manifest.map(x => [x.id, x.status]), [
    ['code.read', 'EXISTANT_NON_TESTE'],
    ['code.search', 'PARTIEL'],
    ['prototype', 'STUB'],
    ['future', 'NOT_IMPLEMENTED'],
    ['teacher.ask', 'BLOCKED']
  ]);
  assert.equal(manifest.find(x => x.id === 'prototype').implementation_status, 'STUB');
  assert.equal(manifest.find(x => x.id === 'code.read').implementation_status, null);
  assert.equal(manifest.find(x => x.id === 'code.read').health, 'HEALTHY');
  assert.equal(manifest.find(x => x.id === 'code.read').tested_now, false);
});

test('successful tool execution upgrades only that capability to EXISTANT_ET_TESTE for this request', async () => {
  const manifest = await buildRuntimeCapabilityManifest({
    bus: {
      list: () => [
        { id:'code.read', enabled:true, health:'HEALTHY', provider:'github', risk:'LOW', permissions:[] },
        { id:'web.research', enabled:true, health:'HEALTHY', provider:'web', risk:'LOW', permissions:[] },
      ],
    },
  });
  const updated = applyCapabilityExecutionEvidence(manifest, [
    { capability:'code.read', status:'SUCCEEDED', result:{ path:'src/router.js' } },
  ]);
  const code = updated.find(x => x.id === 'code.read');
  const web = updated.find(x => x.id === 'web.research');
  assert.equal(code.status, 'EXISTANT_ET_TESTE');
  assert.equal(code.tested_now, true);
  assert.deepEqual(code.last_execution, { status:'SUCCEEDED' });
  assert.equal(web.status, 'EXISTANT_NON_TESTE');
  assert.equal(web.tested_now, false);
});

test('failed tool execution becomes explicit runtime failure without erasing STUB truth', () => {
  const manifest = [
    { id:'web.research', status:'EXISTANT_NON_TESTE', implementation_status:null, enabled:true, health:'HEALTHY', tested_now:false },
    { id:'prototype', status:'STUB', implementation_status:'STUB', enabled:true, health:'HEALTHY', tested_now:false },
  ];
  const updated = applyCapabilityExecutionEvidence(manifest, [
    { capability:'web.research', status:'FAILED', error:'UPSTREAM_TIMEOUT' },
    { capability:'prototype', status:'FAILED', error:'NO_HANDLER' },
  ]);
  assert.equal(updated[0].status, 'EXISTANT_MAIS_ECHEC_RUNTIME');
  assert.equal(updated[0].last_execution.code, 'UPSTREAM_TIMEOUT');
  assert.equal(updated[1].status, 'STUB');
});


test('connected private-data routing maps natural read requests to real capabilities', () => {
  assert.deepEqual(
    inferConnectedDataCapability('Regarde mes mails Outlook'),
    { id:'outlook.messages.search', input:{ limit:20 } },
  );
  assert.deepEqual(
    inferConnectedDataCapability('Liste mes fichiers OneDrive'),
    { id:'onedrive.files.list', input:{ limit:20 } },
  );
  assert.deepEqual(
    inferConnectedDataCapability('Cherche facture dans Google Drive'),
    { id:'drive.files.search', input:{ query:'facture', limit:20 } },
  );
  const agenda = inferConnectedDataCapability("Qu'est-ce que j'ai dans mon agenda ?");
  assert.equal(agenda.id, 'calendar.events.read');
  assert.equal(agenda.input.limit, 20);
  // Calendar reads now carry a real Paris-time window (default: next 7 days).
  assert.match(agenda.input.time_min, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(agenda.input.time_max, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(
    inferConnectedDataCapability('Montre mes tâches Google Tasks'),
    { id:'tasks.tasklists.read', input:{ limit:20 } },
  );
  assert.deepEqual(
    inferConnectedDataCapability('cherche Sophie dans mes contacts'),
    { id:'contacts.search', input:{ query:'Sophie', limit:20 } },
  );
  assert.deepEqual(
    inferConnectedDataCapability('liste mes contacts Google'),
    { id:'contacts.list', input:{ limit:20 } },
  );
});

test('Microsoft native connector results are recognized as private connected-data evidence', () => {
  const summary = connectorReadsFactualAnswer([
    { capability: 'outlook.messages.search', status: 'SUCCEEDED' },
    { capability: 'onedrive.files.list', status: 'SUCCEEDED' },
  ]);
  assert.match(summary, /outlook\.messages\.search : exécuté/);
  assert.match(summary, /onedrive\.files\.list : exécuté/);
});

test('connected private-data routing only plans an email mutation when recipient subject and body are explicit', () => {
  assert.deepEqual(
    inferConnectedDataCapability('Envoie un mail Outlook à test@example.com objet: Test MEL message: Bonjour'),
    {
      id:'outlook.messages.send',
      input:{ to:['test@example.com'], subject:'Test MEL', body:'Bonjour' },
      execution_intent:'CONNECTED_DATA_MUTATION',
    },
  );
  assert.equal(
    inferConnectedDataCapability('Envoie un mail Outlook à test@example.com'),
    null,
  );
});


test('all registered capabilities remain visible to MEL chat, including IDs beyond index 96', async () => {
  const rows = Array.from({length: 164}, (_, i) => ({
    id: 'fixture.' + i, name: 'Fixture ' + i, category:'fixture',
    enabled:true, health:'HEALTHY', risk:'LOW', permissions:[],
  }));
  rows.push({
    id:'media.video.generate', name:'Video generation', category:'media',
    enabled:true, health:'UNAVAILABLE', risk:'MEDIUM', permissions:[],
  });
  const manifest = await buildRuntimeCapabilityManifest({
    bus: { list: () => rows },
  });
  assert.equal(manifest.length, 165);
  assert.equal(manifest[164].id, 'media.video.generate');
  assert.equal(manifest[164].status, 'BLOCKED_EXTERNAL');
  assert.equal(manifest[164].tested_now, false);
});

test('explicit low-risk capability requests route through the normal runtime bus', () => {
  const descriptors = {
    'skill.list': { id:'skill.list', enabled:true, risk:'LOW', approval:{required:false} },
    'd1.read': { id:'d1.read', enabled:true, risk:'LOW' },
    'd1.write': { id:'d1.write', enabled:true, risk:'HIGH' },
    'danger.approval': { id:'danger.approval', enabled:true, risk:'LOW', approval:{required:true} },
    'offline.tool': { id:'offline.tool', enabled:false, risk:'LOW' },
  };
  const runtime = { bus: { describe(id) {
    if (!descriptors[id]) throw new Error('CAPABILITY_NOT_FOUND');
    return descriptors[id];
  } } };
  assert.deepEqual(inferExplicitRegisteredCapability('utilise la compétence skill.list', runtime), {
    id:'skill.list', input:{}, execution_intent:'EXPLICIT_REGISTERED_CAPABILITY',
  });
  assert.deepEqual(inferExplicitRegisteredCapability('exécute l’outil d1.read avec {"table":"jobs"}', runtime), {
    id:'d1.read', input:{table:'jobs'}, execution_intent:'EXPLICIT_REGISTERED_CAPABILITY',
  });
  assert.equal(inferExplicitRegisteredCapability('utilise la compétence d1.write', runtime), null);
  assert.equal(inferExplicitRegisteredCapability('utilise la compétence danger.approval', runtime), null);
  assert.equal(inferExplicitRegisteredCapability('utilise la compétence offline.tool', runtime), null);
  assert.equal(inferExplicitRegisteredCapability('utilise la compétence invented.tool', runtime), null);
  assert.equal(inferExplicitRegisteredCapability('utilise la compétence skill.list avec {oops}', runtime), null);
  assert.equal(inferExplicitRegisteredCapability('parle-moi de skill.list', runtime), null);
});


test('registered deterministic tools execute through CapabilityBus even with no AI binding', async () => {
  const {handleNativeChat} = await import('../src/api/native-chat.js');
  const request = new Request('https://mel.test/api/chat', {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({text:'Utilise la compétence echo avec une valeur vérifiable',
      capability:{id:'echo', input:{value:'OUTIL_EXECUTE_SANS_MODELE'}},
      conversation_id:'no-ai-capability'}),
  });
  const response=await handleNativeChat(request,{},{authorized:true});
  const payload=await response.json();
  assert.equal(response.status,200,JSON.stringify(payload));
  assert.equal(payload.ok,true);
  assert.equal(payload.response_mode,'capability-receipt');
  assert.equal(payload.model,'deterministic-capability-receipt');
  assert.equal(payload.tool_results[0].capability,'echo');
  assert.equal(payload.tool_results[0].status,'SUCCEEDED');
  assert.equal(payload.tool_results[0].result.value,'OUTIL_EXECUTE_SANS_MODELE');
  assert.match(payload.text,/OUTIL_EXECUTE_SANS_MODELE/);
});

test('without AI a failed tool remains failed, and ordinary chat still requires inference', async () => {
  const {handleNativeChat} = await import('../src/api/native-chat.js');
  const send=async (body)=> {
    const response=await handleNativeChat(new Request('https://mel.test/api/chat',{
      method:'POST', headers:{'content-type':'application/json'},body:JSON.stringify(body),
    }),{}, {authorized:true});
    return {status:response.status,payload:await response.json()};
  };
  const invalid=await send({text:'Test de validation',capability:{id:'echo',input:{wrong:'bad'}}});
  assert.equal(invalid.status,502);
  assert.equal(invalid.payload.ok,false);
  assert.equal(invalid.payload.response_mode,'capability-receipt');
  assert.equal(invalid.payload.tool_results[0].status,'FAILED');
  assert.equal(invalid.payload.capability_used.length,0);
  assert.doesNotMatch(invalid.payload.text,/exécutée et vérifiée/);
  const plain=await send({text:'Bonjour'});
  assert.equal(plain.status,503);
  assert.equal(plain.payload.code,'AI_BINDING_MISSING');
  assert.equal(plain.payload.tool_results,undefined);
});


test('direct tool discovery never scans health of all unrelated connectors', async () => {
  const calls=[];
  const manifest=await buildRuntimeCapabilityManifest({bus:{
    list(){calls.push('list');return [{id:'echo',enabled:true,health:'HEALTHY',risk:'LOW',permissions:[]}];},
    refreshHealthAll(){calls.push('refresh-all');throw new Error('unrelated external health call');},
  }});
  assert.deepEqual(calls,['list']);
  assert.equal(manifest[0].id,'echo');
  assert.equal(manifest[0].tested_now,false);
});

test('native chat preserves Outlook unread intent with and without search terms', () => {
  for (const phrase of ['Regarde mes mails non lus Outlook', 'Liste mes messages non-lus Outlook', 'Liste mes messages unread Outlook']) {
    assert.deepEqual(inferConnectedDataCapability(phrase),
      { id: 'outlook.messages.search', input: { unread_only: true, limit: 20 } });
  }
  assert.deepEqual(inferConnectedDataCapability('Cherche facture dans mes mails non lus Outlook'),
    { id: 'outlook.messages.search', input: { query: 'facture', unread_only: true, limit: 20 } });
});

test('native chat factual fallback explicitly identifies partial connected results without copying private data', () => {
  const summary = connectorReadsFactualAnswer([
    { capability: 'outlook.messages.search', status: 'SUCCEEDED', result: { has_more: true, messages: [{ subject: 'PRIVATE_FIXTURE' }] } },
    { capability: 'drive.files.search', status: 'SUCCEEDED', result: { incomplete_search: true } },
    { capability: 'drive.files.read', status: 'SUCCEEDED', result: { content_truncated: true } },
    { capability: 'contacts.list', status: 'SUCCEEDED', result: { count: 0 } },
  ]);
  assert.equal((summary.match(/résultats partiels/g) || []).length, 3);
  assert.match(summary, /contacts\.list : exécuté$/);
  assert.doesNotMatch(summary, /PRIVATE_FIXTURE/);
});

test('native chat explains an uncertain write without treating it as a success or suggesting a retry', () => {
  const summary = connectorReadsFactualAnswer([
    { capability:'drive.files.create', status:'FAILED', error:'UPLOAD_FAILED', action_may_have_run:true,
      retryable:false,partial_creation:true,created_file_id:'partial-fixture_01' },
    { capability:'gmail.messages.send', status:'FAILED', error:'AUTH_REQUIRED', action_may_have_run:false },
    { capability:'calendar.events.create', status:'FAILED', error:'TIMEOUT', action_may_have_run:true },
  ]);
  assert.match(summary,/drive\.files\.create : échec/);
  assert.match(summary,/Création partielle confirmée/);
  assert.match(summary,/partial-fixture_01/);
  assert.equal((summary.match(/ne pas relancer sans vérifier/g)||[]).length,2);
  assert.doesNotMatch(summary,/gmail\.messages\.send[^\n]*potentiellement exécutée/);
  const unsafe=connectorReadsFactualAnswer([{capability:'drive.files.create',status:'FAILED',error:'UPLOAD_FAILED',action_may_have_run:true,partial_creation:true,created_file_id:'https://private.example/?token=fixture'}]);
  assert.doesNotMatch(unsafe,/private\.example/);
});

test('deterministic receipts retain all completed and failed tools without an AI binding', () => {
  const receipt = deterministicToolReceipts([
    {capability:'gmail.messages.search',status:'SUCCEEDED',result:{count:2,has_more:true,messages:[{subject:'PRIVATE_MULTI_RECEIPT'}]}},
    {capability:'drive.files.create',status:'FAILED',error:'UPLOAD_FAILED',action_may_have_run:true,
      partial_creation:true,created_file_id:'partial-fixture_01'},
  ]);
  assert.equal(receipt.ok,false);
  assert.equal(receipt.status,207);
  assert.match(receipt.text,/gmail\.messages\.search exécutée/);
  assert.match(receipt.text,/drive\.files\.create n’a pas été exécutée avec succès/);
  assert.match(receipt.text,/ne pas relancer sans vérifier/);
  assert.match(receipt.text,/partial-fixture_01/);
  assert.match(receipt.text,/Résultats partiels/);
  assert.doesNotMatch(receipt.text,/PRIVATE_MULTI_RECEIPT/);
});

test('deterministic receipts distinguish queued, failed, successful and absent executions', () => {
  const queued = deterministicToolReceipts([{capability:'autonomy.tick',status:'QUEUED'}]);
  assert.equal(queued.status,202);
  assert.equal(queued.ok,false);
  assert.match(queued.text,/mise en attente : exécution non confirmée/);
  assert.doesNotMatch(queued.text,/exécutée et vérifiée|CAPABILITY_FAILED/);
  assert.equal(deterministicToolReceipts([{capability:'echo',status:'FAILED'}]).status,502);
  assert.equal(deterministicToolReceipts([{capability:'echo',status:'SUCCEEDED',result:{value:1}}]).status,200);
  assert.equal(deterministicToolReceipts([]),null);
});

test('native chat preserves completed receipts when all configured inference attempts fail', async () => {
  const {handleNativeChat} = await import('../src/api/native-chat.js');
  const env = {AI:{async run() {
    throw Object.assign(new Error('FIXTURE_PROVIDER_DOWN'),{code:'FIXTURE_PROVIDER_DOWN'});
  }}};
  const request = new Request('https://mel.test/api/chat',{
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({text:'Utilise la compétence echo', capability:{id:'echo',input:{value:'RECEIPT_AFTER_AI_FAILURE'}},
      use_companion_compute:false, conversation_id:'failed-inference-receipt'}),
  });
  const response = await handleNativeChat(request,env,{authorized:true});
  const payload = await response.json();
  assert.equal(response.status,200,JSON.stringify(payload));
  assert.equal(payload.response_mode,'capability-receipt');
  assert.equal(payload.ok,true);
  assert.equal(payload.analysis_available,false);
  assert.equal(payload.analysis_error,'CHAT_INFERENCE_FAILED');
  assert.equal(payload.tool_results.length,1);
  assert.equal(payload.tool_results[0].status,'SUCCEEDED');
  assert.match(payload.text,/RECEIPT_AFTER_AI_FAILURE/);
  assert.match(payload.text,/synthèse IA est indisponible/);
});

test('voice inference failure preserves both success and failure receipts without disguising ordinary chat errors', async () => {
  const {handleNativeChat} = await import('../src/api/native-chat.js');
  const env = {AI:{async run() {
    throw Object.assign(new Error('FIXTURE_PROVIDER_DOWN'),{code:'FIXTURE_PROVIDER_DOWN'});
  }}};
  const voice = {input_source:'voice-browser-recognition',voice_reply:true};
  const send = async (body) => {
    const response = await handleNativeChat(new Request('https://mel.test/api/chat',{
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({...body,use_companion_compute:false}),
    }),env,{authorized:true});
    return {status:response.status,payload:await response.json()};
  };
  const success = await send({...voice,text:'Utilise la compétence echo',
    capability:{id:'echo',input:{value:'VOICE_RECEIPT_FIXTURE'}}});
  assert.equal(success.status,200,JSON.stringify(success.payload));
  assert.equal(success.payload.analysis_error,'VOICE_CHAT_TIMEOUT');
  assert.equal(success.payload.analysis_available,false);
  assert.equal(success.payload.tool_results[0].status,'SUCCEEDED');
  assert.match(success.payload.text,/VOICE_RECEIPT_FIXTURE/);
  const failure = await send({...voice,text:'Test de validation',
    capability:{id:'echo',input:{wrong:'bad'}}});
  assert.equal(failure.status,502,JSON.stringify(failure.payload));
  assert.equal(failure.payload.ok,false);
  assert.equal(failure.payload.tool_results[0].status,'FAILED');
  assert.equal(failure.payload.analysis_available,false);
  const ordinaryVoice = await send({...voice,text:'Bonjour'});
  assert.equal(ordinaryVoice.status,504);
  assert.equal(ordinaryVoice.payload.code,'VOICE_CHAT_TIMEOUT');
  const ordinaryText = await send({text:'Bonjour'});
  assert.equal(ordinaryText.status,503);
  assert.equal(ordinaryText.payload.code,'CHAT_INFERENCE_FAILED');
});

test('a bus acknowledgement does not certify completion or copy private records into the transcript', () => {
  for (const status of ['PENDING','ACCEPTED','QUEUED','RUNNING','PROCESSING','IN_PROGRESS']) {
    const receipt = deterministicToolReceipts([{ capability:'tasks.create', status:'SUCCEEDED', result:{ status } }]);
    assert.equal(receipt.status,202);
    assert.equal(receipt.ok,false);
    assert.doesNotMatch(receipt.text,/exécutée et vérifiée/);
  }
  for (const result of [{ok:false},{status:'REJECTED'},{status:'FAILED'},{status:'CANCELLED'}]) {
    const receipt = deterministicToolReceipts([{ capability:'echo', status:'SUCCEEDED', result }]);
    assert.equal(receipt.status,502);
    assert.equal(receipt.ok,false);
  }
  for (const capability of ['gmail.messages.search','drive.files.create','media.video.generate','web.images.search','memory.read']) {
    const receipt = deterministicToolReceipts([{ capability, status:'SUCCEEDED', result:{ text:'SECRET_FIXTURE',has_more:true } }]);
    assert.doesNotMatch(receipt.text,/SECRET_FIXTURE/);
    assert.match(receipt.text,/Résultats partiels/);
  }
  const failure = deterministicToolReceipts([{ capability:'drive.files.create', status:'FAILED',
    error:'https://test.invalid/SECRET_FIXTURE', action_may_have_run:true }]);
  assert.match(failure.text,/ne pas relancer sans vérifier/);
  assert.doesNotMatch(failure.text,/SECRET_FIXTURE/);
});

test('one executed tool and one archived result survive inference loss through the streamed API', async t => {
  const { handleNativeChat } = await import('../src/api/native-chat.js');
  const { withChatProgress } = await import('../src/api/chat-progress.js');
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const { migrate } = await import('../src/persistence/migrations.js');
  const { createConversationService } = await import('../src/conversations/conversation-service.js');
  const DB = sqliteD1();
  t.after(() => DB.close());
  await migrate(DB);
  const env = { DB, MELITURGOS_USER:'owner', AI:{ run:async () => { throw Object.assign(Error('offline'),{code:'MODEL_OFFLINE'}); } } };
  const id = 'receipt-test';
  const ask = async capability => {
    const request = new Request('https://mel.test/api/chat',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({ text:'Utilise la compétence echo', stream:true, conversation_id:id, capability, use_companion_compute:false })});
    const response = await withChatProgress(request,env,{authorized:true},handleNativeChat);
    return (await response.text()).trim().split('\n').map(line=>JSON.parse(line));
  };
  const events = await ask({id:'echo',input:{value:'RESULT_FIXTURE'}});
  assert.equal(events.filter(e=>e.type==='progress' && e.tool==='echo' && e.status==='running').length,1);
  assert.equal(events.filter(e=>e.type==='done').length,1);
  const end = events.find(e=>e.type==='done');
  assert.equal(end.archived,true);
  assert.equal(end.result.analysis_available,false);
  assert.equal(end.result.tool_results[0].status,'SUCCEEDED');
  const messages = await createConversationService(env).getMessages(id);
  assert.deepEqual(messages.map(m=>m.role),['user','assistant']);
  assert.match(messages[1].content,/RESULT_FIXTURE/);
  assert.equal(messages[1].provenance,'native-chat:capability-receipt');
  const failure = await ask({id:'echo',input:{invalid:true}});
  assert.equal(failure.some(e=>e.type==='done'),false);
  assert.equal(failure.find(e=>e.type==='error')?.code,'CAPABILITY_EXECUTION_FAILED');
  assert.match(failure.find(e=>e.type==='delta')?.text,/pas été exécutée/);
});

test('approval replay uses the observed result even with a healthy text model, and cannot authorize itself', async t=>{
  const {handleNativeChat}=await import('../src/api/native-chat.js');
  const {withChatProgress}=await import('../src/api/chat-progress.js');
  let calls=0;
  const env={AI:{async run(){calls++;return {response:'Unverified prose.'};}}};
  const outgoing=t.mock.method(globalThis,'fetch',async()=>{throw Error('UNEXPECTED_NETWORK');});
  const send=(capability,scope,stream=false,text='Test de validation')=>{
    const headers={'content-type':'application/json'};
    if(scope) headers['x-mel-approve-capability']=scope;
    const req=new Request('https://mel.test/api/chat',{method:'POST',headers,
      body:JSON.stringify({text,capability,stream,use_companion_compute:false,intent_context:{surface:'mel-full',approval_replay:true}})});
    return stream ? withChatProgress(req,env,{authorized:true},handleNativeChat) : handleNativeChat(req,env,{authorized:true});
  };
  const failed={id:'echo',input:{wrong:'invalid'}};
  const response=await send(failed,'echo');
  const payload=await response.json();
  assert.equal(response.status,502);
  assert.equal(payload.response_mode,'capability-receipt');
  assert.equal(payload.tool_results[0].status,'FAILED');
  assert.equal(payload.analysis_error,undefined);
  assert.doesNotMatch(payload.text,/Unverified prose|synthèse IA est indisponible/);
  const successful=await send({id:'echo',input:{value:'CONFIRMED_FIXTURE'}},'echo');
  assert.equal(successful.status,200);
  assert.match((await successful.json()).text,/CONFIRMED_FIXTURE/);
  const stream=await send(failed,'echo',true);
  const events=(await stream.text()).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(events.filter(e=>e.type==='progress'&&e.tool==='echo'&&e.status==='running').length,1);
  assert.equal(events.filter(e=>e.type==='done').length,0);
  assert.equal(events.at(-1).code,'CAPABILITY_EXECUTION_FAILED');
  const protectedInput={id:'drive.files.create',input:{name:'example.txt',content:'test'}};
  const denied=await send(protectedInput,protectedInput.id);
  assert.equal((await denied.json()).tool_results[0].error,'PERMISSION_DENIED');
  env.CAPABILITY_PERMISSIONS='google.drive.write';
  for (const scope of [undefined,'echo']) {
    const unapproved=await send(protectedInput,scope);
    const gate=await unapproved.json();
    assert.equal(gate.response_mode,'approval-required');
    assert.equal(gate.approval_required.capability,protectedInput.id);
  }
  assert.equal(calls,0);
  assert.equal(outgoing.mock.callCount(),0);
});
