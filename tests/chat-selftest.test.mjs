import test from 'node:test';
import assert from 'node:assert/strict';
import { runChatSelftest, CHAT_SELFTEST_CASES } from '../src/diagnostics/chat-selftest.js';
import { isReleaseSmokeRequest } from '../src/core/security.js';

const ndjson = events => new Response(events.map(e => JSON.stringify(e)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
const request = new Request('https://mel.test/api/internal/chat-selftest', { method: 'POST' });

test('self-test calls the real chat as the owner, streaming, and measures each case', async () => {
  const calls = [];
  const handleChat = async req => {
    const body = await req.json();
    calls.push({ auth: req.headers.get('authorization'), stream: body.stream, chars: body.text.length });
    const answer = body.text.includes('ORCHIDEE') ? 'Le code est ORCHIDEE-7342.' : body.text.includes('5 étapes') ? '1. a\n2. b\n3. c\n4. d\n5. e' : 'Je suis MEL.';
    return ndjson([{ type: 'start', model: 'm' }, { type: 'delta', text: answer.slice(0, 5) }, { type: 'delta', text: answer.slice(5) }, { type: 'done', model: 'm', archived: true }]);
  };
  const res = await runChatSelftest({ request, env: { MELITURGOS_PASSWORD: 'pw' }, handleChat });
  const body = await res.json();
  assert.equal(body.ok, true, JSON.stringify(body));
  assert.deepEqual(body.results.map(r => r.case), ['short', 'plan', 'big', 'huge']);
  assert.ok(CHAT_SELFTEST_CASES.includes('capabilities'), 'self-knowledge case available on demand');
  assert.ok(calls.every(c => c.auth === 'Bearer pw' && c.stream === true));
  const big = body.results.find(r => r.case === 'big');
  assert.ok(big.prompt_chars > 38000 && big.understood && big.streamed && big.archived && big.deltas === 2);
  assert.ok(body.results.find(r => r.case === 'huge').prompt_chars > 90000);
});

test('a reply that misses the buried fact is reported as not understood', async () => {
  const handleChat = async () => Response.json({ ok: true, text: 'Je ne sais pas.' });
  const body = await (await runChatSelftest({ request, env: { MELITURGOS_PASSWORD: 'pw' }, handleChat, cases: ['big'] })).json();
  assert.equal(body.ok, false);
  assert.equal(body.results[0].understood, false);
  assert.equal(body.results[0].streamed, false);
});

test('the self-test route accepts only the per-deployment proof key', () => {
  const env = { MEL_PARALLEL_PROOF_TOKEN: 't'.repeat(40) };
  const make = headers => new Request('https://mel.test/api/internal/chat-selftest', { method: 'POST', headers });
  assert.equal(isReleaseSmokeRequest(make({ 'x-mel-release-smoke': '1', 'x-mel-parallel-proof': 't'.repeat(40) }), env), true);
  assert.equal(isReleaseSmokeRequest(make({ 'x-mel-release-smoke': '1', 'x-mel-parallel-proof': 'x'.repeat(40) }), env), false);
  assert.equal(isReleaseSmokeRequest(make({}), env), false);
});

test('self-knowledge case fails when MEL denies her real tools or asks for keys she does not need', async () => {
  const run = async reply => {
    const handleChat = async () => new Response([JSON.stringify({ type: 'delta', text: reply }), JSON.stringify({ type: 'done', model: 'm', archived: true })].join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    const request = new Request('https://mel.test/api/internal/chat-selftest', { method: 'POST' });
    return (await (await runChatSelftest({ request, env: { MELITURGOS_PASSWORD: 'pw' }, handleChat, cases: ['capabilities'] })).json()).results[0];
  };
  const good = await run('Je recherche sur le web, je pilote ton PC Windows via Companion, je mets à jour la MINI et le téléphone, MEL WORK tourne toutes les 6 heures.');
  assert.equal(good.ok, true);
  const bad = await run('Je n’ai aucun accès réseau ; il me faut SEARCH_API_KEY et COMPANION_TOKEN pour ton PC.');
  assert.equal(bad.ok, false);
  assert.ok(bad.wrong_claim);
});

test('live self-test preserves an allowlisted provider reason without upstream text',async()=>{
 const handleChat=async()=>Response.json({code:'CHAT_INFERENCE_FAILED',detail:'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED:9320/9000 PRIVATE_PROVIDER_BODY'},{status:503});
 const body=await(await runChatSelftest({request,env:{MELITURGOS_PASSWORD:'pw'},handleChat,cases:['plan']})).json();
 assert.equal(body.ok,false);assert.equal(body.results[0].provider_error,'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED');
 assert.equal(JSON.stringify(body).includes('PRIVATE_PROVIDER_BODY'),false);assert.equal(body.ai_budget.available,false);
});

test('chat budget diagnostic is a bounded read of estimated usage, never a mutation or billing proof',async()=>{
 const {readChatBudgetEvidence}=await import('../src/diagnostics/chat-selftest.js');let queried=false;
 const env={DB:{prepare(sql){assert.equal(sql,'SELECT neurons,calls,refused FROM mel_ai_neuron_budget WHERE day=?');return {bind(day){assert.equal(day,'2026-10-25');queried=true;return {first:async()=>({neurons:9320,calls:40,refused:6})};}};}}};
 const result=await readChatBudgetEvidence(env,{now:Date.parse('2026-10-25T12:00:00Z')});
 assert.equal(queried,true);assert.equal(result.exhausted,true);assert.equal(result.cap,9000);assert.equal(result.neurons,9320);
 assert.equal(result.reset_at,'2026-10-26T00:00:00.000Z');assert.equal(result.billing_verified,false);
 assert.equal(result.source,'MEL_ESTIMATED_NEURON_COUNTER');
 const unavailable=await readChatBudgetEvidence({DB:{prepare(){throw Error('PRIVATE_CONNECTION');}}});
 assert.equal(unavailable.available,false);assert.equal(JSON.stringify(unavailable).includes('PRIVATE_CONNECTION'),false);
});

test('photo self-test requires actual media metadata and distinguishes unavailable synthesis',async()=>{
 const run=async (media,entity='Q146')=>(await(await runChatSelftest({request,env:{MELITURGOS_PASSWORD:'pw'},cases:['photo'],handleChat:async()=>Response.json({ok:true,text:'Voici une photo.',media,tool_results:[{capability:'web.images.search',status:'SUCCEEDED',result:{subject_resolution:{entity}}}],model:'deterministic-media-evidence',analysis_available:false})})).json());
 const success=await run([{type:'image',url:'https://upload.wikimedia.org/fixture.jpg'}]);
 assert.equal(success.ok,true);assert.equal(success.results[0].media_counts.image,1);assert.equal(success.results[0].analysis_available,false);
 assert.equal((await run([{type:'image',url:'https://upload.wikimedia.org/bird.jpg'}],'Q999')).ok,false,'another subject is not success');
 assert.equal((await run([])).ok,false,'text claiming a photo is not a retrieved image');
});

test('self-test reads the actual completion envelope used by tool responses',async()=>{
 const response=await runChatSelftest({request,env:{MELITURGOS_PASSWORD:'pw'},cases:['photo'],handleChat:async()=>ndjson([{type:'done',result:{ok:true,text:'Voici la photo.',tool_results:[{capability:'web.images.search',status:'SUCCEEDED',result:{subject_resolution:{entity:'Q146'}}}],model:'evidence',archive_saved:true,media:[{type:'image',url:'https://upload.wikimedia.org/fixture.jpg'}],analysis_available:false}}])});
 const result=(await response.json()).results[0];assert.equal(result.ok,true);assert.equal(result.model,'evidence');assert.equal(result.archived,true);assert.equal(result.media_counts.image,1);
});

test('echoed search receipts, unfinished streams and truncated answers never count as a working turn',async()=>{
  for (const events of [
    [{type:'delta',text:'Question sur PC Windows'}, {type:'done',model:'deterministic-capability-receipt',archived:true}],
    [{type:'delta',text:'Je peux utiliser ton PC Windows'}],
    [{type:'delta',text:'Je peux utiliser ton PC Windows'}, {type:'done',truncated:true,archived:true}],
    [{type:'delta',text:'Companion et ton PC Windows'}, {type:'done',truncated:true,result:{ok:true}}],
    [{type:'delta',text:'Companion et ton PC Windows'}, {type:'error'}, {type:'done',result:{ok:true}}],
  ]) {
    const response=await runChatSelftest({request,env:{MELITURGOS_PASSWORD:'pw'},cases:['capabilities'],handleChat:async()=>ndjson(events)});
    assert.equal((await response.json()).ok,false);
  }
});

test('the short case rejects a catalogue that happens to contain the name MEL',async()=>{
  for (const text of ['Je suis MEL. Voici mes capacités.', 'MEL '+ 'outil '.repeat(400)]) {
    const response=await runChatSelftest({request,env:{MELITURGOS_PASSWORD:'pw'},cases:['short'],handleChat:async()=>Response.json({ok:true,text})});
    assert.equal((await response.json()).ok,false);
  }
});
