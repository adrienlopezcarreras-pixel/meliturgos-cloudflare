import test from 'node:test';
import assert from 'node:assert/strict';
import { plainTextIfHtml, stripRawHtmlFromReply } from '../src/api/plain-text.js';

test('ordinary assistant replies reduce HTML fragments to readable text',()=>{
  const text=stripRawHtmlFromReply('Voici : <section><p>Une API &amp; un client.</p><div>Deuxième phrase.</div></section>');
  assert.doesNotMatch(text,/<\/?(?:section|div|p)\b/i);
  assert.match(text,/Une API & un client\./);
  assert.match(text,/Deuxième phrase\./);
});
test('isolated HTML tags and comments cannot remain raw in external content or the reply',()=>{
  for(const transform of [plainTextIfHtml,stripRawHtmlFromReply]){
    const text=transform('Résultat<!-- hidden --><img src="local.png" alt="image"><br/>Fin');
    assert.doesNotMatch(text,/<(?:img|br|!--)/i);
    assert.doesNotMatch(text,/hidden|local\.png/);
    assert.match(text,/Résultat/);
    assert.match(text,/Fin/);
  }
});
test('intentional fenced and inline examples remain unchanged',()=>{
  const code='Exemple `<div>texte</div>` et\n```html\n<p>Exemple</p>\n```';
  assert.equal(stripRawHtmlFromReply(code),code);
  const mixed='Voici `<div>exemple</div>` : <p>Résultat.</p>';
  const reduced=stripRawHtmlFromReply(mixed);
  assert.match(reduced,/`<div>exemple<\/div>` : Résultat\./);
  assert.doesNotMatch(reduced,/<p>/);
  assert.equal(stripRawHtmlFromReply('if a < b, answer x > y.'),'if a < b, answer x > y.');
});
test('backticks inside HTML attributes, comments and scripts are not protected examples',()=>{
  const text=stripRawHtmlFromReply('<div title="a`b`">Texte</div><!-- `hidden` --><script>const x=`private`;</script>');
  assert.equal(text,'Texte');
});
