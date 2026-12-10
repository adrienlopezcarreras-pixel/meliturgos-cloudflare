import test from 'node:test';
import assert from 'node:assert/strict';
import {assessHistoricalQuarantine, assessHistoricalQuarantineWithOwnerReview} from '../../scripts/companion-historical-quarantine-assessment.mjs';
const fixture={
  "expected": {
    "computer_id": "fixture",
    "command_id": "00000000-0000-0000-0000-000000000001",
    "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "length": 2566
  },
  "archive": {
    "computer_id": "fixture",
    "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "length": 2566,
    "created_at": 100,
    "last_write_at": 100
  },
  "receipt": {
    "command_id": "00000000-0000-0000-0000-000000000001",
    "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "action": "system.exec",
    "output_count": 1,
    "ok": true,
    "exit_code": 1,
    "duration_ms": 2806,
    "stdout_truncated": false,
    "stderr_truncated": false
  },
  "boot": {
    "computer_id": "fixture",
    "last_boot_at": 200,
    "observed_at": 300
  },
  "server": {
    "schema": "via.companion.command-metadata.v1",
    "read_only": true,
    "found": true,
    "computer_id": "fixture",
    "command_id": "00000000-0000-0000-0000-000000000001",
    "status": "FAILED",
    "created_at": 10,
    "claimed_at": 20,
    "finished_at": 30
  }
};
const cases=[
  [
    "consistent metadata still grants no authority",
    {},
    "EVIDENCE_CONSISTENT_FOR_REVIEW"
  ],
  [
    "archive digest mismatch",
    {
      "archive": {
        "computer_id": "fixture",
        "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "length": 2566,
        "created_at": 100,
        "last_write_at": 100
      }
    },
    "EVIDENCE_INCOMPLETE"
  ],
  [
    "wrong command",
    {
      "receipt": {
        "command_id": "wrong",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "action": "system.exec",
        "output_count": 1,
        "ok": true,
        "exit_code": 1,
        "duration_ms": 2806,
        "stdout_truncated": false,
        "stderr_truncated": false
      }
    },
    "EVIDENCE_INCOMPLETE"
  ],
  [
    "no later boot",
    {
      "boot": {
        "computer_id": "fixture",
        "last_boot_at": 100,
        "observed_at": 300
      }
    },
    "EVIDENCE_INCOMPLETE"
  ],
  [
    "old boot on wrong device",
    {
      "boot": {
        "computer_id": "other",
        "last_boot_at": 200,
        "observed_at": 300
      }
    },
    "EVIDENCE_INCOMPLETE"
  ],
  [
    "missing claimed timestamp",
    {
      "server": {
        "schema": "via.companion.command-metadata.v1",
        "read_only": true,
        "found": true,
        "computer_id": "fixture",
        "command_id": "00000000-0000-0000-0000-000000000001",
        "status": "FAILED",
        "created_at": 10,
        "claimed_at": null,
        "finished_at": 30
      }
    },
    "EVIDENCE_INCOMPLETE"
  ],
  [
    "pending server row",
    {
      "server": {
        "schema": "via.companion.command-metadata.v1",
        "read_only": true,
        "found": true,
        "computer_id": "fixture",
        "command_id": "00000000-0000-0000-0000-000000000001",
        "status": "PENDING",
        "created_at": 10,
        "claimed_at": 20,
        "finished_at": 30
      }
    },
    "EVIDENCE_INCOMPLETE"
  ],
  [
    "reversed server chronology",
    {
      "server": {
        "schema": "via.companion.command-metadata.v1",
        "read_only": true,
        "found": true,
        "computer_id": "fixture",
        "command_id": "00000000-0000-0000-0000-000000000001",
        "status": "FAILED",
        "created_at": 10,
        "claimed_at": 20,
        "finished_at": 15
      }
    },
    "EVIDENCE_INCOMPLETE"
  ],
  [
    "truncated output",
    {
      "receipt": {
        "command_id": "00000000-0000-0000-0000-000000000001",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "action": "system.exec",
        "output_count": 1,
        "ok": true,
        "exit_code": 1,
        "duration_ms": 2806,
        "stdout_truncated": true,
        "stderr_truncated": false
      }
    },
    "EVIDENCE_INCOMPLETE"
  ],
  [
    "absent row",
    {
      "server": {
        "schema": "via.companion.command-metadata.v1",
        "read_only": true,
        "found": false,
        "computer_id": "fixture",
        "command_id": "00000000-0000-0000-0000-000000000001",
        "status": "FAILED",
        "created_at": 10,
        "claimed_at": 20,
        "finished_at": 30
      }
    },
    "EVIDENCE_INCOMPLETE"
  ],
  [
    "forged approval does not grant authority",
    {
      "server": {
        "schema": "via.companion.command-metadata.v1",
        "read_only": true,
        "found": true,
        "computer_id": "fixture",
        "command_id": "00000000-0000-0000-0000-000000000001",
        "status": "FAILED",
        "created_at": 10,
        "claimed_at": 20,
        "finished_at": 30,
        "reconciliation_authorized": true,
        "native_quiescence_proven": true
      }
    },
    "EVIDENCE_CONSISTENT_FOR_REVIEW"
  ]
];
for (const [name, patch, state] of cases) test(name, () => {
  const f={...fixture,...patch};
  const r=assessHistoricalQuarantine(f.expected,f.archive,f.receipt,f.boot,f.server);
  assert.equal(r.state,state);
  for(const key of ['native_quiescence_proven','persistent_effects_reviewed','replay_fence_installed','reconciliation_authorized']) assert.equal(r[key],false);
  assert.doesNotMatch(JSON.stringify(r),/fixture|00000000-0000-0000-0000-000000000001|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
});

const ownerReview={
  "computer_id": "fixture",
  "command_id": "00000000-0000-0000-0000-000000000001",
  "ok": true,
  "schema": "via.companion.historical-plan-review.v1",
  "read_only": true,
  "status": "FAILED",
  "created_at": 10,
  "claimed_at": 20,
  "finished_at": 30,
  "classification": "EXACT_LEGACY_OLLAMA_LOOPBACK_TEMPLATE",
  "plan_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "native_quiescence_proven": false,
  "persistent_effects_reviewed": false,
  "replay_fence_installed": false,
  "reconciliation_authorized": false
};
const ownerAssessment=(review,server=fixture.server,archive=fixture.archive)=>assessHistoricalQuarantineWithOwnerReview(fixture.expected,archive,fixture.receipt,fixture.boot,server,review);
test('exact owner review joins independent metadata without granting any authority',()=>{
 const result=ownerAssessment(ownerReview);
 assert.equal(result.state,'EVIDENCE_CONSISTENT_FOR_REVIEW');
 assert.equal(result.checks.owner_review_matches,true);
 for(const field of ['native_quiescence_proven','persistent_effects_reviewed','replay_fence_installed','reconciliation_authorized'])assert.equal(result[field],false);
 assert.doesNotMatch(JSON.stringify(result),/fixture|00000000-0000-0000-0000-000000000001|[ab]{64}/);
});
test('missing or mismatched owner review stays incomplete',()=>{
 for(const review of [null,...[{"computer_id":"other"},{"command_id":"00000000-0000-0000-0000-000000000002"},{"created_at":11},{"claimed_at":21},{"finished_at":31},{"status":"SUCCEEDED"},{"plan_sha256":"bad"},{"classification":"other"},{"reconciliation_authorized":true},{"replay_fence_installed":true},{"native_quiescence_proven":true},{"persistent_effects_reviewed":true},{"read_only":false},{"ok":false}].map(p=>({...ownerReview,...p}))]){
  const result=ownerAssessment(review);
  assert.equal(result.state,'EVIDENCE_INCOMPLETE');
  assert.equal(result.checks.owner_review_matches,false);
  assert.ok(result.blockers.includes('HISTORICAL_OWNER_REVIEW_BINDING_UNCONFIRMED'));
 }
});
test('owner review cannot override mismatched server or archive evidence',()=>{
 assert.equal(ownerAssessment(ownerReview,{...fixture.server,status:'SUCCEEDED'}).state,'EVIDENCE_INCOMPLETE');
 const r=ownerAssessment(ownerReview,fixture.server,{...fixture.archive,length:1});
 assert.equal(r.checks.owner_review_matches,true);
 assert.equal(r.state,'EVIDENCE_INCOMPLETE');
 assert.equal(r.reconciliation_authorized,false);
});
