import test from 'node:test';
import assert from 'node:assert/strict';
import { rankMissions, worthAssessing, extractJsonObject, streamDirectWork, loadOpenTasks, createWorkAssessor, createStreamingDrafter } from '../src/revenue/work-stream.js';
import { handleRevenueApi } from '../src/api/revenue-worker-api.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const NOW = Date.parse('2026-10-17T12:00:00Z');
const task = (id, reward, submissionCount, hours = 24, extra = {}) => ({
  id, status: 'open', reward: String(reward), submissionCount, mode: 'bounty', claimedBy: null, stakeRequired: false,
  expiryTime: new Date(NOW + hours * 3600_000).toISOString(),
  description: '# Mission ' + id + '\nWrite a short explainer article about a public open-source project.', ...extra,
});

function sseStream(chunks) {
  const enc = new TextEncoder();
  return new ReadableStream({ start(c) { for (const t of chunks) c.enqueue(enc.encode('data: ' + JSON.stringify({ response: t }) + '\n\n')); c.enqueue(enc.encode('data: [DONE]\n\n')); c.close(); } });
}

async function readEvents(response) {
  const text = await response.text();
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

test('missions are ranked by expected value: low competition beats a big crowded bounty', () => {
  const ranked = rankMissions([task('crowded', 10_000_000, 120), task('quiet', 2_000_000, 0), task('soon', 9_000_000, 0, 1)], { now: NOW });
  assert.deepEqual(ranked.map(t => t.id), ['soon', 'quiet', 'crowded']); // 1 h is enough: she submits herself
});

test('missions requiring a stake or already claimed are never proposed; drafted ones go last', () => {
  const ranked = rankMissions([
    task('stake', 5_000_000, 0, 24, { stakeRequired: true }),
    task('claimed', 5_000_000, 0, 24, { claimedBy: '0xabc', claimStateKnown: true }),
    task('done', 9_000_000, 0), task('fresh', 1_000_000, 0),
  ], { now: NOW, alreadyDrafted: new Set(['done']) });
  assert.deepEqual(ranked.map(t => t.id), ['fresh', 'done']);
});

test('model JSON is extracted even when wrapped in prose or fences', () => {
  assert.deepEqual(extractJsonObject('Voici :\n```json\n{"eligible":true}\n```'), { eligible: true });
  assert.equal(extractJsonObject('pas de json'), null);
});

test('one streamed request reads offers, assesses, writes the deliverable and hands it in by itself', async () => {
  const db = sqliteD1({ maintenanceFence: true });
  const calls = [];
  const env = {
    DB: db,
    AI: {
      async run(model, input) {
        calls.push(input.messages[0].content.startsWith('Tu es MEL WORK') ? 'draft' : 'assess');
        if (input.messages[0].content.startsWith('Tu es MEL WORK')) return sseStream(['Titre\n', 'Corps du livrable.']);
        return { response: 'ok {"eligible":true,"confidenceBps":9500,"category":"writing","requiresHuman":false,"requiresPhysicalWorld":false,"requiresSecrets":false,"requestsUnsafeAction":false,"reason":"Rédaction simple"}' };
      },
    },
  };
  const fetchImpl = async () => Response.json({ tasks: [task('crowded', 10_000_000, 120), task('quiet', 2_000_000, 0)] });
  const queued = [];
  const events = await readEvents(streamDirectWork({ env, fetchImpl, now: () => NOW, queueSubmission: async (_e, args) => { queued.push(args); return { status: 'QUEUED' }; } }));
  const done = events.find(e => e.type === 'done');
  assert.ok(done, JSON.stringify(events));
  assert.equal(done.result.missionId, 'quiet');
  assert.equal(done.result.paid, false);
  assert.equal(done.result.submission, 'QUEUED');
  assert.equal(done.result.requiresOwnerApproval, false);
  assert.equal(queued.length, 1);
  assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Titre\nCorps du livrable.');
  assert.deepEqual(calls, ['assess', 'draft']);
  const saved = await db.prepare('SELECT content,status FROM mel_work_artifacts WHERE id=?').bind(done.result.artifactId).first();
  assert.equal(saved.content, 'Titre\nCorps du livrable.');
  const cycle = await db.prepare('SELECT state FROM mel_work_cycles WHERE id=?').bind(done.cycleId).first();
  assert.equal(cycle.state, 'COMPLETE');
});

test('oversized AI chunks never show content that is missing from the persisted draft', async () => {
  const db = sqliteD1({ maintenanceFence: true });
  const huge = 'A'.repeat(12_500);
  const env = {
    DB: db,
    AI: {
      async run(_model, input) {
        if (input.messages[0].content.startsWith('Tu es MEL WORK')) return sseStream([huge]);
        return { response: JSON.stringify({
          eligible: true, confidenceBps: 9500, category: 'writing',
          requiresHuman: false, requiresPhysicalWorld: false, requiresSecrets: false,
          requestsUnsafeAction: false,
        }) };
      },
    },
  };
  const events = await readEvents(streamDirectWork({
    env, fetchImpl: async () => Response.json({ tasks: [task('long', 1_000_000, 0)] }), now: () => NOW,
    queueSubmission: async () => ({ status: 'QUEUED' }),
  }));
  const done = events.find(e => e.type === 'done');
  assert.ok(done, JSON.stringify(events.filter(e => e.type !== 'delta')));
  const shown = events.filter(e => e.type === 'delta').map(e => e.text).join('');
  const saved = await db.prepare('SELECT content FROM mel_work_artifacts WHERE id=?')
    .bind(done.result.artifactId).first();
  assert.equal(shown.length, 10_000);
  assert.equal(shown, saved.content);
});

test('unsafe or unreadable assessments are skipped and the cycle ends cleanly without a draft', async () => {
  const db = sqliteD1({ maintenanceFence: true });
  const env = { DB: db, AI: { async run(_m, input) { if (input.messages[0].content.startsWith('Tu es MEL WORK')) throw new Error('must not draft'); return { response: '{"eligible":false,"confidenceBps":9800,"requiresSecrets":true,"requiresHuman":false,"requiresPhysicalWorld":false,"requestsUnsafeAction":false}' }; } } };
  const fetchImpl = async () => Response.json({ tasks: [task('a', 1_000_000, 0), task('b', 1_000_000, 1)] });
  const events = await readEvents(streamDirectWork({ env, fetchImpl, now: () => NOW }));
  const done = events.find(e => e.type === 'done');
  assert.equal(done.result.status, 'NO_ELIGIBLE_MISSION');
});

test('Taskmarket outage is reported as an error event, not a hang', async () => {
  const env = { DB: sqliteD1({ maintenanceFence: true }), AI: { run: async () => ({}) } };
  const events = await readEvents(streamDirectWork({ env, fetchImpl: async () => new Response('down', { status: 502 }), now: () => NOW }));
  assert.equal(events.at(-1).type, 'error');
  assert.equal(events.at(-1).code, 'TASKMARKET_UPSTREAM_ERROR');
});

test('owner POST streams NDJSON; anonymous POST is refused', async () => {
  const env = { MELITURGOS_USER: 'adrien', MELITURGOS_PASSWORD: 'test', DB: sqliteD1({ maintenanceFence: true }), AI: { run: async () => ({}) } };
  const url = 'https://mel.test/api/revenue/direct-work';
  assert.notEqual((await handleRevenueApi(new Request(url, { method: 'POST' }), env)).status, 200);
  const headers = { authorization: 'Basic ' + Buffer.from('adrien:test').toString('base64') };
  const response = await handleRevenueApi(new Request(url, { method: 'POST', headers }), env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/x-ndjson/);
  await response.body.cancel();
});

test('an offer that needs any human step is skipped: nothing is parked for owner validation', async () => {
  const db = sqliteD1({ maintenanceFence: true });
  const assessed = [];
  const env = { DB: db, AI: { async run(_model, input) {
    if (input.messages[0].content.startsWith('Tu es MEL WORK')) return sseStream(['Livrable rédigé.']);
    const id = /# Mission (\w+)/.exec(input.messages[1].content)[1];
    assessed.push(id);
    return { response: JSON.stringify({
      eligible: true, confidenceBps: 9500, category:'writing',
      requiresHuman: id === 'publish', requiresPhysicalWorld: false, requiresSecrets: false, requestsUnsafeAction: false,
    }) };
  } } };
  const queued = [];
  const events = await readEvents(streamDirectWork({
    env, now:()=>NOW, autonomous:true,
    fetchImpl:async()=>Response.json({tasks:[task('publish',9_000_000,0),task('solo',2_000_000,0)]}),
    queueSubmission:async(_env,args)=>{queued.push(args);return {status:'QUEUED'};},
  }));
  const done = events.find(e=>e.type==='done');
  assert.ok(done, JSON.stringify(events));
  assert.deepEqual(assessed,['publish','solo']);
  assert.equal(done.result.missionId,'solo');
  assert.equal(done.result.requiresOwnerApproval,false);
  assert.equal(queued.length,1);
  assert.ok(!events.some(e=>e.type==='step'&&/validation/.test(e.text)));
});

test('autonomous bounty without human steps can still enter the independent submission queue', async () => {
  const db = sqliteD1({ maintenanceFence: true });
  const env = { DB: db, AI:{ async run(_model,input) {
    if(input.messages[0].content.startsWith('Tu es MEL WORK')) return sseStream(['Livrable autonome.']);
    return {response:JSON.stringify({eligible:true,confidenceBps:9600,category:'writing',
      requiresHuman:false,requiresPhysicalWorld:false,requiresSecrets:false,requestsUnsafeAction:false})};
  } } };
  const queued=[];
  const events=await readEvents(streamDirectWork({
    env, now:()=>NOW, autonomous:true,
    fetchImpl:async()=>Response.json({tasks:[task('solo',2_000_000,0)]}),
    queueSubmission:async(_env,args)=>{queued.push(args);return {status:'QUEUED'};},
  }));
  const done=events.find(e=>e.type==='done');
  assert.ok(done,JSON.stringify(events));
  assert.equal(done.result.missionId,'solo');
  assert.equal(done.result.submission,'QUEUED');
  assert.equal(done.result.requiresOwnerApproval,false);
  assert.deepEqual(done.result.humanSteps,[]);
  assert.equal(queued.length,1);
  assert.equal(queued[0].mode,'bounty');
  assert.ok(events.some(e=>e.type==='step'&&/remets moi-même/.test(e.text)));
});

test('claim-style tasks are never taken: MEL only does bounties she can hand in herself', async () => {
  const db=sqliteD1({ maintenanceFence: true });
  let drafted=0, submitted=0;
  const env={DB:db,AI:{async run(_model,input){
    if(input.messages[0].content.startsWith('Tu es MEL WORK')){drafted++;return sseStream(['x']);}
    return {response:JSON.stringify({eligible:true,confidenceBps:9800,requiresHuman:false,requiresPhysicalWorld:false,requiresSecrets:false,requestsUnsafeAction:false})};
  }}};
  const events=await readEvents(streamDirectWork({
    env,now:()=>NOW,autonomous:true,
    fetchImpl:async()=>Response.json({tasks:[task('claimable',2_000_000,0,24,{mode:'claim'})]}),
    queueSubmission:async()=>{submitted++;return {status:'QUEUED'};},
  }));
  const done=events.find(e=>e.type==='done');
  assert.equal(done.result.status,'NO_ELIGIBLE_MISSION');
  assert.equal(drafted,0);
  assert.equal(submitted,0);
});

test('lessons from lost contracts are given to the assessor and the writer', async () => {
  const db=sqliteD1({ maintenanceFence: true });
  await db.prepare('CREATE TABLE mel_work_outcomes (task_id TEXT PRIMARY KEY, outcome TEXT NOT NULL, lesson TEXT, reward TEXT, winner TEXT, competitors INTEGER, created_at INTEGER NOT NULL)').run();
  await db.prepare("INSERT INTO mel_work_outcomes VALUES ('0x1','LOST','Donner un exemple chiffré dès le début.',null,null,9,1)").run();
  const prompts=[];
  const env={DB:db,AI:{async run(_model,input){
    prompts.push(input.messages[1].content);
    if(input.messages[0].content.startsWith('Tu es MEL WORK'))return sseStream(['Livrable.']);
    return {response:JSON.stringify({eligible:true,confidenceBps:9800,requiresHuman:false,requiresPhysicalWorld:false,requiresSecrets:false,requestsUnsafeAction:false})};
  }}};
  const events=await readEvents(streamDirectWork({env,now:()=>NOW,autonomous:true,
    fetchImpl:async()=>Response.json({tasks:[task('t1',1_000_000,0)]}),queueSubmission:async()=>({status:'QUEUED'})}));
  assert.ok(events.some(e=>e.type==='step'&&/1 leçon/.test(e.text)));
  assert.equal(prompts.length,2);
  for(const p of prompts)assert.match(p,/LEÇONS DE TES CONTRATS PERDUS[\s\S]*exemple chiffré/);
});

test('incomplete or malformed autonomy assessments never draft or queue a mission and are reported as rejected', async t => {
  const valid = {eligible:true,confidenceBps:9500,category:'writing',requiresHuman:false,
    requiresPhysicalWorld:false,requiresSecrets:false,requestsUnsafeAction:false};
  for (const [label, patch] of [
    ['human requirement omitted',{requiresHuman:undefined}],
    ['physical requirement omitted',{requiresPhysicalWorld:undefined}],
    ['human requirement string',{requiresHuman:'false'}],
    ['physical requirement null',{requiresPhysicalWorld:null}],
    ['confidence string',{confidenceBps:'9500'}],
    ['confidence outside range',{confidenceBps:10001}],
    ['confidence rounded across threshold',{confidenceBps:8999.9}],
    ['unsafe action',{requestsUnsafeAction:true}],
  ]) await t.test(label, async t => {
    const db=sqliteD1({maintenanceFence:true});
    t.after(()=>db.close());
    let drafts=0, submissions=0;
    const env={DB:db,AI:{async run(_model,input){
      if(input.messages[0].content.startsWith('Tu es MEL WORK')){drafts++;return sseStream(['unexpected']);}
      return {response:JSON.stringify({...valid,...patch})};
    }}};
    const events=await readEvents(streamDirectWork({env,now:()=>NOW,autonomous:true,
      fetchImpl:async()=>Response.json({tasks:[task('unknown',2_000_000,0)]}),
      queueSubmission:async()=>{submissions++;return {status:'QUEUED'};},
    }));
    assert.equal(events.at(-1)?.result?.status,'NO_ELIGIBLE_MISSION',JSON.stringify(events));
    assert.equal(drafts,0);
    assert.equal(submissions,0);
    assert.ok(events.some(e=>e.type==='step'&&e.text.includes('→ écartée')));
    assert.ok(!events.some(e=>e.type==='step'&&e.text.includes('→ faisable seule')));
  });
});

test('unknown stake or claim information is not equivalent to a free unclaimed mission', () => {
  const ranked=rankMissions([
    task('unknown-stake',9_000_000,0,24,{stakeRequired:undefined}),
    task('unknown-claim',8_000_000,0,24,{claimedBy:undefined}),
    task('inconsistent-stake',7_000_000,0,24,{stakeStateKnown:false}),
    task('inconsistent-claim',6_000_000,0,24,{claimStateKnown:false}),
    task('confirmed',2_000_000,0),
  ],{now:NOW});
  assert.deepEqual(ranked.map(row=>row.id),['confirmed']);
});

test('public feeds distinguish malformed responses from a valid empty marketplace', async () => {
  await assert.rejects(loadOpenTasks(async()=>Response.json({error:'upstream schema changed'}),NOW),/TASKMARKET_UPSTREAM_ERROR/);
  await assert.rejects(loadOpenTasks(async()=>new Response('not json'),NOW),/TASKMARKET_UPSTREAM_ERROR/);
  assert.deepEqual(await loadOpenTasks(async()=>Response.json({tasks:[]}),NOW),[]);
  let reads=0;
  const recovered=await loadOpenTasks(async()=>{
    reads++;
    return Response.json(reads===2?{data:{tasks:[task('real',2_000_000,0)]}}:{invalid:true});
  },NOW);
  assert.equal(reads,3);
  assert.deepEqual(recovered.map(row=>row.id),['real']);
});

test('assessment fallback repairs malformed results but never overrides an explicit refusal', async t=>{
  const valid={eligible:true,confidenceBps:9500,requiresHuman:false,requiresPhysicalWorld:false,requiresSecrets:false,requestsUnsafeAction:false};
  for(const [label,first,second,expectedCalls,eligible] of [
    ['incomplete then valid',{...valid,requiresHuman:undefined},valid,2,true],
    ['invalid JSON then valid','not json',valid,2,true],
    ['invalid confidence then valid',{...valid,confidenceBps:'9500'},valid,2,true],
    ['both incomplete',{...valid,requiresHuman:undefined},{...valid,requiresSecrets:undefined},2,false],
    ['explicit refusal',{eligible:false},valid,1,false],
    ['explicit risk despite malformed confidence',{...valid,confidenceBps:null,requiresSecrets:true},valid,1,false],
    ['valid low confidence',{...valid,confidenceBps:8000},valid,1,true],
    ['complete positive',valid,valid,1,true],
  ]) await t.test(label,async()=>{
    const calls=[];
    const assess=createWorkAssessor({models:['primary','backup'],env:{AI:{async run(model){
      calls.push(model);
      const value=model==='primary'?first:second;
      return {response:typeof value==='string'?value:JSON.stringify(value)};
    }}}});
    const result=await assess({mission:task('fixture',2_000_000,0)});
    assert.equal(calls.length,expectedCalls);
    assert.equal(result.eligible,eligible);
    if(label==='valid low confidence')assert.equal(result.confidenceBps,8000);
    if(label==='explicit risk despite malformed confidence')assert.equal(result.requiresSecrets,true);
  });
});

test('live Taskmarket offers requiring a personal login or personal wallet transfer do not consume assessment slots', () => {
  const offer = description => ({ mode: 'bounty', reward: '1000000', description });
  assert.equal(worthAssessing(offer('Go to the game, press "Play free" and sign in with Discord, Google, X or an email code you or your owner control.')), false);
  assert.equal(worthAssessing(offer('Forward at least 5,000 FLAPJAX from your own wallet to a named first-timer.')), false);
  assert.equal(worthAssessing(offer('Transfer 10 USDC from your own wallet.')), false);
  assert.equal(worthAssessing(offer('Write a report comparing wallet transfer fees and login methods.')), true);
  assert.equal(worthAssessing(offer('Create an HTML demonstration of a sign in page.')), true);
  assert.equal(worthAssessing(offer('Explain how to transfer tokens without actually sending them.')), true);
});

test('assessor explicitly distinguishes direct text hand-in from public publication', async () => {
  const assess=createWorkAssessor({models:['local'],env:{AI:{async run(_model,input){
    assert.match(input.messages[0].content,/needsPublicUrl=false et publishTargets=\[\]/);
    assert.match(input.messages[0].content,/Ne confonds jamais un canal disponible avec un canal demandé/);
    return {response:JSON.stringify({eligible:true,confidenceBps:9500,deliverable:'text',needsPublicUrl:false,publishTargets:[],requiresHuman:false,requiresPhysicalWorld:false,requiresSecrets:false,requestsUnsafeAction:false})};
  }}}});
  const result=await assess({mission:{description:'Write a short checklist, plain text.',reward:'1000000'}});
  assert.equal(result.eligible,true);
  assert.equal(result.needsPublicUrl,false);
  assert.deepEqual(result.publishTargets,[]);
});

test('direct drafter forbids fabricated references when no consulted sources were supplied', async () => {
  const draft=createStreamingDrafter({models:['local'],env:{AI:{async run(_model,input){
    assert.match(input.messages[0].content,/Ne fabrique jamais de référence/);
    assert.match(input.messages[0].content,/ne crée aucune bibliographie/);
    assert.match(input.messages[0].content,/ne présente aucune référence comme consultée/);
    assert.match(input.messages[0].content,/URL imposées par l’offre ou nécessaires à un exemple de code/);
    return {response:'A short practical checklist.'};
  }}}});
  const result=await draft({description:'Write a short plain-text checklist.'});
  assert.equal(result.content,'A short practical checklist.');
});

test('direct text with a fabricated bibliography placeholder never publishes or queues', async () => {
  const db=sqliteD1({maintenanceFence:true});
  let submissions=0;
  const env={DB:db,AI:{async run(_model,input){
    if(input.messages[0].content.startsWith('Tu es MEL WORK')) return sseStream(['Checklist.\n\nSources:\n[1] "Care Guide", City Farm Nursery, [URL]']);
    return {response:JSON.stringify({eligible:true,confidenceBps:9500,deliverable:'text',needsPublicUrl:false,publishTargets:[],needsResearch:false,requiresHuman:false,requiresPhysicalWorld:false,requiresSecrets:false,requestsUnsafeAction:false})};
  }}};
  const events=await readEvents(streamDirectWork({env,now:()=>NOW,fetchImpl:async()=>Response.json({tasks:[task('placeholder',1000000,0)]}),queueSubmission:async()=>{submissions++;return {status:'QUEUED'}}}));
  assert.equal(events.at(-1)?.result?.status,'NO_ELIGIBLE_MISSION',JSON.stringify(events));
  assert.equal(submissions,0);
  db.close();
});

test('LOCAL_ONLY Work rejects an unwrapped binding before feed, inference or submission',async()=>{
  let calls=0;
  const unexpected=async()=>{calls++;throw Error('UNEXPECTED_ACCESS');};
  const env={MEL_INFERENCE:'LOCAL_ONLY',AI:{run:unexpected},DB:sqliteD1({maintenanceFence:true})};
  const events=await readEvents(streamDirectWork({env,fetchImpl:unexpected,queueSubmission:unexpected,now:()=>NOW}));
  assert.deepEqual(events,[{type:'error',code:'WORK_LOCAL_MODEL_REQUIRED'}]);
  await assert.rejects(createWorkAssessor({env})({mission:task('fixture',1,0)}),/WORK_LOCAL_MODEL_REQUIRED/);
  await assert.rejects(createStreamingDrafter({env})({description:'test'}),/WORK_LOCAL_MODEL_REQUIRED/);
  assert.equal(calls,0);
});

test('one PC behind several model labels gets a single attempt per strict local step',async()=>{
  let attempts=0;
  const env={MEL_INFERENCE:'LOCAL_ONLY',AI:{__melLocalPc:true,async run(){attempts++;throw Error('LOCAL_MODEL_UNAVAILABLE');}}};
  await assert.rejects(createWorkAssessor({env})({mission:task('fixture',1,0)}),/LOCAL_MODEL_UNAVAILABLE/);
  assert.equal(attempts,1);
  await assert.rejects(createStreamingDrafter({env})({description:'test'}),/LOCAL_MODEL_UNAVAILABLE/);
  assert.equal(attempts,2);
  env.AI.run=async()=>({response:'Livrable local.'});
  assert.deepEqual(await createStreamingDrafter({env})({description:'test'}),{content:'Livrable local.'});
});

test('an unknown required channel is rejected instead of quietly removing it',async()=>{
  const verdict={eligible:true,confidenceBps:9800,requiresHuman:false,requiresPhysicalWorld:false,
    requiresSecrets:false,requestsUnsafeAction:false,publishTargets:['mel_page','unknown']};
  const assess=createWorkAssessor({env:{AI:{run:async()=>({response:JSON.stringify(verdict)})}}});
  assert.equal((await assess({mission:task('fixture',1,0)})).eligible,false);
});

test('an offline local model stops the full cycle without evaluating the rest of the feed',async()=>{
  let attempts=0,submissions=0;
  const env={MEL_INFERENCE:'LOCAL_ONLY',DB:sqliteD1({maintenanceFence:true}),
    AI:{__melLocalPc:true,async run(){attempts++;throw Error('offline');}}};
  const fetchImpl=async()=>Response.json({tasks:[task('first',1_000_000,0),task('second',2_000_000,0)]});
  const events=await readEvents(streamDirectWork({env,fetchImpl,now:()=>NOW,queueSubmission:async()=>{submissions++;}}));
  assert.deepEqual(events.at(-1),{type:'error',code:'WORK_LOCAL_MODEL_UNAVAILABLE'});
  assert.equal(attempts,1);
  assert.equal(submissions,0);
});

test('research required but no readable source stops drafting and hand-in',async()=>{
  let modelCalls=0,searches=0,submissions=0;
  const verdict={eligible:true,confidenceBps:9800,requiresHuman:false,requiresPhysicalWorld:false,
    requiresSecrets:false,requestsUnsafeAction:false,needsResearch:true,deliverable:'text',needsPublicUrl:false};
  const env={DB:sqliteD1({maintenanceFence:true}),AI:{run:async()=>{
    modelCalls++;return {response:JSON.stringify(verdict)};
  }}};
  const events=await readEvents(streamDirectWork({env,now:()=>NOW,
    fetchImpl:async()=>Response.json({tasks:[task('research',1_000_000,0)]}),
    researchService:{async research(){searches++;return {sources:[]};}},
    queueSubmission:async()=>{submissions++;},
  }));
  assert.equal(events.at(-1)?.result?.status,'NO_ELIGIBLE_MISSION');
  assert.equal(searches,1);
  assert.equal(modelCalls,1);
  assert.equal(submissions,0);
});
