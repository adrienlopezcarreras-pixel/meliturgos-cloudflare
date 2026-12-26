import test from 'node:test';
import assert from 'node:assert/strict';
import { ownerForbidsExecution, isSocialSmallTalk, isExplicitChatGPTConsultRequest } from '../src/evolution/turn-intent.js';
import { htmlToText, stripRawHtmlFromReply } from '../src/api/plain-text.js';

test('greeting is social, not a technical order',()=>{
  assert.equal(isSocialSmallTalk('Bonjour MEL, comment vas-tu aujourd’hui ?'),true);
  assert.equal(isSocialSmallTalk('Bonjour MEL, corrige le routeur'),false);
});
test('opinion and explicit prohibition do not authorize mutation',()=>{
  assert.equal(ownerForbidsExecution('Ne modifie rien : donne-moi ton avis sur MAX3.'),true);
  assert.equal(ownerForbidsExecution('Sans créer de mission, explique le code.'),true);
  assert.equal(ownerForbidsExecution('Ne lance rien ; puis corrige le test.'),false);
});
test('explicit consultation and its prohibition stay distinguishable',()=>{
  assert.equal(isExplicitChatGPTConsultRequest('Demande à ChatGPT comment structurer ce test.'),true);
  assert.equal(isExplicitChatGPTConsultRequest('Ne demande pas à ChatGPT, réponds seul.'),false);
});
test('external markup is reduced to readable content and fenced examples remain',()=>{
  assert.equal(htmlToText('<html><body><script>unexpected()</script><p>Une API &amp; un client.</p></body></html>'),'Une API & un client.');
  assert.equal(stripRawHtmlFromReply('Voici le code :\n```html\n<p>Exemple</p>\n```'),'Voici le code :\n```html\n<p>Exemple</p>\n```');
});
test('offline launcher cannot be repurposed as an arbitrary command runner',async()=>{
  const {spawnSync}=await import('node:child_process');
  const script=new URL('../scripts/run-mel-core-offline-preflight.mjs',import.meta.url);
  const {fileURLToPath}=await import('node:url');
  for(const args of [['--worker','deploy'],['--inside','not-a-namespace']]){
    const r=spawnSync(process.execPath,[fileURLToPath(script),...args],{encoding:'utf8',timeout:3000});
    assert.equal(r.status,1);
    const proof=JSON.parse(r.stdout);
    assert.equal(proof.status,'NO_GO');
    assert.equal(proof.preview_authorized,false);
    assert.equal(proof.physical_qualification,false);
    assert.equal(proof.release_allowed,false);
  }
});
