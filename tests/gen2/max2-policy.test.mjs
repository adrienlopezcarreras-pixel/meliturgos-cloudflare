import test from 'node:test';
import assert from 'node:assert/strict';
import { decideMax2Step } from '../../src/evolution/max2-policy.js';
const base = {
  "ownerStop": false,
  "launchApproved": true,
  "authorizedSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "runningSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "leaseAvailable": true,
  "scope": "normal",
  "activeJobId": "job-1",
  "job": {
    "id": "job-1",
    "revision": 3,
    "phase": "IMPLEMENT",
    "execution": "cloud"
  },
  "cloudAuthorized": true,
  "budget": {
    "remaining": 100,
    "completionReserve": 60,
    "stepEstimate": 40
  }
};
const cases = [
  [
    "exact budget boundary",
    {},
    "PROPOSE_CLOUD_STEP"
  ],
  [
    "owner STOP",
    {
      "ownerStop": true
    },
    "WAIT",
    "OWNER_STOP_OR_UNKNOWN"
  ],
  [
    "missing STOP",
    {
      "ownerStop": null
    },
    "WAIT",
    "OWNER_STOP_OR_UNKNOWN"
  ],
  [
    "stale SHA",
    {
      "runningSha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    },
    "WAIT",
    "LAUNCH_NOT_QUALIFIED"
  ],
  [
    "short SHA",
    {
      "authorizedSha": "a",
      "runningSha": "a"
    },
    "WAIT",
    "LAUNCH_NOT_QUALIFIED"
  ],
  [
    "approval absent",
    {
      "launchApproved": false
    },
    "WAIT",
    "LAUNCH_NOT_QUALIFIED"
  ],
  [
    "lease busy",
    {
      "leaseAvailable": false
    },
    "WAIT",
    "LEASE_UNAVAILABLE"
  ],
  [
    "no active job",
    {
      "activeJobId": null
    },
    "WAIT",
    "NO_ACTIVE_JOB_ADMISSION_SEPARATE"
  ],
  [
    "foreign job",
    {
      "job": {
        "id": "job-2",
        "revision": 3,
        "phase": "IMPLEMENT",
        "execution": "cloud"
      }
    },
    "WAIT",
    "CANONICAL_JOB_UNKNOWN"
  ],
  [
    "missing revision",
    {
      "job": {
        "id": "job-1",
        "revision": null,
        "phase": "IMPLEMENT",
        "execution": "cloud"
      }
    },
    "WAIT",
    "CANONICAL_JOB_UNKNOWN"
  ],
  [
    "repair scope unknown",
    {
      "scope": "repair"
    },
    "WAIT",
    "REPAIR_SCOPE_UNKNOWN"
  ],
  [
    "repair scope mismatch",
    {
      "scope": "repair",
      "repairJobId": "job-2"
    },
    "WAIT",
    "OUTSIDE_REPAIR_SCOPE"
  ],
  [
    "repair exact match",
    {
      "scope": "repair",
      "repairJobId": "job-1"
    },
    "PROPOSE_CLOUD_STEP"
  ],
  [
    "unknown scope",
    {
      "scope": "other"
    },
    "WAIT",
    "UNKNOWN_SCOPE"
  ],
  [
    "reserve protected",
    {
      "budget": {
        "remaining": 99,
        "completionReserve": 60,
        "stepEstimate": 40
      }
    },
    "WAIT",
    "INSUFFICIENT_COMPLETION_BUDGET"
  ],
  [
    "budget unknown",
    {
      "budget": null
    },
    "WAIT",
    "BUDGET_UNKNOWN"
  ],
  [
    "invalid cost",
    {
      "budget": {
        "remaining": 100,
        "completionReserve": 60,
        "stepEstimate": 0
      }
    },
    "WAIT",
    "BUDGET_UNKNOWN"
  ],
  [
    "negative reserve",
    {
      "budget": {
        "remaining": 100,
        "completionReserve": -1,
        "stepEstimate": 40
      }
    },
    "WAIT",
    "BUDGET_UNKNOWN"
  ],
  [
    "cloud forbidden",
    {
      "cloudAuthorized": false
    },
    "WAIT",
    "CLOUD_UNAUTHORIZED"
  ],
  [
    "deterministic despite exhausted budget",
    {
      "job": {
        "id": "job-1",
        "revision": 3,
        "phase": "RECONCILE",
        "execution": "deterministic"
      },
      "budget": {
        "remaining": 0
      }
    },
    "PROPOSE_DETERMINISTIC_STEP"
  ],
  [
    "reconciliation never calls cloud",
    {
      "job": {
        "id": "job-1",
        "revision": 3,
        "phase": "RECONCILE",
        "execution": "cloud"
      }
    },
    "WAIT",
    "RECONCILIATION_MUST_BE_DETERMINISTIC"
  ],
  [
    "local authorized",
    {
      "job": {
        "id": "job-1",
        "revision": 3,
        "phase": "IMPLEMENT",
        "execution": "local"
      },
      "localAuthorized": true,
      "localReady": true,
      "budget": null
    },
    "PROPOSE_LOCAL_STEP"
  ],
  [
    "local disabled",
    {
      "job": {
        "id": "job-1",
        "revision": 3,
        "phase": "IMPLEMENT",
        "execution": "local"
      },
      "localAuthorized": false,
      "localReady": true
    },
    "WAIT",
    "LOCAL_UNAVAILABLE_OR_UNAUTHORIZED"
  ],
  [
    "local absent",
    {
      "job": {
        "id": "job-1",
        "revision": 3,
        "phase": "IMPLEMENT",
        "execution": "local"
      },
      "localAuthorized": true,
      "localReady": false
    },
    "WAIT",
    "LOCAL_UNAVAILABLE_OR_UNAUTHORIZED"
  ],
  [
    "unknown phase",
    {
      "job": {
        "id": "job-1",
        "revision": 3,
        "phase": "DONE",
        "execution": "cloud"
      }
    },
    "WAIT",
    "UNKNOWN_PHASE"
  ],
  [
    "unknown execution",
    {
      "job": {
        "id": "job-1",
        "revision": 3,
        "phase": "IMPLEMENT",
        "execution": "other"
      }
    },
    "WAIT",
    "UNKNOWN_EXECUTION"
  ]
];
for (const [name, patch, kind, reason] of cases) {
  test(name, () => {
    const input = {...base,...patch};
    const before = JSON.stringify(input);
    const out = decideMax2Step(input);
    assert.equal(out.kind,kind);
    if (reason) assert.equal(out.reason,reason);
    assert.equal(JSON.stringify(input),before);
    assert.deepEqual(decideMax2Step(input),out);
    if (kind !== 'WAIT') {
      assert.equal(out.jobId,input.job.id);
      assert.equal(out.revision,input.job.revision);
      assert.equal(out.authorizedSha,input.authorizedSha);
    }
  });
}
