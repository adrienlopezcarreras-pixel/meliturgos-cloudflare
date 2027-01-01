import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inferResponseMode,
  inferPresentationMode,
  buildResponseQualityInstruction,
  finalizeEvidenceAlignedResponse,
} from '../src/api/response-quality.js';

test('short progress questions get compact status mode', () => {
  for(const text of ["c'est bon ?", 'fini ?', 'maj', 'avance', 'ça marche ?']){
    assert.equal(inferResponseMode(text),'compact_status',text);
  }
  assert.equal(inferResponseMode('explique-moi pourquoi cette réponse était incohérente'),'explanatory');
});

test('quality instruction forces answer-first evidence-oriented communication', () => {
  const prompt=buildResponseQualityInstruction("c'est bon ?");
  assert.match(prompt,/MODE COMPACT_STATUS/);
  assert.match(prompt,/première phrase/i);
  assert.match(prompt,/vérifié maintenant/i);
  assert.match(prompt,/ne dis jamais « c’est fait »/i);
  assert.match(prompt,/VERROU DE SUJET/);
  assert.match(prompt,/échanges récents de la même conversation/i);
});


test('presentation mode stays compact for short answers and becomes structured for reports', () => {
  assert.equal(inferPresentationMode("c'est bon ?"), 'compact');
  assert.equal(inferPresentationMode('oui ou non ?'), 'natural');
  assert.equal(inferPresentationMode('fais un audit complet et une roadmap des étapes restantes'), 'structured');
  assert.equal(inferPresentationMode('compare ces options dans un tableau'), 'structured');
});

test('quality instruction teaches structured Markdown without raw HTML', () => {
  const structured=buildResponseQualityInstruction('fais un audit complet avec les étapes et un tableau comparatif');
  assert.match(structured,/presentation=structured/);
  assert.match(structured,/titres ##/i);
  assert.match(structured,/tableaux seulement/i);
  assert.match(structured,/N’émets jamais de HTML brut/i);

  const compact=buildResponseQualityInstruction('maj');
  assert.match(compact,/presentation=compact/);
  assert.match(compact,/n’ajoute pas de titre, tableau ou section décorative/i);
});

test('code-access contradiction is repaired when runtime proves access', () => {
  const out=finalizeEvidenceAlignedResponse({
    text:"Je n'ai pas accès à mon code source.",
    userText:"tu as accès à ton code ?",
    codeAccess:{available:true},
    toolResults:[{capability:'code.integrity',status:'SUCCEEDED',result:{branch:'candidate/mel-clean-autonomy',head:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'}}],
  });
  assert.match(out,/Oui, j’ai accès à mon dépôt\/code MEL/i);
  assert.match(out,/branche candidate\/mel-clean-autonomy/i);
  assert.doesNotMatch(out,/je n['’]ai pas accès/i);
});

test('queued development cannot be described as already completed', () => {
  const out=finalizeEvidenceAlignedResponse({
    text:"C'est fait et déployé en production.",
    userText:'améliore tes réponses',
    codeAccess:{available:true},
    developmentQueued:{job_id:'job-42',status:'RUNNING'},
  });
  assert.match(out,/job job-42/);
  assert.match(out,/statut RUNNING/);
  assert.match(out,/pas encore prouvé terminé ni déployé/i);
});

test('punctual tool failure is not converted into global incapacity', () => {
  const out=finalizeEvidenceAlignedResponse({
    text:"Je ne peux pas accéder à cela.",
    userText:'lis ce fichier',
    codeAccess:{available:true},
    toolResults:[{capability:'code.read',status:'FAILED',error:'UPSTREAM_TIMEOUT'}],
  });
  assert.match(out,/code\.read a échoué cette fois/i);
  assert.match(out,/UPSTREAM_TIMEOUT/);
  assert.match(out,/ne prouve pas une incapacité générale/i);
});

test('meta AI preambles are removed from otherwise useful answers', () => {
  const out=finalizeEvidenceAlignedResponse({
    text:"En tant qu'intelligence artificielle, je peux t'expliquer le mécanisme. Voici le point essentiel.",
    userText:'explique',
  });
  assert.doesNotMatch(out,/^En tant qu/i);
  assert.match(out,/Voici le point essentiel/);
});


test('successful knowledge research prevents a false global incapacity answer', () => {
  const out=finalizeEvidenceAlignedResponse({
    text:"Je ne peux pas faire de recherche sur internet ni créer de fichier.",
    userText:"cherche ceci et enregistre-le",
    toolResults:[{capability:'knowledge.research',status:'SUCCEEDED',result:{
      verification:{status:'VERIFIED_MULTI_SOURCE',source_count:2},
      artifact:{filename:'dossier.md',storage:'D1+R2'},
      memory:{stored:true},
      research:{summary:'Found 2 relevant sources.'},
    }}],
  });
  assert.match(out,/J’ai effectué la recherche/i);
  assert.match(out,/dossier\.md/);
  assert.match(out,/référence mémorisée/i);
  assert.doesNotMatch(out,/je ne peux pas/i);
});

test('code capability presence alone does not prove that code was read', () => {
  const out=finalizeEvidenceAlignedResponse({
    text:"Je n'ai pas accès à mon code source.",
    userText:"tu peux lire ton code source ?",
    codeAccess:{available:true},
    toolResults:[],
  });
  assert.match(out,/déclarée disponible/i);
  assert.match(out,/aucune exécution réussie/i);
  assert.doesNotMatch(out,/Oui, j’ai accès/i);
});

test('failed code read cannot be promoted into a successful code-access claim', () => {
  const out=finalizeEvidenceAlignedResponse({
    text:"Je n'ai pas accès à mon code source.",
    userText:"tu peux lire ton code source ?",
    codeAccess:{available:true},
    toolResults:[{capability:'code.read',status:'FAILED',error:'UPSTREAM_TIMEOUT'}],
  });
  assert.match(out,/aucune exécution réussie/i);
  assert.doesNotMatch(out,/Oui, j’ai accès/i);
});

test('unproven merged PR is not reported as completed', () => {
  const out = finalizeEvidenceAlignedResponse({
    text: 'Oui, la PR #42 a bien été fusionnée automatiquement et déployée.',
    userText: 'MEL a-t-elle fusionné sa PR ?',
    toolResults: [{ capability: 'evolution.enqueue', status: 'SUCCEEDED', result: { status: 'QUEUED' } }],
  });
  assert.match(out, /ne peux donc pas présenter cette opération comme réussie/i);
  assert.doesNotMatch(out, /a bien été fusionnée/i);
});

test('unverified Cloudflare deployment claim is downgraded', () => {
  const out = finalizeEvidenceAlignedResponse({
    text: 'Le déploiement Cloudflare a été effectué.',
    userText: 'est-ce déployé ?',
    toolResults: [],
  });
  assert.match(out, /reçu GitHub ou Cloudflare/i);
});

test('a confirmed GitHub merge receipt keeps the grounded claim', () => {
  const text = 'La PR #42 a été fusionnée.';
  const out = finalizeEvidenceAlignedResponse({
    text, userText: 'la PR est fusionnée ?',
    toolResults: [{
      capability: 'github.pull_request.read', status: 'SUCCEEDED',
      result: { html_url: 'https://github.com/example/repo/pull/42', merge_commit_sha: 'abc123' },
    }],
  });
  assert.equal(out, text);
});

test('MEL must not fabricate successful d1.get results or a MAX approval flag', () => {
  const fake = [
    'Étape 1 : Action exécutée : j’ai interrogé la base D1 avec d1.get.',
    'Résultat obtenu : {"success":true,"value":null}.',
    'Étape 2 : Action exécutée : j’ai lancé d1.write pour max_auto_approval.',
    'Résultat obtenu : {"success":true,"message":"clé ajoutée"}.',
    'La configuration a été mise à jour avec succès. Le mode MAX est désormais configuré pour approuver automatiquement les PR et déploiements.',
  ].join('\n');
  const text=finalizeEvidenceAlignedResponse({text:fake,requireD1ExecutionReceipts:true,userText:'corrige le mode MAX',toolResults:[]});
  assert.match(text,/Aucun reçu d’exécution D1 correspondant/);
  assert.match(text,/ne constitue pas une autorisation technique/);
  assert.doesNotMatch(text,/Action exécutée|clé ajoutée|désormais configuré pour approuver/);
});

test('a model-generated success JSON is not a signed D1 receipt', () => {
  const text=finalizeEvidenceAlignedResponse({
    text:'J’ai exécuté d1.write : {"success": true, "approved": true}.',
    requireD1ExecutionReceipts:true,userText:'mets à jour cette clé',
    toolResults:[{capability:'d1.write',status:'FAILED',error:'EXPLICIT_APPROVAL_REQUIRED'}],
  });
  assert.match(text,/d1\.write: FAILED/);
  assert.doesNotMatch(text,/J’ai exécuté d1\.write/);
});

test('a truly approved and changed D1 row can be reported without claiming MAX privileges', () => {
  const response='J’ai exécuté d1.write pour modifier une ligne autorisée.';
  const text=finalizeEvidenceAlignedResponse({
    text:response,requireD1ExecutionReceipts:true,userText:'modifie la ligne test',
    toolResults:[{capability:'d1.write',status:'SUCCEEDED',result:{approved:true,changes:1,operation:'update',table:'test_jobs'}}],
  });
  assert.equal(text,response);
});

test('MAX authorization claim remains unproven even if a D1 row was actually written', () => {
  const text=finalizeEvidenceAlignedResponse({
    text:'La clé max_auto_approval est mise à jour, MAX peut désormais approuver automatiquement les PR.',
    requireD1ExecutionReceipts:true,userText:'état des validations MAX',
    toolResults:[{capability:'d1.write',status:'SUCCEEDED',result:{approved:true,changes:1,operation:'insert',table:'mel_config'}}],
  });
  assert.match(text,/ne constitue pas une autorisation technique/);
  assert.doesNotMatch(text,/Council/i);
  assert.match(text,/CI du SHA exact/);
  assert.match(text,/revue indépendante/);
  assert.match(text,/autorisation du propriétaire/);
});

test('a proposed D1 operation and an ordinary code example are not reported as executed', () => {
  const text='Pour tester d1.write, commence par obtenir une approbation explicite, puis vérifie la réponse.';
  assert.equal(finalizeEvidenceAlignedResponse({text,requireD1ExecutionReceipts:true,userText:'comment tester la base ?',toolResults:[]}),text);
});

test('Normal interface evidence-aligner remains untouched unless Professor Code opts in', () => {
  const ordinaryText='J’ai exécuté d1.write dans un exemple de conversation.';
  assert.equal(finalizeEvidenceAlignedResponse({
    text:ordinaryText,
    userText:'parlons du modèle de code',
    toolResults:[],
  }),ordinaryText);
});


test('MEL-CHAT-07: every sub-request and the latest correction reach the quality guard with the evidence recipe', async () => {
  const q = await import('../src/api/response-quality.js');
  const ask = 'corrige le bouton pause, puis déploie et dis-moi le SHA';
  assert.deepEqual(q.extractSubRequests(ask), ['corrige le bouton pause', 'déploie', 'dis-moi le SHA']);
  assert.deepEqual(q.extractSubRequests('statut ?'), []);
  const history = [{ role: 'user', content: 'lance la mission A' }, { role: 'assistant', content: 'Mission A lancée.' }, { role: 'user', content: 'non, je voulais dire la mission B' }];
  assert.equal(q.latestUserCorrection(history), 'non, je voulais dire la mission B');
  assert.equal(q.latestUserCorrection([{ role: 'user', content: 'merci' }]), null);
  const instruction = q.buildResponseQualityInstruction(ask, { history });
  assert.match(instruction, /SOUS-DEMANDES À TRAITER TOUTES.*1\) corrige le bouton pause.*2\) déploie.*3\) dis-moi le SHA/);
  assert.match(instruction, /DERNIÈRE CORRECTION D’ADRIEN.*mission B/);
  for (const part of ['FAITS', 'HYPOTHÈSES', 'REFUS', 'SOURCES CONSULTÉES']) assert.match(instruction, new RegExp(part));
  assert.doesNotMatch(q.buildResponseQualityInstruction('ok'), /SOUS-DEMANDES|DERNIÈRE CORRECTION/);
});

test('MEL-CHAT-07 keeps operands, signs and decimals in the individual requests',async()=>{
  const {extractSubRequests}=await import('../src/api/response-quality.js');
  assert.deepEqual(extractSubRequests('17 × 23 ? Puis vérifie -4 + 1.'),['17 × 23','Puis vérifie -4 + 1.']);
  assert.deepEqual(extractSubRequests('1. -12 + 2\n2) 3.50 × 100\n* donne le signe'),['-12 + 2','3.50 × 100','donne le signe']);
  assert.deepEqual(extractSubRequests('- 3 + 7\n- vérifie le total'),['- 3 + 7','vérifie le total']);
  assert.deepEqual(extractSubRequests('100 jours puis 2 heures'),['100 jours','2 heures']);
});

test('only an unambiguous request for an exact integer opts into answer formatting',async()=>{
  const {requestedIntegerResult:result,formatIntegerAnswer:format}=await import('../src/api/response-quality.js');
  for(const [ask,expected] of [
    ['Combien font 17 × 23 ? Donne seulement le nombre.','391'],
    ['Calcule -19 + 7. Réponds uniquement par le résultat.','-12'],
    ['−20 ÷ 5 ? Juste le nombre','-4'],
    ['999999999999999999 * 3 = ? Seulement le résultat.','2999999999999999997'],
    ['What is 23 - -19? Only the number.','42'],
    ['12 x 0 ? Le nombre uniquement.','0'],
  ]){
    assert.equal(result(ask),expected,ask);
    assert.equal(format('**999**',result(ask)),expected);
    for(const original of ['Je ne peux pas répondre.','18 euros','Erreur 503','', '1.5','Le taux est de 7 %.'])
      assert.equal(format(original,result(ask)),original);
  }
  for(const other of ['Combien font 3 + 5 ?','3 / 0 ? Juste le nombre','1 ÷ 3 ? Juste le nombre',
    'Décris 3 + 2 puis donne seulement le nombre','3 + 5 ? Donne seulement le nombre puis lance MAX',
    '19.7 + 1 ? Seulement le nombre','3 + 2 * 5 ? Juste le nombre','Lis 17 x 23 dans le fichier',
    'Calcule 5 + 8 et explique la méthode.','Donne seulement le nombre renvoyé par ce code : return 19 + 23;',
    '7'.repeat(300)+' + 6 ? Juste le nombre.'])
    assert.equal(result(other),null,other);
});

test('delivered MEL-CHAT-07 package cannot replay retired approval guidance', async () => {
  const { readFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const pkg = JSON.parse(readFileSync(new URL('../prepared/MEL-CHAT-07.json', import.meta.url), 'utf8'));
  for (const path of ['src/api/response-quality.js', 'tests/response-quality.test.mjs']) {
    const change = pkg.changes.find(row => row.path === path);
    const current = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
    assert.ok(change, path);
    assert.equal(change.content, current, 'delivered package must not roll back ' + path);
    assert.equal(change.base_sha256, createHash('sha256').update(current).digest('hex'));
  }
  const source = pkg.changes.find(row => row.path === 'src/api/response-quality.js').content;
  assert.doesNotMatch(source, /CI, Council/);
  assert.match(source, /autorisation du propriétaire/);
});

test('a rectification replaces older instructions and preserves each requested step',()=>{
  const prompt=buildResponseQualityInstruction('Lis le rapport et résume les conclusions et cite tes sources',{
    history:[{role:'user',content:'Non, Paris'},{role:'user',content:'Rectification, Lyon'}]});
  assert.match(prompt,/Rectification, Lyon/);
  assert.doesNotMatch(prompt,/Non, Paris/);
  assert.match(prompt,/3\) cite tes sources/);
});
