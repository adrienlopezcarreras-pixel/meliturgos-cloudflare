import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { handlePublicFidesChat } from '../src/api/public-fides-chat.js';
import { renderFidesGuestPage } from '../src/pages/fides-guest-page.js';

const next = () => new Promise(resolve => setImmediate(resolve));
const request = (message = 'Une question', signal) => new Request('https://mel.test/api/public/fides/chat', {
  method:'POST', body:JSON.stringify({ message }), signal,
});
function fixture(t, run) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  return { FIDES_PUBLIC_CHAT_ENABLED:'true', DB, AI:{ run } };
}

test('two distinct databases initialize independently, reject oversize requests and enforce the per-client cap', async t => {
  for (let i = 0; i < 2; i++) {
    const calls = [];
    const env = fixture(t, async (_, input) => { calls.push(input.messages.at(-1).content); return { response:'OK' }; });
    const long = 'a'.repeat(1200);
    const rejected = await handlePublicFidesChat(request(long + 'b'), env);
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error, 'FIDES_TOO_LONG');
    const result = await handlePublicFidesChat(request(long), env);
    assert.equal(result.status, 200);
    assert.equal((await handlePublicFidesChat(request(), env)).status, 200);
    assert.equal((await handlePublicFidesChat(request(), env)).status, 429);
    assert.deepEqual(calls, [long, 'Une question']);
    const daily = await env.DB.prepare("SELECT count FROM public_rate_limits WHERE key LIKE 'fides-guest-chat-global-day:%'").first();
    assert.equal(daily.count, 2);
  }
});

test('missing or invalid durable rate receipts never authorize an inference', async () => {
  for (const row of [null, {}, {count:0,window_started:Date.now()}, {count:1,window_started:'broken'}]) {
    const DB = { prepare:() => ({ bind(){ return this; }, async run(){ return {}; }, async first(){ return row; } }) };
    let calls = 0;
    const env = { DB, FIDES_PUBLIC_CHAT_ENABLED:'true', AI:{ run:async () => { calls++; return {response:'bad'}; } } };
    assert.equal((await handlePublicFidesChat(request(), env)).status, 503);
    assert.equal(calls, 0);
  }
});

test('guest traffic cannot access a local-only model or a PC wrapper even when opted in', async t => {
  let calls = 0;
  const env = fixture(t, async () => { calls++; return { response:'bad' }; });
  for (const guard of [{ MEL_INFERENCE:'LOCAL_ONLY' }, { MEL_INFERENCE:'local-pc' }, { AI:{ ...env.AI, __melLocalPc:true } }]) {
    const result = await handlePublicFidesChat(request(), { ...env, ...guard });
    assert.equal(result.status, 503);
    assert.equal((await result.json()).error, 'FIDES_LOCAL_ONLY');
  }
  assert.equal(calls, 0);
});

for (const cancel of [true,false]) {
  test('a stalled model is bounded without any fallback after ' + (cancel ? 'cancel' : 'timeout'), async t => {
    t.mock.timers.enable({ apis:['setTimeout'] });
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const calls = [];
    const env = fixture(t, async (_, __, options) => {
      calls.push(options.signal);
      started.resolve();
      return new Promise(() => {});
    });
    const pending = handlePublicFidesChat(request('Question', controller.signal), env);
    await Promise.race([started.promise, pending.then(response => {
      throw new Error('inference did not start, HTTP ' + response.status);
    })]);
    if (cancel) controller.abort();
    else t.mock.timers.tick(40_001);
    const result = await pending;
    assert.equal(result.status, cancel ? 408 : 504);
    assert.equal((await result.json()).error, cancel ? 'FIDES_CANCELLED' : 'FIDES_TIMEOUT');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].aborted);
  });
}

function page(t, fetch) {
  const dom = new JSDOM(renderFidesGuestPage(), { runScripts:'outside-only', url:'https://mel.test/fides' });
  t.after(() => dom.window.close());
  const win = dom.window;
  win.fetch = fetch;
  const q = selector => win.document.querySelector(selector);
  win.eval(q('script').textContent);
  return { win, q, input:q('#message'), form:q('#chatForm'), send:q('#send'), cancel:q('#cancel') };
}

test('guest page handles double submits, cancellation, a late response and a successful retry', async t => {
  const first = Promise.withResolvers();
  let calls = 0;
  const { q, input, form, send, cancel } = page(t, async () => {
    if (++calls === 1) return first.promise;
    return Response.json({ ok:true, answer:'Une réponse <i>visible</i>' });
  });
  assert.equal(input.maxLength, 1200);
  input.value = 'Question';
  form.requestSubmit();
  input.value = 'Nouveau brouillon';
  form.requestSubmit();
  assert.equal(calls, 1);
  assert.ok(send.disabled && !cancel.hidden);
  cancel.click();
  await next();
  assert.equal(input.value, 'Nouveau brouillon');
  assert.ok(!send.disabled && cancel.hidden);
  form.requestSubmit();
  await next();
  first.resolve(Response.json({ ok:true, answer:'Trop tard' }));
  await next();
  assert.equal(calls, 2);
  assert.equal(q('#chatlog').lastElementChild.textContent, 'Une réponse <i>visible</i>');
  assert.equal(q('#chatlog i'), null);
  assert.doesNotMatch(q('#chatlog').textContent, /Trop tard/);
});

test('guest page recovers the input on a stalled body, empty answer, paused service and rate limit', async t => {
  const replies = [
    { ok:true, json:() => new Promise(() => {}) },
    Response.json({ ok:true, answer:' ' }),
    Response.json({ error:'FIDES_PUBLIC_CHAT_PAUSED' }, { status:503 }),
    new Response('', { status:429 }),
  ];
  const { win, q, form, input, send } = page(t, async () => replies.shift());
  let tick;
  win.setTimeout = fn => { tick = fn; return 1; };
  win.clearTimeout = () => {};
  input.value = 'Retenir ce texte';
  for (const reason of [/délai/, /indisponible/, /pause/, /Limite/]) {
    form.requestSubmit();
    await next();
    if (replies.length === 3) tick();
    await next();
    assert.match(q('#status').textContent, reason);
    assert.equal(input.value, 'Retenir ce texte');
    assert.equal(send.disabled, false);
    assert.equal(q('#chatlog .user'), null);
  }
});
