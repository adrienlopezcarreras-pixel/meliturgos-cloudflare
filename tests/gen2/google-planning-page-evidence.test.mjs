import test from 'node:test';
import assert from 'node:assert/strict';
import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { registerGoogleWorkspaceCapabilities } from '../../src/capabilities/google-workspace-capabilities.js';

const cases = [
  ['calendar.events.read', {}, 'google.calendar.read', 'events', 'CALENDAR_READ_FAILED', '/events?'],
  ['tasks.tasklists.read', {}, 'google.tasks.read', 'tasklists', 'TASKLISTS_READ_FAILED', '/users/@me/lists?'],
  ['tasks.tasks.read', { tasklist_id: 'list-1' }, 'google.tasks.read', 'tasks', 'TASKS_READ_FAILED', '/lists/list-1/tasks?'],
];

function fixture(body, marker) {
  const bus = new CapabilityBus();
  registerGoogleWorkspaceCapabilities(bus, {
    resolveAccessToken: async () => 'fixture-token',
    fetchImpl: async url => new Response(JSON.stringify(String(url).includes(marker) ? body : { id: 'health' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }),
  });
  return bus;
}

test('planning reads reject malformed Google collections', async () => {
  for (const [id, input, permission, , code, marker] of cases) {
    for (const body of [null, [], { items: null }, { items: {} }, { items: [null] }, { items: [{ id: '' }] }, { nextPageToken: 42 }]) {
      await assert.rejects(() => fixture(body, marker).execute(id, input, { owner: 'adrien', permissions: [permission] }),
        { code: code + '_INVALID_RESPONSE' });
    }
  }
});

test('planning reads report bounded pages without misclassifying valid empty collections', async () => {
  for (const [id, input, permission, key, , marker] of cases) {
    for (const [body, count, hasMore] of [
      [{}, 0, false],
      [{ items: [] }, 0, false],
      [{ items: [{ id: 'item-1' }] }, 1, false],
      [{ items: [{ id: 'item-1' }], nextPageToken: 'next' }, 1, true],
      [{ items: [{ id: 'item-1' }, { id: 'item-2' }] }, 1, true],
    ]) {
      const result = await fixture(body, marker).execute(id, { ...input, limit: 1 }, { owner: 'adrien', permissions: [permission] });
      assert.equal(result[key].length, count);
      assert.equal(result.count, count);
      assert.equal(result.has_more, hasMore);
    }
  }
});
