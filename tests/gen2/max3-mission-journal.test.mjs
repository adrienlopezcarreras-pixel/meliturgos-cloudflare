import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { Max3MissionJournal } from '../../src/max3/mission-journal.js';

const request = {
  id: 'mission-1', authority: 'mel-core', goal: 'Fix the regression',
  repository: 'owner/repo', branch: 'candidate/example', paths: ['src/example.js'],
  successCriteria: ['Regression test passes'], maxAttempts: 3, at: 100
};

async function fixture(fn) {
  const db = sqliteD1();
  try {
    const journal = new Max3MissionJournal(db);
    await journal.initialize();
    await fn(journal, db);
  } finally { db.close(); }
}

test('mission survives a new journal instance and records justified transitions', () => fixture(async (journal, db) => {
  await journal.create(request);
  const event = { id: request.id, expectedVersion: 0, eventId: 'validate-1', to: 'VALIDATING', reason: 'Validate mission', at: 101 };
  const next = await journal.transition(event);
  assert.equal(next.mission.state, 'VALIDATING');
  assert.equal(next.mission.history[0].from, 'RECEIVED');
  assert.deepEqual(await new Max3MissionJournal(db).get(request.id), next.mission);
  assert.equal((await journal.transition(event)).replayed, true);
  await assert.rejects(journal.transition({ ...event, reason: 'Different action' }), { code: 'MAX3_EVENT_CONFLICT' });
  await assert.rejects(journal.create(request), { code: 'MAX3_MISSION_ALREADY_EXISTS' });
}));

test('concurrent transitions use compare-and-swap and never lose history', () => fixture(async journal => {
  await journal.create(request);
  const events = ['a', 'b'].map(eventId => journal.transition({
    id: request.id, expectedVersion: 0, eventId, to: 'VALIDATING', reason: 'Validate', at: 101
  }));
  const results = await Promise.allSettled(events);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'MAX3_VERSION_CONFLICT');
  assert.equal((await journal.get(request.id)).history.length, 1);
}));

test('blocked and GPT consultation resume only the interrupted state', () => fixture(async journal => {
  await journal.create(request);
  let version = 0;
  const move = (to, reason = to) => journal.transition({
    id: request.id, expectedVersion: version++, eventId: 'event-' + version, to, reason, at: 100 + version
  });
  await move('VALIDATING');
  await move('PLANNING');
  await move('CONSULTING_GPT');
  await assert.rejects(journal.transition({ id: request.id, expectedVersion: 3, eventId: 'wrong', to: 'CODING', reason: 'skip', at: 104 }), { code: 'MAX3_TRANSITION_NOT_ALLOWED' });
  await move('BLOCKED', 'GPT unavailable');
  await move('CONSULTING_GPT');
  await move('PLANNING');
  await move('BLOCKED', 'Companion unavailable');
  assert.equal((await journal.get(request.id)).blockedReason, 'Companion unavailable');
  await assert.rejects(journal.transition({ id: request.id, expectedVersion: 7, eventId: 'repeat-block', to: 'BLOCKED', reason: 'repeat', at: 108 }), { code: 'MAX3_TRANSITION_NOT_ALLOWED' });
  assert.equal((await move('PLANNING')).mission.blockedReason, null);
}));

test('terminal states cannot advance and completion needs a result and evidence', () => fixture(async journal => {
  await journal.create(request);
  await assert.rejects(journal.transition({ id: request.id, expectedVersion: 0, eventId: 'skip', to: 'COMPLETED', reason: 'done' }), { code: 'MAX3_TRANSITION_NOT_ALLOWED' });
  await journal.transition({ id: request.id, expectedVersion: 0, eventId: 'cancel', to: 'CANCELLED', reason: 'Owner stopped' });
  await assert.rejects(journal.transition({ id: request.id, expectedVersion: 1, eventId: 'resume', to: 'VALIDATING', reason: 'resume' }), { code: 'MAX3_TRANSITION_NOT_ALLOWED' });
  await journal.create({ ...request, id: 'mission-2' });
  let version = 0;
  for (const to of ['VALIDATING', 'PLANNING', 'READING_CONTEXT', 'CODING', 'APPLYING', 'TESTING', 'COMMITTING', 'REPORTING']) {
    await journal.transition({ id: 'mission-2', expectedVersion: version, eventId: 'e-' + version, to, reason: to, at: 101 + version });
    version++;
  }
  await assert.rejects(journal.transition({ id: 'mission-2', expectedVersion: version, eventId: 'finish', to: 'COMPLETED', reason: 'done' }), { code: 'MAX3_COMPLETION_EVIDENCE_REQUIRED' });
  const completed = await journal.transition({ id: 'mission-2', expectedVersion: version, eventId: 'finish', to: 'COMPLETED', reason: 'done', evidence: 'test receipt', result: 'commit receipt' });
  assert.equal(completed.mission.result, 'commit receipt');
}));

test('corrupt persisted records produce an explicit error', () => fixture(async (journal, db) => {
  await journal.create(request);
  for (const document of ['{', 'null', JSON.stringify({ ...request, version: 3, state: 'RECEIVED', history: [], evidence: [] })]) {
    await db.prepare('UPDATE max3_missions SET document=? WHERE id=?').bind(document, request.id).run();
    await assert.rejects(journal.get(request.id), { code: 'MAX3_JOURNAL_CORRUPT' });
  }
}));

test('persisted history and derived resume state must agree before reads, replay or new transitions',()=>fixture(async(journal,db)=>{
  await journal.create(request);
  await journal.transition({id:request.id,expectedVersion:0,eventId:'validate',to:'VALIDATING',reason:'validate',at:101});
  await journal.transition({id:request.id,expectedVersion:1,eventId:'plan',to:'PLANNING',reason:'plan',evidence:'plan-receipt',at:102});
  await journal.transition({id:request.id,expectedVersion:2,eventId:'pause',to:'BLOCKED',reason:'Companion unavailable',at:103});
  const valid=await journal.get(request.id);
  const variants=[
    doc=>{doc.state='CODING';},
    doc=>{doc.history[1].from='RECEIVED';},
    doc=>{doc.history[1].to='COMPLETED';},
    doc=>{doc.history[1].id=doc.history[0].id;},
    doc=>{doc.history[1].version=1;},
    doc=>{doc.history[1].evidence='invented-proof';},
    doc=>{doc.evidence.push('unrecorded-proof');},
    doc=>{doc.result='invented-commit';},
    doc=>{doc.blockedResumeState='CODING';},
    doc=>{doc.consultReturnState='CODING';},
    doc=>{doc.blockedReason='different reason';},
    doc=>{doc.history.pop();},
    doc=>{doc.history[0]=null;},
    doc=>{doc.budget.maxAttempts=0;},
  ];
  for(const mutate of variants){
    const changed=structuredClone(valid);mutate(changed);
    await db.prepare('UPDATE max3_missions SET document=? WHERE id=?').bind(JSON.stringify(changed),request.id).run();
    const restarted=new Max3MissionJournal(db);
    await assert.rejects(restarted.get(request.id),{code:'MAX3_JOURNAL_CORRUPT'});
    await assert.rejects(restarted.transition({id:request.id,expectedVersion:3,eventId:'resume',to:'PLANNING',reason:'resume'}),
      {code:'MAX3_JOURNAL_CORRUPT'});
    assert.equal((await db.prepare('SELECT document FROM max3_missions WHERE id=?').bind(request.id).first()).document,
      JSON.stringify(changed));
  }
  await db.prepare('UPDATE max3_missions SET document=? WHERE id=?').bind(JSON.stringify(valid),request.id).run();
  const resumed=await new Max3MissionJournal(db).transition({id:request.id,expectedVersion:3,eventId:'resume',to:'PLANNING',reason:'resume',at:104});
  assert.equal(resumed.mission.state,'PLANNING');
  assert.deepEqual(resumed.mission.evidence,['plan-receipt']);
}));

test('a same-version corruption between the journal read and CAS cannot be silently overwritten', () => fixture(async (journal, db) => {
  await journal.create(request);
  const corrupted = '{"state":"forged"}';
  let raced = false;
  const racingDb = {
    prepare(sql) {
      const statement = db.prepare(sql);
      if (!/^UPDATE max3_missions SET version=/.test(sql)) return statement;
      const run = statement.run.bind(statement);
      statement.run = async () => {
        raced = true;
        await db.prepare('UPDATE max3_missions SET document=? WHERE id=?').bind(corrupted, request.id).run();
        return run();
      };
      return statement;
    }
  };
  await assert.rejects(new Max3MissionJournal(racingDb).transition({
    id: request.id, expectedVersion: 0, eventId: 'validate', to: 'VALIDATING', reason: 'Validate mission'
  }), { code: 'MAX3_VERSION_CONFLICT' });
  assert.equal(raced, true);
  assert.deepEqual({ ...(await db.prepare('SELECT version,document FROM max3_missions WHERE id=?').bind(request.id).first()) },
    { version: 0, document: corrupted });
  await assert.rejects(journal.get(request.id), { code: 'MAX3_JOURNAL_CORRUPT' });
}));

test('CAS uses the exact persisted bytes, not a reserialized document', () => fixture(async (journal, db) => {
  const mission = await journal.create(request);
  await db.prepare('UPDATE max3_missions SET document=? WHERE id=?').bind(JSON.stringify(mission, null, 2), request.id).run();
  const next = await journal.transition({
    id: request.id, expectedVersion: 0, eventId: 'validate', to: 'VALIDATING', reason: 'Validate mission'
  });
  assert.equal(next.mission.version, 1);
  assert.equal(next.mission.state, 'VALIDATING');
}));
