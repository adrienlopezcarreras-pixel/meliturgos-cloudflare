import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  MEL_AUTO_RELAUNCH_SOURCE,
  melFindRecoveredReply,
  melIsTransientFailure,
  melRetryGet,
} from '../src/pages/mel-auto-relaunch.js';
import { onRequestGet as fullMode } from '../src/pages/full-interface-v2.js';

test('transient failures are recognised, functional errors are not', () => {
  for (const message of ['Réponse serveur trop lente', 'Failed to fetch', 'HTTP 503', 'HTTP 504', 'MEL n’a pas pu terminer dans le délai (CHAT_DEADLINE_EXCEEDED).', 'Réponse interrompue (aucun texte reçu)', 'Réponse interrompue (aucun texte reçu depuis 45 s)']) {
    assert.equal(melIsTransientFailure(message), true, message);
  }
  for (const message of ['HTTP 401', 'HTTP 400', 'MESSAGE_REQUIRED', 'Aucun ordinateur appairé', 'HTTP 5030']) {
    assert.equal(melIsTransientFailure(message), false, message);
  }
});

test('GET retries only transient failures, with a bounded number of attempts', async () => {
  let calls = 0;
  const value = await melRetryGet(async () => { calls += 1; if (calls < 3) throw new Error('Failed to fetch'); return 'ok'; }, { sleep: async () => {} });
  assert.equal(value, 'ok');
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(melRetryGet(async () => { calls += 1; throw new Error('Failed to fetch'); }, { sleep: async () => {} }), /Failed to fetch/);
  assert.equal(calls, 3, 'one call plus two relaunches at most');

  calls = 0;
  await assert.rejects(melRetryGet(async () => { calls += 1; throw new Error('HTTP 401'); }, { sleep: async () => {} }), /401/);
  assert.equal(calls, 1, 'authorisation errors are never retried');
});

test('a repeated question cannot adopt another turn, partial answer or ambiguous receipt', () => {
  const metadata={client_message_id:'old'};
  const rows=[{role:'user',content:'question',metadata},{role:'assistant',content:'réponse',metadata}];
  assert.deepEqual(melFindRecoveredReply(rows,'old'),{content:'réponse',metadata});
  for(const key of ['new','',undefined])assert.equal(melFindRecoveredReply(rows,key),null);
  for(const content of ['Erreur : HTTP 503',''])assert.equal(melFindRecoveredReply([rows[0],{...rows[1],content}],'old'),null);
  assert.equal(melFindRecoveredReply([...rows,rows[1]],'old'),null);
  assert.equal(melFindRecoveredReply(rows.slice(0,1),'old'),null);
  assert.equal(melFindRecoveredReply([rows[0],{...rows[1],metadata:{...metadata,outcome:'PARTIAL_ERROR'}}],'old'),null);
});

function sandbox({ conversationRows }) {
  const calls = [];
  const sent = [];
  const chatlog = { children: [], scrollTop: 0, scrollHeight: 0,
    appendChild(node) { node.parentNode = this; this.children.push(node); },
    get lastElementChild() { return this.children.at(-1) || null; } };
  const status = { textContent: '' };
  const element = () => ({ parentNode: null, textContent: '', remove() { const list = this.parentNode?.children; if (list) list.splice(list.indexOf(this), 1); this.parentNode = null; } });
  const context = {
    window: { addEventListener() {} },
    document: {
      hidden: false,
      addEventListener() {},
      querySelector() { return null; },
      getElementById(id) { return id === 'chatlog' ? chatlog : id === 'chatStatus' ? status : null; },
      createElement: element,
    },
    setTimeout: fn => { fn(); return 0; },
    conversationId: 'conv-1',
  };
  vm.createContext(context);
  vm.runInContext(`
    var jfetch = async function (url, opts = {}) {
      __calls.push([String(opts.method || 'GET'), url]);
      if (url === '/api/mel/conversations/by-id?id=conv-1') return { ok:true, conversation: { id: 'conv-1' }, messages: __rows() };
      if (String(opts.method || 'GET') === 'POST') throw new Error('Réponse serveur trop lente');
      return {};
    };
    var loadPanel = async function () {};
    var addMsg = function (role, text, metadata, historical) { const d = document.createElement('div'); d.dataset={turnId:'one'}; d.metadata=metadata; d.historical=historical; d.role = role; d.textContent = String(text); document.getElementById('chatlog').appendChild(d); };
    var sendChat = function (text) { __sent.push(text); };
  `, Object.assign(context, { __calls: calls, __sent: sent, __rows: () => conversationRows() }));
  vm.runInContext(MEL_AUTO_RELAUNCH_SOURCE, context);
  return { context, calls, sent, chatlog, status };
}

test('chat failure fetches the saved reply instead of resending the message', async () => {
  const rows = [{ role: 'user', content: 'capture mon écran',metadata:{client_message_id:'one'} }];
  const box = sandbox({ conversationRows: () => rows });
  vm.runInContext(`addMsg('user', 'capture mon écran');`, box.context);
  await vm.runInContext(`jfetch('/api/chat', { method: 'POST' }).catch(() => {})`, box.context);
  assert.deepEqual(box.calls.filter(([method]) => method === 'POST').length, 1, 'POST is never relaunched');

  rows.push({ role: 'assistant', content: 'Capture faite, la voici.',metadata:{client_message_id:'one',mode:'code'} });
  vm.runInContext(`addMsg('mel', 'Erreur : Réponse serveur trop lente')`, box.context);
  for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));

  assert.equal(box.sent.length, 0, 'the message is never resent automatically');
  assert.equal(box.status.textContent, 'Réponse récupérée automatiquement.');
  assert.equal(box.chatlog.lastElementChild.metadata.mode,'code');
  assert.equal(box.chatlog.lastElementChild.historical,true);
  vm.runInContext("addMsg('mel','Erreur : HTTP 503',{mode:'normal'},true)",box.context);
  assert.equal(box.chatlog.lastElementChild.metadata.mode,'normal');
  assert.equal(box.chatlog.lastElementChild.historical,true);
  box.chatlog.lastElementChild.remove();
  const texts = box.chatlog.children.map(node => node.textContent);
  assert.deepEqual(texts, ['capture mon écran', 'Capture faite, la voici.'], 'the error bubble is replaced by the saved reply');
});

test('when nothing was saved the owner gets a resend button, not an automatic resend', async () => {
  const box = sandbox({ conversationRows: () => [{ role: 'user', content: 'tâche lourde' }] });
  vm.runInContext(`addMsg('user', 'tâche lourde'); addMsg('mel', 'Erreur : Failed to fetch')`, box.context);
  for (let i = 0; i < 30; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.equal(box.sent.length, 0);
  assert.equal(box.status.textContent, 'Réponse non confirmée pour ce tour. Vérifiez avant de renvoyer.');
  const button = box.chatlog.children.at(-1);
  assert.equal(button.textContent, 'Renvoyer le message');
  button.onclick();
  assert.deepEqual(box.sent, ['tâche lourde'], 'resend only after an explicit click');
});

test('full mode page ships the relaunch module inside a script that parses', async () => {
  const response = await fullMode({ request: new Request('https://mel.example/full'), env: {} });
  const html = await response.text();
  assert.match(html, /function melInstallAutoRelaunch\(/);
  assert.match(html, /melInstallAutoRelaunch\(\);/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  const main = scripts.find(source => source.includes('melInstallAutoRelaunch'));
  assert.ok(main);
  assert.doesNotThrow(() => new vm.Script(main));
});

test('recovery pins the originating conversation and drops a late reply after switching tabs or threads', async () => {
  const box = sandbox({ conversationRows: () => [{ role:'user', content:'Bonjour' }, { role:'assistant', content:'Old answer' }] });
  vm.runInContext("addMsg('user','Bonjour'); addMsg('mel','Erreur : Failed to fetch');",box.context);
  await Promise.resolve();
  box.context.conversationId = 'conv-2';
  for(let i=0;i<5;i++) await new Promise(resolve=>setImmediate(resolve));
  assert.ok(!box.calls.some(([,url])=>url.endsWith('/latest')));
  assert.equal(box.sent.length,0);
  assert.ok(!box.chatlog.children.some(row=>row.textContent==='Old answer'||row.textContent==='Renvoyer le message'));
});
