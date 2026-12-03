import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { registerPlatformControlCapabilities } from '../../src/capabilities/platform-control-capabilities.js';
import { D1GitHubActionRelayStore } from '../../src/platform/github-action-relay.js';
import { githubActionRelayApi } from '../../src/api/github-action-relay-api.js';
import { classifyHttpAuthSurface } from '../../src/security/http-auth-policy.js';

const TOKEN = 'r'.repeat(64);
const WORKFLOW = 'gen2-36-provider-write-smoke.yml';

function approved(id) {
  return {
    owner: 'adrien',
    permissions: [],
    requestId: 'github-relay-test',
    approvedCapabilities: [id],
  };
}

test('GitHub relay persists heartbeat, queues, atomically claims and completes one dispatch', async () => {
  const db = sqliteD1();
  try {
    const store = new D1GitHubActionRelayStore(db);
    let health = await store.health();
    assert.equal(health.online, false);

    health = await store.heartbeat({ metadata: { run_id: 12 } });
    assert.equal(health.online, true);
    assert.equal(health.metadata.run_id, 12);

    const queued = await store.enqueue({
      workflow: WORKFLOW,
      ref: 'main',
      inputs: { smoke: true },
    });
    assert.match(queued.id, /^gh-relay-/);
    assert.equal(queued.status, 'QUEUED');

    const claimed = await store.claim();
    assert.equal(claimed.id, queued.id);
    assert.equal(claimed.status, 'CLAIMED');
    assert.equal(await store.claim(), null);

    const completed = await store.complete(queued.id, {
      status: 'DISPATCHED',
      result: { accepted: true, http_status: 204 },
    });
    assert.equal(completed.status, 'DISPATCHED');
    assert.equal(completed.result.http_status, 204);
  } finally {
    db.close();
  }
});

test('GitHub relay never returns another executor\'s claim after a zero-row CAS', async () => {
  // Simulate the race: the SELECT sees QUEUED but a competing executor wins
  // the conditional UPDATE before this worker can claim the same job.
  let readsOfClaimedRow = 0;
  let casAttempts = 0;
  const db = {
    prepare(sql) {
      const statement = {
        bind() { return statement; },
        async run() {
          if (sql.includes("SET status='CLAIMED'")) {
            casAttempts += 1;
            return { meta: { changes: 0 } };
          }
          return { meta: { changes: 0 } };
        },
        async first() {
          if (sql.includes("WHERE status='QUEUED'")) return { id: 'already-claimed-by-peer' };
          if (sql.includes('WHERE id=?')) {
            readsOfClaimedRow += 1;
            return { id: 'already-claimed-by-peer', status: 'CLAIMED', claimed_at: 42 };
          }
          return null;
        },
      };
      return statement;
    },
  };
  const store = new D1GitHubActionRelayStore(db);
  assert.equal(await store.claim({ now: 43 }), null);
  assert.equal(casAttempts, 3, 'the bounded retry cannot acquire the competing claim');
  assert.equal(readsOfClaimedRow, 0, 'the loser must not borrow another worker\'s lease');
});

test('GitHub workflow control falls back to the live D1 Actions relay without a persistent GitHub token', async () => {
  const db = sqliteD1();
  try {
    const store = new D1GitHubActionRelayStore(db);
    await store.heartbeat({ metadata: { run_id: 44 } });

    let networkCalls = 0;
    const bus = new CapabilityBus();
    registerPlatformControlCapabilities(bus, {
      env: {
        DB: db,
        MEL_GITHUB_REPOSITORY: 'owner/repo',
        MEL_GITHUB_WRITABLE_WORKFLOWS: WORKFLOW,
      },
      fetchImpl: async () => {
        networkCalls += 1;
        throw new Error('DIRECT_GITHUB_NETWORK_MUST_NOT_BE_USED');
      },
    });

    const health = await bus.refreshHealth('github.actions.workflow.dispatch');
    assert.equal(health.health, 'HEALTHY');

    const result = await bus.execute('github.actions.workflow.dispatch', {
      workflow: WORKFLOW,
      ref: 'main',
      inputs: { smoke: true },
    }, approved('github.actions.workflow.dispatch'));

    assert.equal(result.accepted, true);
    assert.equal(result.transport, 'd1-github-actions-relay');
    assert.equal(result.status, 'QUEUED');
    assert.match(result.relay_job_id, /^gh-relay-/);
    assert.equal(result.workflow_run_id, 0);
    assert.equal(networkCalls, 0);

    const status = await bus.execute('github.actions.workflow.dispatch.status', {
      job_id: result.relay_job_id,
    }, { owner: 'adrien', permissions: [], requestId: 'relay-status' });
    assert.equal(status.status, 'QUEUED');
    assert.equal(status.workflow, WORKFLOW);
  } finally {
    db.close();
  }
});

test('GitHub relay capability refuses to queue while no relay consumer heartbeat is live', async () => {
  const db = sqliteD1();
  try {
    const bus = new CapabilityBus();
    registerPlatformControlCapabilities(bus, {
      env: {
        DB: db,
        MEL_GITHUB_REPOSITORY: 'owner/repo',
        MEL_GITHUB_WRITABLE_WORKFLOWS: WORKFLOW,
      },
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });

    const health = await bus.refreshHealth('github.actions.workflow.dispatch');
    assert.equal(health.health, 'DEGRADED');

    await assert.rejects(
      () => bus.execute('github.actions.workflow.dispatch', {
        workflow: WORKFLOW,
        ref: 'main',
      }, approved('github.actions.workflow.dispatch')),
      error => error?.code === 'GITHUB_ACTION_RELAY_OFFLINE',
    );
  } finally {
    db.close();
  }
});

test('live approved GitHub relay takes precedence over a configured but unusable direct token', async () => {
  const db = sqliteD1();
  try {
    const relay = new D1GitHubActionRelayStore(db);
    await relay.heartbeat({ metadata: { run_id: 42 } });
    let directCalls = 0;
    const bus = new CapabilityBus();
    registerPlatformControlCapabilities(bus, {
      env: {
        DB: db,
        MEL_GITHUB_REPOSITORY: 'owner/repo',
        MEL_GITHUB_TOKEN: 'stale-direct-token',
        MEL_GITHUB_WRITABLE_WORKFLOWS: WORKFLOW,
      },
      fetchImpl: async () => {
        directCalls += 1;
        throw new Error('DIRECT_GITHUB_NETWORK_MUST_NOT_BE_USED_WHILE_RELAY_IS_ONLINE');
      },
    });

    assert.equal((await bus.refreshHealth('github.actions.workflow.dispatch')).health, 'HEALTHY');
    await assert.rejects(
      () => bus.execute('github.actions.workflow.dispatch', { workflow: WORKFLOW, ref: 'main' }, {
        owner: 'adrien', permissions: [], requestId: 'relay-approval-denial',
      }),
      error => error?.code === 'EXPLICIT_APPROVAL_REQUIRED',
    );
    const result = await bus.execute('github.actions.workflow.dispatch', {
      workflow: WORKFLOW,
      ref: 'main',
    }, approved('github.actions.workflow.dispatch'));
    assert.equal(result.accepted, true);
    assert.equal(result.transport, 'd1-github-actions-relay');
    assert.match(result.relay_job_id, /^gh-relay-/);
    assert.equal(directCalls, 0);
  } finally {
    db.close();
  }
});

test('offline GitHub relay preserves configured direct-token path without duplicate dispatch', async () => {
  const db = sqliteD1();
  try {
    let dispatchCalls = 0;
    const bus = new CapabilityBus();
    registerPlatformControlCapabilities(bus, {
      env: {
        DB: db,
        MEL_GITHUB_REPOSITORY: 'owner/repo',
        MEL_GITHUB_TOKEN: 'direct-token',
        MEL_GITHUB_WRITABLE_WORKFLOWS: WORKFLOW,
      },
      fetchImpl: async (_url, init) => {
        if (init?.method === 'POST') dispatchCalls += 1;
        return new Response(null, { status: 204 });
      },
    });
    const result = await bus.execute('github.actions.workflow.dispatch', {
      workflow: WORKFLOW, ref: 'main',
    }, approved('github.actions.workflow.dispatch'));
    assert.equal(result.transport, 'direct-github-api');
    assert.equal(dispatchCalls, 1);
  } finally {
    db.close();
  }
});

test('internal GitHub relay API accepts durable Dev Bridge auth and rejects unrelated bearer auth', async () => {
  const db = sqliteD1();
  try {
    const env = { DB: db, MEL_DEV_BRIDGE_TOKEN: TOKEN };
    const unauthorized = await githubActionRelayApi(
      new Request('https://mel.test/api/internal/github-action-relay/heartbeat', {
        method: 'POST',
        headers: { authorization: 'Bearer owner-password', 'content-type': 'application/json' },
        body: '{}',
      }),
      env,
    );
    assert.equal(unauthorized.status, 401);

    const heartbeat = await githubActionRelayApi(
      new Request('https://mel.test/api/internal/github-action-relay/heartbeat', {
        method: 'POST',
        headers: { authorization: 'Bearer '+TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify({ run_id: 91, repository: 'owner/repo' }),
      }),
      env,
    );
    assert.equal(heartbeat.status, 200);
    assert.equal((await heartbeat.json()).health.online, true);

    const store = new D1GitHubActionRelayStore(db);
    const queued = await store.enqueue({ workflow: WORKFLOW, ref: 'main' });

    const claim = await githubActionRelayApi(
      new Request('https://mel.test/api/internal/github-action-relay/claim', {
        method: 'POST',
        headers: { authorization: 'Bearer '+TOKEN, 'content-type': 'application/json' },
        body: '{}',
      }),
      env,
    );
    const claimed = await claim.json();
    assert.equal(claimed.job.id, queued.id);
    assert.equal(claimed.job.status, 'CLAIMED');

    const result = await githubActionRelayApi(
      new Request('https://mel.test/api/internal/github-action-relay/result', {
        method: 'POST',
        headers: { authorization: 'Bearer '+TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify({
          job_id: queued.id,
          status: 'DISPATCHED',
          result: { accepted: true, http_status: 204 },
        }),
      }),
      env,
    );
    assert.equal(result.status, 200);
    assert.equal((await result.json()).job.status, 'DISPATCHED');
  } finally {
    db.close();
  }
});




test('relay workflow uses GitHub Actions OIDC and no Cloudflare/Dev Bridge transport credential', async () => {
  const source = await readFile(new URL('../../.github/workflows/github-action-relay.yml', import.meta.url), 'utf8');
  assert.match(source, /id-token:\s*write/);
  assert.match(source, /ACTIONS_ID_TOKEN_REQUEST_URL/);
  assert.match(source, /audience=meliturgos-worker/);
  assert.match(source, /MEL_GITHUB_OIDC_TOKEN/);
  assert.doesNotMatch(source, /CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(source, /CLOUDFLARE_ACCOUNT_ID/);
  assert.doesNotMatch(source, /MEL_DEV_BRIDGE_TOKEN:\s*\$\{\{ secrets\.MEL_DEV_BRIDGE_TOKEN \}\}/);
  assert.doesNotMatch(source, /MEL_R2_BUCKET/);
});


test('router bypasses API version auth for the scoped GitHub relay endpoint', async () => {
  const source = await readFile(new URL('../../src/router.js', import.meta.url), 'utf8');
  const relayIndex = source.indexOf("rawUrl.pathname.startsWith('/api/internal/github-action-relay/')");
  const versionIndex = source.indexOf("const resolution = resolveApiVersionRequest(request, { handler: 'router' });");
  assert.ok(relayIndex >= 0);
  assert.ok(versionIndex > relayIndex);
});


test('HTTP auth policy delegates the scoped GitHub relay endpoint to its OIDC handler', () => {
  const policy = classifyHttpAuthSurface(
    new Request('https://mel.test/api/internal/github-action-relay/heartbeat', { method: 'POST' }),
  );
  assert.equal(policy.kind, 'DELEGATED_STRONG_AUTH');
});


test('relay heartbeat stores only sanitized bounded GitHub read snapshot metadata', async () => {
  const db=sqliteD1();
  try {
    const env={DB:db,MEL_DEV_BRIDGE_TOKEN:TOKEN};
    const heartbeat=await githubActionRelayApi(
      new Request('https://mel.test/api/internal/github-action-relay/heartbeat',{
        method:'POST',
        headers:{authorization:'Bearer '+TOKEN,'content-type':'application/json'},
        body:JSON.stringify({
          run_id:77,
          repository:'owner/repo',
          repository_metadata:{
            id:42,name:'repo',full_name:'owner/repo',private:true,archived:false,disabled:false,
            visibility:'private',default_branch:'main',pushed_at:'2026-10-01T07:00:00Z',updated_at:'2026-10-01T07:01:00Z',
            token:'must-not-persist',
          },
          actions_runs:Array.from({length:60},(_,i)=>({
            id:i+1,name:'ci',event:'push',status:'completed',conclusion:'success',head_branch:'main',
            head_sha:'a'.repeat(40),run_number:i+1,created_at:'2026-10-01T07:00:00Z',updated_at:'2026-10-01T07:01:00Z',
            html_url:'https://github.com/owner/repo/actions/runs/'+(i+1),secret:'must-not-persist',
          })),
          snapshot_at:'2026-10-01T07:02:00.000Z',
          arbitrary_secret:'must-not-persist',
        }),
      }),
      env,
    );
    assert.equal(heartbeat.status,200);
    const health=await new D1GitHubActionRelayStore(db).health();
    assert.equal(health.metadata.repository,'owner/repo');
    assert.equal(health.metadata.repository_metadata.full_name,'owner/repo');
    assert.equal(health.metadata.actions_runs.length,50);
    assert.equal(health.metadata.snapshot_at,'2026-10-01T07:02:00.000Z');
    const serialized=JSON.stringify(health.metadata);
    assert.equal(serialized.includes('must-not-persist'),false);
    assert.equal(serialized.includes('arbitrary_secret'),false);
  } finally {
    db.close();
  }
});


test('relay runner publishes repository metadata and recent Actions runs with each heartbeat', async () => {
  const source=await readFile(new URL('../../scripts/github-action-relay-runner.mjs',import.meta.url),'utf8');
  assert.match(source,/async function readSnapshot\(\)/);
  assert.match(source,/\/repos\/\$\{REPOSITORY\}\/actions\/runs\?per_page=50/);
  assert.match(source,/repository_metadata/);
  assert.match(source,/actions_runs/);
  assert.match(source,/snapshot_at/);
  assert.match(source,/\/api\/internal\/github-action-relay\/heartbeat/);
});

test('relay terminal result cannot overwrite a concurrent winner', async () => {
  const db = sqliteD1();
  try {
    const winner = new D1GitHubActionRelayStore(db);
    const loser = new D1GitHubActionRelayStore(db);
    const queued = await winner.enqueue({workflow: WORKFLOW, ref:'main', now:100});
    await winner.claim({now:101});
    const originalGet = loser.get.bind(loser);
    let injected = false;
    loser.get = async id => {
      const row = await originalGet(id);
      if (!injected) {
        injected = true;
        await winner.complete(id, {status:'DISPATCHED', result:{accepted:true,http_status:204}, now:102});
      }
      return row;
    };
    await assert.rejects(() => loser.complete(queued.id, {status:'FAILED', error:'late failure', now:103}),
      error => error.code === 'GITHUB_RELAY_JOB_NOT_CLAIMABLE' && error.status === 409);
    const row = await winner.get(queued.id);
    assert.equal(row.status,'DISPATCHED');
    assert.equal(row.result.http_status,204);
    assert.equal(row.completed_at,102);
    const replay = await winner.complete(queued.id,{status:'DISPATCHED',result:{accepted:false},now:104});
    assert.deepEqual(replay,row);
  } finally { db.close(); }
});

test('relay concurrent same-status completion preserves the first receipt', async () => {
  const db = sqliteD1();
  try {
    const first = new D1GitHubActionRelayStore(db);
    const second = new D1GitHubActionRelayStore(db);
    const job = await first.enqueue({workflow:WORKFLOW,ref:'main',now:100});
    await first.claim({now:101});
    const get = second.get.bind(second);
    let injected = false;
    second.get = async id => {
      const row = await get(id);
      if (!injected) {
        injected = true;
        await first.complete(id,{status:'DISPATCHED',result:{receipt:'first'},now:102});
      }
      return row;
    };
    const result = await second.complete(job.id,{status:'DISPATCHED',result:{receipt:'second'},now:103});
    assert.equal(result.result.receipt,'first');
    assert.equal(result.completed_at,102);
  } finally { db.close(); }
});

test('relay health detects stale claims without redispatch or changing receipts', async () => {
  const db = sqliteD1();
  try {
    const store = new D1GitHubActionRelayStore(db);
    const old = await store.enqueue({workflow:WORKFLOW,ref:'main',now:100});
    await store.claim({now:101});
    const fresh = await store.enqueue({workflow:WORKFLOW,ref:'main',now:600000});
    await store.claim({now:600001});
    const queued = await store.enqueue({workflow:WORKFLOW,ref:'main',now:600002});
    const health = await store.heartbeat({now:600101});
    assert.equal(health.online,true);
    assert.equal(health.stale_claims,1);
    assert.equal(health.stale_claim_threshold_ms,600000);
    assert.equal((await store.get(old.id)).status,'CLAIMED');
    assert.equal((await store.get(fresh.id)).status,'CLAIMED');
    assert.equal((await store.claim({now:600102})).id,queued.id);
    assert.equal(await store.claim({now:600103}),null);
    await store.complete(old.id,{status:'DISPATCHED',result:{accepted:true},now:600104});
    assert.equal((await store.health({now:600105})).stale_claims,0);
  } finally { db.close(); }
});

test('reconciliation candidates are bounded, authenticated, oldest first and read-only', async () => {
  const db = sqliteD1();
  try {
    const store = new D1GitHubActionRelayStore(db);
    const now = Date.now();
    for (const [id, age] of [['oldest',900000],['older',800000],['fresh',1000]]) {
      await store.enqueue({id,workflow:WORKFLOW,ref:'main',inputs:{secret:'not-exported'},now:now-age-1});
      await store.claim({now:now-age});
    }
    await store.enqueue({id:'queued',workflow:WORKFLOW,ref:'main',now:now-900000});
    const env = {DB:db,MEL_DEV_BRIDGE_TOKEN:TOKEN};
    const request = (token,limit) => new Request('https://mel.test/api/internal/github-action-relay/reconciliation-candidates',{
      method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({limit})
    });
    assert.equal((await githubActionRelayApi(request('wrong',1),env)).status,401);
    const response = await githubActionRelayApi(request(TOKEN,1),env);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const data = await response.json();
    assert.deepEqual(data.candidates,[{id:'oldest',workflow:WORKFLOW,ref:'main',claimed_at:now-900000}]);
    assert.deepEqual((await store.reconciliationCandidates({now,limit:100})).map(x=>x.id),['oldest','older']);
    assert.equal((await store.get('oldest')).status,'CLAIMED');
    assert.equal((await store.get('queued')).status,'QUEUED');
    await store.complete('oldest',{status:'DISPATCHED',now});
    assert.deepEqual((await store.reconciliationCandidates({now})).map(x=>x.id),['older']);
  } finally { db.close(); }
});
