import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { CHAT_RICH_RENDERER_SOURCE } from '../src/pages/chat-rich-renderer.js';

async function withRead(data, run) {
  const dom = new JSDOM('<div id="chat"></div>', { url:'https://mel.example/',runScripts:'outside-only' });
  const w = dom.window;
  try {
    let calls = 0;
    w.fetch = () => { calls++; throw Error('NO_REQUEST'); };
    w.eval(CHAT_RICH_RENDERER_SOURCE);
    const host = w.document.querySelector('#chat');
    assert.equal(w.melRenderRichText(host,'Résultat reçu',data),true);
    await run(host,w);
    assert.equal(calls,0);
    assert.equal(w.localStorage.length,0);
    assert.equal(w.sessionStorage.length,0);
  } finally { w.close(); }
}

function page(capability,key,items,flags={}) {
  return {capability,status:'SUCCEEDED',result:{count:items.length,[key]:items,...flags}};
}

test('private results are revealed only on demand and removed again on close',async()=>{
  await withRead({tool_results:[
    page('calendar.events.read','events',[
      {start:{dateTime:'2026-03-29T10:30:00Z'},summary:'Réunion <img onerror=alert(1)>',description:'PRIVATE_BODY'},
      {start:{date:'2026-03-30'},summary:'Journée étude'},
    ]),
    page('gmail.messages.search','messages',[{subject:'Rapport [cliquer](https://invalid.example)',snippet:'PRIVATE_BODY',from:'PRIVATE_ADDRESS'},{metadata_error:'PRIVATE_DIAGNOSTIC',id:'PRIVATE_ID'}],{incomplete_search:true}),
    page('drive.files.search','files',[{name:'Classeur de test',url:'PRIVATE_URL'}]),
    page('outlook.messages.search','messages',[{subject:'Bilan'}]),
    page('contacts.search','contacts',[{names:[{displayName:'Personne démo'}]}]),
    page('tasks.tasklists.read','tasklists',[{title:'Planning'}]),
  ]},async(host,w)=>{
    const groups=[...host.querySelectorAll('details')];
    assert.equal(groups.length,6);
    assert.doesNotMatch(host.innerHTML,/Réunion|Rapport|Classeur|Bilan|Personne|Planning/);
    assert.match(groups[1].textContent,/partiel/);
    await Promise.all(groups.map(d=>new Promise(resolve=>{
      d.addEventListener('toggle',resolve,{once:true});
      d.open=true;
    })));
    assert.match(host.textContent,/12:30/);
    assert.match(host.textContent,/Réunion <img/);
    for(const label of ['Journée étude','Rapport','Classeur de test','Bilan','Personne démo','Planning','indisponible'])assert.ok(host.textContent.includes(label),label);
    assert.equal(host.querySelectorAll('li').length,8);
    assert.equal(host.querySelectorAll('a,img,video,iframe').length,0);
    assert.doesNotMatch(host.innerHTML,/PRIVATE_/);
    await Promise.all(groups.map(d=>new Promise(resolve=>{
      d.addEventListener('toggle',resolve,{once:true});
      d.open=false;
    })));
    assert.doesNotMatch(host.innerHTML,/Réunion|Rapport|Classeur|Bilan|Personne|Planning/);
  });
});

test('reject unverified, status only, unknown, failed, malformed, archived and write payloads',async()=>{
  const row=page('gmail.messages.search','messages',[{subject:'PRIVATE'}]);
  for (const data of [
    {replayed:true,tool_results:[row]}, {response_mode:'archived-connected-read',tool_results:[row]},
    {tool_results:[{...row,status_only:true},{...row,status:'FAILED'},{...row,status:'QUEUED'},
      {...row,capability:'__proto__'},{...row,capability:'gmail.messages.send'},
      {...row,result:{...row.result,ok:false}},{...row,result:{...row.result,count:99}},
      {...row,result:{...row.result,status:'FAILED'}},page('drive.files.list','files',[null])]},
    JSON.stringify({tool_results:[row]}),
  ])await withRead(data,host=>{
    assert.equal(host.querySelector('details'),null);
    assert.doesNotMatch(host.innerHTML,/PRIVATE/);
  });
});

test('five Gmail titles render on demand and a partial row retains its safe diagnostic',async()=>{
  const messages=Array.from({length:5},(_,i)=>({subject:'Objet '+i}));
  for(const partial of [false,true]){
    if(partial)messages[4]={metadata_error:'GMAIL_METADATA_FAILED_INVALID_RESPONSE'};
    await withRead({tool_results:[page('gmail.messages.search','messages',messages,{incomplete_search:partial})]},async host=>{
      const group=host.querySelector('details');
      await new Promise(resolve=>{group.addEventListener('toggle',resolve,{once:true});group.open=true;});
      const titles=[...group.querySelectorAll('li')].map(li=>li.textContent);
      assert.equal(titles.length,5);
      assert.equal(titles[4],partial?'Objet indisponible · GMAIL_METADATA_FAILED_INVALID_RESPONSE':'Objet 4');
    });
  }
});
