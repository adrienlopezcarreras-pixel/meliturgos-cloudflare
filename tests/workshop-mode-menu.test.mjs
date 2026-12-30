import test from 'node:test';
import assert from 'node:assert/strict';
import router from '../src/router.js';

const env = { MELITURGOS_USER: 'owner', MELITURGOS_PASSWORD: 'workshop-fixture' };
const auth = { authorization: 'Bearer workshop-fixture' };
const openProfessor = (path = '', headers = auth) => router.fetch(
  new Request('https://mel.example/professor' + path, { headers }), env,
);

test('clickable full-mode avatar exposes mode normal and mode workshop', async () => {
  const response = await openProfessor();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<summary id="melModeSwitcher" aria-label="Changer de mode MEL">/);
  assert.match(html, /<div class="mel-mode-menu" aria-label="Modes MEL">/);
  assert.match(html, /<a href="\/">Mode normal<\/a>/);
  assert.match(html, /<a href="\/professor\?mode=workshop">Mode Workshop<\/a>/);
  assert.match(html, /<nav class="nav" id="nav" aria-label="Navigation principale MEL">/);
  const moreMenu = html.match(/<div id="mobileMoreMenu"[^>]*>(.*?)<\/div>/s)?.[1];
  assert.match(moreMenu, /<a class="nav-link mobile-mode-link" href="\/">Mode normal<\/a>/);
  assert.match(moreMenu, /<a class="nav-link mobile-mode-link" href="\/professor\?mode=workshop">Mode Workshop<\/a>/);
});

test('workshop choice reaches a clear, non-operational placeholder, not an external app', async () => {
  const response = await openProfessor('?mode=workshop');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<h1>Mode Workshop<\/h1>/);
  assert.match(html, /<nav aria-label="Changer de mode MEL">/);
  for (const label of ['ÉDITEUR','MÉDIA','PROMOTION','MEL Companion']) {
    assert.ok(html.includes(label), label);
  }
  assert.match(html, /Intégration en cours/);
  assert.match(html, /Moteur non connecté/);
  assert.match(html, /10 fonctions prévues/);
  assert.doesNotMatch(html, /<form|<iframe|window\.open|<script/i);
  assert.match(html, /href="\/professor">Mode complet<\/a>/);
  assert.match(html, /href="\/">Mode normal<\/a>/);
});

test('unknown mode preserves existing full interface', async () => {
  const response = await openProfessor('?mode=unknown');
  const html = await response.text();
  assert.match(html, /Mode complet/);
  assert.match(html, /id="nav"/);
});

test('primary full-mode navigation remains the first nav block for legacy audit tools', async () => {
  const response = await openProfessor();
  const html = await response.text();
  const firstNavStart = html.indexOf('<nav ');
  const firstNavEnd = html.indexOf('</nav>', firstNavStart);
  assert.ok(firstNavStart >= 0 && firstNavEnd > firstNavStart);
  const primaryNav = html.slice(firstNavStart, firstNavEnd);
  for (const view of ['overview', 'chat', 'lora', 'computer', 'terminal']) {
    assert.ok(primaryNav.includes('data-view="' + view + '"'), view);
  }
});

test('the Workshop route requires the same authentication as Professor', async () => {
  const response = await openProfessor('?mode=workshop', {});
  assert.equal(response.status, 401);
  assert.doesNotMatch(await response.text(), /<h1>Mode Workshop<\/h1>/);
});

test('Workshop offers internal MEL tools and never launches an unverified engine', async () => {
  const html = await (await openProfessor('?mode=workshop')).text();
  const paths = [...html.matchAll(/href="(\/professor\?view=([a-z]+))"/g)];
  assert.deepEqual(paths.map(m => m[2]), ['chat','memory','skills','diagnostics']);
  for (const [,path,view] of paths) {
    const suffix = path.slice('/professor'.length);
    assert.equal((await openProfessor(suffix, {})).status, 401);
    const response = await openProfessor(suffix);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes('data-panel="' + view + '"'));
  }
  assert.doesNotMatch(html, /<form|<script|<iframe|window\.open/i);
});
