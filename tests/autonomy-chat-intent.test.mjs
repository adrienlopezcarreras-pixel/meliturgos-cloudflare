import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inferAutonomyControlIntent,
  isMelOperationalIdentityQuestion,
  inferApprovedAutonomyExecutionIntent,
  inferCodeIntegrityIntent,
  inferOpenWorkIntent,
  inferModuleProposalIntent,
  injectEvolutionPreflightCapability,
} from '../src/evolution/chat-intent.js';
import { shouldSemanticIntentCheck } from '../src/evolution/semantic-intent.js';

test('autonomy status language maps to evidence-based status capability', () => {
  for (const text of [
    'où en es-tu de ton autonomie ?',
    'quel est le statut de ton auto-développement ?',
    'es-tu prête pour le self-development ?',
    'donne-moi l’avancement de la feuille de route',
  ]) {
    assert.deepEqual(inferAutonomyControlIntent(text), { id: 'autonomy.status', input: {} }, text);
  }
});

test('an order to reactivate MAX resumes autonomy instead of explaining how', () => {
  assert.deepEqual(inferAutonomyControlIntent('Réactive MAX'), { id: 'autonomy.resume', input: {} });
  assert.deepEqual(inferAutonomyControlIntent('Mets MAX en pause'), { id: 'autonomy.pause', input: { reason: 'owner-chat' } });
  assert.deepEqual(inferAutonomyControlIntent('comment réactiver MAX ?'), { id: 'autonomy.status', input: {} });
});

test('explicit continue-development language maps to one bounded autonomy tick', () => {
  for (const text of [
    'continue ton développement MEL',
    'avance sur ta feuille de route',
    'reprends le programme MEL',
    'poursuis ton autonomie',
  ]) {
    assert.deepEqual(inferAutonomyControlIntent(text), { id: 'autonomy.tick', input: {} }, text);
  }
});

test('context-only generic MEL coding history does not hijack a development follow-up as autonomy tick', () => {
  const context = 'USER: We are working on MEL code, interface and a candidate branch. The theme and component are identified.';
  assert.equal(inferAutonomyControlIntent('continue', context), null);
  assert.deepEqual(
    inferAutonomyControlIntent('continue', 'USER: We are reconciling the MEL release launch gate and exact deployed SHA.'),
    { id: 'autonomy.tick', input: {} },
  );
});

test('generic continue does not trigger autonomous development without a clear autonomy domain', () => {
  for (const text of ['continue', 'avance', 'reprends', 'où en es-tu ?', 'travaille là-dessus']) {
    assert.equal(inferAutonomyControlIntent(text), null, text);
  }
});

test('ordinary free conversation stays conversation and is not converted into a work capability', async () => {
  const samples = [
    'raconte-moi une blague',
    'parlons de cinéma',
    'quelle est ton opinion sur les romans de science-fiction ?',
    'j’ai passé une drôle de journée',
    'discutons un peu de tout et de rien',
  ];
  for (const text of samples) {
    assert.equal(shouldSemanticIntentCheck(text, ''), false, text);
    const request = new Request('https://mel/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, conversation_id: 'free-chat' }),
    });
    const body = await (await injectEvolutionPreflightCapability(request)).json();
    assert.equal(body.capability, undefined, text);
    assert.equal(body.intent_routing, undefined, text);
    assert.equal(body.text, text);
  }
});

test('code integrity requests route to bounded code.integrity', () => {
  for (const text of [
    'vérifie que le code est cohérent',
    'contrôle l’intégrité du repo',
    'check github integrity',
  ]) {
    assert.deepEqual(inferCodeIntegrityIntent(text), { id: 'code.integrity', input: {} }, text);
  }
  assert.equal(inferCodeIntegrityIntent('vérifie que tout va bien'), null);
});

test('open work discovery is bounded and recognizes resume language', () => {
  assert.deepEqual(inferOpenWorkIntent('quels travaux sont encore ouverts ?'), { id: 'work.open', input: { limit: 20 } });
  assert.deepEqual(inferOpenWorkIntent('reprends les 8 jobs en attente'), { id: 'work.open', input: { limit: 8 } });
  assert.deepEqual(inferOpenWorkIntent('montre 999 tâches pending'), { id: 'work.open', input: { limit: 100 } });
  assert.equal(inferOpenWorkIntent('reprends'), null);
});

test('module proposal stays read-only while direct implementation does not', () => {
  assert.deepEqual(inferModuleProposalIntent('propose un module de mémoire'), {
    id: 'evolution.module.propose',
    input: { goal: 'propose un module de mémoire' },
  });
  assert.equal(inferModuleProposalIntent('développe un module de mémoire'), null);
  assert.equal(inferModuleProposalIntent('propose une idée générale'), null);
});

test('elliptical owner follow-ups are admitted to semantic routing when recent context is about MEL', () => {
  const context = 'Nous modifions le thème et le code de MEL sur la branche candidate. Le portrait et le bouton sont en cours de développement.';
  for (const text of [
    'fais-le',
    'continue',
    'reprends',
    'enlève ça',
    'plus doré',
    'corrige tout',
    'développe-toi',
    'où en es-tu ?',
    'peux-tu faire ça ?',
  ]) {
    assert.equal(shouldSemanticIntentCheck(text, context), true, text);
  }
});

test('context-only ellipses stay out of semantic self-routing without recent context', () => {
  for (const text of ['fais-le', 'plus doré']) {
    assert.equal(shouldSemanticIntentCheck(text, ''), false, text);
  }
});

test('explicit second-person ambiguity is admitted to semantic classification even without history', () => {
  assert.equal(shouldSemanticIntentCheck('peux-tu faire ça ?', ''), true);
});

test('specific capability development keeps evolution.enqueue priority over autonomy control', async () => {
  const request = new Request('https://mel/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'développe une compétence qui suit l’autonomie', conversation_id: 'c1' }),
  });
  const injected = await injectEvolutionPreflightCapability(request);
  const body = await injected.json();
  assert.equal(body.capability.id, 'evolution.enqueue');
});

test('autonomy continue command is injected as autonomy.tick without creating a new dev job', async () => {
  const request = new Request('https://mel/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'continue ton développement MEL' }),
  });
  const injected = await injectEvolutionPreflightCapability(request);
  const body = await injected.json();
  assert.deepEqual(body.capability, { id: 'autonomy.tick', input: {} });
});

test('new deterministic read-only routes are injected without semantic/provider calls', async () => {
  const cases = [
    ['vérifie l’intégrité du code', 'code.integrity', 'CODE_INTEGRITY'],
    ['quels travaux sont en attente ?', 'work.open', 'OPEN_WORK'],
    ['propose un module de mémoire', 'evolution.module.propose', 'MODULE_PROPOSAL'],
  ];
  for (const [text, capabilityId, intent] of cases) {
    const request = new Request('https://mel/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const body = await (await injectEvolutionPreflightCapability(request)).json();
    assert.equal(body.capability.id, capabilityId, text);
    assert.deepEqual(body.intent_routing, { mode: 'deterministic', intent, confidence: 1 }, text);
  }
});

test('GPT6: execute previously approved bridge work as autonomy tick, without a new development job', async () => {
  const messages = [
    'Exécute maintenant le travail déjà approuvé de ta roadmap via le Dev Bridge.',
    "MEL, ton pont de développement Windows est désormais installé, actif et authentifié auprès de Cloudflare. Effectue un premier cycle réel de développement à partir d'un travail approuvé de ta roadmap. Utilise le Dev Bridge pour récupérer le travail, créer une branche candidate isolée, exécuter les tests et transmettre les résultats au Council. Ne fusionne ni ne déploie automatiquement ce premier essai. Fournis la preuve de l'exécution, l'état des tests et la référence de la branche candidate. En cas de blocage, remonte le code d'erreur exact.",
  ];
  for (const text of messages) {
    assert.deepEqual(inferApprovedAutonomyExecutionIntent(text), { id: 'autonomy.tick', input: {} }, text);
    const request = new Request('https://mel.example/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, conversation_id: 'approved-bridge-test' }),
    });
    const body = await (await injectEvolutionPreflightCapability(request)).json();
    assert.deepEqual(body.capability, { id: 'autonomy.tick', input: {} }, text);
    assert.deepEqual(body.intent_routing, { mode: 'deterministic', intent: 'AUTONOMY_CONTROL', confidence: 1 }, text);
  }
});

test('GPT6: do not steal new code work, status questions, or generic chat', async () => {
  const newWork = [
    'Développe une nouvelle compétence qui utilise le Dev Bridge et le Council.',
    'Modifie le code du Dev Bridge et ajoute de nouveaux tests.',
  ];
  for (const text of newWork) {
    assert.equal(inferApprovedAutonomyExecutionIntent(text), null, text);
    const request = new Request('https://mel.example/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const body = await (await injectEvolutionPreflightCapability(request)).json();
    assert.equal(body.capability?.id, 'evolution.enqueue', text);
  }
  for (const text of [
    'Quel est le statut du travail approuvé de la roadmap ?',
    'Raconte-moi une histoire de voyage.',
  ]) assert.equal(inferApprovedAutonomyExecutionIntent(text), null, text);
});


test('explanation questions never become mutation ticks because they mention an action verb', () => {
  for(const text of ['dis moi pourquoi max ne termine pas ses déploiement et pourquoi tu ne peux pas afficher une image','Pourquoi MAX ne termine pas ses travaux ?','Explique comment relancer MAX sans le faire.']) {
    assert.deepEqual(inferAutonomyControlIntent(text),{id:'autonomy.status',input:{}},text);
  }
  assert.deepEqual(inferAutonomyControlIntent('Pourquoi MAX est bloqué ? Puis relance MAX.'),{id:'autonomy.tick',input:{}});
  assert.deepEqual(inferAutonomyControlIntent('Peux-tu relancer MAX ?'),{id:'autonomy.tick',input:{}});
});

test('MEL understands MAX2 status questions and never treats a negation as a command',()=>{
 for(const q of ['où en est max ?', 'max ne fonctionne otujours pas','pourquoi max est bloqué ?',
  'est-ce que MAX2 code ?', 'Max2 ne répond pas', 'que fait max', 'MAX2_LOCAL_TERMINAL_FAILURE',
  'MAX2 avance ?', 'ne relance pas MAX2', 'Ne réactive pas MAX', 'Pourquoi MAX2 ne termine pas ?',
  'Que surveilles-tu sur MEL ?', 'État des modules de MEL', 'Quels outils de MEL sont en erreur ?'])
  assert.equal(inferAutonomyControlIntent(q)?.id,'autonomy.status',q);
 for(const q of ['prix max 25 euros', 'quelle est la vitesse max ?', 'Math.max(a, b)', 'qui est Max ?'])
  assert.equal(inferAutonomyControlIntent(q),null,q);
 assert.equal(inferAutonomyControlIntent('continue MAX2')?.id,'autonomy.tick');
});

test('MEL self-unblocking questions read the authenticated runtime, without starting a cycle', async () => {
  for (const text of ['tu peux te débloquer','Peux-tu te débloquer seule ?', 'Pourquoi tu es bloquée ?', 'tu n’arrives pas à te débloquer', 'Débloque-toi']) {
    assert.deepEqual(inferAutonomyControlIntent(text),{id:'autonomy.status',input:{}},text);
    const req=new Request('https://mel/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text,intent_context:{surface:'mel-full',requested_mode:'code'}})});
    const body=await (await injectEvolutionPreflightCapability(req)).json();
    assert.deepEqual(body.capability,{id:'autonomy.status',input:{}},text);
    assert.equal(body.intent_routing.mode,'deterministic');
  }
  for(const text of ['peux-tu débloquer mon téléphone ?', 'comment débloquer un fichier ?', 'débloque mon compte']) {
    assert.equal(inferAutonomyControlIntent(text),null,text);
  }
  assert.equal(inferAutonomyControlIntent('débloque MAX2').id,'autonomy.tick');
});

test('operational identity and self-correction questions trigger verified reads, never execution',async()=>{
 for(const text of ['Qui es-tu ?', 'tu es juste un agent conversationnel ?', 'tu peux te corriger ?', 'Peux-tu t’auto-développer ?', 'Tu peux améliorer ton code ?', 'tu peux te débloquer']){
  assert.equal(isMelOperationalIdentityQuestion(text),true,text);
  const req=new Request('https://mel/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text})});
  const body=await (await injectEvolutionPreflightCapability(req)).json();
  assert.equal(body.capability?.id,'autonomy.status',text);
 }
 for(const text of ['corrige le code du projet','peux-tu corriger mon code ?','qui est Max ?','tu peux débloquer le téléphone ?'])assert.equal(isMelOperationalIdentityQuestion(text),false,text);
});
