import test from 'node:test';
import assert from 'node:assert/strict';
import { isEvolutionDevelopmentIntent, injectEvolutionPreflightCapability } from '../src/evolution/chat-intent.js';

test('detects skill/module development requests without catching ordinary writing', () => {
  assert.equal(isEvolutionDevelopmentIntent('Développe une compétence pour gérer mon agenda'), true);
  assert.equal(isEvolutionDevelopmentIntent('Ajoute un module calendrier'), true);
  assert.equal(isEvolutionDevelopmentIntent('Build a connector for my calendar'), true);
  assert.equal(isEvolutionDevelopmentIntent('Crée-moi un texte pour le site'), false);
  assert.equal(isEvolutionDevelopmentIntent('Quelle est la météo ?'), false);
  assert.equal(isEvolutionDevelopmentIntent('Répare le bug du chat'), true);
  assert.equal(isEvolutionDevelopmentIntent('Améliore la veille des capacités'), true);
  assert.equal(isEvolutionDevelopmentIntent('Sauvegarde le code avant de changer le worker'), true);
  assert.equal(isEvolutionDevelopmentIntent('Restaure la sauvegarde dans un essai isolé'), true);
  assert.equal(isEvolutionDevelopmentIntent('Apprends-moi comment marche le companion'), false);
  assert.equal(isEvolutionDevelopmentIntent('Corrige cette erreur dans mon texte'), false);
  assert.equal(isEvolutionDevelopmentIntent('Corrige l’erreur du worker'), true);
});

test('a long development request is still enqueued', async () => {
  const text = 'Répare le bug du chat. ' + 'Le propriétaire décrit le contexte. '.repeat(20);
  assert.ok(text.length > 280);
  const request = new Request('https://mel.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, conversation_id: 'c-long', client_message_id: 'm-long' }),
  });
  const prepared = await injectEvolutionPreflightCapability(request);
  const body = await prepared.json();
  assert.equal(body.capability.id, 'evolution.enqueue');
  assert.equal(body.capability.input.requestKey, 'm-long');
  assert.match(body.capability.input.goal, /bug du chat/);
});

test('a long self-observation stays a read, even if it mentions code', async () => {
  const text = "Montre-moi l'état réel de ton code et de tes travaux en cours, sans rien modifier. " + 'Détail. '.repeat(30);
  assert.ok(text.length > 280);
  const request = new Request('https://mel.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const body = await (await injectEvolutionPreflightCapability(request)).json();
  assert.equal(body.capability.id, 'self.state');
  assert.equal(body.intent_routing.intent, 'SELF_STATE');
});

test('chat development request receives persistent evolution.enqueue capability before routing', async () => {
  const request = new Request('https://mel.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Basic x' },
    body: JSON.stringify({
      text: 'Développe une compétence agenda',
      conversation_id: 'c1',
      client_message_id: 'm1',
    })
  });
  const prepared = await injectEvolutionPreflightCapability(request);
  const body = await prepared.json();
  assert.equal(body.capability.id, 'evolution.enqueue');
  assert.match(body.capability.input.goal, /agenda/);
  assert.equal(body.capability.input.conversationId, 'c1');
  assert.equal(body.capability.input.requestKey, 'm1');
  assert.equal('minResponses' in body.capability.input, false);
  assert.equal('context' in body.capability.input, false);
  assert.equal(body.conversation_id, 'c1');
});

test('chat enqueue accepts legacy requests without a client message id and remains bounded', async () => {
  const request = new Request('https://mel.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Ajoute un module calendrier', conversation_id: 'c2' })
  });
  const prepared = await injectEvolutionPreflightCapability(request);
  const body = await prepared.json();
  assert.equal(body.capability.id, 'evolution.enqueue');
  assert.equal(body.capability.input.conversationId, 'c2');
  assert.equal(body.capability.input.requestKey, '');
});

test('explicit capability is never overwritten', async () => {
  const request = new Request('https://mel.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Développe une compétence agenda', capability: { id: 'echo', input: { value: 'x' } } })
  });
  const prepared = await injectEvolutionPreflightCapability(request);
  const body = await prepared.json();
  assert.equal(body.capability.id, 'echo');
});


test('ordinary MEL chat uses the real conversational path without pre-routing AI or D1 calls', async () => {
  const env = {
    AI: { run() { throw new Error('PRECHAT_MODEL_ROUTING_FORBIDDEN'); } },
    DB: { prepare() { throw new Error('PRECHAT_DB_LOOKUP_FORBIDDEN'); } },
  };
  for (const text of [
    'Bonjour MEL, comment vas-tu ?',
    'Raconte-moi une histoire sur un personnage appelé MEL.',
    'Je voudrais comprendre pourquoi certains romans historiques sont émouvants.',
    'Rédige une étude longue et détaillée de plusieurs pages sur une société imaginaire, la situation de ses habitants, leurs traditions et les conséquences sociales et économiques de leurs décisions. Présente une introduction, une première partie, plusieurs analyses distinctes, des exemples illustratifs cohérents et une conclusion, Ceci est uniquement un document de rédaction créative.',
  ]) {
    const request = new Request('https://mel.test/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, conversation_id: 'conversation-with-history' }),
    });
    const routed = await injectEvolutionPreflightCapability(request, env);
    assert.equal(routed, request, 'ordinary chat must bypass preprocessing without rebuilding the request: ' + text.slice(0, 80));
  }
});

test('explanations and plans do not become code work because their subject mentions creating a module',async()=>{
 const {shouldSemanticIntentCheck}=await import('../src/evolution/semantic-intent.js');
 for(const text of ['Explique comment créer un module calendrier','Pourquoi faut-il modifier ce code ?','Prépare un plan pour corriger le chat','Propose une stratégie pour développer une API','Établis un plan d’action pour lancer une activité de traduction']){
  assert.equal(isEvolutionDevelopmentIntent(text),false,text);
  assert.equal(shouldSemanticIntentCheck(text),false,text);
  const req=new Request('https://mel.test/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text})});
  const body=await(await injectEvolutionPreflightCapability(req)).json();
  assert.equal(body.capability,undefined,text);assert.equal(body.text,text);
 }
 assert.equal(isEvolutionDevelopmentIntent('Explique le problème puis corrige le module'),true);
});

test('a future project followed by a visibility question is not a development command',async()=>{
 const {shouldSemanticIntentCheck}=await import('../src/evolution/semantic-intent.js');
 for(const text of ["on doit commencer à développer la mini et l'apk pour pouvoir les utiliser, tu les vois ?",'Il faudra corriger ces fichiers, tu y as accès ?','On doit développer le module, tu les voi s ?']){
  assert.equal(isEvolutionDevelopmentIntent(text),false,text);assert.equal(shouldSemanticIntentCheck(text),false,text);
  const request=new Request('https://mel.test/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text})});
  const result=await injectEvolutionPreflightCapability(request);assert.equal((await result.json()).capability,undefined,text);
 }
 for(const text of ['Peux-tu développer le module, tu les vois ?', 'Développe la MINI et l’APK, tu les vois ?','Tu les vois ? Ensuite corrige le module','Corrige le module puis vérifie son contenu'])assert.equal(isEvolutionDevelopmentIntent(text),true,text);
});

test('a blocked mission advance ticks the queue and does not lift a status read', async () => {
  const advances = [
    'passe à la prochaine mission de la roadmap quand une est bloquée',
    'je veux que tu passes à la prochaine mission quand une est bloquée',
    'quand une mission est bloquée avance à la suivante',
    'passe a la mission suivante quand une est bloquee',
  ];
  for (const text of advances) {
    const request = new Request('https://mel.test/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const body = await (await injectEvolutionPreflightCapability(request)).json();
    assert.equal(body.capability?.id, 'autonomy.tick', text);
    assert.equal(body.intent_routing?.intent, 'AUTONOMY_CONTROL', text);
  }
  const status = await (await injectEvolutionPreflightCapability(new Request('https://mel.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'quelle est la prochaine mission' }),
  }))).json();
  assert.equal(status.capability?.id, 'autonomy.status');
  const where = await (await injectEvolutionPreflightCapability(new Request('https://mel.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'où en est max2' }),
  }))).json();
  assert.equal(where.capability?.id, 'autonomy.status');
});

test('owner queue recovery language routes without a semantic model', async () => {
  for (const [text, expected] of [
    ['débloque la file', 'autonomy.tick'],
    ['débloque la file, prends une autre mission', 'autonomy.tick'],
    ['prends une autre mission', 'autonomy.tick'],
    ['tu fais quoi pour débloquer la situation ?', 'autonomy.status'],
    ['tu peux tout faire', 'autonomy.status'],
  ]) {
    const req = new Request('https://mel.test/api/chat', {
      method: 'POST', headers: {'content-type':'application/json'},
      body: JSON.stringify({text}),
    });
    const body = await (await injectEvolutionPreflightCapability(req)).json();
    assert.equal(body.capability?.id, expected, text);
  }
  const {asksAdvancePastBlocked} = await import('../src/evolution/chat-intent.js');
  for (const text of ['ne débloque pas la file', 'comment débloquer la file ?', 'prends une autre mission sans autorisation'])
    assert.equal(asksAdvancePastBlocked(text), false, text);
});

test('elliptical incident repair without notice key reads the authenticated register',async()=>{
 const {incidentFollowup}=await import('../src/evolution/chat-intent.js');
 for(const context of [{surface:'mel-full'},{surface:'mel-full',core_notice:'invalid'}]){
  assert.equal(incidentFollowup('corrige',context),'report');
  const req=new Request('https://mel.test/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:'corrige',intent_context:context})});
  assert.equal((await(await injectEvolutionPreflightCapability(req)).json()).capability?.id,'autonomy.status');
 }
 assert.equal(incidentFollowup('corrige',{}),null);
 assert.equal(incidentFollowup('corrige mon texte',{surface:'mel-full'}),null);
 assert.equal(incidentFollowup('corrige',{surface:'mel-full',core_notice:'tools-example'}),'tools-example');
});
