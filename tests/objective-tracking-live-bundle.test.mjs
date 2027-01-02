import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { onRequestGet } from '../src/pages/full-interface-v2.js';
import { OBJECTIVE_TRACKING_SOURCE } from '../src/pages/objective-tracking-runtime.js';

test('live Professor bundle does not ship retired objective controls, layout, reads or polling',async()=>{
  const html=await (await onRequestGet()).text();
  assert.ok(html.includes(OBJECTIVE_TRACKING_SOURCE));
  for (const retired of ['objectiveDrag','objectiveLayoutKey','objectiveSaveLayout','objectiveUpdateControls','objectiveAdd','function readObjective(', '/api/chat/objective/step','objectiveKeepInViewport','objectiveVisible','melLastActivityRead'])
    assert.ok(!html.includes(retired),retired);
});

test('headless objective tracking preserves explicit writes and skips queued work after a chat switch',async()=>{
  const requests=[];
  let resolveFirst,resets=0;
  const context=vm.createContext({
    conversationId:'alpha',AbortController,setTimeout,clearTimeout,
    melResetActivity(){resets++},
    fetch:async(url,options)=>{
      const body=JSON.parse(options.body);
      requests.push({url,method:options.method,body});
      if(requests.length===1)await new Promise(resolve=>{resolveFirst=resolve});
      return {ok:true,json:async()=>({ok:true,plan:{id:'fixture',conversation_id:body.conversation_id,steps:[]}})};
    },
  });
  vm.runInContext(OBJECTIVE_TRACKING_SOURCE,context);
  assert.equal(vm.runInContext('typeof objectiveVisible',context),'undefined');
  vm.runInContext("maybeTrackObjective('Bonjour MEL, comment vas-tu ?')",context);
  await vm.runInContext('objectiveTail',context);
  assert.deepEqual(requests,[]);
  vm.runInContext("maybeTrackObjective('Objectif : vérifier la compilation')",context);
  vm.runInContext("maybeTrackObjective('Mission : ne pas soumettre après le changement de chat')",context);
  const old=vm.runInContext('objectiveTail',context);
  await Promise.resolve();
  assert.equal(requests.length,1);
  context.conversationId='beta';
  vm.runInContext('switchObjectiveChat()',context);
  resolveFirst();
  assert.equal(await old,false);
  assert.equal(resets,1);
  assert.equal(requests.length,1);
  vm.runInContext("maybeTrackObjective('Je veux vérifier le nouveau chat')",context);
  assert.equal(await vm.runInContext('objectiveTail',context),true);
  assert.deepEqual(requests.map(row=>[row.method,row.url,row.body.conversation_id]),[
    ['POST','/api/chat/objective','alpha'],['POST','/api/chat/objective','beta']
  ]);
});

test('objective persistence reports success or an uncertain result without retrying',async()=>{
  for(const scenario of ['success','http-error','ambiguous','network-error','timeout']){
    const nodes={};
    const status={insertAdjacentElement(_position,node){nodes[node.id]=node}};
    const document={
      getElementById(id){return id==='chatStatus'?status:nodes[id]||null},
      createElement(){return {setAttribute(name,value){this[name]=value}}},
    };
    let calls=0;
    const context=vm.createContext({
      conversationId:'alpha',document,AbortController,
      setTimeout:scenario==='timeout'?(fn)=>{queueMicrotask(fn);return 1}:setTimeout,
      clearTimeout:scenario==='timeout'?()=>{}:clearTimeout,
      fetch:async(_url,options)=>{
        calls++;
        if(scenario==='timeout')return new Promise((_resolve,reject)=>{
          options.signal.addEventListener('abort',()=>reject(new Error('timeout')));
        });
        if(scenario==='http-error')return {ok:false,json:async()=>({ok:false})};
        if(scenario==='ambiguous')return {ok:true,json:async()=>({ok:true})};
        if(scenario==='network-error')throw new Error('network');
        return {ok:true,json:async()=>({ok:true,plan:{id:'fixture',conversation_id:'alpha',steps:[]}})};
      },
    });
    vm.runInContext(OBJECTIVE_TRACKING_SOURCE,context);
    vm.runInContext("maybeTrackObjective('Objectif : vérifier la compilation')",context);
    const result=await vm.runInContext('objectiveTail',context);
    const feedback=nodes.objectiveSaveStatus;
    assert.ok(feedback,scenario);
    assert.equal(feedback.role,'status');
    assert.equal(feedback['aria-live'],'polite');
    assert.equal(calls,1,scenario);
    assert.equal(result,scenario==='success',scenario);
    assert.match(feedback.textContent,scenario==='success'?/enregistré/i:/non confirmée/i,scenario);
    context.conversationId='beta';
    vm.runInContext('switchObjectiveChat()',context);
    assert.equal(feedback.textContent,'',scenario);
  }
});

test('a later successful objective does not erase an unconfirmed earlier write',async()=>{
  const nodes={};
  const status={insertAdjacentElement(_position,node){nodes[node.id]=node}};
  const document={
    getElementById(id){return id==='chatStatus'?status:nodes[id]||null},
    createElement(){return {setAttribute(){}}},
  };
  let calls=0;
  const context=vm.createContext({
    conversationId:'alpha',document,AbortController,setTimeout,clearTimeout,
    fetch:async()=>{
      calls++;
      return calls===1?{ok:false,json:async()=>({ok:false})}:
        {ok:true,json:async()=>({ok:true,plan:{id:'fixture',conversation_id:'alpha',steps:[]}})};
    },
  });
  vm.runInContext(OBJECTIVE_TRACKING_SOURCE,context);
  vm.runInContext("maybeTrackObjective('Objectif : première demande');maybeTrackObjective('Objectif : deuxième demande')",context);
  assert.equal(await vm.runInContext('objectiveTail',context),true);
  assert.equal(calls,2);
  assert.match(nodes.objectiveSaveStatus.textContent,/enregistré/i);
  assert.match(nodes.objectiveSaveStatus.textContent,/non confirmée/i);
});
