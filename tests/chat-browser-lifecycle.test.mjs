import {mountChatChannelFilter} from '../src/pages/chat-channel-filter.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { NORMAL_RUNTIME_SOURCE } from '../src/pages/mvp-runtime.js';
import { onRequestGet } from '../src/pages/mvp-interface-v3.js';
import { MEL_CHAT_STREAM_SOURCE } from '../src/pages/mel-chat-stream.js';

const next = () => new Promise(resolve => setImmediate(resolve));
const chunk = event => new TextEncoder().encode(JSON.stringify(event)+'\n');
const response = body => new Response(body,{headers:{'content-type':'application/x-ndjson'}});
function browser(t,html='<div id="chatlog"></div>') {
  const dom = new JSDOM(html,{url:'https://mel.test',runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w = dom.window;
  w.TextDecoder=TextDecoder;
  w.addMsg=()=>w.document.querySelector('#chatlog').append(w.document.createElement('div'));
  return w;
}

test('a MAX status read labels its source without presenting it as an inference or execution',t=>{
  const w=browser(t);
  const notice=w.eval(MEL_CHAT_STREAM_SOURCE+'\nmelReceiptNotice');
  const row={status:'SUCCEEDED',capability:'autonomy.status'};
  const read={ok:true,operation_ok:true,model:'deterministic-autonomy-runtime',provider:'mel',
    response_mode:'autonomy-status',tool_results:[row]};
  assert.equal(notice(read),'État de MAX lu par CORE.');
  for(const delta of [{ok:false},{operation_ok:false},{stream_error:'LOST'},{tool_results:[]},
    {tool_results:[{...row,status:'FAILED'}]},{tool_results:[{...row,status:'QUEUED'}]},
    {tool_results:[row,row]},{tool_results:[{...row,capability:'autonomy.tick'}]}])
    assert.equal(notice({...read,...delta}),'Lecture de MAX non confirmée.');
  for(const delta of [{model:'qwen2.5-coder:7b'},{provider:'local'},{response_mode:'autonomy-execution'}])
    assert.equal(notice({...read,...delta}),'');
});

test('normal page delivers the first answer before EOF, preserves the owner and queue and posts each turn once',async t=>{
  const w=browser(t,await (await onRequestGet()).text());
  const calls=[];
  let first;
  w.fetch=async (url,options)=>{
    if(url!=='/api/chat') return Response.json({});
    calls.push(JSON.parse(options.body));
    if(calls.length===1)return response(new ReadableStream({start(c){first=c;c.enqueue(chunk({type:'delta',text:'Bonjour.'}));}}));
    return Response.json({text:'Deuxième réponse.',archive_saved:true});
  };
  assert.ok(NORMAL_RUNTIME_SOURCE.indexOf('var __name =')>=0);
  assert.ok(NORMAL_RUNTIME_SOURCE.indexOf('var __name =')<NORMAL_RUNTIME_SOURCE.indexOf('async function melChatFetch('));
  w.eval(NORMAL_RUNTIME_SOURCE);
  const el=id=>w.document.getElementById(id);
  const send=text=>{el('promptInput').value=text;el('send').click();};
  send('qui es-tu ?');
  await next();
  assert.match(el('messages').textContent,/Bonjour\./);
  send('et ensuite ?');
  assert.equal(calls.length,1);
  first.enqueue(chunk({type:'done',archived:true}));
  // A terminal message completes a turn even if the proxy holds the socket open.
  await next();
  assert.deepEqual(calls.map(c=>[c.text,c.stream,c.intent_context.surface]),[['qui es-tu ?',true,'mel-normal'],['et ensuite ?',true,'mel-normal']]);
  assert.ok(calls[0].client_message_id);
  assert.notEqual(calls[0].client_message_id,calls[1].client_message_id);
  assert.deepEqual([...el('messages').querySelectorAll('.mel .who')].map(n=>n.textContent),['MEL','MEL']);
  assert.equal(el('messages').querySelectorAll('.streaming').length,0);
  assert.equal(el('send').textContent,'Envoyer');
});

test('normal queue preserves exact file content and retains attachments after a length rejection',async t=>{
  const w=browser(t,await (await onRequestGet()).text());
  const calls=[];
  let release;
  w.fetch=async (url,options)=>{
    if(url!=='/api/chat')return Response.json({});
    calls.push(JSON.parse(options.body));
    if(calls.length===1)await new Promise(resolve=>{release=resolve});
    return Response.json({text:'Réponse.',archive_saved:true});
  };
  w.eval(NORMAL_RUNTIME_SOURCE+'\nwindow.testPendingFiles=pendingFiles;window.testRenderPendingFiles=renderPendingFiles;');
  const el=id=>w.document.getElementById(id);
  const send=text=>{el('promptInput').value=text;el('send').click()};
  send('premier message');
  const exact='crée un fichier nommé note.md contenant ligne 1\nligne 2  \n';
  send(exact);
  release();
  await next();
  assert.equal(calls[1].text,exact);

  w.testPendingFiles.push({name:'note.txt',preview:'texte joint'});
  w.testRenderPendingFiles();
  send('x'.repeat(100001));
  assert.equal(w.testPendingFiles.length,1);
  assert.match(el('status').textContent,/trop long/i);
  assert.equal(el('promptInput').value.length,100001);
  send('x'.repeat(100000));
  assert.equal(w.testPendingFiles.length,1);
  assert.match(el('status').textContent,/trop long/i);
  send('texte corrigé');
  await next();
  assert.equal(w.testPendingFiles.length,0);
  assert.equal(calls.length,3);
  assert.match(calls[2].text,/note\.txt/);
});

test('heartbeat traffic cannot renew the browser timer and a stopped request is never resubmitted',async t=>{
  const w=browser(t);
  w.eval(MEL_CHAT_STREAM_SOURCE);
  const timers=new Map();
  let n=0,calls=0;
  w.setTimeout=(f,ms)=>{timers.set(++n,{f,ms});return n;};
  w.clearTimeout=id=>timers.delete(id);
  w.fetch=async(_,options)=>{
    calls++;
    return response(new ReadableStream({start(c){
      options.signal.addEventListener('abort',()=>c.error(new DOMException('timeout','AbortError')));
      for(let j=0;j<4;j++) c.enqueue(chunk({type:'progress',id:'heartbeat',status:'running'}));
    }}));
  };
  const pending=w.melChatFetch({text:'bonjour'},{firstByteMs:123,idleMs:456});
  await next();
  assert.equal(timers.size,1);
  assert.equal(timers.get(1)?.ms,123);
  timers.get(1).f();
  await assert.rejects(pending,/aucun texte reçu/);
  assert.equal(calls,1);
  assert.equal(timers.size,0);
});

test('silent EOF and empty terminal records fail, interrupted visible text stays partial',async t=>{
  const w=browser(t);
  w.eval(MEL_CHAT_STREAM_SOURCE);
  for(const [event,code] of [[{type:'start'},'STREAM_INTERRUPTED'],[{type:'done'},'STREAM_EMPTY_RESPONSE']]){
    w.fetch=async()=>response(chunk(event));
    await assert.rejects(w.melChatFetch({text:'test'}),new RegExp(code));
    assert.equal(w.document.querySelector('#chatlog').childElementCount,0);
  }
  w.fetch=async()=>response(chunk({type:'delta',text:'Il était'}));
  const result=await w.melChatFetch({text:'test'});
  assert.equal(result.outcome,'PARTIAL_ERROR');
  assert.equal(result.stream_error,'STREAM_INTERRUPTED');
  assert.equal(result.text,'Il était');
  assert.equal(result.archive_saved,false);
});

test('three tabs keep their own thread on reload and when one tab resumes a different conversation', async t => {
  const { CHAT_SESSION_SOURCE } = await import('../src/pages/chat-session.js');
  const pages = Array.from({length:3}, () => browser(t));
  const select = (page,id) => page.eval('('+CHAT_SESSION_SOURCE+')('+(id===undefined?'':JSON.stringify(id))+')').id;
  for (const page of pages) page.localStorage.setItem('mel.conversation','legacy-global');
  const threads = pages.map(page=>select(page));
  assert.equal(new Set(threads).size,3);
  assert.ok(!threads.includes('legacy-global'));
  for (const [i,page] of pages.entries()) assert.equal(select(page),threads[i]);
  assert.equal(select(pages[1],'owner-selected'),'owner-selected');
  assert.deepEqual(pages.map(page=>select(page)),[threads[0],'owner-selected',threads[2]]);
  assert.throws(()=>select(pages[0],'untrusted/id'),/INVALID_CONVERSATION_ID/);
  assert.equal(select(pages[0]),threads[0]);
});

test('only starting the next turn invalidates a saved-view read, adding to the queue leaves the active turn alone', async () => {
  const { onRequestGet:fullPage } = await import('../src/pages/full-interface-v2.js');
  const vm = await import('node:vm');
  const html = await (await fullPage()).text();
  const start = html.indexOf('async function sendChat(');
  const end = html.indexOf('async function executeChatTurn(',start);
  assert.ok(start>0 && end>start);
  const active = {};
  const context = vm.createContext({
    chatActiveController:active, chatPendingTurns:[], pendingChatFiles:[], chatViewVersion:17,
    qs:()=>({}),renderPendingChatFiles(){},chatQueueStatus(){},melChatRole:'code',
    AbortController,executeChatTurn:async()=>{},melCodeLastRequest:'',melCodeContinue:null,
  });
  vm.runInContext(html.slice(start,end),context);
  await vm.runInContext("sendChat('queued')",context);
  assert.equal(context.chatViewVersion,17);
  assert.equal(context.chatActiveController,active);
  const item=context.chatPendingTurns.shift();
  context.chatActiveController=null;
  await context.sendChat(item.text,item.source,item.role);
  assert.equal(context.chatViewVersion,18);
});

test('normal queue binds the selected text model at submit and restores it only for the current tab',async t=>{
  const html=await (await onRequestGet()).text();
  const w=browser(t,html);
  const el=id=>w.document.getElementById(id);
  const calls=[];
  let release;
  w.fetch=async (url,options)=>{
    if(url!=='/api/chat') return Response.json({});
    calls.push(JSON.parse(options.body));
    if(calls.length===1)await new Promise(resolve=>{release=resolve;});
    return Response.json({text:'Réponse.',archive_saved:true});
  };
  w.eval(NORMAL_RUNTIME_SOURCE);
  const box=el('melLocalChat');
  assert.equal(box.disabled,false);
  assert.equal(box.checked,false);
  const send=text=>{el('promptInput').value=text;el('send').click();};
  send('Premier');
  el('uncensored').click();
  box.click();
  assert.equal(el('uncensored').getAttribute('aria-pressed'),'false');
  assert.equal(el('uncensored').disabled,true);
  assert.equal(el('melLocalChatHint').hidden,false);
  send('Deuxième');
  const stored=w.sessionStorage.getItem('mel.tab.localChat');
  box.click();
  assert.equal(el('uncensored').disabled,false);
  el('uncensored').click();
  send('Troisième');
  assert.equal(calls.length,1);
  release();
  await next();
  assert.deepEqual(calls.map(c=>[c.text,c.use_companion_compute,c.lora_mode]),[
    ['Premier',undefined,'automatic'],['Deuxième',true,'automatic'],['Troisième',undefined,'uncensored'],
  ]);
  assert.equal(stored,'1');
  const {CHAT_COMPUTE_SOURCE}=await import('../src/pages/chat-compute-choice.js');
  const {onRequestGet:full}=await import('../src/pages/full-interface-v2.js');
  const other=browser(t,await (await full()).text());
  other.sessionStorage.setItem('mel.tab.localChat',stored);
  other.eval(CHAT_COMPUTE_SOURCE);
  assert.equal(other.document.querySelectorAll('#melLocalChat').length,1);
  assert.equal(other.document.getElementById('melLocalChat').checked,true);
  assert.equal(other.document.getElementById('chatLoraMode').disabled,true);
  assert.equal(w.document.getElementById('melLocalChat').checked,false);
});

test('Professor holds Code on the PC across queue drain and cancels automatic continuation on engine change',async t=>{
  const {onRequestGet:full}=await import('../src/pages/full-interface-v2.js');
  const {CHAT_COMPUTE_SOURCE}=await import('../src/pages/chat-compute-choice.js');
  const html=await (await full()).text();
  const w=browser(t,html);
  const calls=[];
  let release,stopped=0;
  Object.assign(w,{
    chatActiveController:null,chatPendingTurns:[],pendingChatFiles:[],chatViewVersion:17,
    qs:s=>w.document.querySelector(s),renderPendingChatFiles(){},chatQueueStatus(){},melChatRole:'code',
    melCodeLastRequest:'',melCodeCancelAuto(){stopped++;},
    async executeChatTurn(text,_source,_controller,role,compute){
      calls.push([text,role,compute.use_companion_compute,compute.lora_mode]);
      if(calls.length===1)await new Promise(resolve=>{release=resolve;});
    },
  });
  w.eval(CHAT_COMPUTE_SOURCE);
  w.eval(html.slice(html.indexOf('async function sendChat('),html.indexOf('async function executeChatTurn(')));
  const active=w.sendChat('First');
  w.qs('#melLocalChat').click();
  await w.sendChat('On the PC');
  w.qs('#melCodeAutoContinue').checked=true;
  w.qs('#melLocalChat').click();
  w.melChatRole='assistant';
  assert.equal(stopped,1);
  release();
  await active;
  await next();
  assert.deepEqual(calls,[['First','code',true,'automatic'],['On the PC','code',true,'automatic']]);
});

test('blocked session storage does not prevent deliberate local selection',async t=>{
  const {CHAT_COMPUTE_SOURCE,CHAT_COMPUTE_CHOICE}=await import('../src/pages/chat-compute-choice.js');
  const w=browser(t,CHAT_COMPUTE_CHOICE);
  Object.defineProperty(w,'sessionStorage',{get(){throw Error('disabled')}});
  w.eval(CHAT_COMPUTE_SOURCE);
  const box=w.document.getElementById('melLocalChat');
  box.click();
  assert.equal(box.checked,true);
  assert.equal(w.document.getElementById('melLocalChatHint').hidden,false);
});

test('local failures are explained in French for JSON and streamed replies without another submission',async t=>{
  const w=browser(t);
  w.eval(MEL_CHAT_STREAM_SOURCE);
  let count=0;
  w.fetch=async()=> ++count===1 ? response(chunk({type:'error',code:'COMPANION_OFFLINE_OR_NOT_AUTHORIZED'}))
    : Response.json({code:'LOCAL_ONLY_TOOL_UNAVAILABLE'},{status:503});
  await assert.rejects(w.melChatFetch({text:'A',use_companion_compute:true}),/hors ligne.*COMPANION_OFFLINE_OR_NOT_AUTHORIZED/);
  await assert.rejects(w.melChatFetch({text:'B',use_companion_compute:true}),/Cet outil.*LOCAL_ONLY_TOOL_UNAVAILABLE/);
  assert.equal(count,2);
});

test('the verified queue routing rule is available exactly once in the learning engine',async()=>{
  const { BOOTSTRAP_CORRECTIONS }=await import('../src/learning/bootstrap-corrections.js');
  const { validateAgentExperience }=await import('../src/learning/agent-xp-protocol.js');
  const entries=BOOTSTRAP_CORRECTIONS.filter(c=>c.id==='codex-snapshot-local-chat-queue-20261217');
  assert.equal(entries.length,1);
  assert.equal(validateAgentExperience(entries[0]).ok,true);
});

const failedReceipt = {
  ok:false, response_mode:'capability-receipt', model:'deterministic-capability-receipt', provider:'mel',
  text:'Écriture incertaine. Vérifier la référence de test avant toute nouvelle tentative.',
  tool_results:[{capability:'drive.files.create',status:'FAILED',action_may_have_run:true}],
};

test('normal UI displays an uncertain write without filling the input for a second submission',async t=>{
  const w=browser(t,await (await onRequestGet()).text());
  let sent=0;
  w.fetch=async url=>{
    if(url!=='/api/chat')return Response.json({});
    sent++;
    return Response.json(failedReceipt,{status:502});
  };
  w.eval(NORMAL_RUNTIME_SOURCE);
  const el=id=>w.document.getElementById(id);
  el('promptInput').value='Test';
  el('send').click();
  await next();
  assert.ok(el('messages').textContent.includes(failedReceipt.text));
  assert.equal(el('messages').querySelector('.failed'),null);
  assert.match(el('status').textContent,/non confirmée/);
  assert.equal(el('promptInput').value,'');
  assert.equal(sent,1);
});

test('Professor shows the actual acknowledgement, keeps HTTP errors scoped to chat and never repeats a confirmation',async t=>{
  const {onRequestGet:full}=await import('../src/pages/full-interface-v2.js');
  const html=await (await full()).text();
  const w=browser(t,html);
  const slice=(start,end)=>{
    const from=html.indexOf(start),to=html.indexOf(end,from);
    assert.ok(from>=0&&to>from);
    return html.slice(from,to);
  };
  const writes=[];
  const qs=s=>w.document.querySelector(s);
  Object.assign(w,{qs,conversationId:'fixture',deviceId:'fixture',
    requestTimeoutMs:()=>2500,apiErrorMessage:(_,code)=>'HTTP '+code,
    addMsg:(_role,text)=>writes.push(text)});
  w.eval([MEL_CHAT_STREAM_SOURCE,slice('function rawFetch(', 'return fetchActionWithReceipt(url,opts,timeout);')+'return fetchActionWithReceipt(url,opts,timeout);}',
    slice('function renderChatApproval(', 'function filesFromTransfer(')].join('\n'));
  const opts={method:'POST'};
  w.fetch=async()=>Response.json(failedReceipt,{status:502});
  await assert.rejects(w.jfetch('/api/other',opts),/HTTP 502/);
  const row=failedReceipt.tool_results[0];
  for(const [status,data,notice] of [
    [502,failedReceipt,/non confirmée/],
    [202,{...failedReceipt,text:'En file',tool_results:[{...row,status:'QUEUED'}]},/en attente/],
    [207,{...failedReceipt,text:'Résultat mixte',tool_results:[row,{capability:'echo',status:'SUCCEEDED'}]},/non confirmée/],
    [200,{},/non confirmée/],
    [200,{...failedReceipt,ok:true,text:'Écriture réussie.',tool_results:[{capability:row.capability,status:'SUCCEEDED'}]},/Action exécutée/],
  ]){
    let sent=0;
    w.fetch=async()=>{sent++;return Response.json(data,{status});};
    w.renderChatApproval({capability:row.capability,input:{}},'Test');
    const btn=qs('.chat-approval button');
    btn.click();btn.click();
    await next();
    assert.equal(sent,1);
    assert.equal(qs('.chat-approval'),null);
    assert.match(qs('#chatStatus').textContent,notice);
    if(data.text)assert.equal(writes.at(-1),data.text);
  }
});

test('Normal explains a busy model at the failed question, retries it first and reuses the turn without duplicates',async t=>{
  const w=browser(t,await (await onRequestGet()).text());
  const sent=[];
  let release;
  w.fetch=async (url,options)=>{
    if(url!=='/api/chat')return Response.json({});
    sent.push(JSON.parse(options.body));
    if(sent.length===1)return new Promise(resolve=>{release=resolve});
    return Response.json({text:'réponse '+sent.length,archive_saved:true});
  };
  w.eval(NORMAL_RUNTIME_SOURCE);
  const el=id=>w.document.getElementById(id);
  const send=text=>{el('promptInput').value=text;el('send').click()};
  send('Première question');
  send('Et la suite ?');
  release(response(chunk({type:'error',code:'PROVIDER_HTTP_429'})));
  await next();
  assert.equal(sent.length,1);
  assert.match(el('messages').querySelector('.failed [role="alert"]')?.textContent||'',/occupé.*429.*en attente/i);
  assert.equal(el('promptInput').value,'Première question');
  el('send').click();
  await next();
  assert.deepEqual(sent.map(x=>x.text),['Première question','Première question','Et la suite ?']);
  assert.equal(sent[0].client_message_id,sent[1].client_message_id);
  assert.equal(el('messages').querySelectorAll('.user').length,2);
  assert.equal(el('messages').querySelectorAll('.pending,.failed,[role="alert"]').length,0);
});

test('Normal cancels queued rows visibly and keeps an unrelated draft',async t=>{
  const w=browser(t,await (await onRequestGet()).text());
  let sent=0;
  w.fetch=async(url,options)=>{
    if(url!=='/api/chat')return Response.json({});
    sent++;
    return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('interrupted','AbortError')),{once:true}));
  };
  w.eval(NORMAL_RUNTIME_SOURCE);
  const el=id=>w.document.getElementById(id);
  for(const text of ['A','B','C']){el('promptInput').value=text;el('send').click()}
  el('promptInput').value='Brouillon privé';
  el('interrupt').click();
  await next();
  assert.equal(sent,1);
  assert.equal(el('messages').querySelectorAll('.pending').length,0);
  assert.equal(el('messages').querySelectorAll('[data-outcome="CANCELLED"]').length,3);
  assert.equal(el('promptInput').value,'Brouillon privé');
});

test('server text is not an error code and a cloud limit never suggests that the PC used cloud quota',async t=>{
  const w=browser(t);
  w.eval(MEL_CHAT_STREAM_SOURCE);
  let progress=[];
  w.fetch=async()=>response(chunk({type:'error',code:'server diagnostic <private details>'}));
  await assert.rejects(w.melChatFetch({text:'A'},{onProgress:step=>progress.push(step)}),e=>
    !e.message.includes('private details')&&e.message.includes('STREAM_FAILED'));
  assert.ok(!JSON.stringify(progress).includes('private details'));
  w.fetch=async()=>Response.json({code:'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED'},{status:429});
  await assert.rejects(w.melChatFetch({text:'B'}),/cloud.*PC.*WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED/i);
  w.fetch=async()=>new Response('Service unavailable',{status:429});
  await assert.rejects(w.melChatFetch({text:'C'}),/occupé.*429/i);
});

async function professorDrafts(t, reply) {
  const {onRequestGet} = await import('../src/pages/full-interface-v2.js');
  const html = await (await onRequestGet()).text();
  const w = browser(t,html);
  w.chatChannel=mountChatChannelFilter({log:w.document.querySelector('#chatlog'),controls:w.document.querySelector('#chatChannelFilter'),storage:w.localStorage});
  const calls=[];
  Object.assign(w,{
    chatViewVersion:0,chatActiveController:null,chatPendingTurns:[],pendingChatFiles:[],
    conversationId:'draft-test',deviceId:'browser',melChatRole:'assistant',melCodeLastRequest:'',
    qs:s=>w.document.querySelector(s),renderPendingChatFiles(){},maybeTrackObjective(){},
    melAttachmentContext:item=>'File '+item.name+' '+item.preview,showSentPhotos(){},
    melReceiptNotice:()=>'',melCodeLiveReceipt(){},melCodeScheduleAuto(){},melCodeCancelAuto(){},melCodeLiveRecord(){},
    addMsg(role,text){
      const el=w.document.createElement('div');el.className='msg '+role;el.textContent=text;
      w.qs('#chatlog').append(el);return el;
    },
    async melChatFetch(turn,{signal}){
      calls.push(turn);
      return reply(calls.length,signal);
    },
  });
  w.eval(html.slice(html.indexOf('function chatQueueStatus('),html.indexOf('const pendingChatFiles=[]')));
  return {w,calls,input:w.qs('#chatInput'),files:w.pendingChatFiles};
}

test('Professor retains exact whitespace in immediate and queued messages',async t=>{
  const first=Promise.withResolvers();
  const {w,calls,input}=await professorDrafts(t,n=>n===1?first.promise:{text:'ok'});
  const firstText='première ligne\nfin  \n';
  const queuedText='crée un fichier nommé note.md contenant ligne 1\nligne 2  \n';
  input.value=firstText;
  const active=w.sendChat();
  input.value=queuedText;
  await w.sendChat();
  first.resolve({text:'ok'});
  await active;await next();
  assert.deepEqual(calls.map(call=>call.text),[firstText,queuedText]);
});

test('Professor submits with Enter and retains Shift+Enter and IME composition',async t=>{
  const {onRequestGet:fullPage}=await import('../src/pages/full-interface-v2.js');
  const html=await (await fullPage()).text();
  const w=browser(t,html),input=w.document.querySelector('#chatInput');
  assert.equal(input.tagName,'TEXTAREA');
  w.qs=selector=>w.document.querySelector(selector);
  let submissions=0;
  w.qs('#chatForm').requestSubmit=()=>{submissions++};
  const start=html.indexOf("qs('#chatInput').addEventListener('keydown'");
  const end=html.indexOf("qs('#chatInterrupt').addEventListener",start);
  assert.ok(start>0&&end>start);
  w.eval(html.slice(start,end));
  const key=options=>input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...options}));
  assert.equal(key({}),false);
  assert.equal(submissions,1);
  assert.equal(key({repeat:true}),false);
  assert.equal(key({shiftKey:true}),true);
  assert.equal(key({isComposing:true}),true);
  assert.equal(submissions,1);
});

test('Professor preserves the failed text and attachments and resumes dependent turns only after manual retry',async t=>{
  const first=Promise.withResolvers();
  const {w,calls,input,files}=await professorDrafts(t,n=>n===1?first.promise:{text:'ok'});
  const a={name:'first.txt',preview:'A-only'},b={name:'second.txt',preview:'B-only'};
  input.value='First request';files.push(a);
  const active=w.sendChat();
  input.value='Follow up';files.push(b);w.qs('#melLocalChat').checked=true;
  await w.sendChat();
  first.reject(new Error('Local model unavailable'));
  await active;await next();
  assert.equal(calls.length,1);
  assert.equal(input.value,'First request');
  assert.deepEqual(files,[a]);
  assert.equal(w.chatPendingTurns.length,1);
  assert.match(w.qs('#chatPendingCount').textContent,/attente/);
  await w.sendChat();await next();
  assert.equal(calls.length,3);
  assert.equal(calls[1].client_message_id,calls[0].client_message_id);
  assert.equal(calls[1].text,calls[0].text);
  assert.equal(calls[2].text,'Follow up\n\nFile second.txt B-only');
  assert.equal(calls[2].use_companion_compute,true);
  assert.equal(w.chatPendingTurns.length,0);
  assert.equal(files.length,0);
});

test('Professor cannot add unsent files or overwrite the next draft while draining a successful queue',async t=>{
  const first=Promise.withResolvers();
  const {w,calls,input,files}=await professorDrafts(t,n=>n===1?first.promise:{text:'ok'});
  input.value='One';const active=w.sendChat();
  input.value='Two';files.push({name:'2.txt',preview:'queued'});await w.sendChat();
  const draft={name:'3.txt',preview:'private draft'};
  files.push(draft);input.value='Not submitted';
  first.resolve({text:'ok'});await active;await next();
  assert.equal(calls.length,2);
  assert.equal(calls[1].text,'Two\n\nFile 2.txt queued');
  assert.equal(input.value,'Not submitted');
  assert.deepEqual(files,[draft]);
  await w.sendChat('Continue','code-auto','code');
  assert.equal(calls[2].text,'Continue');
  assert.equal(input.value,'Not submitted');
  assert.deepEqual(files,[draft]);
});

test('Professor keeps a newer draft separate and only restores the failed one on request',async t=>{
  const first=Promise.withResolvers();
  const {w,calls,input,files}=await professorDrafts(t,()=>first.promise);
  const attachment={name:'named.txt',preview:'first'};
  input.value='Initial';files.push(attachment);
  const active=w.sendChat();
  input.value='New';const newer={name:'named.txt',preview:'second'};files.push(newer);
  first.reject(new Error('Unavailable'));await active;
  assert.equal(input.value,'New');assert.deepEqual(files,[newer]);
  const restore=w.qs('#chatlog button[data-restore-draft]');
  assert.ok(restore);restore.click();assert.equal(input.value,'New');assert.deepEqual(files,[newer]);
  input.value='';files.length=0;restore.click();
  assert.equal(input.value,'Initial');assert.deepEqual(files,[attachment]);
  assert.equal(calls.length,1);assert.equal(w.qs('#chatlog button[data-restore-draft]'),null);
});

test('Professor suspends the queue after a partial stream or failed receipt even on an empty submit',async t=>{
  for(const result of [
    {ok:false,text:'partial',streamed:true,outcome:'PARTIAL_ERROR',stream_error:'STREAM_INTERRUPTED'},
    {ok:false,text:'failed',response_mode:'capability-receipt'},
    {ok:true,text:'cut off',response_truncated:true},
  ]){
    const first=Promise.withResolvers();
    const {w,calls,input}=await professorDrafts(t,n=>n===1?first.promise:{text:'done'});
    input.value='First';const active=w.sendChat();
    input.value='Next';await w.sendChat();
    first.resolve(result);await active;await next();
    assert.equal(calls.length,1);
    assert.equal(w.chatPendingTurns.length,1);
    assert.equal(input.value,'');
    await w.sendChat();await next();
    assert.equal(calls.length,1);
    assert.equal(w.chatPendingTurns.length,1);
    assert.match(w.qs('#chatPendingCount').textContent,/Interrompre/);
    input.value='Resume';await w.sendChat();await next();
    assert.deepEqual(calls.map(c=>c.text),['First','Resume','Next']);
  }
});

test('Professor does not reuse the failed request id for a replacement file of the same name',async t=>{
  const {w,calls,input,files}=await professorDrafts(t,n=>{
    if(n===1)throw new Error('Unavailable');
    return {text:'ok'};
  });
  input.value='Check';files.push({name:'file.txt',preview:'first'});
  await w.sendChat();
  files.splice(0,1,{name:'file.txt',preview:'changed'});
  await w.sendChat();
  assert.equal(calls.length,2);
  assert.notEqual(calls[0].client_message_id,calls[1].client_message_id);
  assert.equal(calls[1].text,'Check\n\nFile file.txt changed');
});

test('Professor cannot dispatch queued work on a late reply after abort',async t=>{
  const first=Promise.withResolvers();
  const {w,calls,input}=await professorDrafts(t,n=>n===1?first.promise:{text:'done'});
  input.value='One';const active=w.sendChat();
  input.value='Two';await w.sendChat();
  w.chatActiveController.abort();
  first.resolve({text:'late'});await active;await next();
  assert.equal(calls.length,1);
  assert.equal(w.chatActiveController,null);
});


test('Professor voluntary interruption is not a retryable failure and preserves a new draft',async t=>{
  for(const partial of [false,true]){
    const first=Promise.withResolvers();
    const {w,calls,input,files}=await professorDrafts(t,()=>first.promise);
    input.value='Submitted fixture';files.push({name:'sent.txt',preview:'fixture'});
    const active=w.sendChat();
    input.value='Unsent draft';const newer={name:'new.txt',preview:'private fixture'};files.push(newer);
    w.chatActiveController.abort();
    if(partial)first.resolve({ok:false,streamed:true,text:'partial fixture',outcome:'PARTIAL_ERROR',stream_error:'STREAM_INTERRUPTED'});
    else first.reject(new Error('Réponse interrompue par le propriétaire'));
    await active;
    assert.equal(calls.length,1);
    assert.equal(input.value,'Unsent draft');assert.deepEqual(files,[newer]);
    assert.match(w.qs('#chatStatus').textContent,/interrompue localement.*résultat serveur non confirmé.*MAX inchangée/);
    assert.equal(w.qs('#chatlog button[data-restore-draft]'),null);
    assert.equal(w.qs('#chatlog [data-outcome="ERROR"]'),null);
  }
});

test('Professor retains the response and warns when history was not saved, including partial replies',async t=>{
  for(const partial of [false,true]){
    const {w,input,calls}=await professorDrafts(t,()=>({text:'Réponse visible',archive_saved:false,response_truncated:partial}));
    input.value='Test local';await w.sendChat();
    assert.equal(calls.length,1);
    assert.match(w.qs('#chatStatus').textContent,/Historique non sauvegardé/);
    assert.match(w.qs('#chatlog').textContent,/Réponse visible/);
    if(partial)assert.match(w.qs('#chatStatus').textContent,/incomplète/);
  }
});
