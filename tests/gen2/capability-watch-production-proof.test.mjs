import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { migrate } from '../../src/persistence/migrations.js';
import {
  reconcileDiscoveryJobs,
  proveEcosystemTeacherHandoff,
} from '../../src/evaluation/capability-watch-runtime.js';

test('GEN2-42 release reconciliation never resumes queued external work when resumeQueued is false', async () => {
  let resumeCalls = 0;
  let mirrorCalls = 0;
  const repository = {
    async get(id) {
      return {
        id,
        status:'QUEUED',
        requested_by:'mel-autonomy',
        optional_context:{ source:'ecosystem-watch' },
        created_at:1,
        result_json:{},
      };
    },
  };
  const ledger = {
    items:[{
      fingerprint:'queued-proof',
      handoff:{
        job_id:'job-queued',
        status:'QUEUED',
        teacher_request_id:null,
        closed:false,
      },
    }],
  };

  const result = await reconcileDiscoveryJobs({}, ledger, {
    repository,
    resumeQueued:false,
    resumeTeacherRequest:async()=>{ resumeCalls += 1; throw new Error('MUST_NOT_RUN'); },
    mirrorTeacherRequest:async()=>{ mirrorCalls += 1; throw new Error('MUST_NOT_RUN'); },
  });

  assert.equal(resumeCalls,0);
  assert.equal(mirrorCalls,0);
  assert.equal(result.resumed,null);
});

test('GEN2-42 production proof never resumes or mirrors historical Council jobs', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const jobs = ['COUNCIL_COMPLETE', 'QUEUED'].map((status, i) => ({
      id: `historical-${i}`, status, requested_by:'mel-autonomy',
      optional_context:{source:'ecosystem-watch'}, created_at:i+1,
      plan_json:{preflight:{council:{status:'COMPLETE',ok:true}}}, result_json:{},
    }));
    const ledger={schema:'mel.ecosystem-discovery-ledger.v1',items:jobs.map(job=>({
      fingerprint:job.id, handoff:{job_id:job.id,status:job.status,teacher_request_id:null,
        candidate_sha:'b'.repeat(40),closed:false},
    }))};
    await DB.prepare('INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)')
      .bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();
    const before=structuredClone(jobs);
    let resumeCalls=0,mirrorCalls=0;
    const proof=await proveEcosystemTeacherHandoff({DB},{
      developmentRepository:{async get(id){return structuredClone(jobs.find(job=>job.id===id));}},
      resumeTeacherRequest:async()=>{resumeCalls++;throw new Error('RETIRED_COUNCIL_MUST_NOT_RESUME');},
      mirrorTeacherRequest:async()=>{mirrorCalls++;throw new Error('RETIRED_COUNCIL_MUST_NOT_MIRROR');},
    });
    assert.equal(resumeCalls,0);
    assert.equal(mirrorCalls,0);
    assert.equal(proof.ok,false);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_NOT_READY');
    assert.equal(proof.blocked_council_complete_handoff_count,1);
    assert.equal(proof.blocked_queued_handoff_count,1);
    assert.equal(proof.teacher_proven_handoff_count,0);
    assert.equal(proof.production_activation_allowed,false);
    assert.equal(proof.auto_approval_allowed,false);
    assert.deepEqual(jobs,before);
  } finally { DB.close(); }
});

test('GEN2-42 normal watch never treats a historical Council status as queued admission', async () => {
  const job={id:'retired-status',status:'COUNCIL_COMPLETE',requested_by:'mel-autonomy',
    optional_context:{source:'ecosystem-watch'},plan_json:{preflight:{council:{status:'COMPLETE'}}}};
  const ledger={items:[{fingerprint:'retired-status',handoff:{job_id:job.id,status:job.status,closed:false}}]};
  let attempted=0;
  const result=await reconcileDiscoveryJobs({},ledger,{
    repository:{async get(){return structuredClone(job);}},resumeQueued:true,
    resumeTeacherRequest:async()=>{attempted++;throw new Error('RETIRED_STATUS_MUST_NOT_RESUME');},
    mirrorTeacherRequest:async()=>{attempted++;throw new Error('RETIRED_STATUS_MUST_NOT_MIRROR');},
  });
  assert.equal(attempted,0);
  assert.equal(result.resumed,null);
  assert.equal(result.ledger.items[0].handoff.status,'COUNCIL_COMPLETE');
});

test('GEN2-42 production proof reads a real WAITING_TEACHER handoff without external resume or mirror', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger = {
      schema:'mel.ecosystem-discovery-ledger.v1',
      items:[{
        fingerprint:'live-proof',
        handoff:{
          job_id:'job-live',
          status:'WAITING_TEACHER',
          teacher_request_id:'req-live',
          candidate_sha:'a'.repeat(40),
          closed:false,
        },
      }],
    };
    await DB.prepare(
      `INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)`
    ).bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();

    let resumeCalls=0;
    let mirrorCalls=0;
    const repository={
      async get(id){
        return {
          id,
          status:'WAITING_TEACHER',
          requested_by:'mel-autonomy',
          optional_context:{source:'ecosystem-watch'},
          created_at:1,
          result_json:{
            teacher_bridge:{
              status:'WAITING_TEACHER',
              request:{request_id:'req-live',target_sha:'a'.repeat(40)},
            },
          },
        };
      },
    };

    const proof=await proveEcosystemTeacherHandoff({DB},{
      developmentRepository:repository,
      resumeTeacherRequest:async()=>{resumeCalls+=1;throw new Error('MUST_NOT_RUN');},
      mirrorTeacherRequest:async()=>{mirrorCalls+=1;throw new Error('MUST_NOT_RUN');},
    });

    assert.equal(resumeCalls,0);
    assert.equal(mirrorCalls,0);
    assert.equal(proof.ok,true);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_READY');
    assert.equal(proof.active_teacher_handoff_count,1);
    assert.equal(proof.job_id,'job-live');
    assert.equal(proof.teacher_request_id,'req-live');
    assert.equal(proof.production_activation_allowed,false);
    assert.equal(proof.auto_approval_allowed,false);
  } finally {
    DB.close();
  }
});


test('GEN2-42 production proof accepts a truly idle ledger without masking open blocked handoffs', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    await DB.prepare(
      `INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)`
    ).bind('ecosystem-discoveries-canonical',JSON.stringify({schema:'mel.ecosystem-discovery-ledger.v1',items:[]}),Date.now()).run();

    const idle=await proveEcosystemTeacherHandoff({DB},{
      developmentRepository:{ async get(){ return null; } },
    });
    assert.equal(idle.ok,true);
    assert.equal(idle.status,'GEN2_42_TEACHER_HANDOFF_IDLE_VERIFIED');
    assert.equal(idle.idle_verified,true);
    assert.equal(idle.open_handoff_count,0);
    assert.equal(idle.active_teacher_handoff_count,0);
    assert.equal(idle.job_id,null);
    assert.equal(idle.teacher_request_id,null);

    const blockedLedger={
      schema:'mel.ecosystem-discovery-ledger.v1',
      items:[{
        fingerprint:'blocked-proof',
        handoff:{job_id:'job-blocked',status:'QUEUED',teacher_request_id:null,closed:false},
      }],
    };
    await DB.prepare(
      `UPDATE capability_watch_state SET state_json=?,updated_at=? WHERE id=?`
    ).bind(JSON.stringify(blockedLedger),Date.now(),'ecosystem-discoveries-canonical').run();

    const blocked=await proveEcosystemTeacherHandoff({DB},{
      developmentRepository:{
        async get(id){
          return {id,status:'QUEUED',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},created_at:1,result_json:{}};
        },
      },
    });
    assert.equal(blocked.ok,false);
    assert.equal(blocked.status,'GEN2_42_TEACHER_HANDOFF_NOT_READY');
    assert.equal(blocked.idle_verified,false);
    assert.equal(blocked.open_handoff_count,1);
    assert.equal(blocked.blocked_distinct_job_count,1);
    assert.equal(blocked.blocked_queued_handoff_count,1);
    assert.equal(blocked.blocked_council_complete_handoff_count,0);
    assert.equal(blocked.blocked_other_handoff_count,0);

    // A fresh owner approval still QUEUED is backlog, not a broken handoff;
    // the same approval left untouched for over a day blocks again.
    const now=Date.parse('2026-10-26T08:00:00Z');
    const ownerLedger=at=>({schema:'mel.ecosystem-discovery-ledger.v1',items:[{fingerprint:'owner-approved',owner_decision:{status:'APPROVED',decided_at:at},handoff:{job_id:'job-owner',status:'QUEUED',teacher_request_id:null,closed:false}}]});
    const repo={async get(id){return {id,status:'QUEUED',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},created_at:1,result_json:{}};}};
    await DB.prepare(`UPDATE capability_watch_state SET state_json=?,updated_at=? WHERE id=?`).bind(JSON.stringify(ownerLedger(now-3600000)),Date.now(),'ecosystem-discoveries-canonical').run();
    const fresh=await proveEcosystemTeacherHandoff({DB},{now,developmentRepository:repo});
    assert.equal(fresh.ok,true);
    assert.equal(fresh.released_fresh_owner_queued_count,1);
    // A Council that got no AI answers (budget exhausted) is transient, not a broken handoff.
    const councilLedger={schema:'mel.ecosystem-discovery-ledger.v1',items:[{fingerprint:'council-down',handoff:{job_id:'job-council',status:'FAILED',retryable:false,code:'COUNCIL_INSUFFICIENT_RESPONSES',teacher_request_id:null,closed:false}}]};
    await DB.prepare(`UPDATE capability_watch_state SET state_json=?,updated_at=? WHERE id=?`).bind(JSON.stringify(councilLedger),Date.now(),'ecosystem-discoveries-canonical').run();
    const councilDown=await proveEcosystemTeacherHandoff({DB},{now,developmentRepository:{async get(id){return {id,status:'FAILED',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},created_at:1,result_json:{}};}}});
    assert.equal(councilDown.ok,true);
    assert.equal(councilDown.released_retryable_failure_count,1);
    await DB.prepare(`UPDATE capability_watch_state SET state_json=?,updated_at=? WHERE id=?`).bind(JSON.stringify(ownerLedger(now-2*86400000)),Date.now(),'ecosystem-discoveries-canonical').run();
    const stuck=await proveEcosystemTeacherHandoff({DB},{now,developmentRepository:repo});
    assert.equal(stuck.ok,false);
    assert.equal(stuck.status,'GEN2_42_TEACHER_HANDOFF_NOT_READY');
  } finally {
    DB.close();
  }
});


test('GEN2-42 production proof accepts only fully Teacher-proven open progress', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={
      schema:'mel.ecosystem-discovery-ledger.v1',
      items:[
        {fingerprint:'approved',handoff:{job_id:'job-approved',status:'TEACHER_APPROVED',teacher_request_id:'req-approved',closed:false}},
        {fingerprint:'review',handoff:{job_id:'job-review',status:'READY_FOR_REVIEW',teacher_request_id:'req-review',closed:false}},
      ],
    };
    await DB.prepare(`INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)`)
      .bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();
    const jobs={
      'job-approved':{id:'job-approved',status:'TEACHER_APPROVED',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},result_json:{teacher_bridge:{request:{request_id:'req-approved'}}}},
      'job-review':{id:'job-review',status:'READY_FOR_REVIEW',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},result_json:{teacher_bridge:{request:{request_id:'req-review'}}}},
    };
    const proof=await proveEcosystemTeacherHandoff({DB},{developmentRepository:{async get(id){return jobs[id]||null;}}});
    assert.equal(proof.ok,true);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_PROGRESS_VERIFIED');
    assert.equal(proof.progress_verified,true);
    assert.equal(proof.teacher_proven_handoff_count,2);
    assert.equal(proof.blocked_open_handoff_count,0);
  } finally { DB.close(); }
});


test('GEN2-42 release proof accepts mixed Teacher-proven progress while keeping blocked backlog observable', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={
      schema:'mel.ecosystem-discovery-ledger.v1',
      items:[
        {fingerprint:'teacher-proven',handoff:{job_id:'job-approved',status:'TEACHER_APPROVED',teacher_request_id:'req-approved',closed:false}},
        {fingerprint:'queued-backlog',handoff:{job_id:'job-queued',status:'QUEUED',teacher_request_id:null,closed:false}},
      ],
    };
    await DB.prepare(`INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)`)
      .bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();
    const jobs={
      'job-approved':{id:'job-approved',status:'TEACHER_APPROVED',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},result_json:{teacher_bridge:{request:{request_id:'req-approved'}}}},
      'job-queued':{id:'job-queued',status:'QUEUED',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},plan_json:{},result_json:{}},
    };
    const proof=await proveEcosystemTeacherHandoff({DB},{developmentRepository:{async get(id){return jobs[id]||null;}}});
    assert.equal(proof.ok,true);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_PROGRESS_VERIFIED');
    assert.equal(proof.progress_verified,true);
    assert.equal(proof.teacher_proven_handoff_count,1);
    assert.equal(proof.blocked_open_handoff_count,1);
    assert.equal(proof.open_handoff_count,2);
    assert.equal(proof.production_activation_allowed,false);
    assert.equal(proof.auto_approval_allowed,false);
  } finally { DB.close(); }
});

test('GEN2-42 release proof does not let a cancelled activity job block an idle release', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={
      schema:'mel.ecosystem-discovery-ledger.v1',
      items:[{fingerprint:'cleared',handoff:{job_id:'job-cleared',status:'TEACHER_APPROVED',teacher_request_id:'req-old',closed:false}}],
    };
    await DB.prepare(`INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)`)
      .bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();
    const jobs={
      'job-cleared':{id:'job-cleared',status:'CANCELLED',error:'ACTIVITY_LIST_RESET',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},result_json:{}},
    };
    const proof=await proveEcosystemTeacherHandoff({DB},{developmentRepository:{async get(id){return jobs[id]||null;}}});
    assert.equal(proof.ok,true);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_IDLE_VERIFIED');
    assert.equal(proof.open_handoff_count,0);
    assert.equal(proof.released_cancelled_count,0); // reconciled CANCELLED jobs are now closed, not released-open
    const persisted=JSON.parse((await DB.prepare(`SELECT state_json FROM capability_watch_state WHERE id=?`).bind('ecosystem-discoveries-canonical').first()).state_json);
    assert.equal(persisted.items[0].handoff.status,'CANCELLED');
    assert.equal(persisted.items[0].handoff.closed,true);
    assert.equal(persisted.items[0].handoff.completion_verified,false);
    assert.equal(proof.production_activation_allowed,false);
  } finally { DB.close(); }
});

test('GEN2-42 release proof keeps retryable failures observable but non-blocking', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={
      schema:'mel.ecosystem-discovery-ledger.v1',
      items:[
        {fingerprint:'retryable',handoff:{job_id:'job-retry',status:'FAILED',teacher_request_id:'req-retry',closed:false,retryable:true,code:'AUTONOMY_RUNTIME_RETRY_EXHAUSTED:CODE_HEAD_PIN_MISMATCH'}},
        {fingerprint:'approved',handoff:{job_id:'job-approved',status:'TEACHER_APPROVED',teacher_request_id:'req-approved',closed:false}},
      ],
    };
    await DB.prepare(`INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)`)
      .bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();
    const jobs={
      'job-retry':{id:'job-retry',status:'FAILED',error:'AUTONOMY_RUNTIME_RETRY_EXHAUSTED:CODE_HEAD_PIN_MISMATCH',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},result_json:{teacher_bridge:{request:{request_id:'req-retry'}}}},
      'job-approved':{id:'job-approved',status:'TEACHER_APPROVED',requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},result_json:{teacher_bridge:{request:{request_id:'req-approved'}}}},
    };
    const proof=await proveEcosystemTeacherHandoff({DB},{developmentRepository:{async get(id){return jobs[id]||null;}}});
    assert.equal(proof.ok,true);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_PROGRESS_VERIFIED');
    assert.equal(proof.open_handoff_count,1);
    assert.equal(proof.teacher_proven_handoff_count,1);
    assert.equal(proof.blocked_open_handoff_count,0);
    assert.equal(proof.released_retryable_failure_count,1);
    assert.equal(proof.released_retryable_failures[0].code,'AUTONOMY_RUNTIME_RETRY_EXHAUSTED:CODE_HEAD_PIN_MISMATCH');
  } finally { DB.close(); }
});


test('GEN2-42 production proof refuses a stale queued request even with persisted Council responses', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={
      schema:'mel.ecosystem-discovery-ledger.v1',
      items:[{
        fingerprint:'prepared-queued',
        handoff:{
          job_id:'job-prepared',
          status:'QUEUED',
          teacher_request_id:'req-old',
          candidate_sha:'b'.repeat(40),
          closed:false,
        },
      }],
    };
    await DB.prepare(
      `INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)`
    ).bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();

    let job={
      id:'job-prepared',
      status:'QUEUED',
      requested_by:'mel-autonomy',
      optional_context:{source:'ecosystem-watch'},
      created_at:1,
      plan_json:{
        preflight:{
          council:{
            status:'COMPLETE',
            responses:[{provider:'fixture-a'},{provider:'fixture-b'}],
          },
        },
      },
      result_json:{},
    };
    const before=structuredClone(job);
    let resumeCalls=0;
    let mirrorCalls=0;
    const repository={
      async get(id){ return id===job.id ? structuredClone(job) : null; },
    };

    const proof=await proveEcosystemTeacherHandoff({DB},{
      developmentRepository:repository,
      resumeTeacherRequest:async()=>{
        resumeCalls+=1;
        job={
          ...job,
          status:'WAITING_TEACHER',
          result_json:{
            teacher_bridge:{
              status:'WAITING_TEACHER',
              request:{
                request_id:'req-prepared',
                target_sha:'b'.repeat(40),
                provenance:{candidate_sha:'b'.repeat(40)},
              },
            },
          },
        };
        return job.result_json.teacher_bridge;
      },
      mirrorTeacherRequest:async()=>{
        mirrorCalls+=1;
        return {status:'MIRRORED',request_id:'req-prepared'};
      },
    });

    assert.equal(resumeCalls,0);
    assert.equal(mirrorCalls,0);
    assert.equal(proof.ok,false);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_NOT_READY');
    assert.equal(proof.teacher_request_id,null);
    assert.equal(proof.blocked_open_handoff_count,1);
    assert.deepEqual(job,before);
    assert.equal(proof.production_activation_allowed,false);
    assert.equal(proof.auto_approval_allowed,false);
  } finally {
    DB.close();
  }
});

test('GEN2-42 production proof still refuses an unprepared QUEUED handoff', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={
      schema:'mel.ecosystem-discovery-ledger.v1',
      items:[{
        fingerprint:'unprepared-queued',
        handoff:{job_id:'job-unprepared',status:'QUEUED',teacher_request_id:'req-stale',closed:false},
      }],
    };
    await DB.prepare(
      `INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)`
    ).bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();

    let resumeCalls=0;
    const proof=await proveEcosystemTeacherHandoff({DB},{
      developmentRepository:{
        async get(id){
          return {
            id,
            status:'QUEUED',
            requested_by:'mel-autonomy',
            optional_context:{source:'ecosystem-watch'},
            created_at:1,
            plan_json:{},
            result_json:{},
          };
        },
      },
      resumeTeacherRequest:async()=>{resumeCalls+=1;throw new Error('MUST_NOT_RUN');},
    });

    assert.equal(resumeCalls,0);
    assert.equal(proof.ok,false);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_NOT_READY');
    assert.equal(proof.blocked_open_handoff_count,1);
  } finally {
    DB.close();
  }
});


test('GEN2-42 release proof keeps a durably stale Teacher requeue observable but non-blocking', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={
      schema:'mel.ecosystem-discovery-ledger.v1',
      items:[{
        fingerprint:'capability:video.generate',
        handoff:{
          job_id:'job-stale-requeue',
          status:'QUEUED',
          teacher_request_id:'req-stale',
          candidate_sha:'a'.repeat(40),
          closed:false,
          attempts:2,
        },
      }],
    };
    await DB.prepare(
      `INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)`
    ).bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();

    let resumeCalls=0;
    const proof=await proveEcosystemTeacherHandoff({DB},{
      developmentRepository:{
        async get(id){
          if(id!=='job-stale-requeue') return null;
          return {
            id,
            status:'QUEUED',
            requested_by:'mel-autonomy',
            optional_context:{source:'ecosystem-watch',request_key:'capability:video.generate',roadmap_id:'GEN2-42'},
            created_at:1,
            updated_at:2,
            plan_json:{
              revision:{
                reason:'TEACHER_REQUEST_STALE_SHA',
                previous_request_id:'req-stale',
              },
            },
            result_json:{
              teacher_bridge_history:[{
                status:'STALE',
                request:{request_id:'req-stale'},
              }],
            },
          };
        },
      },
      resumeTeacherRequest:async()=>{resumeCalls+=1;throw new Error('MUST_NOT_RUN');},
    });

    assert.equal(resumeCalls,0);
    assert.equal(proof.ok,true);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_IDLE_VERIFIED');
    assert.equal(proof.idle_verified,true);
    assert.equal(proof.open_handoff_count,0);
    assert.equal(proof.blocked_open_handoff_count,0);
    assert.equal(proof.released_stale_teacher_requeue_count,1);
    assert.equal(proof.released_stale_teacher_requeues[0].job_id,'job-stale-requeue');
    assert.equal(proof.released_stale_teacher_requeues[0].teacher_request_id,null);
    assert.equal(proof.released_stale_teacher_requeues[0].candidate_sha,null);
    assert.equal(proof.released_stale_teacher_requeues[0].retryable,true);
    assert.equal(proof.released_stale_teacher_requeues[0].code,'TEACHER_REQUEST_STALE_SHA');
    assert.equal(proof.production_activation_allowed,false);
    assert.equal(proof.auto_approval_allowed,false);
  } finally {
    DB.close();
  }
});

test('GEN2-42 counts distinct blocked jobs, not duplicate capability fingerprints', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={items:[
      ...['one','two','three'].map(fingerprint=>({fingerprint,handoff:{job_id:'shared-ui-job',status:'QUEUED',teacher_request_id:'old-request',closed:false}})),
      {fingerprint:'four',handoff:{job_id:'other-job',status:'WAITING_DEPENDENCY',closed:false}},
    ]};
    await DB.prepare('INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)')
      .bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();
    const repository={async get(id){return {id,status:id==='shared-ui-job'?'QUEUED':'WAITING_DEPENDENCY',requested_by:'mel-autonomy',optional_context:{source:'autonomy-supervisor'},result_json:{},created_at:1};}};
    const proof=await proveEcosystemTeacherHandoff({DB},{developmentRepository:repository});
    assert.equal(proof.ok,false);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_NOT_READY');
    assert.equal(proof.blocked_open_handoff_count,3);
    assert.equal(proof.blocked_queued_handoff_count,3);
    assert.equal(proof.blocked_distinct_job_count,1);
    assert.equal(proof.released_waiting_dependency_count,1);
    assert.equal(proof.teacher_proven_handoff_count,0);
  } finally { DB.close(); }
});

test('a handoff that is only waiting on a dependency does not block the release', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={items:[{fingerprint:'wait',handoff:{job_id:'revenue-watch',status:'WAITING_DEPENDENCY',closed:false}}]};
    await DB.prepare('INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)')
      .bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();
    const repository={async get(){return {id:'revenue-watch',status:'WAITING_DEPENDENCY',requested_by:'mel-autonomy',optional_context:{source:'autonomy-supervisor'},result_json:{},created_at:1};}};
    const proof=await proveEcosystemTeacherHandoff({DB},{developmentRepository:repository});
    assert.equal(proof.ok,true);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_IDLE_VERIFIED');
    assert.equal(proof.open_handoff_count,0);
    assert.equal(proof.released_waiting_dependency_count,1);
    assert.equal(proof.production_activation_allowed,false);
  } finally { DB.close(); }
});

test('GEN2-42 three discovery fingerprints sharing one unprepared D1 job remain blocked without duplicate Teacher attempts', async () => {
  const DB=sqliteD1();
  try {
    await migrate(DB);
    const ledger={schema:'mel.ecosystem-discovery-ledger.v1',items:[
      ...['first','second','third'].map(fingerprint=>({
        fingerprint,
        handoff:{job_id:'shared-job',status:'QUEUED',teacher_request_id:'old-stale-request',closed:false},
      })),
      {fingerprint:'unrelated',handoff:{job_id:'other-job',status:'REPAIR_REQUIRED',teacher_request_id:null,closed:false}},
    ]};
    await DB.prepare('INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)')
      .bind('ecosystem-discoveries-canonical',JSON.stringify(ledger),Date.now()).run();
    const lookedUp=[];
    let attempts=0;
    const repo={async get(id){
      lookedUp.push(id);
      return {id,status:id==='shared-job'?'QUEUED':'REPAIR_REQUIRED',
        requested_by:'mel-autonomy',optional_context:{source:'ecosystem-watch'},
        created_at:1,plan_json:{},result_json:{}};
    }};
    const proof=await proveEcosystemTeacherHandoff({DB},{
      developmentRepository:repo,
      resumeTeacherRequest:async()=>{attempts++;throw new Error('UNPREPARED_COUNCIL_MUST_NOT_RUN');},
      mirrorTeacherRequest:async()=>{attempts++;throw new Error('NO_TEACHER_REQUEST');},
    });
    assert.equal(proof.ok,false);
    assert.equal(proof.status,'GEN2_42_TEACHER_HANDOFF_NOT_READY');
    assert.equal(proof.open_handoff_count,4);
    assert.equal(proof.teacher_proven_handoff_count,0);
    assert.equal(proof.blocked_queued_handoff_count,3);
    assert.equal(proof.blocked_other_handoff_count,1);
    assert.equal(proof.blocked_distinct_job_count,2);
    assert.equal(attempts,0);
    assert.equal(lookedUp.filter(id=>id==='shared-job').length,1);
    assert.equal(proof.production_activation_allowed,false);
    assert.equal(proof.auto_approval_allowed,false);
    // Historical request IDs are retained for diagnosis, but are not current proof.
    assert.equal(proof.open_handoffs.filter(row=>row.teacher_request_id==='old-stale-request').length,3);
    assert.equal(proof.teacher_request_id,null);
    assert.equal(proof.progress_verified,false);
  } finally { DB.close(); }
});

test('GEN2-42 release does not resume a QUEUED job with an incomplete Council preflight', async () => {
  const incompleteStatuses=['DEGRADED','PENDING',null];
  for (const status of incompleteStatuses) {
    const job={
      id:'queued-council-incomplete',
      status:'QUEUED',
      requested_by:'mel-autonomy',
      optional_context:{source:'ecosystem-watch'},
      plan_json:{preflight:{council:status===null ? {} : {status}}},
      result_json:{},
    };
    const ledger={items:[{fingerprint:'incomplete',handoff:{
      job_id:job.id,status:'QUEUED',teacher_request_id:null,closed:false,
    }}]};
    let attempted=0;
    const result=await reconcileDiscoveryJobs({},ledger,{
      repository:{async get(){return structuredClone(job);}},
      resumeQueued:false,
      resumeTeacherRequest:async()=>{attempted++;throw Error('INCOMPLETE_COUNCIL_MUST_NOT_RESUME');},
    });
    assert.equal(attempted,0);
    assert.equal(result.resumed,null);
    assert.equal(result.ledger.items[0].handoff.status,'QUEUED');
  }
});


test('GEN2-42 reconciles foreign repair references without mutating jobs or fabricating completion', async () => {
  const DB = sqliteD1();
  try {
    await migrate(DB);
    const ledger = { items: [
      { fingerprint: 'capability:distinct', handoff: { job_id: 'foreign', status: 'REPAIR_REQUIRED', teacher_request_id: 'foreign-teacher', teacher_verdict: 'APPROVE_PLAN', candidate_sha: 'a'.repeat(40), ci_run_id: 42, closed: false } },
    ] };
    const job = { id: 'foreign', requested_by: 'mel-autonomy', status: 'REPAIR_REQUIRED', optional_context: { source: 'autonomy-supervisor', roadmap_id: 'ROADMAP-PROOF-GEN2-05' }, result_json: { teacher_bridge: { request: { request_id: 'foreign-teacher' } } } };
    const before = structuredClone(job);
    await DB.prepare('INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)').bind('ecosystem-discoveries-canonical', JSON.stringify(ledger), 1).run();
    const options = { developmentRepository: { async get(id) { return id === job.id ? job : null; } },
      resumeTeacherRequest: async () => { throw new Error('MUST_NOT_RESUME'); },
      mirrorTeacherRequest: async () => { throw new Error('MUST_NOT_MIRROR'); } };
    const proof = await proveEcosystemTeacherHandoff({ DB }, options);
    assert.equal(proof.status, 'GEN2_42_TEACHER_HANDOFF_IDLE_VERIFIED');
    assert.equal(proof.teacher_proven_handoff_count, 0);
    assert.equal(proof.released_retryable_failure_count, 1);
    assert.equal(proof.production_activation_allowed, false);
    assert.equal(proof.auto_approval_allowed, false);
    const stored = JSON.parse((await DB.prepare('SELECT state_json FROM capability_watch_state WHERE id=?').bind('ecosystem-discoveries-canonical').first()).state_json);
    const handoff = stored.items[0].handoff;
    assert.equal(handoff.status, 'FAILED');
    assert.equal(handoff.retryable, true);
    assert.equal(handoff.closed, false);
    assert.equal(handoff.job_id, null);
    assert.equal(handoff.teacher_request_id, null);
    assert.equal(handoff.teacher_verdict, null);
    assert.equal(handoff.candidate_sha, null);
    assert.equal(handoff.ci_run_id, null);
    assert.equal(handoff.completion_verified, false);
    assert.deepEqual(job, before);
    const second = await reconcileDiscoveryJobs({ DB }, stored, { repository: options.developmentRepository });
    assert.equal(second.changed, false);
  } finally { DB.close(); }
});

test('GEN2-42 never resumes another discovery key, and a genuine repair still blocks release', async () => {
  const DB = sqliteD1();
  try {
    await migrate(DB);
    const ledger = { items: [
      { fingerprint: 'capability:wrong', handoff: { job_id: 'other', status: 'COUNCIL_COMPLETE', closed: false } },
      { fingerprint: 'capability:right', handoff: { job_id: 'right', status: 'REPAIR_REQUIRED', teacher_request_id: 'right-teacher', closed: false } },
    ] };
    const jobs = {
      other: { id: 'other', requested_by: 'mel-autonomy', status: 'COUNCIL_COMPLETE', optional_context: { source: 'ecosystem-watch', roadmap_id: 'GEN2-42', request_key: 'capability:other' } },
      right: { id: 'right', requested_by: 'mel-autonomy', status: 'REPAIR_REQUIRED', optional_context: { source: 'ecosystem-watch', roadmap_id: 'GEN2-42', request_key: 'capability:right' }, result_json: { teacher_bridge: { request: { request_id: 'right-teacher' } } } },
    };
    await DB.prepare('INSERT INTO capability_watch_state(id,state_json,updated_at) VALUES(?,?,?)').bind('ecosystem-discoveries-canonical', JSON.stringify(ledger), 1).run();
    let resumes = 0;
    const proof = await proveEcosystemTeacherHandoff({ DB }, {
      developmentRepository: { async get(id) { return jobs[id] || null; } },
      resumeTeacherRequest: async () => { resumes++; throw new Error('MUST_NOT_RESUME'); },
    });
    assert.equal(resumes, 0);
    assert.equal(proof.ok, false);
    assert.equal(proof.status, 'GEN2_42_TEACHER_HANDOFF_NOT_READY');
    assert.equal(proof.blocked_repair_required_handoff_count, 1);
    assert.equal(proof.released_retryable_failure_count, 1);
  } finally { DB.close(); }
});
