import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { OBJECTIVE_PANEL_SOURCE } from '../src/pages/objective-panel-runtime.js';

test('removed objective surface performs no hidden reads or layout work, but explicit objective persists', async()=>{
  const requests=[];
  const context=vm.createContext({
    document:{getElementById:()=>null},
    localStorage:{getItem(){assert.fail('retired layout must not be read');}},
    window:{},
    conversationId:'conversation-alpha',
    AbortController, setTimeout, clearTimeout,
    setInterval(){assert.fail('retired objective must not poll');},
    fetch:async(url,options)=>{
      requests.push({url,method:options.method,body:JSON.parse(options.body)});
      return {ok:true,json:async()=>({ok:true,plan:{id:'local-fixture-plan',conversation_id:requests.at(-1).body.conversation_id,steps:[]}})};
    }
  });
  vm.runInContext(OBJECTIVE_PANEL_SOURCE,context);
  await vm.runInContext('readObjective()',context);
  vm.runInContext('switchObjectiveChat()',context);
  vm.runInContext("maybeTrackObjective('Bonjour, comment vas-tu ?')",context);
  await vm.runInContext('objectiveTail',context);
  assert.deepEqual(requests,[]);
  vm.runInContext("maybeTrackObjective('Objectif : vérifier la compilation')",context);
  assert.equal(await vm.runInContext('objectiveTail',context),true);
  assert.deepEqual(requests,[{url:'/api/chat/objective',method:'POST',body:{text:'Objectif : vérifier la compilation',conversation_id:'conversation-alpha'}}]);
  context.conversationId='conversation-beta';
  vm.runInContext('switchObjectiveChat()',context);
  await vm.runInContext('readObjective()',context);
  assert.equal(requests.length,1);
});
