import test from 'node:test';
import assert from 'node:assert/strict';
import { readWorkersAiSse } from '../src/api/chat-stream.js';

for (const initial of [false, true]) {
  test('chat deadline terminates a stuck provider read even when cancel never settles (' + (initial ? 'idle' : 'first') + ')', async () => {
    let calls = 0, cancels = 0, released = 0;
    let visible = '';
    const stream = { getReader: () => ({
      read() {
        calls++;
        if (initial && calls === 1) return Promise.resolve({
          done: false, value: new TextEncoder().encode('data: {"response":"Bonjour"}\n\n'),
        });
        return new Promise(() => {});
      },
      cancel() { cancels++; return new Promise(() => {}); },
      releaseLock() { released++; },
    }) };
    const read = readWorkersAiSse(stream, { onText: text => { visible += text; }, firstMs: 15, idleMs: 15 });
    let watchdog;
    try {
      await assert.rejects(() => Promise.race([read, new Promise((_, reject) => {
        watchdog = setTimeout(() => reject(new Error('PROVIDER_READ_STILL_WAITING')), 400);
      })]), initial ? /STREAM_IDLE_TIMEOUT/ : /STREAM_START_TIMEOUT/);
    } finally { clearTimeout(watchdog); }
    assert.equal(visible, initial ? 'Bonjour' : '');
    assert.equal(cancels, 1);
    assert.equal(released, 1);
  });
}
