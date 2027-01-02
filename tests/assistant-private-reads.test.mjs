import { toolFailureDetails } from '../src/api/agent-tools.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deterministicToolReceipts, handleNativeChat, inferConnectedDataCapability as infer, inferConnectedReadPlan as plan } from '../src/api/native-chat.js';
import { inferKnowledgeCapability } from '../src/api/knowledge-intent.js';
import { inferChatMediaCapability } from '../src/api/chat-media-intent.js';
import { privateConnectedDataRequest } from '../src/api/connected-data-intent.js';
import { parisTimeWindow } from '../src/api/assistant-time.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

test('short French questions stay in the calendar, even with accented boundaries', () => {
  for (const phrase of [
    'Qu’est-ce que j’ai demain ?', "Qu'est-ce que j'ai aujourd'hui ?", 'Qu’ai-je après-demain ?',
    "J'ai quoi mardi ?", 'Ai-je des événements demain ?', 'Liste mes évènements du week-end',
    'Quels sont mes événements cette semaine ?'.normalize('NFD'), 'Qu’est-ce que j’ai de prévu ?',
    'Montre-moi ma journée', 'Quel est mon programme demain ?',
  ]) {
    assert.equal(privateConnectedDataRequest(phrase), true, phrase);
    assert.equal(infer(phrase)?.id, 'calendar.events.read', phrase);
    assert.equal(inferKnowledgeCapability(phrase), null, phrase);
  }
  for (const phrase of [
    'Quel temps fera-t-il demain ?', 'Qu’est-ce que j’ai appris mardi ?',
    'Quels événements à Lyon demain ?', 'Explique le programme de demain.',
    'J’ai deux questions pour demain', 'Qu’est-ce que j’ai demain comme météo ?',
    "Comment changer mon programme Python ?", 'Dois-je partir demain ?',
  ]) assert.equal(infer(phrase), null, phrase);
});

test('Paris uses calendar dates and the offset at each midnight, including 23 and 25 hour days', () => {
  for (const [at,min,max,hours] of [
    ['2026-03-28T22:52Z','2026-03-29T00:00:00+01:00','2026-03-30T00:00:00+02:00',23],
    ['2026-10-24T11:00Z','2026-10-25T00:00:00+02:00','2026-10-26T00:00:00+01:00',25],
    ['2026-10-24T22:10Z','2026-10-26T00:00:00+01:00','2026-10-27T00:00:00+01:00',24],
    ['2026-12-31T22:58Z','2027-01-01T00:00:00+01:00','2027-01-02T00:00:00+01:00',24],
  ]) {
    const w=parisTimeWindow('demain',new Date(at));
    assert.deepEqual(w,{time_min:min,time_max:max});
    assert.equal(Date.parse(max)-Date.parse(min),hours*3600000);
  }
  assert.deepEqual(parisTimeWindow('ce week-end',new Date('2026-10-25T12:00Z')),
    {time_min:'2026-10-25T12:00:00.000Z',time_max:'2026-10-26T00:00:00+01:00'});
});

test('service and command words stay out of searches and mail counts do not strip document numbers', () => {
  for (const text of ['Montre-moi mes 3 derniers mails non lus', 'Lis mes trois derniers courriels non lus', 'Affiche mes 3 derniers messages Gmail non-lus']) {
    assert.deepEqual(infer(text),{id:'gmail.messages.search',input:{limit:3,query:'is:unread'}},text);
  }
  assert.deepEqual(infer('Lis-moi mes 2 derniers mails Outlook non lus'),{id:'outlook.messages.search',input:{limit:2,unread_only:true}});
  assert.deepEqual(infer('Recherche la facture 2026 dans mes mails'),{id:'gmail.messages.search',input:{query:'facture 2026',limit:15}});
  assert.deepEqual(infer('Recherche ma facture dans mon Drive'),{id:'drive.files.search',input:{query:'facture',limit:20}});
  assert.deepEqual(infer('Cherche-moi la facture 42 dans mon Drive'),{id:'drive.files.search',input:{query:'facture 42',limit:20}});
  assert.deepEqual(plan('Recherche facture 42 dans mon Drive et OneDrive'),[
    {id:'drive.files.search',input:{query:'facture 42',limit:5}},
    {id:'onedrive.files.search',input:{query:'facture 42',limit:5}},
  ]);
  assert.deepEqual(plan('Lis mes 2 derniers mails Gmail et Outlook non lus'),[
    {id:'gmail.messages.search',input:{query:'is:unread',limit:2}},
    {id:'outlook.messages.search',input:{unread_only:true,limit:2}},
  ]);
});

test('incomplete send instructions do not fall back to listing inboxes or a public media search', () => {
  for(const text of ['Envoie un mail dans Gmail et Outlook', 'Envoie un courriel Gmail et Outlook']) {
    assert.equal(infer(text),null);
    assert.deepEqual(plan(text),[]);
  }
  for(const text of ['Cherche des images dans mon Drive', 'Montre les photos dans mes mails', 'Trouve des vidéos dans OneDrive']) {
    assert.equal(inferChatMediaCapability(text),null);
    assert.equal(inferKnowledgeCapability(text),null);
  }
  assert.equal(inferChatMediaCapability('Montre des images de la lune').id,'web.images.search');
});

test('native chat calls only the requested read adapter with transport fixtures and replays the archived answer', async () => {
  const DB=sqliteD1();
  const previous=globalThis.fetch;
  const calls=[];
  globalThis.fetch=async (url,options={})=>{
    const u=new URL(String(url));
    calls.push({host:u.hostname,path:u.pathname,params:u.searchParams,method:options.method||'GET'});
    if (u.hostname==='gmail.googleapis.com')return Response.json({messages:[],resultSizeEstimate:0});
    if (u.hostname==='www.googleapis.com'&&u.pathname==='/calendar/v3/calendars/primary')return Response.json({id:'primary'});
    if (u.hostname==='www.googleapis.com'&&u.pathname.endsWith('/events'))return Response.json({items:[]});
    return new Response(null,{status:403});
  };
  try{
    const env={DB,MEL_OWNER_PERSONAL_AGENT:'true',GMAIL_ACCESS_TOKEN:'fixture',GOOGLE_CALENDAR_ACCESS_TOKEN:'fixture'};
    for(const [text,capability,limit,window] of [
      ['Qu’est-ce que j’ai demain ?','calendar.events.read','20','demain'],
      ['Mon agenda le 28 mars 2027 matin','calendar.events.read','20','2027-03-28 matin'],
      ['Montre-moi mes 3 derniers mails non lus','gmail.messages.search','3'],
    ]){
      calls.length=0;
      const body=JSON.stringify({text,conversation_id:'reads-'+limit+(window?.slice(0,4)||''),client_message_id:'asked-'+limit});
      const send=()=>handleNativeChat(new Request('https://mel.example/api/chat',{method:'POST',headers:{'content-type':'application/json'},body}),env,{authorized:true});
      const data=await (await send()).json();
      assert.match(data.text,limit==='3'?/Aucun message/:/Aucun événement/);
      assert.deepEqual(data.tool_results?.map(r=>[r.capability,r.status]),[[capability,'SUCCEEDED']]);
      const expected=limit==='3'?['/gmail/v1/users/me/profile','/gmail/v1/users/me/messages']
        :['/calendar/v3/calendars/primary','/calendar/v3/calendars/primary/events'];
      assert.deepEqual(calls.map(c=>c.path),expected);
      assert.ok(calls.every(c=>c.method==='GET' && c.host===(limit==='3'?'gmail.googleapis.com':'www.googleapis.com')));
      const call=calls[1];
      assert.equal(call.method,'GET');
      assert.equal(call.params.get('maxResults'),limit);
      if(limit==='3')assert.equal(call.params.get('q'),'is:unread');
      else{
        const {time_min,time_max}=parisTimeWindow(window);
        assert.equal(call.params.get('timeMin'),time_min);
        assert.equal(call.params.get('timeMax'),time_max);
      }
      const repeat=await (await send()).json();
      assert.equal(repeat.replayed,true);
      assert.equal(repeat.text,data.text);
      assert.equal(calls.length,2);
    }
  }finally{globalThis.fetch=previous;DB.close();}
});

test('only consistent page counts can appear in the transcript, with no private records or total inferred', () => {
  for (const [capability,key,noun] of [
    ['gmail.messages.search','messages','messages'],['calendar.events.read','events','événements'],
    ['outlook.messages.search','messages','messages'],['contacts.list','contacts','contacts'],
    ['drive.files.search','files','fichiers'],['onedrive.files.list','files','fichiers'],
    ['tasks.tasklists.read','tasklists','listes de tâches'],['tasks.tasks.read','tasks','tâches'],
  ]) {
    const row={capability,status:'SUCCEEDED',result:{count:2,[key]:[{subject:'PRIVATE'},{name:'PRIVATE'}],has_more:true}};
    const answer=deterministicToolReceipts([row]);
    assert.ok(answer.text.includes('2 '+noun),capability);
    assert.match(answer.text,/Résultats partiels/);
    assert.doesNotMatch(answer.text,/PRIVATE/);
    assert.doesNotMatch(deterministicToolReceipts([{...row,result:{[key]:[],count:0,has_more:true}}]).text,/aucun/i);
    assert.doesNotMatch(deterministicToolReceipts([{...row,result:{...row.result,count:99}}]).text,/99|PRIVATE/);
    assert.doesNotMatch(deterministicToolReceipts([{...row,status_only:true}]).text,/\b2\b|PRIVATE/);
    assert.doesNotMatch(deterministicToolReceipts([{...row,status:'FAILED'}]).text,/\b2\b|PRIVATE/);
  }
});

test('the chat preserves a typed connector health failure but never its upstream error text',async()=>{
  for (const reason of ['GMAIL_AUTH_REQUIRED','GOOGLE_CALENDAR_AUTH_REQUIRED','GMAIL_HEALTH_FAILED_NETWORK']) {
    const row = { capability:'gmail.messages.search',status:'FAILED',...toolFailureDetails({code:'CAPABILITY_UNAVAILABLE',reason}) };
    assert.equal(row.health_code,reason);
    const answer=deterministicToolReceipts([row]);
    assert.equal(answer.ok,false);
    assert.ok(answer.text.includes(reason));
  }
  for(const reason of ['raw error', 'GMAIL_AUTH_REQUIRED https://private.invalid/', 'KEY_MATERIAL']) {
    const d=toolFailureDetails({code:'CAPABILITY_UNAVAILABLE',reason});
    assert.deepEqual(d,{error:'CAPABILITY_UNAVAILABLE'});
    const answer=deterministicToolReceipts([{status:'FAILED',capability:'gmail.messages.search',...d,health_code:reason}]);
    assert.ok(!answer.text.includes(reason));
  }
});
