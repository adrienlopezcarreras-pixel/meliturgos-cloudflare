import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { findingsForRepair, measureOutcomeRepairs, recordRepairs, MAX_ATTEMPTS } from '../src/diagnostics/outcome-loop.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-10-26T05:00:00Z');
const finding = code => ({ code, detail: code + ' constaté' });

test('a repaired finding gone from the next audit is recorded as resolved', () => {
  const ledger = recordRepairs({}, [finding('MEMORY_UNCONSOLIDATED')], { now: T0 });
  const after = measureOutcomeRepairs(ledger, [], { measured: true, now: T0 + 7 * DAY });
  assert.deepEqual(after.resolved.map(r => r.code), ['MEMORY_UNCONSOLIDATED']);
  assert.deepEqual(after.ledger, {});
});

test('an unmeasured pass never counts as a resolution', () => {
  const ledger = recordRepairs({}, [finding('BACKUP_STALE')], { now: T0 });
  const after = measureOutcomeRepairs(ledger, [], { measured: false, now: T0 + 7 * DAY });
  assert.deepEqual(after.resolved, []);
  assert.ok(after.ledger.BACKUP_STALE);
});

test('a finding still present after its grace week reopens the repair with the proof', () => {
  let ledger = recordRepairs({}, [finding('WORK_CYCLES_INTERRUPTED')], { now: T0 });
  const early = measureOutcomeRepairs(ledger, [finding('WORK_CYCLES_INTERRUPTED')], { measured: true, now: T0 + 2 * DAY });
  assert.deepEqual(early.persisting, [], 'the repair gets its week first');
  const late = measureOutcomeRepairs(ledger, [finding('WORK_CYCLES_INTERRUPTED')], { measured: true, now: T0 + 7 * DAY });
  assert.deepEqual(late.persisting, [{ code: 'WORK_CYCLES_INTERRUPTED', attempts: 1 }]);
  const [sent] = findingsForRepair([finding('WORK_CYCLES_INTERRUPTED')], late);
  assert.equal(sent.reopened, true);
  assert.match(sent.detail, /toujours présent après 1 réparation/);
  ledger = recordRepairs(late.ledger, [sent], { now: T0 + 7 * DAY });
  assert.equal(ledger.WORK_CYCLES_INTERRUPTED.attempts, 2);
  assert.equal(recordRepairs(ledger, [sent], { now: T0 + 8 * DAY }).WORK_CYCLES_INTERRUPTED.attempts, 2, 'no double count inside the grace week');
});

test('after MAX_ATTEMPTS ineffective repairs the finding is escalated, not looped', () => {
  const ledger = { CHAT_OFF_TOPIC_ANSWERS: { repaired_at: T0, attempts: MAX_ATTEMPTS } };
  const after = measureOutcomeRepairs(ledger, [finding('CHAT_OFF_TOPIC_ANSWERS')], { measured: true, now: T0 + 7 * DAY });
  assert.deepEqual(after.escalated, [{ code: 'CHAT_OFF_TOPIC_ANSWERS', attempts: MAX_ATTEMPTS }]);
  assert.deepEqual(findingsForRepair([finding('CHAT_OFF_TOPIC_ANSWERS')], after), []);
});

test('the self-audit supervisor measures, reopens and persists the loop', async () => {
  const source = await readFile('src/diagnostics/self-audit-supervisor.js', 'utf8');
  assert.match(source, /measureOutcomeRepairs\(selectLedger\(code=>!coordinationCodes\.has\(code\)\), currentFindings/);
  assert.match(source, /measureOutcomeRepairs\(selectLedger\(code=>code===rule\.code\),present\?\[finding\]:\[\],\{measured,now:current\}\)/);
  assert.match(source, /Object\.assign\(outcomeLoop\.ledger,result\.ledger\)/);
  assert.match(source, /':reopen-'/);
  assert.match(source, /outcome_repairs: outcomeRepairs/);
  assert.match(source, /outcome_loop: \{/);
});

// MEL-AUDIT-07: one job per persistent finding; resolved only by a measure.
test('a persistent finding is linked to a single job and resolved only when a later measure confirms it is gone', async () => {
  const { recordRepairs, measureOutcomeRepairs, repairJobFor, REPAIR_GRACE_MS } = await import('../src/diagnostics/outcome-loop.js');
  const finding = { code: 'CHAT_OFF_TOPIC', detail: 'hors sujet' };
  let ledger = recordRepairs({}, [finding], { now: 1000, jobId: 'job-a' });
  ledger = recordRepairs(ledger, [finding], { now: 2000, jobId: 'job-b' });
  assert.equal(repairJobFor(ledger, 'CHAT_OFF_TOPIC'), 'job-a', 'inside its grace week the finding keeps one job');
  assert.equal(ledger.CHAT_OFF_TOPIC.attempts, 1);
  const unmeasured = measureOutcomeRepairs(ledger, [], { measured: false, now: 3000 });
  assert.deepEqual(unmeasured.resolved, [], 'no measure, no resolution');
  const stillThere = measureOutcomeRepairs(ledger, [finding], { measured: true, now: 1000 + REPAIR_GRACE_MS + 1 });
  assert.deepEqual(stillThere.resolved, []);
  assert.equal(stillThere.persisting[0].code, 'CHAT_OFF_TOPIC');
  const gone = measureOutcomeRepairs(ledger, [], { measured: true, now: 5000 });
  assert.deepEqual(gone.resolved.map(row => [row.code, row.job_id]), [['CHAT_OFF_TOPIC', 'job-a']]);
  assert.equal(repairJobFor(gone.ledger, 'CHAT_OFF_TOPIC'), null);
});

test('a changing group of findings cannot re-admit a finding inside its grace period', () => {
  const ledger = recordRepairs({}, [finding('FIRST')], { now: T0, jobId: 'original-job' });
  const current = [finding('FIRST'), finding('SECOND')];
  const early = measureOutcomeRepairs(ledger, current, { measured: true, now: T0 + DAY });
  assert.deepEqual(findingsForRepair(current, early).map(row => row.code), ['SECOND']);
  const late = measureOutcomeRepairs(ledger, current, { measured: true, now: T0 + 7 * DAY });
  const admitted = findingsForRepair(current, late);
  assert.deepEqual(admitted.map(row => row.code), ['FIRST', 'SECOND']);
  assert.equal(admitted[0].reopened, true);
  assert.equal(early.ledger.FIRST.job_id, 'original-job');
});

test('only a strictly later, trustworthy observation can close a repair', () => {
  const ledger = recordRepairs({}, [finding('CHAT')], { now:T0, jobId:'job-1' });
  for (const now of [T0 - 1, T0, NaN, Infinity, String(T0 + 1)]) {
    const after = measureOutcomeRepairs(ledger, [], { measured:true, now });
    assert.deepEqual(after.resolved, []);
    assert.deepEqual(after.ledger, ledger);
  }
  for (const rows of [[{}], [null], ['CHAT'], null]) {
    const after = measureOutcomeRepairs(ledger, rows, { measured:true, now:T0+DAY });
    assert.deepEqual(after.ledger, ledger);
  }
  for (const repaired_at of [undefined, 'yesterday', 0, -1, null]) {
    const bad = {CHAT:{...ledger.CHAT, repaired_at}};
    assert.deepEqual(measureOutcomeRepairs(bad, [], { measured:true, now:T0+DAY }).ledger, bad);
    assert.deepEqual(measureOutcomeRepairs(bad, [finding('CHAT')], { measured:true, now:T0+DAY }).persisting, []);
  }
});

test('a replayed job never consumes another attempt or resets the grace period', () => {
  const rows = [finding('WATCH')];
  let ledger = recordRepairs({}, rows, {now:T0, jobId:'repair-1'});
  for (let i=1; i<=MAX_ATTEMPTS; i++) {
    const now = T0 + 7*i*DAY;
    assert.deepEqual(recordRepairs(ledger, rows, {now, jobId:'repair-'+i}), ledger);
    const retried = recordRepairs(ledger, rows, {now, jobId:'repair-'+(i+1)});
    if (i===MAX_ATTEMPTS) assert.deepEqual(retried, ledger);
    else assert.equal(retried.WATCH.attempts,i+1);
    ledger = retried;
  }
});

test('a malformed code cannot silently close a repair or create a second tracking key',()=>{
  const ledger=recordRepairs({},[finding('MISSION_LOOP')],{jobId:'one',now:T0});
  const malformed=[finding(' MISSION_LOOP ')];
  const after=measureOutcomeRepairs(ledger,malformed,{measured:true,now:T0+DAY*7});
  assert.deepEqual(after.resolved,[]);
  assert.deepEqual(after.ledger,ledger);
  assert.deepEqual(recordRepairs(ledger,malformed,{jobId:'two',now:T0+7*DAY}),ledger);
  assert.deepEqual(findingsForRepair(malformed,after),[]);
});
