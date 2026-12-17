import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryTeacherChannel } from '../src/work/autonomous-work-loop.js';
test('first Teacher publication is new; replay is duplicate and preserves original', async () => {
 const c = new InMemoryTeacherChannel();
 assert.equal((await c.publishRequest({request_id:'a',goal:'original'})).duplicate,false);
 assert.equal((await c.publishRequest({request_id:'a',goal:'changed'})).duplicate,true);
 assert.equal(c.requests.get('a').request.goal,'original');
 assert.equal((await c.publishRequest({request_id:'b'})).duplicate,false);
});