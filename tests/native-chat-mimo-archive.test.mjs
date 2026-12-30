import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createHash } from 'node:crypto';
import { localChatJson } from '../src/api/chat-local-policy.js';
import { assessResponseQuality } from '../src/api/response-quality-audit.js';
import { privateConnectedDataRequest } from '../src/api/connected-data-intent.js';
import { buildMimoChatFeedback, buildMimoGptAdviceFeedback, mimoFeedbackEnabled, persistMimoFeedback } from '../src/learning/mimo-feedback-loop.js';

// Exercise the real two archive blocks with a controlled model transport and
// D1. No Worker bindings, external inference, migration or remote writes.
const source = readFileSync(new URL('../src/api/native-chat.js', import.meta.url), 'utf8');
function section(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + 1);
  assert.ok(i >= 0 && j > i, start);
  return source.slice(i, j);
}
const evidence = readFileSync(new URL('../src/api/native-chat-evidence.js', import.meta.url), 'utf8');
const code = [
  section('function queueMimoFeedback(', 'export async function handleNativeChat'),
  evidence.match(/function responseAdmitsUncertainty\([^)]*\) \{[\s\S]*?\n\}/)[0],
  section('  const clientMessageId = ', '  if (service && clientMessageId)'),
  section('  const captureMimoChat = ', '  // Long answers stream'),
  'return (async () => {',
  section('  if (plainChatMayStream({', '  if (pcWithoutBinding) return chatResult'),
  section('\n  let archiveSaved = false;', '  return chatResult({\n    ok: true,\n    text: responseText,'),
  'return {archiveSaved, mimoFeedback, responseText}; })();',
].join('\n');

const prompt = 'Lis mes messages PRIVE_54321';
const answer = 'Je ne sais pas REPONSE_98765';
const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
function run({ mode = 'json', output = answer, meta = {}, flags = {}, env = {}, wait, write, archive, ids, advice = [] } = {}) {
  const events = [], tasks = [], receipts = [];
  const service = { async archiveMessage(row) {
    events.push(row);
    return archive ? archive(row) : { id: row.role + '-uuid', conversationId: 'conv' };
  } };
  const DB = { prepare(sql) {
    assert.match(sql, /INSERT OR IGNORE INTO mentor_lessons/);
    return { bind(...args) { return { async run() {
      receipts.push(JSON.parse(args[5]));
      return write ? write() : { meta:{changes:1} };
    } }; } };
  } };
  const ctx = { tasks, waitUntil(task) { this.tasks.push(task); } };
  const bindings = {
    env:{ MEL_LORA_TRAINING_PROFILE:'mimo', MELITURGOS_USER:'owner', DB, ...env },
    options:wait ?? {ctx}, service, assessResponseQuality, privateConnectedDataRequest,
    buildMimoChatFeedback, buildMimoGptAdviceFeedback, mimoFeedbackEnabled,
    persistMimoFeedback:(e, r) => persistMimoFeedback(e, r, { initialize:async () => {} }),
    createChatGPTConsultationService:() => ({archiveAnswered:async () => advice}),
    body:{stream:mode === 'stream', ...ids}, conversationId:'conv', deviceId:null,
    professorRoute:null, userMetadata:{}, userProvenance:'chat', melReplyOutcome:() => 'TEST',
    releaseSmoke:false, approvalReplay:false, text:prompt, activeTaskText:prompt,
    conversationFocus:{}, codeAccess:null, developmentQueued:null, recent:[], toolResults:[],
    negativeFeedbackRecovery:null, voiceReply:false, parallel:false, personalProfileIntent:false,
    localRequired:mode !== 'normal', localAnalysis:false, sourceOnly:true, activeAdapter:null,
    requireLora:false, hasBinding:true, pcWithoutBinding:false, messages:[], chatDeadlineAt:0,
    isToolProtocolExampleRequest:() => false, professorCodeChat:false, memoryWrite:{},
    cognitiveMemory:null, allowLocalBrain:false, plainChatMayStream:({stream}) => stream,
    localChatJson, streamChatResponse:({archive}) => new Response(new ReadableStream({
      async start(controller) {
        const archived = await archive(output, meta).catch(() => false);
        const rows = [{type:'delta',text:output}, {type:'done',archived,truncated:meta.truncated}];
        controller.enqueue(new TextEncoder().encode(rows.map(r => JSON.stringify(r)).join('\n')));
        controller.close();
      },
    })),
    responseText:output, ai:{}, capabilitiesUsed:[], responseMedia:{}, chatLoraReceipt:() => ({}),
    effectiveQualityAssessment:{ok:true,issues:[]}, evidenceAlignedResponseText:output, mimoCostReport:null,
    ...flags,
  };
  const result = compileFunction(code, Object.keys(bindings))(...Object.values(bindings));
  return {result, events, receipts, tasks};
}

for (const mode of ['json','stream','normal']) {
  test(mode + ' archives once, then schedules one private incident without waiting for D1', {timeout:2000}, async () => {
    const gate = Promise.withResolvers();
    const id = 'a'.repeat(80);
    const {result, events, receipts, tasks} = run({mode, ids:{client_message_id:' !'+id+'x', request_id:'UNARCHIVED'}, write:() => gate.promise});
    try {
      const response = await result;
      if (mode === 'json') assert.equal((await response.json()).archive_saved, true);
      if (mode === 'stream') assert.match(await response.text(), /"archived":true/);
      if (mode === 'normal') assert.deepEqual(response.mimoFeedback, {status:'MIMO_FEEDBACK_PENDING',recorded:false});
      assert.deepEqual(events.map(e => [e.role,e.metadata.client_message_id]), [['user',id],['assistant',id]]);
      assert.equal(tasks.length, 1);
    } finally { gate.resolve({meta:{changes:1}}); }
    await Promise.all(tasks);
    assert.equal(receipts.length, 1);
    const [receipt] = receipts;
    assert.deepEqual(receipt.source_ref, {conversation_id:'conv',request_id:id});
    assert.deepEqual(receipt.fingerprints, {input_sha256:digest(prompt),response_sha256:digest(answer)});
    assert.equal(receipt.private_data, true);
    assert.equal(receipt.training_authorized, false);
    assert.ok(receipt.reasons.includes('MODEL_UNCERTAIN'));
    assert.doesNotMatch(JSON.stringify(receipt), /PRIVE_|REPONSE_|UNARCHIVED/);
  });
}

test('stream quality, truncation and errors use only fixed codes and archived UUID', async () => {
  const f = run({output:prompt, meta:{truncated:true,error:'ERROR_PRIVATE'}, ids:{request_id:'UNARCHIVED'}});
  assert.equal((await (await f.result).json()).response_truncated, true);
  await Promise.all(f.tasks);
  const [r] = f.receipts;
  assert.equal(r.source_ref.request_id, 'user-uuid');
  for (const reason of ['ECHOED_USER_TEXT','RESPONSE_TRUNCATED','MODEL_UNAVAILABLE']) assert.ok(r.reasons.includes(reason));
  assert.doesNotMatch(JSON.stringify(r), /ERROR_PRIVATE|UNARCHIVED|PRIVE_/);
});

test('disabled, replayed, healthy and unarchived turns never schedule feedback', async () => {
  for (const options of [{flags:{releaseSmoke:true}}, {flags:{approvalReplay:true}},
    {env:{MEL_LORA_TRAINING_PROFILE:'other'}}, {env:{MEL_MIMO_FEEDBACK_CAPTURE:'false'}},
    {env:{MEL_RUNTIME_ENV:'PREVIEW'}}, {output:'La réponse est 42.'}, {flags:{service:null}},
    {archive:() => ({id:'user',conflict:true})},
    {archive:row => { if (row.role === 'assistant') throw Error('archive'); return {id:'user'}; }},
  ]) {
    const f = run(options);
    const reply = await (await f.result).json();
    if (options.archive || options.flags?.service === null) assert.equal(reply.archive_saved, false);
    assert.equal(f.tasks.length, 0);
    assert.equal(f.receipts.length, 0);
  }
});

test('failed storage and missing or closed waitUntil do not lose the local response', async () => {
  for (const wait of [{}, {waitUntil(){ throw Error('closed'); }}]) {
    const f = run({wait, write:() => { throw Error('D1_PRIVATE'); }, ids:{message_id:'abc !12'}});
    assert.equal((await (await f.result).json()).text, answer);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.receipts[0].source_ref.request_id, 'abc12');
  }
});

test('a pending GPT advice receipt cannot delay its delivery or leak text', {timeout:2000}, async () => {
  const gate = Promise.withResolvers(), pending = [];
  const f = run({mode:'normal', output:'OK', advice:[{id:'item',text:'AVIS_PRIVE'}],
    wait:{waitUntil:task => pending.push(task)}, write:() => gate.promise});
  try { assert.equal((await f.result).responseText, 'OK\n\nAVIS_PRIVE'); }
  finally { gate.resolve({meta:{changes:1}}); }
  await Promise.all(pending);
  assert.equal(pending.length, 1);
  assert.equal(f.receipts[0].source, 'GPT_ADVICE');
  assert.doesNotMatch(JSON.stringify(f.receipts), /AVIS_PRIVE/);
});
