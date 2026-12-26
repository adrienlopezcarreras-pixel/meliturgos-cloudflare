import test from 'node:test';
import assert from 'node:assert/strict';
import { admitContext, MAX3_MODEL, MAX3_CONTEXT_BYTES, fitsCoderPrompt } from '../../src/max3/context-budget.js';
import { analyzeFailure, decideNextStep } from '../../src/max3/repair-loop.js';
import { runMax3Mission } from '../../src/max3/orchestrator.js';
import { buildMissionReport } from '../../src/max3/mission-report.js';

const mission = { id: 'job-1', goal: 'Corriger la fonction add', files: ['src/add.js'], successCriteria: ['npm test OK'] };

function fakes(script, extra = {}) {
  const log = { prompts: [], journal: [], reverts: 0, saved: [], commits: 0, models: [] };
  let call = 0;
  const deps = {
    readFiles: async () => [{ path: 'src/add.js', content: 'export const add = (a, b) => a - b;' }],
    generate: async ({ model, content }) => { log.models.push(model); log.prompts.push(content); return script[Math.min(call++, script.length - 1)].proposal; },
    apply: async () => ({ changedPaths: ['src/add.js'] }),
    revert: async () => { log.reverts++; },
    runTests: async () => ({ ok: script[Math.min(call - 1, script.length - 1)].ok, output: script[Math.min(call - 1, script.length - 1)].output || '' }),
    commit: async () => { log.commits++; return { sha: 'a'.repeat(40), paths: ['src/add.js'] }; },
    journal: async (state, detail) => { log.journal.push([state, detail]); },
    saveCheckpoint: async cp => { log.saved.push(structuredClone(cp)); },
    ownerStopped: async () => false,
    ...extra,
  };
  return { deps, log };
}

test('context admission counts real bytes, keeps a focused excerpt and never silently cuts', () => {
  const big = Array.from({ length: 400 }, (_, i) => `const line${i} = ${i};`).join('\n');
  const admitted = admitContext({ instruction: 'Corrige', files: [{ path: 'a.js', content: big, focusLine: 200 }, { path: 'b.js', content: big }], budgetBytes: 3000 });
  assert.equal(admitted.model, MAX3_MODEL);
  assert.ok(admitted.total_bytes <= 3000);
  assert.equal(admitted.manifest[0].mode, 'excerpt');
  assert.ok(admitted.manifest[0].lines[0] <= 201 && admitted.manifest[0].lines[1] >= 201);
  assert.equal(admitted.manifest[1].mode, 'omitted');
  assert.equal(admitted.complete, false);
  assert.throws(() => admitContext({ instruction: 'x'.repeat(5000), files: [], budgetBytes: 3000 }), { code: 'MAX3_CONTEXT_TOO_LARGE' });
});

test('a focused excerpt or truncated diagnostic never claims a complete context', () => {
  const big=Array.from({length:400},(_,i)=>'const line'+i+' = '+i+';').join('\n');
  const onlyExcerpt=admitContext({instruction:'Corrige',files:[{path:'a.js',content:big,focusLine:200}],budgetBytes:3000});
  assert.equal(onlyExcerpt.manifest[0].mode,'excerpt');
  assert.equal(onlyExcerpt.complete,false);
  const clipped=admitContext({instruction:'Corrige',files:[{path:'a.js',content:'const a=1;'}],errors:'x'.repeat(5000),budgetBytes:3000});
  assert.equal(clipped.manifest[0].truncated,true);
  assert.equal(clipped.complete,false);
  const full=admitContext({instruction:'Corrige',files:[{path:'a.js',content:'const a=1;'}],errors:'Error'});
  assert.equal(full.complete,true);
});

test('failures are classified and a strategy is never repeated against the same failure', () => {
  assert.equal(analyzeFailure('SyntaxError: Unexpected token }').kind, 'SYNTAX');
  assert.equal(analyzeFailure('Error [ERR_MODULE_NOT_FOUND]').kind, 'MISSING_MODULE');
  assert.equal(analyzeFailure('not ok 1 - x\nAssertionError').kind, 'ASSERTION');
  assert.equal(analyzeFailure('', ).kind, 'EMPTY_PROPOSAL');
  const a = analyzeFailure('AssertionError 12.5ms /tmp/abc/x'), b = analyzeFailure('AssertionError 99ms /tmp/zzz/x');
  assert.equal(a.fingerprint, b.fingerprint);
  const first = decideNextStep({ history: [], current: { strategy: 'MINIMAL_EDIT' }, failure: a });
  const second = decideNextStep({ history: [{ strategy: 'MINIMAL_EDIT', fingerprint: a.fingerprint }], current: { strategy: first.strategy }, failure: a });
  assert.notEqual(second.strategy, 'MINIMAL_EDIT');
  assert.equal(decideNextStep({ history: [], current: { strategy: 'X' }, failure: analyzeFailure('outside the allowed path scope') }).action, 'ESCALATE_OWNER');
  assert.equal(decideNextStep({ history: [{}, {}, {}], current: { strategy: 'X' }, failure: a, maxAttempts: 4 }).reason, 'ATTEMPT_BUDGET_EXHAUSTED');
  assert.equal(decideNextStep({ history: [], failure: a, ownerStopped: true }).action, 'STOP');
});

test('a failing attempt is reverted, corrected autonomously and committed only after green tests', async () => {
  const { deps, log } = fakes([
    { proposal: 'export const add = (a, b) => a * b;', ok: false, output: 'not ok 1\nAssertionError: 6 !== 5' },
    { proposal: 'export const add = (a, b) => a + b;', ok: true },
  ]);
  const result = await runMax3Mission({ mission, deps, simulated: true });
  assert.equal(result.outcome, 'COMMITTED');
  assert.equal(log.reverts, 1);
  assert.equal(log.commits, 1);
  assert.deepEqual([...new Set(log.models)], [MAX3_MODEL]);
  assert.match(log.prompts[1], /AssertionError/);
  assert.ok(log.journal.some(([state]) => state === 'REPAIRING'));
  assert.equal(result.report.done, false);
  assert.equal(result.report.qualification, 'SIMULATED_NOT_QUALIFYING');
  assert.equal(result.report.verification.ci, 'NOT_VERIFIED');
  assert.equal(result.report.attempts.length, 2);
});

test('a malformed test verdict cannot authorize a commit or another attempt', async () => {
  for (const verdict of [1, 'true', 'false', {}, [], null, undefined]) {
    const {deps,log}=fakes([{proposal:'scoped edit',ok:verdict}]);
    const result=await runMax3Mission({mission,deps});
    assert.equal(result.outcome,'BLOCKED');
    assert.equal(result.waitingOn,'MAX3_TEST_RECEIPT_INVALID');
    assert.equal(log.commits,0);
    assert.equal(log.reverts,0);
    assert.equal(log.prompts.length,1);
    assert.equal(result.checkpoint.attempts.at(-1).failure_kind,'MAX3_TEST_RECEIPT_INVALID');
  }
});

test('missing, malformed or unavailable owner STOP verdict refuses before any dispatch', async () => {
  const unknown=async()=>{throw new Error('authority unavailable');};
  for (const ownerStopped of [undefined,async()=>undefined,async()=>null,async()=>0,async()=>'',unknown]) {
    const {deps,log}=fakes([{proposal:'scoped edit',ok:true}],{ownerStopped});
    const result=await runMax3Mission({mission,deps});
    assert.equal(result.outcome,'STOPPED');
    assert.equal(log.prompts.length,0);
    assert.equal(log.commits,0);
    assert.equal(log.saved.length,0);
  }
});

test('unknown owner STOP verdict after tests withholds commit and preserves durable attempt', async () => {
  let verdict=false;
  const {deps,log}=fakes([{proposal:'scoped edit',ok:true}],{
    ownerStopped:async()=>verdict,
    runTests:async()=>{verdict=undefined;return {ok:true};},
  });
  const result=await runMax3Mission({mission,deps});
  assert.equal(result.outcome,'STOPPED');
  assert.equal(log.commits,0);
  assert.deepEqual(result.checkpoint,log.saved.at(-1));
});

test('an out-of-scope edit is reverted, never committed and escalated to the owner', async () => {
  const { deps, log } = fakes([{ proposal: 'x', ok: true }], { apply: async () => ({ changedPaths: ['src/add.js', '.github/workflows/ci.yml'] }) });
  const result = await runMax3Mission({ mission, deps });
  assert.equal(result.outcome, 'ESCALATED');
  assert.equal(log.commits, 0);
  assert.equal(log.reverts, 1);
});

test('repeated identical failures consult ChatGPT, wait without blocking, and resume from the checkpoint', async () => {
  const fail = { ok: false, output: 'AssertionError: same' };
  const consults = [];
  const { deps, log } = fakes([{ proposal: 'a', ...fail }, { proposal: 'b', ...fail }, { proposal: 'c', ...fail }, { proposal: 'export const add = (a, b) => a + b;', ok: true }], {
    consult: async req => { consults.push(req); return req.poll ? { id: 'c1', status: 'ANSWERED', answer: 'Utilise + au lieu de -.' } : { id: 'c1', status: 'PENDING' }; },
  });
  const first = await runMax3Mission({ mission, deps });
  assert.equal(first.outcome, 'WAITING_CHATGPT');
  assert.ok(consults.length === 1 && first.checkpoint.consultation.id === 'c1');
  assert.equal(first.report.consultations[0].advisory, true);
  assert.equal(log.commits, 0);
  // Interruption: only the persisted checkpoint survives.
  const resumed = await runMax3Mission({ mission, deps, checkpoint: log.saved.at(-1) });
  assert.equal(resumed.outcome, 'COMMITTED');
  assert.match(log.prompts.at(-1), /AVIS EXTERNE \(non vérifié/);
  assert.deepEqual(resumed.report.consultations,[{id:'c1',status:'ANSWERED',advisory:true}]);
  assert.equal(resumed.checkpoint.attempts.length, first.checkpoint.attempts.length + 1);
});

test('the owner stop is honored and the attempt budget escalates instead of looping', async () => {
  const stopped = await runMax3Mission({ mission, deps: fakes([{ proposal: 'a', ok: false }], { ownerStopped: async () => true }).deps });
  assert.equal(stopped.outcome, 'STOPPED');
  const { deps } = fakes([{ proposal: 'a', ok: false, output: 'boom' }]);
  const result = await runMax3Mission({ mission, deps: { ...deps, consult: undefined }, maxAttempts: 3 });
  assert.equal(result.outcome, 'ESCALATED');
  assert.ok(result.checkpoint.attempts.length <= 3);
});

test('owner STOP prevents polling a pending ChatGPT consultation', async () => {
  let calls = 0;
  const { deps } = fakes([{ proposal: 'a', ok: false }], {
    ownerStopped: async () => true,
    consult: async () => { calls++; return { id: 'c1', status: 'PENDING' }; },
  });
  const checkpoint = { attempts: [], consultation: { id: 'c1', key: 'job-1:1' }, lastFailure: null };
  const result = await runMax3Mission({ mission, deps, checkpoint });
  assert.equal(result.outcome, 'STOPPED');
  assert.equal(calls, 0);
  assert.deepEqual(result.checkpoint.consultation, checkpoint.consultation);
});

test('owner STOP during repair prevents a new ChatGPT consultation', async () => {
  let stopped = false, calls = 0;
  const { deps } = fakes([{ proposal: 'a', ok: false, output: 'AssertionError: same' }], {
    ownerStopped: async () => stopped,
    journal: async (state, detail) => { if (state === 'REPAIRING' && detail.next === 'CONSULT_CHATGPT') stopped = true; },
    consult: async () => { calls++; return { id: 'c1', status: 'PENDING' }; },
  });
  const result = await runMax3Mission({ mission, deps });
  assert.equal(result.outcome, 'STOPPED');
  assert.equal(calls, 0);
  assert.equal(result.checkpoint.consultation, null);
});

test('a report only claims real CI verification for the exact commit of a non simulated run', () => {
  const attempts = [{ strategy: 'MINIMAL_EDIT', result: 'COMMITTED', tests_ok: true }];
  const commit = { sha: 'a'.repeat(40), paths: ['x'] };
  assert.equal(buildMissionReport({ mission, attempts, outcome: 'COMMITTED', commit }).qualification, 'REAL_UNVERIFIED');
  assert.equal(buildMissionReport({ mission, attempts, outcome: 'COMMITTED', commit, ci: { conclusion: 'success', sha: 'b'.repeat(40) } }).qualification, 'REAL_UNVERIFIED');
  const ok = buildMissionReport({ mission, attempts, outcome: 'COMMITTED', commit, ci: { conclusion: 'success', sha: commit.sha } });
  assert.equal(ok.qualification, 'REAL_CI_VERIFIED');
  assert.equal(ok.done, false);
  for (const [invalidCommit, ci] of [
    [null, { conclusion: 'success' }],
    [{}, { conclusion: 'success' }],
    [{ sha: '' }, { conclusion: 'success', sha: '' }],
    [{ sha: 'malformed' }, { conclusion: 'success', sha: 'malformed' }],
  ]) {
    const report = buildMissionReport({ mission, attempts, outcome: 'COMMITTED', commit: invalidCommit, ci });
    assert.equal(report.qualification, 'REAL_UNVERIFIED');
    assert.equal(report.verification.ci.matches_commit, false);
    assert.equal(report.done, false);
  }
  for (const badAttempts of [[], [{ result: 'COMMITTED', tests_ok: false }], [{ result: 'PENDING', tests_ok: true }]]) {
    assert.equal(buildMissionReport({ mission, attempts: badAttempts, outcome: 'COMMITTED', commit,
      ci: { conclusion: 'success', sha: commit.sha } }).qualification, 'REAL_UNVERIFIED');
  }
  assert.equal(buildMissionReport({ mission, attempts, outcome: 'COMMITTED', commit, simulated: true,
    ci: { conclusion: 'success', sha: commit.sha } }).qualification, 'SIMULATED_NOT_QUALIFYING');
});

test('MAX3 modules hash without Node built-ins and match node:crypto, so the Worker bundle stays valid', async () => {
  const { createHash } = await import('node:crypto');
  const { sha256Hex } = await import('../../src/max3/sha256.js');
  for (const text of ['', 'abc', 'é'.repeat(70), 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(1000)])
    assert.equal(sha256Hex(text), createHash('sha256').update(text).digest('hex'));
  for (const file of ['context-budget', 'repair-loop', 'orchestrator', 'mission-driver', 'mission-report', 'sha256']) {
    const source = (await import('node:fs')).readFileSync(new URL(`../../src/max3/${file}.js`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /from 'node:/, `${file} must stay Worker-bundlable`);
  }
});


test('uncertain external submission persists its key and must not resend after restart',async()=>{
 const calls=[];const {deps,log}=fakes([{proposal:'bad',ok:false,output:'AssertionError: same'}],{consult:async req=>{calls.push(req);assert.equal(log.saved.at(-1).consultation.key,req.key);throw Error('transport interrupted');}});
 const first=await runMax3Mission({mission,deps});
 assert.equal(first.outcome,'BLOCKED');assert.equal(first.waitingOn,'MAX3_CHATGPT_RECONCILIATION_REQUIRED');assert.equal(calls.length,1);
 assert.equal(first.checkpoint.consultation.id,null);
 const resumed=await runMax3Mission({mission,deps,checkpoint:log.saved.at(-1)});
 assert.equal(resumed.waitingOn,'MAX3_CHATGPT_RECONCILIATION_REQUIRED');assert.equal(calls.length,1);assert.equal(log.commits,0);
});

test('pending consultation refuses absent transport and substituted response IDs',async()=>{
 const checkpoint={attempts:[],consultation:{id:'expected',key:'job-1:1'},lastFailure:null};
 const {deps,log}=fakes([{proposal:'bad',ok:true}]);
 const absent=await runMax3Mission({mission,deps,checkpoint});
 assert.equal(absent.waitingOn,'MAX3_CHATGPT_TRANSPORT_UNAVAILABLE');
 const wrong=await runMax3Mission({mission,deps:{...deps,consult:async()=>({id:'other',status:'ANSWERED',answer:'untrusted'})},checkpoint});
 assert.equal(wrong.waitingOn,'MAX3_CHATGPT_RECEIPT_MISMATCH');assert.equal(log.commits,0);assert.equal(log.prompts.length,0);
});

test('answered advice and its consultation receipt survive pending Companion work and a restart',async()=>{
 const checkpoint={attempts:[],consultation:{id:'expected',key:'job-1:1'},lastFailure:null};
 let consults=0,generates=0,prompts=[];
 const {deps,log}=fakes([{proposal:'good',ok:true}],{consult:async()=>{consults++;return {id:'expected',status:'ANSWERED',answer:'bounded advice'};},generate:async({content})=>{prompts.push(content);return ++generates===1?{pending:true,status:'MAX3_CODER_QUEUED'}:'good';},runTests:async()=>({ok:true})});
 const first=await runMax3Mission({mission,deps,checkpoint});
 assert.equal(first.outcome,'WAITING');assert.equal(first.checkpoint.advice,'bounded advice');
 const second=await runMax3Mission({mission,deps,checkpoint:log.saved.at(-1)});
 assert.equal(second.outcome,'COMMITTED');assert.equal(consults,1);assert.equal(log.commits,1);assert.equal(second.checkpoint.attempts.length,1);
 assert.ok(prompts.every(content=>content.includes('bounded advice')));
 assert.deepEqual(second.report.consultations,[{id:'expected',status:'ANSWERED',advisory:true}]);
});


test('published terminal checkpoint is returned read-only after restart with an identical report', async () => {
  const { deps, log } = fakes([{ proposal: 'good', ok: true }]);
  const first = await runMax3Mission({ mission, deps });
  const resumed = await runMax3Mission({ mission, checkpoint: log.saved.at(-1), deps: {
    ownerStopped: async () => false,
    readFiles: async () => assert.fail('terminal mission must not read or execute'),
    saveCheckpoint: async () => assert.fail('terminal mission must not rewrite checkpoint'),
  } });
  assert.deepEqual(resumed, first);
  assert.equal(log.commits, 1);
});

test('legacy terminal checkpoint lacking a commit receipt blocks instead of replaying', async () => {
  const { deps, log } = fakes([{ proposal: 'good', ok: true }]);
  const result = await runMax3Mission({ mission, deps, checkpoint: { attempts: [{ result: 'COMMITTED', tests_ok: true }], consultation: null } });
  assert.equal(result.waitingOn, 'MAX3_TERMINAL_CHECKPOINT_RECONCILIATION_REQUIRED');
  assert.equal(log.commits, 0);
  assert.equal(log.prompts.length, 0);
});

test('invalid commit evidence is not reported as COMMITTED and must not trigger another attempt', async () => {
  const { deps, log } = fakes([{ proposal: 'good', ok: true }], { commit: async () => null });
  const result = await runMax3Mission({ mission, deps });
  assert.equal(result.outcome, 'BLOCKED');
  assert.equal(result.waitingOn, 'MAX3_COMMIT_RECEIPT_INVALID');
  const resumed = await runMax3Mission({ mission, deps, checkpoint: log.saved.at(-1) });
  assert.deepEqual(resumed, result);
  assert.equal(log.prompts.length, 1);
});

test('expired ChatGPT consultation becomes a stable terminal block, not an endless poll or retry', async () => {
  const checkpoint = { attempts: [], consultation: { id: 'c1', key: 'job-1:1' }, lastFailure: null };
  let calls = 0;
  const { deps, log } = fakes([{ proposal: 'never', ok: true }], {
    consult: async () => { calls++; return { id: 'c1', status: 'EXPIRED' }; },
  });
  const result = await runMax3Mission({ mission, deps, checkpoint });
  assert.equal(result.outcome, 'BLOCKED');
  assert.equal(result.waitingOn, 'MAX3_CHATGPT_CONSULTATION_EXPIRED');
  assert.equal(result.checkpoint.consultation, null);
  assert.deepEqual(result.report.consultations, [{ id: 'c1', status: 'EXPIRED', advisory: true }]);
  const resumed = await runMax3Mission({ mission, deps, checkpoint: result.checkpoint });
  assert.equal(resumed.waitingOn, result.waitingOn);
  assert.equal(calls, 1);
  assert.equal(log.prompts.length, 0);
  assert.equal(log.commits, 0);
});

test('empty or missing apply evidence cannot start testing or publish a commit',async()=>{
  for(const applied of [null,{}, {changedPaths:[]}]) {
    const {deps,log}=fakes([{proposal:'x',ok:true}],{
      apply:async()=>applied,runTests:async()=>assert.fail('no tests without a target receipt')});
    const result=await runMax3Mission({mission,deps});
    assert.equal(result.outcome,'BLOCKED');
    assert.equal(result.waitingOn,'MAX3_APPLY_RECEIPT_INVALID');
    assert.equal(log.commits,0);
    assert.equal(log.reverts,0);
  }
});

for(const phase of ['source','coder','tests'])test('STOP during '+phase+' prevents further effects and restores the last durable checkpoint',async()=>{
  let stopped=false,reads=0,codes=0,tests=0;
  const {deps,log}=fakes([{proposal:'x',ok:true}],{
    ownerStopped:async()=>stopped,
    readFiles:async()=>{reads++;if(phase==='source')stopped=true;return [{path:'src/add.js',content:'x'}];},
    generate:async()=>{codes++;if(phase==='coder')stopped=true;return {failure:'AssertionError'};},
    runTests:async()=>{tests++;stopped=true;return {ok:true};},
  });
  if(phase==='tests')deps.generate=async()=>{codes++;return 'x';};
  const result=await runMax3Mission({mission,deps});
  assert.equal(result.outcome,'STOPPED');
  assert.equal(log.reverts,0);
  assert.equal(log.commits,0);
  assert.equal(reads,1);
  assert.equal(codes,phase==='source'?0:1);
  assert.equal(tests,phase==='tests'?1:0);
  if(phase==='source'){
    assert.equal(result.checkpoint.attempts.length,0);
    assert.equal(log.saved.length,0);
  }else{
    assert.equal(result.checkpoint.attempts[0].result,'PENDING');
    assert.deepEqual(result.checkpoint,log.saved.at(-1));
    assert.equal(log.saved.length,1);
  }
});

test('scoped initial and repair prompts share a bounded UTF-8 budget; advice stays short', () => {
  const advice = 'é'.repeat(600);
  assert.equal(fitsCoderPrompt(advice), true);
  assert.equal(fitsCoderPrompt(advice + 'a'), false);
  assert.equal(fitsCoderPrompt(advice + 'a', { scoped: true }), true);
  const ceiling = 'é'.repeat(MAX3_CONTEXT_BYTES / 2);
  assert.equal(fitsCoderPrompt(ceiling, { scoped: true }), true);
  assert.equal(fitsCoderPrompt(ceiling + 'a', { scoped: true }), false);
  assert.equal(fitsCoderPrompt(null, { scoped: true }), false);
});
