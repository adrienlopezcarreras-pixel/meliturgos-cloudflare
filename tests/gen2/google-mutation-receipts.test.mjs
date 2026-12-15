import test from 'node:test';
import assert from 'node:assert/strict';
import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { registerGoogleWorkspaceCapabilities } from '../../src/capabilities/google-workspace-capabilities.js';
const json = body => Response.json(body);
function fixture(body, networkFailure = false) {
  const bus = new CapabilityBus();
  let writes = 0, fallbacks = 0;
  registerGoogleWorkspaceCapabilities(bus, {
    resolveAccessToken: async () => 'fixture',
    fetchImpl: async (url, init = {}) => {
      if ((init.method || 'GET') === 'GET') return json({ id: 'health', items: [] });
      writes++;
      if (networkFailure) throw new TypeError('network lost after dispatch');
      return body === undefined ? new Response(null, {status:204}) : json(body);
    },
    pipedreamRuntime: { async proxy() { fallbacks++; return {body:{id:'fallback'}}; } },
  });
  return {bus, counts:()=>({writes,fallbacks})};
}
const cases = [
  ['gmail.messages.send', {to:['person@example.com'],subject:'Test',body:'Test'}, 'google.gmail.send', 'GMAIL_SEND_FAILED'],
  ['gmail.drafts.create', {to:['person@example.com'],subject:'Test',body:'Test'}, 'google.gmail.draft', 'GMAIL_DRAFT_CREATE_FAILED'],
  ['calendar.events.create', {calendar_id:'primary',summary:'Test',start:'2026-12-16T10:00:00Z',end:'2026-12-16T11:00:00Z'}, 'google.calendar.write', 'CALENDAR_CREATE_FAILED'],
  ['tasks.tasks.create', {tasklist_id:'list',title:'Test'}, 'google.tasks.write', 'TASKS_CREATE_FAILED'],
];
test('Google writes reject missing receipts without asserting success or retry', async () => {
  for (const [id,input,permission,code] of cases) {
    for (const body of [undefined, null, {}, {id:''}]) {
      const f=fixture(body);
      await assert.rejects(()=>f.bus.execute(id,input,{owner:'adrien',permissions:[permission],approvedCapabilities:[id]}),
        {code:code+'_INVALID_RESPONSE',retryable:false,action_may_have_run:true});
      assert.deepEqual(f.counts(),{writes:1,fallbacks:0});
    }
  }
});
test('Google planning does not switch transports after an ambiguous network write', async () => {
  for (const [id,input,permission,code] of cases.slice(2)) {
    const f=fixture({},true);
    await assert.rejects(()=>f.bus.execute(id,input,{owner:'adrien',permissions:[permission],approvedCapabilities:[id]}),
      {code:code+'_NETWORK',retryable:false,action_may_have_run:true});
    assert.deepEqual(f.counts(),{writes:1,fallbacks:0});
  }
});
test('Gmail full read rejects mismatched identity', async () => {
  const f=fixture({});
  await assert.rejects(()=>f.bus.execute('gmail.messages.read',{message_id:'expected'},{owner:'adrien',permissions:['google.gmail.read']}),
    {code:'GMAIL_READ_FAILED_INVALID_RESPONSE',retryable:true,action_may_have_run:false});
});

test('Google writes preserve uncertain HTTP server and timeout outcomes', async () => {
  for (const [id,input,permission,code] of cases) {
    for (const status of [408,500,502,503,504]) {
      const bus = new CapabilityBus();
      let writes=0, fallbacks=0;
      registerGoogleWorkspaceCapabilities(bus, {
        resolveAccessToken: async () => 'fixture',
        fetchImpl: async (url, init={}) => {
          if ((init.method || 'GET') === 'GET') return json({id:'health',items:[]});
          writes++;
          return new Response(null,{status});
        },
        pipedreamRuntime: { async proxy() { fallbacks++; return {body:{id:'fallback'}}; } },
      });
      await assert.rejects(() => bus.execute(id,input,{owner:'adrien',permissions:[permission],approvedCapabilities:[id]}),
        {code,retryable:false,action_may_have_run:true});
      assert.equal(writes,1);
      assert.equal(fallbacks,0);
    }
  }
});
