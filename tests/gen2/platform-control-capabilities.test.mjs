import test from 'node:test';
import assert from 'node:assert/strict';

import { definition as githubDefinition } from '../../src/connectors/github.js';
import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { registerPlatformControlCapabilities } from '../../src/capabilities/platform-control-capabilities.js';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const OWNER = {
  owner: 'adrien',
  permissions: [],
  requestId: 'gen2-36-control-test',
};

function approved(id) {
  return { ...OWNER, approvedCapabilities: [id] };
}

function configuredEnv() {
  return {
    MEL_GITHUB_REPOSITORY: 'owner/repo',
    MEL_GITHUB_TOKEN: 'github-secret',
    MEL_GITHUB_WRITABLE_WORKFLOWS: 'gen2-36-provider-write-smoke.yml',
    CLOUDFLARE_API_TOKEN: 'cf-secret',
    CLOUDFLARE_ACCOUNT_ID: 'account123',
    MEL_CLOUDFLARE_SCRIPT: 'meliturgos',
  };
}

test('GEN2-36 registers only explicit-approval GitHub and Cloudflare mutation capabilities', () => {
  const bus = new CapabilityBus();
  const ids = registerPlatformControlCapabilities(bus, {
    env: configuredEnv(),
    includeVercel: true,
    fetchImpl: async () => json({}),
  });

  assert.deepEqual(ids, [
    'github.actions.workflow.dispatch',
    'cloudflare.deployments.create',
  ]);
  assert.equal(ids.some(id => id.startsWith('vercel.')), false);

  for (const id of ids) {
    const record = bus.describe(id);
    assert.equal(record.risk, 'HIGH');
    assert.equal(record.approval?.required, true);
    assert.equal(record.approval?.scope, id);
    assert.equal(bus.contract(id).explicit_approval_gate, true);
  }
});

test('GEN2-36 mutation handlers are never reached without exact owner approval', async () => {
  const calls = [];
  const bus = new CapabilityBus();
  registerPlatformControlCapabilities(bus, {
    env: configuredEnv(),
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init?.method || 'GET' });
      return json({});
    },
  });

  const attempts = [
    ['github.actions.workflow.dispatch', { workflow: 'gen2-36-provider-write-smoke.yml', ref: 'main' }],
    ['cloudflare.deployments.create', {
      versions: [{ version_id: '11111111-1111-4111-8111-111111111111', percentage: 100 }],
    }],
  ];

  for (const [id, input] of attempts) {
    await assert.rejects(
      () => bus.execute(id, input, OWNER),
      error => error?.code === 'EXPLICIT_APPROVAL_REQUIRED',
    );
  }
  assert.equal(calls.length, 0);
});

test('GitHub workflow dispatch is repository-fixed, workflow-allowlisted and body-bounded', async () => {
  const seen = [];
  const bus = new CapabilityBus();
  registerPlatformControlCapabilities(bus, {
    env: configuredEnv(),
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), init });
      return json({
        workflow_run_id: 42,
        run_url: 'https://api.github.com/repos/owner/repo/actions/runs/42',
        html_url: 'https://github.com/owner/repo/actions/runs/42',
      });
    },
  });

  const result = await bus.execute('github.actions.workflow.dispatch', {
    workflow: 'gen2-36-provider-write-smoke.yml',
    ref: 'candidate/gen2-36-platform-write-control',
    inputs: { smoke: true, count: 1, mode: 'bounded' },
  }, approved('github.actions.workflow.dispatch'));

  assert.equal(result.accepted, true);
  assert.equal(result.workflow_run_id, 42);
  const dispatchCall = seen.find(call => call.url.endsWith('/actions/workflows/gen2-36-provider-write-smoke.yml/dispatches'));
  assert.ok(dispatchCall);
  assert.equal(dispatchCall.init.method, 'POST');
  assert.equal(dispatchCall.init.redirect, 'manual');
  assert.equal(dispatchCall.init.headers.authorization, 'Bearer github-secret');
  assert.deepEqual(JSON.parse(dispatchCall.init.body), {
    ref: 'candidate/gen2-36-platform-write-control',
    inputs: { smoke: true, count: 1, mode: 'bounded' },
  });
  assert.equal(JSON.stringify(result).includes('github-secret'), false);

  await assert.rejects(
    () => bus.execute('github.actions.workflow.dispatch', {
      workflow: 'deploy-cloudflare-release.yml',
      ref: 'main',
    }, approved('github.actions.workflow.dispatch')),
    error => error?.code === 'GITHUB_WORKFLOW_NOT_ALLOWED',
  );

  await assert.rejects(
    () => bus.execute('github.actions.workflow.dispatch', {
      workflow: '../unsafe.yml',
      ref: 'main',
    }, approved('github.actions.workflow.dispatch')),
    error => error?.code === 'GITHUB_WORKFLOW_INVALID',
  );
});

test('Cloudflare deployment control is locked to configured Worker, existing UUID versions and exact 100 percent traffic', async () => {
  const seen = [];
  const bus = new CapabilityBus();
  registerPlatformControlCapabilities(bus, {
    env: configuredEnv(),
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), init });
      if (init?.method === 'GET') {
        return json({
          success: true,
          result: {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            created_on: '2026-09-22T10:00:00Z',
            source: 'api',
            strategy: 'percentage',
            versions: [
              { version_id: '11111111-1111-4111-8111-111111111111', percentage: 90 },
              { version_id: '22222222-2222-4222-8222-222222222222', percentage: 10 },
            ],
          },
        });
      }
      return json({
        success: true,
        result: {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          created_on: '2026-09-22T10:00:00Z',
          source: 'api',
          strategy: 'percentage',
        },
      });
    },
  });

  const result = await bus.execute('cloudflare.deployments.create', {
    versions: [
      { version_id: '11111111-1111-4111-8111-111111111111', percentage: 90 },
      { version_id: '22222222-2222-4222-8222-222222222222', percentage: 10 },
    ],
    message: 'approved staged deployment',
  }, approved('cloudflare.deployments.create'));

  assert.equal(result.script, 'meliturgos');
  assert.equal(result.deployment.versions.length, 2);
  const createCall = seen.find(call => call.init?.method === 'POST' && call.url.endsWith('/workers/scripts/meliturgos/deployments'));
  assert.ok(createCall);
  const body = JSON.parse(createCall.init.body);
  assert.equal(body.strategy, 'percentage');
  assert.equal(body.versions.reduce((sum, row) => sum + row.percentage, 0), 100);
  assert.equal(body.annotations['workers/message'], 'approved staged deployment');
  assert.equal('workers/triggered_by' in body.annotations, false);
  assert.equal('force' in body, false);
  const verifyCall = seen.find(call => call.init?.method === 'GET' && call.url.endsWith('/deployments/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'));
  assert.ok(verifyCall);
  assert.equal(JSON.stringify(result).includes('cf-secret'), false);

  await assert.rejects(
    () => bus.execute('cloudflare.deployments.create', {
      versions: [{ version_id: '11111111-1111-4111-8111-111111111111', percentage: 99 }],
    }, approved('cloudflare.deployments.create')),
    error => error?.code === 'CLOUDFLARE_PERCENTAGE_TOTAL_INVALID',
  );

  await assert.rejects(
    () => bus.execute('cloudflare.deployments.create', {
      versions: [{ version_id: '../bad', percentage: 100 }],
    }, approved('cloudflare.deployments.create')),
    error => error?.code === 'CLOUDFLARE_VERSION_ID_INVALID',
  );
});

test('Cloudflare deployment control preserves HIGH approval while using durable relay enqueue and verified readback', async () => {
  const jobs = new Map();
  const relay = {
    transport: 'd1-cloudflare-api-relay',
    health: async () => ({ online:true, status:'ONLINE' }),
    enqueue: async ({ operation, input }) => {
      assert.equal(operation, 'deployments.create');
      assert.equal(input.script, 'meliturgos');
      assert.equal(input.versions.length, 1);
      const job = { id:'cf-relay-create-1', status:'QUEUED', operation, input };
      jobs.set(job.id, job);
      return job;
    },
    get: async id => jobs.get(id) || null,
  };
  const bus = new CapabilityBus();
  registerPlatformControlCapabilities(bus, {
    env: { MEL_CLOUDFLARE_SCRIPT:'meliturgos' },
    cloudflareRelayStore: relay,
    fetchImpl: async () => { throw new Error('DIRECT_FETCH_MUST_NOT_RUN'); },
  });

  await assert.rejects(
    () => bus.execute('cloudflare.deployments.create', {
      versions:[{version_id:'11111111-1111-4111-8111-111111111111',percentage:100}],
    }, OWNER),
    error => error?.code === 'EXPLICIT_APPROVAL_REQUIRED',
  );

  const queued = await bus.execute('cloudflare.deployments.create', {
    versions:[{version_id:'11111111-1111-4111-8111-111111111111',percentage:100}],
    message:'relay proof',
  }, approved('cloudflare.deployments.create'));
  assert.equal(queued.pending, true);
  assert.equal(queued.relay_job_id, 'cf-relay-create-1');

  jobs.set('cf-relay-create-1', {
    ...jobs.get('cf-relay-create-1'),
    status:'COMPLETE',
    result:{
      provider:'cloudflare',transport:'github-actions-relay',script:'meliturgos',
      deployment:{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',versions:[{version_id:'11111111-1111-4111-8111-111111111111',percentage:100}]},
    },
  });
  const completed = await bus.execute('cloudflare.deployments.create', {
    relay_job_id:'cf-relay-create-1',
  }, approved('cloudflare.deployments.create'));
  assert.equal(completed.transport, 'github-actions-relay');
  assert.equal(completed.deployment.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
});

test('GEN2-36 control capabilities fail closed when server-side credentials or target configuration are missing', async () => {
  const bus = new CapabilityBus();
  registerPlatformControlCapabilities(bus, {
    env: { MEL_GITHUB_REPOSITORY: 'owner/repo' },
    fetchImpl: async () => json({}),
  });

  for (const [id, input] of [
    ['github.actions.workflow.dispatch', { workflow: 'gen2-36-provider-write-smoke.yml', ref: 'main' }],
    ['cloudflare.deployments.create', {
      versions: [{ version_id: '11111111-1111-4111-8111-111111111111', percentage: 100 }],
    }],
  ]) {
    await assert.rejects(
      () => bus.execute(id, input, approved(id)),
      error => error?.code === 'CAPABILITY_UNAVAILABLE',
    );
  }
});

test('upstream mutation errors never echo response bodies or credentials', async () => {
  const bus = new CapabilityBus();
  registerPlatformControlCapabilities(bus, {
    env: configuredEnv(),
    fetchImpl: async (_url, init) => {
      if (init?.method === 'GET') return json({});
      return json({
        error: 'sensitive upstream detail github-secret cf-secret',
      }, 403);
    },
  });

  for (const [id, input, expected] of [
    ['github.actions.workflow.dispatch', { workflow: 'gen2-36-provider-write-smoke.yml', ref: 'main' }, 'GITHUB_WORKFLOW_DISPATCH_FAILED_AUTH'],
    ['cloudflare.deployments.create', {
      versions: [{ version_id: '11111111-1111-4111-8111-111111111111', percentage: 100 }],
    }, 'CLOUDFLARE_DEPLOYMENT_CREATE_FAILED_AUTH'],
  ]) {
    let caught;
    try {
      await bus.execute(id, input, approved(id));
    } catch (error) {
      caught = error;
    }
    assert.ok(caught);
    assert.equal(caught.code, expected);
    assert.equal(String(caught.message).includes('sensitive upstream detail'), false);
    assert.equal(String(caught.message).includes('secret'), false);
  }
});


test('platform control healthchecks prove real provider access and keep missing credentials unavailable', async () => {
  const configured = new CapabilityBus();
  registerPlatformControlCapabilities(configured, {
    env: configuredEnv(),
    fetchImpl: async () => json({ success: true, projects: [] }),
  });

  for (const id of [
    'github.actions.workflow.dispatch',
    'cloudflare.deployments.create',
  ]) {
    const row = await configured.refreshHealth(id);
    assert.equal(row.health, 'HEALTHY', id);
  }

  const missing = new CapabilityBus();
  registerPlatformControlCapabilities(missing, {
    env: { MEL_GITHUB_REPOSITORY: 'owner/repo' },
    fetchImpl: async () => json({}),
  });
  assert.equal((await missing.refreshHealth('github.actions.workflow.dispatch')).health, 'UNAVAILABLE');
  assert.equal((await missing.refreshHealth('cloudflare.deployments.create')).health, 'UNAVAILABLE');
});

test('GitHub connector advertises read-only relay status separately from approval-gated dispatch', () => {
  const bus = new CapabilityBus();
  registerPlatformControlCapabilities(bus, {
    env: configuredEnv(),
    includeVercel: false,
    fetchImpl: async () => { throw new Error('Unexpected network request'); },
  });
  const id = 'github.actions.workflow.dispatch.status';
  assert.ok(githubDefinition.capabilities.includes(id));
  const status = bus.describe(id);
  assert.equal(status.risk, 'LOW');
  assert.deepEqual(status.permissions, []);
  assert.equal(status.approval, undefined);
  const dispatch = bus.describe('github.actions.workflow.dispatch');
  assert.equal(dispatch.risk, 'HIGH');
  assert.equal(dispatch.approval.required, true);
});
