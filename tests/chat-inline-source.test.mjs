import test from 'node:test';
import assert from 'node:assert/strict';
import { handleNativeChat, inferNativeCodeCapability } from '../src/api/native-chat.js';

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
      const response = await handleNativeChat(new Request('https://mel.test/api/chat',{
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({text,stream:true,use_companion_compute:false,...(code ? {intent_context:{surface:'mel-full',role:'developer',requested_mode:'code'}} : {})}),
      }),env,{authorized:true});
      const result = await response.text();
      assert.equal(outbound.length,0,text);
      assert.equal(inferNativeCodeCapability(text),null,text);
      assert.equal(models.length,1,text);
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
