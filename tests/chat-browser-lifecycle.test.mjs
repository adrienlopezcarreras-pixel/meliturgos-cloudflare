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
