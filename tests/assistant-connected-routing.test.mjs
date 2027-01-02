import test from 'node:test';
import assert from 'node:assert/strict';
import { handleNativeChat, inferConnectedDataCapability, inferConnectedReadPlan } from '../src/api/native-chat.js';
import { inferKnowledgeCapability } from '../src/api/knowledge-intent.js';
import { privateConnectedDataRequest } from '../src/api/connected-data-intent.js';
import { parisTimeWindow } from '../src/api/assistant-time.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

test('everyday owner requests reach the right connector', () => {
  const cases = {
    'quels sont mes rendez-vous demain ?': 'calendar.events.read',
    'ai-je des réunions cette semaine ?': 'calendar.events.read',
    'qu’est-ce que j’ai de prévu aujourd’hui ?': 'calendar.events.read',
    'lis mes derniers mails': 'gmail.messages.search',
    'cherche dans mes mails la facture EDF': 'gmail.messages.search',
    'ai-je des mails non lus ?': 'gmail.messages.search',
    'cherche dans outlook le devis': 'outlook.messages.search',
    'cherche dans live.com le devis': 'outlook.messages.search',
    'montre mes tâches': 'tasks.tasklists.read',
    'cherche Sophie dans mes contacts': 'contacts.search',
    'liste mes contacts Google': 'contacts.list',
    'liste mes fichiers Google Drive': 'drive.files.list',
    'liste mon onedrive': 'onedrive.files.list',
    'cherche facture dans OneDrive': 'onedrive.files.search',
  };
  for (const [text, id] of Object.entries(cases)) {
    assert.equal(inferConnectedDataCapability(text)?.id, id, text);
  }
});

test('Outlook and OneDrive searches use native Microsoft Graph capabilities', () => {
  assert.deepEqual(
    inferConnectedDataCapability('cherche dans outlook le devis').input,
    { query: 'devis', limit: 20 },
  );
  assert.deepEqual(
    inferConnectedDataCapability('cherche facture dans OneDrive').input,
    { query: 'facture', limit: 20 },
  );
});

test('multi-provider read plans route Outlook and OneDrive natively without falling back to Gmail', () => {
  const plan = inferConnectedReadPlan('Recherche la facture EDF dans Outlook et OneDrive');
  assert.deepEqual(plan.map(step => step.id), ['outlook.messages.search', 'onedrive.files.search']);
  assert.deepEqual(plan[0].input, { query: 'facture EDF', limit: 5 });
  assert.deepEqual(plan[1].input, { query: 'facture EDF', limit: 5 });
});

test('mail search keeps only the useful words of the request', () => {
  assert.deepEqual(inferConnectedDataCapability('cherche dans mes mails la facture EDF').input, { query: 'facture EDF', limit: 15 });
  assert.deepEqual(inferConnectedDataCapability('lis mes derniers mails').input, { query: 'newer_than:7d', limit: 15 });
  assert.equal(inferConnectedDataCapability('ai-je des mails non lus ?').input.query, 'is:unread');
});

test('general questions are not hijacked into private data', () => {
  for (const text of ['qu’est-ce qu’un rendez-vous galant ?', 'explique le protocole SMTP des mails', 'cherche sur internet la météo à Paris', 'raconte-moi une histoire']) {
    assert.equal(privateConnectedDataRequest(text), false, text);
    assert.equal(inferConnectedDataCapability(text), null, text);
  }
});

test('private mail searches never go to public knowledge or web research', () => {
  assert.equal(inferKnowledgeCapability('cherche dans mes mails la facture EDF'), null);
  assert.notEqual(inferKnowledgeCapability('cherche sur internet la météo à Paris'), undefined);
});

test('calendar windows are computed in Paris time', () => {
  const saturday = new Date('2026-10-17T10:00:00Z'); // samedi 12h à Paris (UTC+2)
  assert.deepEqual(parisTimeWindow('mes rendez-vous demain', saturday), { time_min: '2026-10-18T00:00:00+02:00', time_max: '2026-10-19T00:00:00+02:00' });
  assert.deepEqual(parisTimeWindow('après-demain', saturday), { time_min: '2026-10-19T00:00:00+02:00', time_max: '2026-10-20T00:00:00+02:00' });
  assert.deepEqual(parisTimeWindow('la semaine prochaine', saturday), { time_min: '2026-10-19T00:00:00+02:00', time_max: '2026-10-26T00:00:00+01:00' });
  assert.deepEqual(parisTimeWindow('mardi', saturday), { time_min: '2026-10-20T00:00:00+02:00', time_max: '2026-10-21T00:00:00+02:00' });
  assert.equal(parisTimeWindow('aujourd’hui', saturday).time_max, '2026-10-18T00:00:00+02:00');
});

test('with the production owner configuration, a mail search really calls Gmail with the extracted query', async () => {
  const DB = sqliteD1();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const u = String(url);
    const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.includes('/messages?')) return json({ messages: [{ id: 'm1', threadId: 't1' }], resultSizeEstimate: 1 });
    if (u.includes('/messages/m1?')) return json({ snippet: 'Votre facture EDF est disponible', labelIds: ['UNREAD'], payload: { headers: [{ name: 'Subject', value: 'Facture EDF octobre' }, { name: 'From', value: 'EDF <noreply@edf.fr>' }, { name: 'Date', value: 'Fri, 16 Oct 2026 09:00:00 +0200' }] } });
    if (u.includes('gmail.googleapis.com')) return json({ emailAddress: 'adrien@example.com' });
    return new Response('{}', { status: 404 });
  };
  try {
    const env = { DB, MEL_OWNER_PERSONAL_AGENT: 'true', GMAIL_ACCESS_TOKEN: 'test-token', AI: { async run() { return { response: 'Aucun mail correspondant.' }; } } };
    const response = await handleNativeChat(new Request('https://mel.example/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'cherche dans mes mails la facture EDF', conversation_id: 'mail-1', use_companion_compute: false }),
    }), env, { authorized: true });
    const payload = await response.json();
    const tool = payload.tool_results.find(t => t.capability === 'gmail.messages.search');
    assert.ok(tool, JSON.stringify(payload.tool_results));
    assert.equal(tool.status, 'SUCCEEDED', JSON.stringify(tool));
    const gmailCall = calls.find(u => u.includes('/messages?'));
    assert.ok(gmailCall);
    assert.equal(new URL(gmailCall).searchParams.get('q'), 'facture EDF');
    assert.ok(calls.some(u => u.includes('/messages/m1?') && u.includes('format=metadata')), 'subject and sender are fetched, never the body');
    assert.ok(!calls.some(u => u.includes('format=full')));
  } finally {
    globalThis.fetch = originalFetch;
    DB.close();
  }
});

test('a request naming Gmail, Agenda and Drive plans three reads', () => {
  const plan = inferConnectedReadPlan('Vérifie les connexions Pipedream à Gmail, Google Agenda et Google Drive. Effectue un test réel de lecture pour chacun des trois services, sans modifier de données.');
  assert.deepEqual(plan.map(step => step.id), ['gmail.messages.search', 'calendar.events.read', 'drive.files.list']);
  assert.equal(plan[0].input.query, 'in:inbox');
  assert.equal(plan[0].input.limit, 5);
  const asked = inferConnectedReadPlan('Lis exactement 5 messages Gmail de la boîte de réception, 5 événements à venir de Google Agenda, et 5 fichiers Google Drive. Une seule fois.');
  assert.equal(asked[0].input.query, 'in:inbox');
  assert.deepEqual(inferConnectedReadPlan('lis mes derniers mails'), []);
});

test('Gmail natural searches preserve unread intent with keyword filters', () => {
  for (const [phrase, limit] of [
    ['Cherche facture dans mes mails Gmail non lus', 20],
    ['Cherche facture dans mes mails non-lus', 15],
    ['Cherche facture dans mes messages Gmail unread', 20],
  ]) {
    assert.deepEqual(inferConnectedDataCapability(phrase),
      { id: 'gmail.messages.search', input: { query: 'is:unread facture', limit } });
  }
  assert.equal(inferConnectedDataCapability('Liste mes mails Gmail non lus').input.query, 'is:unread');
});

test('joint Gmail and Outlook keyword searches preserve unread intent for both providers', () => {
  assert.deepEqual(inferConnectedReadPlan('Recherche facture dans Gmail et Outlook non-lus'), [
    { id: 'gmail.messages.search', input: { query: 'is:unread facture', limit: 5 } },
    { id: 'outlook.messages.search', input: { query: 'facture', unread_only: true, limit: 5 } },
  ]);
});

test('joint Drive and OneDrive searches retain the requested keyword', () => {
  assert.deepEqual(inferConnectedReadPlan('Recherche facture EDF dans Google Drive et OneDrive'), [
    { id: 'drive.files.search', input: { query: 'facture EDF', limit: 5 } },
    { id: 'onedrive.files.search', input: { query: 'facture EDF', limit: 5 } },
  ]);
});

test('C14 calendar uses local date boundaries, search retains literal dots',()=>{
  const now=new Date('2027-03-27T14:00:00Z');
  const expected={time_min:'2027-03-28T00:00:00+01:00',time_max:'2027-03-28T12:00:00+02:00'};
  for(const name of ['demain matin','28/03/2027 matin','28 mars 2027 matin','2027-03-28 matin']){
    assert.deepEqual(parisTimeWindow(name,now),expected);
  }
  assert.throws(()=>parisTimeWindow('31 février 2027',now),/INVALID_CALENDAR_DATE/);
  assert.equal(inferConnectedDataCapability('Cherche dans Gmail les mails de jean.dupont@gmail.com').input.query,'jean.dupont@gmail.com');
  assert.equal(inferConnectedDataCapability('Cherche dans mon Drive le fichier devis.final.pdf').input.query,'devis.final.pdf');
});
