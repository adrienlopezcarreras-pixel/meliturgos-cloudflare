import {codeChatTransport} from './helpers/code-chat-transport.mjs';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleChatRequest } from '../src/index.js';
import { inferSafeCouncilRecoveryRetry, inferNativeCodeCapability } from '../src/api/native-chat.js';

const fixture = [
  'Corrige ce code JavaScript : const lignes = []; lignes.push({ prix: 0 }); Donne le résultat.',
  'JavaScript : function prix(n) { return (n || 1) * 23; } doit conserver 0. Quelle correction proposes-tu ?',
  'Sur trois lignes, corrige les expressions JavaScript suivantes. Donne le résultat de 0 ?? 5 puis null ?? 5.',
  'Vérifie ce code et explique le résultat de la fonction. \n```js\nconst tarif = (x) => x ?? 5;\n```',
  'Quel est le résultat de `const prix = 9; prix * 3` ?',
  'Explique cette fonction Python et corrige son résultat.\ndef score(v):\n    return v or 1',
];
test('supplied source is not an implicit web search or default repository query', async t => {
  const outbound = [];
  t.mock.method(globalThis,'fetch',async () => { outbound.push('unexpected lookup'); return new Response('unavailable',{status:503}); });
  for (const text of fixture) {
    for (const code of [true,false]) {
      const models = [];
      const env = {AI:{async run(model) { models.push(model);return {response:'Résultat du calcul local.'}; }}};
      if(code){env.DB=sqliteD1();t.after(()=>env.DB.close());}
      const requests=code?await codeChatTransport(env,'Résultat du calcul local.'):null;
      const response = await handleChatRequest(new Request('https://mel.test/api/chat',{
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({text,stream:true,use_companion_compute:code,...(code ? {intent_context:{surface:'mel-full',role:'developer',requested_mode:'code'}} : {})}),
      }),env,{authorized:true});
      const result = await response.text();
      assert.equal(outbound.length,0,text);
      assert.equal(inferNativeCodeCapability(text),null,text);
      assert.equal(inferSafeCouncilRecoveryRetry({original_request:text}),null,text);
      assert.equal(models.length,code?0:1,text);
      if(code)assert.equal((await requests()).length,1,text);
      assert.match(result,/Résultat du calcul local/,text);
    }
  }
});

test('explicit repository lookups keep their target when accompanied by sample code', () => {
  assert.equal(inferNativeCodeCapability('Cherche dans le repo ce code : function prix(n) {}').id,'code.search');
  const read=inferNativeCodeCapability('Lis src/index.js et explique ce code : function prix(n) {}');
  assert.equal(read.id,'code.read');
  assert.equal(read.input.path,'src/index.js');
});

test('the inline source rule is loaded once in the development corpus', async () => {
  const { BOOTSTRAP_CORRECTIONS } = await import('../src/learning/bootstrap-corrections.js');
  const { validateAgentExperience } = await import('../src/learning/agent-xp-protocol.js');
  const rows = BOOTSTRAP_CORRECTIONS.filter(row => row.id === 'codex-inline-code-web-intent-20261217');
  assert.equal(rows.length, 1);
  assert.equal(validateAgentExperience(rows[0]).ok, true);
});

test('the browser path and the live self-test read MEL WORK readiness without a public search',async t=>{
  const {runChatSelftest}=await import('../src/diagnostics/chat-selftest.js');
  const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
  const {migrate}=await import('../src/persistence/migrations.js');
  const DB=sqliteD1();
  t.after(()=>DB.close());
  await migrate(DB);
  const external=[];
  t.mock.method(globalThis,'fetch',async url=>{external.push(new URL(url));return new Response('unavailable',{status:503});});
  const env={DB,MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'fixture-password'};
  const response=await runChatSelftest({request:new Request('https://mel.test/'),env,handleChat:handleChatRequest,cases:['capabilities']});
  const {results:[result]}=await response.json();
  assert.equal(result.model,'deterministic-mel-work-readiness');
  assert.equal(result.ok,true);
  assert.equal(result.archived,true);
  // The self-state check may read delivery metadata on GitHub.
  for (const url of external) {
    assert.ok(['api.github.com','github.com','raw.githubusercontent.com'].includes(url.hostname));
    assert.equal(url.searchParams.has('q'),false);
    assert.doesNotMatch(decodeURIComponent(url.href),/liste pr[ée]cis[ée]ment/i);
  }
});

test('the preflight preserves owner-directed repository edits and explicit tools',async()=>{
  const {injectEvolutionPreflightCapability}=await import('../src/evolution/chat-intent.js');
  const probe=async body=>{
    const req=new Request('https://mel.test/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    return (await injectEvolutionPreflightCapability(req)).json();
  };
  assert.equal((await probe({text:'Modifie le module JavaScript dans le dépôt avec ce code : function prix(n) {return n;}'})).capability.id,'evolution.enqueue');
  const capability={id:'code.read',input:{path:'src/index.js'}};
  assert.deepEqual((await probe({text:fixture[0],capability})).capability,capability);
});

test('a brief introduction uses the enabled registry and does not dump the full inventory',async()=>{
  const {formatRegisteredCapabilityInventory:format}=await import('../src/identity/mel-operating-manual.js');
  const rows=[
    {id:'web.research',enabled:false,status:'EXISTANT_ET_TESTE'},
    {id:'code.read',enabled:true,status:'BLOCKED_EXTERNAL'},
    {id:'evolution.enqueue',enabled:true,status:'EXISTANT_NON_TESTE'},
  ];
  const brief=format(rows,{question:'En quelques mots, que sais-tu faire ?'});
  assert.match(brief,/MEL.*préparer des tâches de développement/);
  assert.doesNotMatch(brief,/rechercher|analyser ton code|\n/);
  assert.match(format(rows,{question:'Qui es-tu et liste toutes tes capacités'}),/web\.research/);
  const {runChatSelftest}=await import('../src/diagnostics/chat-selftest.js');
  const request=new Request('https://mel.test/');
  const env={MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'fixture-password'};
  const response=await runChatSelftest({request,env,handleChat:handleChatRequest,cases:['short']});
  const {results:[result]}=await response.json();
  assert.equal(result.ok,true);
  assert.ok(result.reply_chars<260);
  assert.match(result.excerpt,/^Je suis MEL/);
  assert.equal(result.model,'capability-inventory');
});
