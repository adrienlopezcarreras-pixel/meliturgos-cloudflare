import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NORMAL_RUNTIME_SOURCE } from '../src/pages/mvp-runtime.js';
import { hasNormalChatTransport } from '../scripts/verify-normal-chat-wiring.mjs';

test('release checks the served queue and POST call independently of builder formatting',()=>{
  assert.equal(hasNormalChatTransport(NORMAL_RUNTIME_SOURCE),true);
  const compiled=NORMAL_RUNTIME_SOURCE.replace("fetch('/api/chat',", 'fetch( "/api/chat" ,').replace("method: 'POST'",'method:"POST"');
  assert.ok(!compiled.includes("fetch('/api/chat'"));
  assert.equal(hasNormalChatTransport(compiled),true);
  const release=readFileSync(new URL('../scripts/release-autonomy-deep-proof.sh',import.meta.url),'utf8');
  assert.match(release,/if\(!hasNormalChatTransport\(runtime\)\) throw new Error\('PRODUCTION_NORMAL_RUNTIME_CHAT_WIRING_MISSING'\)/);
});
test('a comment, a disconnected helper, a different endpoint or a non-POST request never prove the chat',()=>{
  for(const [before,after] of [
    ["'/api/chat'", "'/api/chat/history'"],
    ['await melChatFetch(', 'await missing('],
    ['await fetch(', 'await other.fetch('],
    ["method: 'POST'", "method: 'GET'"],
    ["method: 'POST'", "method: 'POST', ...other"],
    ['body: JSON.stringify({ ...payload, stream: true })','body: null'],
    ['stream: true','stream: false'],
    ['async function melChatFetch','async function unusedChatTransport'],
  ]){
    const changed=NORMAL_RUNTIME_SOURCE.replace(before,after);
    assert.notEqual(changed,NORMAL_RUNTIME_SOURCE,before);
    assert.equal(hasNormalChatTransport(changed+"\n// fetch('/api/chat', {method:'POST'})\n"),false,before);
  }
  assert.equal(hasNormalChatTransport('invalid JavaScript {'+NORMAL_RUNTIME_SOURCE),false);
  assert.equal(hasNormalChatTransport("const sample = \"fetch('/api/chat', {method:'POST'})\""),false);
});
