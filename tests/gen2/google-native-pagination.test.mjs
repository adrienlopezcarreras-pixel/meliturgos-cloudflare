import test from 'node:test';
import assert from 'node:assert/strict';
import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { registerGoogleWorkspaceCapabilities } from '../../src/capabilities/google-workspace-capabilities.js';
const cases = [
  ['gmail.messages.search',{query:'budget'},'google.gmail.read','messages','/messages?', 'GMAIL_SEARCH_FAILED'],
  ['calendar.events.read',{},'google.calendar.read','events','/events?', 'CALENDAR_READ_FAILED'],
  ['tasks.tasklists.read',{},'google.tasks.read','tasklists','/users/@me/lists?', 'TASKLISTS_READ_FAILED'],
  ['tasks.tasks.read',{tasklist_id:'list-1'},'google.tasks.read','tasks','/lists/list-1/tasks?', 'TASKS_READ_FAILED'],
];
function fixture(marker, key, failContinuation=false) {
  const calls=[];
  let fallback=0;
  const bus=new CapabilityBus();
  registerGoogleWorkspaceCapabilities(bus,{
    resolveAccessToken:async()=> 'fixture-token',
    fetchImpl:async url=>{
      const value=String(url);
      if(!value.includes(marker)) return Response.json({id:'metadata',payload:{headers:[]}});
      const params=new URL(value).searchParams;
      if(marker==='/users/@me/lists?' && params.get('maxResults')==='1' && !params.has('pageToken')) return Response.json({items:[]});
      const cursor=params.get('pageToken');
      calls.push(cursor);
      if(cursor && failContinuation) return new Response(null,{status:503});
      return Response.json({[key==='messages'?'messages':'items']: [{id:cursor?'second':'first'}],
        ...(cursor?{}:{nextPageToken:'opaque+/= token'})});
    },
    pipedreamRuntime:{proxy:async()=>{fallback++;return {body:{items:[],messages:[]}};}},
  });
  return {bus,calls,fallback:()=>fallback};
}
test('native Google reads expose and forward exact provider continuation tokens', async()=>{
  for(const [id,input,permission,key,marker] of cases){
    const f=fixture(marker,key), ctx={owner:'adrien',permissions:[permission]};
    const first=await f.bus.execute(id,{...input,limit:2},ctx);
    assert.equal(first.next_page_token,'opaque+/= token');
    assert.equal(first.has_more,true);
    const second=await f.bus.execute(id,{...input,limit:2,page_token:first.next_page_token},ctx);
    assert.equal(second[key][0].id,'second');
    assert.equal(second.next_page_token,'');
    assert.equal(second.has_more,false);
    assert.deepEqual(f.calls,[null,'opaque+/= token']);
    assert.equal(f.fallback(),0);
  }
});
test('native continuation errors never switch to Pipedream',async()=>{
  for(const [id,input,permission,key,marker,code] of cases){
    const f=fixture(marker,key,true);
    await assert.rejects(()=>f.bus.execute(id,{...input,page_token:'opaque'},{owner:'adrien',permissions:[permission]}),{code});
    assert.equal(f.fallback(),0);
  }
});
