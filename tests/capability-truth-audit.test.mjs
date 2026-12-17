import test from 'node:test';
import assert from 'node:assert/strict';
import { createGen2Runtime } from '../src/core/orchestrator/gen2-runtime.js';
import { CapabilityBus } from '../src/capabilities/capability-bus.js';
import { registerCapabilityAuditCapability } from '../src/capabilities/capability-audit-capability.js';
import { auditRuntimeCapabilities, SAFE_SAMPLES, classifyCapabilityTruth } from '../src/diagnostics/capability-truth-audit.js';

test('truth audit inventories every registered runtime capability without omission', async () => {
  const runtime = createGen2Runtime({ env: {} });
  const registered = runtime.bus.list();
  const report = await auditRuntimeCapabilities(runtime, { deep: false });
  assert.equal(report.ok, true);
  assert.equal(report.total, registered.length);
  assert.ok(report.total >= 14, `expected at least 14 capabilities, got ${report.total}`);
  const ids = new Set(report.capabilities.map(row => row.id));
  for (const record of registered) assert.ok(ids.has(record.id), `missing ${record.id}`);
  for (const row of report.capabilities) {
    assert.ok(row.truth_status);
    assert.equal(row.tested_now, false);
    assert.equal(row.auto_execution_blocked, null);
    assert.ok(['LOW','MEDIUM','HIGH'].includes(row.risk), `unexpected risk for ${row.id}: ${row.risk}`);
  }
});

test('provider escape planning is runtime-proved with a fictitious zero-cost and non-mutating manifest', async () => {
  const runtime = createGen2Runtime({ env: {} });
  const sample = SAFE_SAMPLES['portability.escape.plan'];
  assert.ok(sample && sample.manifest && sample.layers, 'missing bounded fixture');
  const result = await runtime.bus.execute('portability.escape.plan', sample, {
    owner: 'audit-fixture-owner', permissions: [], requestId: 'dry-run-only',
  });
  assert.equal(result.ok, true);
  assert.equal(result.execution_started, false);
  assert.equal(result.activation_allowed, false);
  assert.equal(result.capsule?.policy?.automatic_activation, false);
  assert.equal(result.capsule?.ready_to_escape, true);
  const audit = await auditRuntimeCapabilities(runtime, {
    deep: true,
    samples: { 'portability.escape.plan': sample },
    context: { owner: 'audit-fixture-owner', permissions: [], requestId: 'dry-run-audit' },
  });
  const row = audit.capabilities.find(record => record.id === 'portability.escape.plan');
  assert.equal(row?.truth_status, 'EXISTANT_ET_TESTE');
  assert.equal(row?.auto_execution_blocked, null);
  assert.equal(row?.execution?.ok, true);
});

test('plugin proposal dry-run receives a real LOW-risk audit proof without installation', async () => {
  const runtime = createGen2Runtime({ env: {} });
  const sample = SAFE_SAMPLES['evolution.plugin.propose'];
  assert.equal(typeof sample?.goal, 'string');
  const result = await runtime.bus.execute('evolution.plugin.propose', sample, {
    owner: 'audit-fixture-owner', permissions: [], requestId: 'plugin-proposal-dry-run',
  });
  assert.equal(result.ok, true);
  assert.equal(result.proposal_only, true);
  assert.equal(result.activation_allowed, false);
  assert.ok(['PROPOSE_PLUGIN','REUSE_EXISTING','REVIEW_EXISTING'].includes(result.decision));
  const report = await auditRuntimeCapabilities(runtime, {
    deep: true,
    samples: { 'evolution.plugin.propose': sample },
    context: { owner: 'audit-fixture-owner', permissions: [], requestId: 'plugin-proposal-audit' },
  });
  const row = report.capabilities.find(record => record.id === 'evolution.plugin.propose');
  assert.equal(row?.truth_status, 'EXISTANT_ET_TESTE');
  assert.equal(row?.auto_execution_blocked, null);
  assert.equal(row?.execution?.ok, true);
});

test('state-mutating controls remain MEDIUM risk and cannot be invoked by automatic deep probes', async () => {
  const runtime = createGen2Runtime({ env: {} });
  const samples = {
    'openloop.capture': { taskId: 'should-not-write', conversationId: 'audit-only' },
    'work.plan.sync': { id: 'should-not-sync' },
    'self.audit.run': { level: 'MONTHLY' },
  };
  for (const id of Object.keys(samples)) {
    assert.equal(runtime.bus.describe(id).risk, 'MEDIUM', id + ' must not be classified as read-only');
  }
  const report = await auditRuntimeCapabilities(runtime, { deep: true, samples });
  for (const id of Object.keys(samples)) {
    const row = report.capabilities.find(item => item.id === id);
    assert.equal(row?.auto_execution_blocked, 'RISK_NOT_LOW', id);
    assert.equal(row?.tested_now, false, id);
  }
});

test('Work planning dry-run compiles a DAG and never starts persistent execution', async () => {
  const runtime = createGen2Runtime({ env: {} });
  const sample = SAFE_SAMPLES['work.plan'];
  const output = await runtime.bus.execute('work.plan', sample, {
    owner: 'audit-fixture', permissions: [], requestId: 'work-plan-dry-run',
  });
  assert.equal(output.ok, true);
  assert.equal(output.plan.schema, 'mel.work-plan');
  assert.equal(output.summary.step_count, 1);
  assert.equal(output.nodes.length, 1);
  assert.equal(output.nodes[0].kind, 'TASK');
  assert.equal(output.nodes[0].payload?.capability, sample.steps[0].capability);
  const audit = await auditRuntimeCapabilities(runtime, {
    deep: true, samples: { 'work.plan': sample },
    context: { owner: 'audit-fixture', permissions: [], requestId: 'work-plan-proof' },
  });
  const row = audit.capabilities.find(x => x.id === 'work.plan');
  assert.equal(row?.truth_status, 'EXISTANT_ET_TESTE');
  assert.equal(row?.execution?.ok, true);
  assert.equal(row?.auto_execution_blocked, null);
});

test('portable memory verifier proves checksums on a synthetic zero-record snapshot', async () => {
  const runtime = createGen2Runtime({ env: {} });
  const sample = await SAFE_SAMPLES['memory.export.verify']();
  assert.deepEqual(sample.memories, []);
  assert.deepEqual(sample.conversations, []);
  assert.deepEqual(sample.archive_messages, []);
  const result = await runtime.bus.execute('memory.export.verify', sample, {
    owner: 'audit-fixture', permissions: [], requestId: 'synthetic-memory-verify',
  });
  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.equal(result.total_records, 0);
  const audit = await auditRuntimeCapabilities(runtime, {
    deep: true, samples: { 'memory.export.verify': SAFE_SAMPLES['memory.export.verify'] },
    context: { owner: 'audit-fixture', permissions: [], requestId: 'memory-verify-proof' },
  });
  const row = audit.capabilities.find(x => x.id === 'memory.export.verify');
  assert.equal(row?.truth_status, 'EXISTANT_ET_TESTE');
  assert.equal(row?.execution?.ok, true);
  assert.equal(row?.auto_execution_blocked, null);
});

test('safe smoke catalogue covers core read-only and preview-only capabilities', () => {
  for (const id of [
    'echo','roadmap.read','system.bindings','code.read','code.search','conversation.list','rag.search',
    'chatgpt.archive.preview','capability.audit','autonomy.status','mentor.recent','evolution.gap.detect',
    'evolution.module.propose','device.policy.preview','web.research',
    'github.repository.read','github.actions.runs.read','cloudflare.workers.read','cloudflare.deployments.read',
    'gmail.messages.search','calendar.events.read','tasks.tasklists.read','mail.messages.search',
    'files.list','files.search','drive.files.list','drive.files.search',
    'roadmap.human-actions-required','system.integrity','system.maturity','chatgpt.history.search',
    'computer.status','work.plan.list','openloop.due','timeline.list','project.list','decision.list',
    'lesson.list','skill.list','skill.snapshot.export','self.audit.status','memory.status','knowledge.search',
    'evolution.ledger.list','resilience.recovery.drill.latest','resilience.cold-standby.prepare.latest'
  ]) {
    assert.ok(Object.hasOwn(SAFE_SAMPLES, id), `missing bounded smoke sample for ${id}`);
  }
  assert.deepEqual(SAFE_SAMPLES['capability.audit'], { deep: false });
});

test('capability.audit can prove itself through a bounded non-recursive smoke sample', async () => {
  const bus = new CapabilityBus();
  registerCapabilityAuditCapability(bus);
  const report = await auditRuntimeCapabilities({ bus }, { deep: true });
  const row = report.capabilities.find(item => item.id === 'capability.audit');
  const statusRow = report.capabilities.find(item => item.id === 'capability.audit.status');
  assert.equal(report.total, 2);
  assert.equal(row.tested_now, true);
  assert.equal(row.auto_execution_blocked, null);
  assert.equal(row.truth_status, 'EXISTANT_ET_TESTE');
  assert.equal(row.execution.ok, true);
  assert.equal(row.execution.result_type, 'object');
  assert.ok(Number.isFinite(row.execution.duration_ms));
  assert.ok(row.execution.duration_ms >= 0);
  assert.equal(statusRow.tested_now, false);
  assert.equal(statusRow.truth_status, 'BLOCKED_EXTERNAL');
});

test('shared truth classifier never promotes healthy registration to tested proof', () => {
  assert.equal(classifyCapabilityTruth({ enabled:true, health:'HEALTHY' }), 'EXISTANT_NON_TESTE');
  assert.equal(classifyCapabilityTruth({ enabled:true, health:'HEALTHY' }, { ok:true }), 'EXISTANT_ET_TESTE');
  assert.equal(classifyCapabilityTruth({ enabled:true, health:'HEALTHY', implementation_status:'STUB' }, { ok:true }), 'STUB');
  assert.equal(classifyCapabilityTruth({ enabled:false, health:'HEALTHY' }), 'BLOCKED');
});

test('deep audit never invokes durable mutations even when declared LOW and supplied a sample', async () => {
  const forbidden = ['autonomy.pause', 'conversation.audit'];
  const invocations = [];
  const records = forbidden.map(id => ({
    id, name: id, category: 'test', provider: 'core', risk: 'LOW',
    enabled: true, health: 'HEALTHY',
  }));
  const runtime = {
    bus: {
      list: () => records,
      contract: () => ({ valid: true }),
      execute: async id => { invocations.push(id); return { ok: true }; },
    },
  };
  const report = await auditRuntimeCapabilities(runtime, {
    deep: true,
    samples: { 'autonomy.pause': { reason: 'audit-must-not-pause' }, 'conversation.audit': { maxMessages: 100 } },
  });
  assert.deepEqual(invocations, [], 'audit must not pause autonomy or start a D1 migration');
  for (const id of forbidden) {
    const row = report.capabilities.find(item => item.id === id);
    assert.equal(row?.auto_execution_blocked, 'REQUIRES_EXPLICIT_INVOCATION', id);
    assert.equal(row?.tested_now, false, id);
  }
});

test('deep audit executes bounded LOW-risk samples and reports failures instead of inventing success', async () => {
  const records = [
    { id:'ok', name:'OK', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'bad', name:'BAD', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'medium', name:'MEDIUM', category:'test', provider:'test', risk:'MEDIUM', enabled:true, health:'HEALTHY' },
  ];
  const fake = {
    bus: {
      refreshHealthAll: async () => records,
      list: () => records,
      execute: async (id) => {
        if (id === 'bad') throw Object.assign(new Error('EXPECTED_FAILURE'), { code:'EXPECTED_FAILURE' });
        return { ok:true };
      },
    },
  };
  const report = await auditRuntimeCapabilities(fake, {
    deep:true,
    samples:{ ok:{}, bad:{}, medium:{} },
  });
  assert.equal(report.total, 3);
  const ok = report.capabilities.find(x => x.id === 'ok');
  const bad = report.capabilities.find(x => x.id === 'bad');
  const medium = report.capabilities.find(x => x.id === 'medium');
  assert.equal(ok.tested_now, true);
  assert.equal(ok.auto_execution_blocked, null);
  assert.equal(ok.truth_status, 'EXISTANT_ET_TESTE');
  assert.equal(bad.tested_now, true);
  assert.equal(bad.auto_execution_blocked, null);
  assert.equal(bad.truth_status, 'EXISTANT_MAIS_ECHEC_RUNTIME');
  assert.equal(bad.execution.code, 'EXPECTED_FAILURE');
  assert.ok(Number.isFinite(ok.execution.duration_ms));
  assert.ok(Number.isFinite(bad.execution.duration_ms));
  assert.equal(medium.tested_now, false);
  assert.equal(medium.auto_execution_blocked, 'RISK_NOT_LOW');
  assert.equal(medium.truth_status, 'REFUSEE');
});

test('provider-backed media analysis is unverified without real fixtures, never failed on invented empty input', async () => {
  const ids = ['media.image.analyze', 'media.video.analyze'];
  const calls = [];
  const records = ids.map(id => ({
    id, name: id, category: 'creative-media', provider: 'mel',
    risk: 'LOW', enabled: true, health: 'HEALTHY',
  }));
  const bus = {
    list: () => records,
    contract: () => ({ valid: true }),
    refreshHealth: async id => records.find(record => record.id === id),
    execute: async (id, input) => {
      calls.push({ id, input });
      throw Object.assign(new Error('UNEXPECTED_IMAGE_OR_VIDEO_INPUT_FAILURE'), {
        code: 'UNEXPECTED_IMAGE_OR_VIDEO_INPUT_FAILURE',
      });
    },
  };

  const audit = await auditRuntimeCapabilities({ bus }, {
    deep: true, samples: {},
    zeroCostCapabilityIds: ids,
  });
  assert.deepEqual(calls, [], 'never execute image/video analysis with implicit {} input');
  assert.equal(audit.counts.EXISTANT_MAIS_ECHEC_RUNTIME || 0, 0);
  for (const row of audit.capabilities) {
    assert.equal(row.auto_execution_blocked, 'NO_BOUNDED_SAMPLE');
    assert.equal(row.tested_now, false);
    assert.equal(row.truth_status, 'REFUSEE');
  }

  const noCostProof = await auditRuntimeCapabilities({ bus }, {
    deep: true, samples: {
      'media.image.analyze': { image_base64: 'synthetic-fixture' },
      'media.video.analyze': { video_base64: 'synthetic-fixture' },
    },
  });
  assert.deepEqual(calls, [], 'a real sample alone is not proof of zero-added-cost');
  assert.ok(noCostProof.capabilities.every(row => row.auto_execution_blocked === 'UNKNOWN_OR_EXTERNAL_COST'));

  const actualFailure = await auditRuntimeCapabilities({ bus }, {
    deep: true, zeroCostCapabilityIds: ids,
    samples: {
      'media.image.analyze': { image_base64: 'synthetic-fixture' },
      'media.video.analyze': { video_base64: 'synthetic-fixture' },
    },
  });
  assert.equal(calls.length, 2, 'explicit valid-looking fixtures still execute when cost approved');
  assert.ok(actualFailure.capabilities.every(row =>
    row.truth_status === 'EXISTANT_MAIS_ECHEC_RUNTIME' &&
    row.execution?.code === 'UNEXPECTED_IMAGE_OR_VIDEO_INPUT_FAILURE'
  ), 'real runtime failures remain visible');
});

test('deep audit times out one hung LOW-risk smoke and continues with later capabilities', async () => {
  const records = [
    { id:'hung', name:'Hung', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'after', name:'After', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
  ];
  const fake = {
    bus: {
      list: () => records,
      execute: async (id) => {
        if (id === 'hung') return new Promise(() => {});
        return { ok:true };
      },
    },
  };
  const progress = [];
  const report = await auditRuntimeCapabilities(fake, {
    deep:true,
    samples:{ hung:{}, after:{} },
    executionTimeoutMs:50,
    onProgress: async ({ row }) => progress.push(row.id),
  });
  assert.equal(report.total, 2);
  assert.equal(report.capabilities[0].truth_status, 'EXISTANT_MAIS_ECHEC_RUNTIME');
  assert.equal(report.capabilities[0].execution.code, 'CAPABILITY_AUDIT_EXECUTION_TIMEOUT');
  assert.equal(report.capabilities[1].truth_status, 'EXISTANT_ET_TESTE');
  assert.deepEqual(progress, ['hung','after']);
});

test('deep audit explains every local reason that prevents bounded automatic execution', async () => {
  const calls = [];
  const records = [
    { id:'disabled', name:'Disabled', category:'test', provider:'test', risk:'LOW', enabled:false, health:'HEALTHY' },
    { id:'missing-sample', name:'No sample', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'high', name:'High risk', category:'test', provider:'test', risk:'HIGH', enabled:true, health:'HEALTHY' },
    { id:'stub', name:'Stub', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY', implementation_status:'STUB' },
  ];
  const fake = {
    bus: {
      refreshHealthAll: async () => records,
      list: () => records,
      execute: async (id) => { calls.push(id); return { ok:true }; },
    },
  };
  const report = await auditRuntimeCapabilities(fake, {
    deep:true,
    samples:{ disabled:{}, high:{}, stub:{} },
  });
  assert.equal(report.capabilities.find(x => x.id === 'disabled').auto_execution_blocked, 'DISABLED');
  assert.equal(report.capabilities.find(x => x.id === 'missing-sample').truth_status, 'REFUSEE');
  assert.equal(report.capabilities.find(x => x.id === 'missing-sample').auto_execution_blocked, 'NO_BOUNDED_SAMPLE');
  assert.equal(report.capabilities.find(x => x.id === 'high').auto_execution_blocked, 'RISK_NOT_LOW');
  assert.equal(report.capabilities.find(x => x.id === 'high').truth_status, 'REFUSEE');
  assert.equal(report.capabilities.find(x => x.id === 'stub').auto_execution_blocked, 'DECLARED_NON_EXECUTABLE');
  assert.deepEqual(calls, []);
});

test('deep audit fails closed on provider/cost-sensitive samples until exact zero-cost proof is supplied', async () => {
  const calls = [];
  const records = [
    { id:'web.research', name:'Web research', category:'research', provider:'external', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'device.policy.preview', name:'Device preview', category:'device', provider:'local', risk:'LOW', enabled:true, health:'HEALTHY' },
  ];
  const fake = {
    bus: {
      refreshHealthAll: async () => records,
      list: () => records,
      execute: async (id) => { calls.push(id); return { ok:true }; },
    },
  };

  const blocked = await auditRuntimeCapabilities(fake, {
    deep:true,
    samples:{ 'web.research':{}, 'device.policy.preview':{} },
  });
  const webBlocked = blocked.capabilities.find(x => x.id === 'web.research');
  const device = blocked.capabilities.find(x => x.id === 'device.policy.preview');
  assert.equal(webBlocked.tested_now, false);
  assert.equal(webBlocked.auto_execution_blocked, 'UNKNOWN_OR_EXTERNAL_COST');
  assert.equal(webBlocked.truth_status, 'REFUSEE');
  assert.equal(device.tested_now, true);
  assert.equal(device.auto_execution_blocked, null);
  assert.deepEqual(calls, ['device.policy.preview']);

  const approved = await auditRuntimeCapabilities(fake, {
    deep:true,
    samples:{ 'web.research':{} },
    zeroCostCapabilityIds:['web.research'],
  });
  const webApproved = approved.capabilities.find(x => x.id === 'web.research');
  assert.equal(webApproved.tested_now, true);
  assert.equal(webApproved.auto_execution_blocked, null);
  assert.equal(webApproved.truth_status, 'EXISTANT_ET_TESTE');
  assert.deepEqual(calls, ['device.policy.preview', 'web.research'],
    'second audit cannot execute device.policy.preview without its fixture');
});

test('declared STUB and NOT_IMPLEMENTED capabilities cannot masquerade as healthy or be smoke-executed', async () => {
  const calls = [];
  const records = [
    { id:'stub', name:'Stub', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY', implementation_status:'STUB' },
    { id:'missing', name:'Missing', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY', implementation_status:'NOT_IMPLEMENTED' },
    { id:'partial', name:'Partial', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY', implementation_status:'PARTIAL' },
  ];
  const fake = {
    bus: {
      refreshHealthAll: async () => records,
      list: () => records,
      execute: async (id) => { calls.push(id); return { ok:true }; },
    },
  };
  const report = await auditRuntimeCapabilities(fake, {
    deep:true,
    samples:{ stub:{}, missing:{}, partial:{} },
  });
  const stub = report.capabilities.find(x => x.id === 'stub');
  const missing = report.capabilities.find(x => x.id === 'missing');
  const partial = report.capabilities.find(x => x.id === 'partial');
  assert.equal(stub.truth_status, 'STUB');
  assert.equal(stub.tested_now, false);
  assert.equal(stub.auto_execution_blocked, 'DECLARED_NON_EXECUTABLE');
  assert.equal(missing.truth_status, 'NOT_IMPLEMENTED');
  assert.equal(missing.tested_now, false);
  assert.equal(missing.auto_execution_blocked, 'DECLARED_NON_EXECUTABLE');
  assert.equal(partial.truth_status, 'EXISTANT_ET_TESTE');
  assert.equal(partial.auto_execution_blocked, null);
  assert.deepEqual(calls, ['partial']);
});


test('deep audit never executes a capability whose refreshed health is unavailable', async () => {
  let executions = 0;
  const record = {
    id:'external.read',
    name:'External read',
    category:'test',
    provider:'external',
    risk:'LOW',
    enabled:true,
    health:'UNAVAILABLE',
  };
  const bus = {
    list: () => [record],
    refreshHealth: async () => record,
    contract: () => ({ valid:true }),
    execute: async () => { executions += 1; return { ok:true }; },
  };
  const report = await auditRuntimeCapabilities({ bus }, {
    deep:true,
    samples:{ 'external.read':{} },
  });
  const row = report.capabilities[0];
  assert.equal(row.tested_now,false);
  assert.equal(row.auto_execution_blocked,'HEALTH_UNAVAILABLE');
  assert.equal(row.truth_status,'BLOCKED_EXTERNAL');
  assert.equal(executions,0);
});


test('deep audit can derive a real bounded fixture before testing an ID-based read', async () => {
  const records = [
    { id:'thing.list', name:'List', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'thing.get', name:'Get', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
  ];
  const calls=[];
  const runtime={
    bus:{
      list:()=>records,
      contract:()=>({valid:true}),
      execute:async(id,input)=>{
        calls.push({id,input});
        if(id==='thing.list') return [{ id:'real-1' }];
        if(id==='thing.get') return { id:input.id };
        throw new Error('unexpected');
      },
    },
  };
  const report=await auditRuntimeCapabilities(runtime,{
    deep:true,
    samples:{
      'thing.list':{},
      'thing.get':async({runtime,context})=>{
        const rows=await runtime.bus.execute('thing.list',{},context);
        return rows[0]?.id?{id:rows[0].id}:undefined;
      },
    },
  });
  const get=report.capabilities.find(row=>row.id==='thing.get');
  assert.equal(get.tested_now,true);
  assert.equal(get.truth_status,'EXISTANT_ET_TESTE');
  assert.ok(calls.some(call=>call.id==='thing.get'&&call.input.id==='real-1'));
});

test('deep audit bounds a hung progress sink and continues capability execution', async () => {
  const records = [
    { id:'first', name:'First', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'second', name:'Second', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
  ];
  const calls=[];
  const runtime={bus:{
    list:()=>records,
    contract:()=>({valid:true}),
    execute:async(id)=>{calls.push(id);return {ok:true};},
  }};
  let progressCalls=0;
  const started=Date.now();
  const report=await auditRuntimeCapabilities(runtime,{
    deep:true,
    samples:{first:{},second:{}},
    executionTimeoutMs:50,
    onProgress:async()=>{
      progressCalls += 1;
      if(progressCalls===1) return new Promise(()=>{});
    },
  });
  assert.equal(report.total,2);
  assert.equal(report.capabilities.every(row=>row.truth_status==='EXISTANT_ET_TESTE'),true);
  assert.deepEqual(calls,['first','second']);
  assert.ok(Date.now()-started<3500,'hung progress sink must be bounded');
});

test('deep audit bounds a hung dynamic fixture and continues with later capabilities', async () => {
  const records = [
    { id:'fixture-hung', name:'Fixture hung', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'after-fixture', name:'After fixture', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
  ];
  const calls=[];
  const runtime={bus:{
    list:()=>records,
    contract:()=>({valid:true}),
    execute:async(id)=>{calls.push(id);return {ok:true};},
  }};
  const report=await auditRuntimeCapabilities(runtime,{
    deep:true,
    executionTimeoutMs:50,
    samples:{
      'fixture-hung':async()=>new Promise(()=>{}),
      'after-fixture':{},
    },
  });
  const hung=report.capabilities.find(row=>row.id==='fixture-hung');
  const after=report.capabilities.find(row=>row.id==='after-fixture');
  assert.equal(hung.tested_now,false);
  assert.equal(hung.auto_execution_blocked,'SAMPLE_PREPARATION_FAILED:CAPABILITY_AUDIT_SAMPLE_TIMEOUT');
  assert.equal(after.tested_now,true);
  assert.equal(after.truth_status,'EXISTANT_ET_TESTE');
  assert.deepEqual(calls,['after-fixture']);
});

test('dynamic bounded fixture absence is reported without manufacturing a runtime failure', async () => {
  const record={ id:'thing.get', name:'Get', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' };
  let executions=0;
  const runtime={bus:{list:()=>[record],contract:()=>({valid:true}),execute:async()=>{executions+=1;return{};}}};
  const report=await auditRuntimeCapabilities(runtime,{
    deep:true,
    samples:{'thing.get':async()=>undefined},
  });
  const row=report.capabilities[0];
  assert.equal(row.tested_now,false);
  assert.equal(row.auto_execution_blocked,'NO_RUNTIME_FIXTURE');
  assert.equal(row.truth_status,'REFUSEE');
  assert.equal(executions,0);
});


test('CapabilityBus contract proof is non-executing and validates guarded structure', async () => {
  let executions = 0;
  const bus = new CapabilityBus();
  bus.discover({
    id:'high.contract',
    name:'High contract',
    category:'test',
    version:'1.0.0',
    provider:'test',
    description:'contract only',
    input_schema:{type:'object',properties:{},additionalProperties:false},
    output_schema:{type:'object',additionalProperties:true},
    risk:'HIGH',
    permissions:['danger.execute'],
    health:'HEALTHY',
    enabled:true,
  }, async () => { executions += 1; return { ok:true }; });

  const contract = bus.contract('high.contract');
  assert.equal(contract.valid, true);
  assert.equal(contract.handler_registered, true);
  assert.equal(contract.authorization_gate, true);
  assert.equal(contract.input_validation_gate, true);
  assert.equal(contract.output_validation_gate, true);
  assert.equal(executions, 0, 'contract inspection must never execute the capability');
});

test('deep audit proves contract of MEDIUM/HIGH capabilities without executing side effects', async () => {
  let executions = 0;
  const bus = new CapabilityBus();
  for (const risk of ['MEDIUM','HIGH']) {
    bus.discover({
      id:'guarded.'+risk.toLowerCase(),
      name:'Guarded '+risk,
      category:'test',
      version:'1.0.0',
      provider:'test',
      description:'guarded contract',
      input_schema:{type:'object',properties:{},additionalProperties:false},
      output_schema:{type:'object',additionalProperties:true},
      risk,
      permissions:['guarded.execute'],
      health:'HEALTHY',
      enabled:true,
    }, async () => { executions += 1; return { ok:true }; });
  }
  const report = await auditRuntimeCapabilities({ bus }, {
    deep:true,
    samples:{ 'guarded.medium':{}, 'guarded.high':{} },
  });
  assert.deepEqual(report.contracts, { inspected:2, valid:2, invalid:0 });
  for (const row of report.capabilities) {
    assert.equal(row.contract_valid, true);
    assert.equal(row.contract.handler_registered, true);
    assert.equal(row.tested_now, false);
    assert.equal(row.auto_execution_blocked, 'RISK_NOT_LOW');
    assert.equal(row.truth_status, 'REFUSEE');
  }
  assert.equal(executions, 0);
});


test('deep audit bounds and parallelizes health refresh while preserving capability order', async () => {
  const records = Array.from({ length: 10 }, (_, index) => ({
    id:'health-'+index,
    name:'Health '+index,
    category:'test',
    provider:'test',
    risk:'LOW',
    enabled:true,
    health:'DEGRADED',
  }));
  let active=0;
  let peak=0;
  const refreshed=[];
  const bus={
    list:()=>records,
    async refreshHealth(id){
      active += 1;
      peak=Math.max(peak,active);
      refreshed.push(id);
      await new Promise(resolve=>setTimeout(resolve,10));
      active -= 1;
      return { ...records.find(row=>row.id===id), health:'HEALTHY' };
    },
    contract:()=>({valid:true}),
    execute:async()=>({ok:true}),
  };
  const report=await auditRuntimeCapabilities({bus},{deep:true,samples:{}});
  assert.equal(report.total,10);
  assert.deepEqual(report.capabilities.map(row=>row.id),records.map(row=>row.id));
  assert.equal(report.capabilities.every(row=>row.health==='HEALTHY'),true);
  assert.ok(peak>1,'health refresh should run concurrently');
  assert.ok(peak<=8,'health refresh concurrency must stay bounded');
  assert.equal(refreshed.length,10);
});


test('deep audit can process a bounded absolute range and report the durable next cursor', async () => {
  const records = Array.from({ length: 7 }, (_, index) => ({
    id:'range-'+index,
    name:'Range '+index,
    category:'test',
    provider:'core',
    risk:'LOW',
    enabled:true,
    health:'HEALTHY',
  }));
  const progress=[];
  const bus={
    list:()=>records,
    contract:()=>({valid:true}),
    execute:async(id)=>({id}),
  };
  const report=await auditRuntimeCapabilities({bus},{
    deep:true,
    startIndex:2,
    maxRecords:3,
    samples:Object.fromEntries(records.map(row=>[row.id,{}])),
    onProgress:async p=>progress.push({index:p.index,total:p.total,id:p.row.id}),
  });
  assert.equal(report.total,7);
  assert.deepEqual(report.capabilities.map(row=>row.id),['range-2','range-3','range-4']);
  assert.deepEqual(report.range,{
    start_index:2,
    end_index:5,
    next_index:5,
    processed:3,
    complete:false,
  });
  assert.deepEqual(progress.map(row=>row.index),[3,4,5]);
  assert.equal(progress.every(row=>row.total===7),true);
});

test('targeted audit ranges only refresh and inspect requested capability ids', async () => {
  const records = Array.from({ length: 6 }, (_, index) => ({
    id:'target-'+index,
    name:'Target '+index,
    category:'test',
    provider:'core',
    risk:'LOW',
    enabled:true,
    health:'HEALTHY',
  }));
  const refreshed=[];
  const bus={
    list:()=>records,
    refreshHealth:async id=>{
      refreshed.push(id);
      return records.find(row=>row.id===id);
    },
    contract:()=>({valid:true}),
    execute:async(id)=>({id}),
  };
  const report=await auditRuntimeCapabilities({bus},{
    deep:true,
    recordIds:['target-1','target-4'],
    samples:{'target-1':{},'target-4':{}},
  });
  assert.equal(report.total,2);
  assert.deepEqual(report.capabilities.map(row=>row.id),['target-1','target-4']);
  assert.deepEqual(refreshed,['target-1','target-4']);
  assert.equal(report.range.complete,true);
});


test('external connector reads stay inventoried in global stress without duplicate live execution', async () => {
  const calls=[];
  const records=[
    { id:'files.search', name:'OneDrive files search', category:'files', provider:'pipedream', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'device.policy.preview', name:'Device preview', category:'device', provider:'local', risk:'LOW', enabled:true, health:'HEALTHY' },
  ];
  const fake={bus:{
    list:()=>records,
    execute:async(id)=>{calls.push(id);return {ok:true};},
  }};
  const report=await auditRuntimeCapabilities(fake,{
    deep:true,
    samples:{
      'files.search':{query:'mel',limit:1},
      'device.policy.preview':{},
    },
  });
  for(const id of ['files.search']){
    const row=report.capabilities.find(item=>item.id===id);
    assert.equal(row.tested_now,false);
    assert.equal(row.auto_execution_blocked,'UNKNOWN_OR_EXTERNAL_COST');
    assert.equal(row.truth_status,'REFUSEE');
  }
  assert.deepEqual(calls,['device.policy.preview']);
});

test('conversation messages audit fixture honors the exact read schema without extra limit field', async () => {
  const sample = SAFE_SAMPLES['conversation.messages.list'];
  assert.equal(typeof sample, 'function');
  const runtime = { bus: { execute: async (id, input) => {
    assert.equal(id, 'conversation.list');
    assert.deepEqual(input, {});
    return [{ id: 'known-existing-conversation' }];
  } } };
  const value = await sample({ runtime, context:{} });
  assert.deepEqual(value, { conversationId:'known-existing-conversation' });
});

test('automatic capability audit never supplies synthetic approval for recovery or standby', async () => {
  const ids=['resilience.recovery.drill.latest','resilience.cold-standby.prepare.latest'];
  const calls=[];
  const bus={
    list:()=>ids.map(id=>({id,name:id,category:'resilience',provider:'core',risk:'LOW',enabled:true,health:'HEALTHY'})),
    execute:async(id)=>{calls.push(id);return {ok:true};},
  };
  const report=await auditRuntimeCapabilities({bus},{deep:true,samples:Object.fromEntries(ids.map(id=>[id,{}]))});
  assert.equal(report.capabilities.length,2);
  for(const row of report.capabilities){
    assert.equal(row.auto_execution_blocked,'OWNER_APPROVAL_REQUIRED');
    assert.equal(row.tested_now,false);
    assert.equal(row.truth_status,'REFUSEE');
  }
  assert.deepEqual(calls,[]);
});

test('Cloudflare read-only deployment fixture supplies required script but stays cost-guarded', async () => {
  assert.deepEqual(SAFE_SAMPLES['cloudflare.deployments.read'],{script:'meliturgos',limit:1});
  let calls=0;
  const bus={
    list:()=>[{id:'cloudflare.deployments.read',name:'Deployments',provider:'cloudflare',category:'development',risk:'LOW',enabled:true,health:'HEALTHY'}],
    execute:async()=>{calls++;return {};},
  };
  const report=await auditRuntimeCapabilities({bus},{deep:true});
  assert.equal(report.capabilities[0].auto_execution_blocked,'UNKNOWN_OR_EXTERNAL_COST');
  assert.equal(calls,0);
});

test('health refresh failures cannot silently reuse a stale HEALTHY registration', async () => {
  const records = [
    { id:'hung-health', name:'Hung', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'failed-health', name:'Failed', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'good-health', name:'Good', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'protected-health', name:'Protected', category:'test', provider:'test', risk:'HIGH', enabled:true, health:'PROTECTED' },
  ];
  const report = await auditRuntimeCapabilities({
    bus:{
      list:()=>records,
      refreshHealth:async id=>{
        if(id==='hung-health')return new Promise(()=>{});
        if(id==='failed-health')throw Object.assign(new Error('provider unavailable'),{code:'UPSTREAM_OFFLINE'});
        if(id==='protected-health')throw Object.assign(new Error('offline'),{code:'UPSTREAM_OFFLINE'});
        return {...records.find(x=>x.id===id),health_detail:null};
      },
    },
  },{ deep:false, healthTimeoutMs:25 });
  const byId=Object.fromEntries(report.capabilities.map(row=>[row.id,row]));
  assert.equal(byId['hung-health'].health,'DEGRADED');
  assert.equal(byId['hung-health'].health_detail,'CAPABILITY_AUDIT_HEALTH_TIMEOUT');
  assert.equal(byId['hung-health'].health_refresh_verified,false);
  assert.equal(byId['hung-health'].truth_status,'PARTIEL');
  assert.equal(byId['failed-health'].health,'DEGRADED');
  assert.equal(byId['failed-health'].health_detail,'UPSTREAM_OFFLINE');
  assert.equal(byId['failed-health'].health_refresh_verified,false);
  assert.equal(byId['good-health'].health,'HEALTHY');
  assert.equal(byId['good-health'].health_refresh_verified,true);
  assert.equal(byId['protected-health'].health,'PROTECTED');
  assert.equal(byId['protected-health'].health_refresh_verified,false);
  assert.equal(report.total,records.length);
});

test('malformed health refresh payload cannot masquerade as fresh evidence',async()=>{
  const record={id:'invalid-health',name:'Invalid',category:'test',provider:'test',risk:'LOW',enabled:true,health:'HEALTHY'};
  const report=await auditRuntimeCapabilities({bus:{list:()=>[record],refreshHealth:async()=>({status:'OK'})}},{deep:false});
  const row=report.capabilities[0];
  assert.equal(row.health,'DEGRADED');
  assert.equal(row.health_refresh_verified,false);
  assert.equal(row.health_detail,'CAPABILITY_AUDIT_HEALTH_RESULT_INVALID');
});

test('failed health refresh preserves unavailable states and blocks any automatic deep execution', async () => {
  const states = ['HEALTHY','UNAVAILABLE','OFFLINE','ERROR','FAILED','BLOCKED','PROTECTED'];
  const records = states.map((health,index) => ({
    id: 'health-guard-' + index, name: 'Health guard ' + index,
    category: 'test', provider: 'core', risk: 'LOW',
    enabled: true, health,
  }));
  let executed = 0;
  const report = await auditRuntimeCapabilities({
    bus: {
      list: () => records,
      contract: () => ({valid:true}),
      refreshHealth: async () => { throw Object.assign(new Error('proxy timed out'), {code:'UPSTREAM_TIMEOUT'}); },
      execute: async () => { executed++;return {ok:true}; },
    },
  }, {
    deep: true,
    samples: Object.fromEntries(records.map(row => [row.id, {}])),
  });
  const byHealth = Object.fromEntries(report.capabilities.map((row,i)=>[states[i],row]));
  assert.equal(executed, 0);
  assert.equal(byHealth.HEALTHY.health,'DEGRADED');
  assert.equal(byHealth.HEALTHY.auto_execution_blocked,'HEALTH_REFRESH_UNVERIFIED');
  for(const health of ['UNAVAILABLE','OFFLINE','ERROR','FAILED','BLOCKED']){
    assert.equal(byHealth[health].health,health);
    assert.equal(byHealth[health].auto_execution_blocked,'HEALTH_UNAVAILABLE');
    assert.equal(byHealth[health].health_refresh_verified,false);
    assert.equal(byHealth[health].tested_now,false);
  }
  assert.equal(byHealth.UNAVAILABLE.truth_status,'BLOCKED_EXTERNAL');
  assert.equal(byHealth.PROTECTED.health,'PROTECTED');
  assert.equal(byHealth.PROTECTED.auto_execution_blocked,'HEALTH_REFRESH_UNVERIFIED');
});

test('a health response belonging to another capability cannot replace the audited record', async () => {
  let executed = 0;
  const record = {id:'health-audit-expected',name:'Expected',category:'test',provider:'core',risk:'LOW',enabled:true,health:'HEALTHY'};
  const report = await auditRuntimeCapabilities({bus:{
    list:()=>[record],
    contract:()=>({valid:true}),
    refreshHealth:async()=>({...record,id:'different-capability',health:'HEALTHY'}),
    execute:async()=>{executed++;return {ok:true};},
  }},{deep:true,samples:{'health-audit-expected':{}}});
  assert.equal(report.capabilities.length,1);
  const row=report.capabilities[0];
  assert.equal(row.id,'health-audit-expected');
  assert.equal(row.health,'DEGRADED');
  assert.equal(row.health_detail,'CAPABILITY_AUDIT_HEALTH_RESULT_INVALID');
  assert.equal(row.auto_execution_blocked,'HEALTH_REFRESH_UNVERIFIED');
  assert.equal(executed,0);
});

test('bounded Work introspection fixtures permit real low-risk audit execution', async () => {
  const rows = [
    { id:'work.list',name:'Work list',provider:'mel',category:'work',risk:'LOW',enabled:true,health:'HEALTHY' },
    { id:'work.open',name:'Work open',provider:'mel',category:'work',risk:'LOW',enabled:true,health:'HEALTHY' },
  ];
  const calls = [];
  const report = await auditRuntimeCapabilities({ bus: {
    list:()=>rows,
    contract:()=>({valid:true}),
    refreshHealth:async id=>rows.find(row=>row.id===id),
    execute:async (id,input)=>{calls.push({id,input});return {ok:true,work:[]};},
  } }, { deep:true });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(x=>x.input),[{limit:1},{limit:1}]);
  assert.equal(report.counts.EXISTANT_ET_TESTE,2);
});

test('deep audit treats explicitly unsuccessful resolved output as a runtime failure', async () => {
  const records = [
    { id:'returned-failure', name:'Returned failure', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'successful', name:'Successful', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'without-ok', name:'Legitimate read', category:'test', provider:'core', risk:'LOW', enabled:true, health:'HEALTHY' },
  ];
  const bus = {
    list: () => records,
    contract: () => ({ valid:true }),
    execute: async id => id === 'returned-failure'
      ? { ok:false, error:'private provider message must not leak' }
      : id === 'successful' ? { ok:true } : { items:[] },
  };
  const report = await auditRuntimeCapabilities({ bus }, {
    deep:true, samples:{
      'returned-failure':{}, successful:{}, 'without-ok':{},
    },
  });
  const failed=report.capabilities.find(row=>row.id==='returned-failure');
  const succeeded=report.capabilities.find(row=>row.id==='successful');
  const noOk=report.capabilities.find(row=>row.id==='without-ok');
  assert.equal(failed.tested_now,true);
  assert.equal(failed.execution.ok,false);
  assert.equal(failed.execution.code,'CAPABILITY_RETURNED_NOT_OK');
  assert.equal(failed.truth_status,'EXISTANT_MAIS_ECHEC_RUNTIME');
  assert.equal(succeeded.execution.ok,true);
  assert.equal(succeeded.truth_status,'EXISTANT_ET_TESTE');
  assert.equal(noOk.execution.ok,true);
  assert.equal(noOk.truth_status,'EXISTANT_ET_TESTE');
  assert.deepEqual(report.counts,{EXISTANT_MAIS_ECHEC_RUNTIME:1,EXISTANT_ET_TESTE:2});
  assert.doesNotMatch(JSON.stringify(failed),/private provider message/);
});

test('a long valid evolution ledger is unverified, never a false runtime failure from a 50-entry cap', async () => {
  const calls=[];
  const record={id:'evolution.ledger.verify',name:'Ledger verify',category:'test',
    provider:'core',risk:'LOW',enabled:true,health:'HEALTHY'};
  const bus={list:()=>[record],contract:()=>({valid:true}),
    execute:async (_id,input)=>{
      calls.push(input.limit);
      return input.limit<80
        ? {ok:false,code:'EVOLUTION_LEDGER_VERIFY_LIMIT_EXCEEDED',count:80,verified:0,failures:[]}
        : {ok:true,count:80,verified:80,failures:[]};
    },
  };
  const report=await auditRuntimeCapabilities({bus},{deep:true});
  const row=report.capabilities[0];
  assert.deepEqual(calls,[1],'the 80-row chain must not be partially verified as a whole');
  assert.equal(row.auto_execution_blocked,'NO_RUNTIME_FIXTURE');
  assert.equal(row.tested_now,false);
  assert.equal(row.truth_status,'REFUSEE');
  assert.equal(report.counts.EXISTANT_MAIS_ECHEC_RUNTIME||0,0);
});

test('a small evolution ledger is fully verified with its exact actual row count', async () => {
  const calls=[];
  const record={id:'evolution.ledger.verify',name:'Ledger verify',category:'test',
    provider:'core',risk:'LOW',enabled:true,health:'HEALTHY'};
  const bus={list:()=>[record],contract:()=>({valid:true}),
    execute:async (_id,input)=>{
      calls.push(input.limit);
      return input.limit<2
        ? {ok:false,code:'EVOLUTION_LEDGER_VERIFY_LIMIT_EXCEEDED',count:2}
        : {ok:true,count:2,verified:2,failures:[]};
    },
  };
  const report=await auditRuntimeCapabilities({bus},{deep:true});
  assert.deepEqual(calls,[1,2]);
  assert.equal(report.capabilities[0].truth_status,'EXISTANT_ET_TESTE');
});

test('bounded ledger corruption still fails and cannot be classified as verified', async () => {
  const record={id:'evolution.ledger.verify',name:'Ledger verify',category:'test',
    provider:'core',risk:'LOW',enabled:true,health:'HEALTHY'};
  const bus={list:()=>[record],contract:()=>({valid:true}),
    execute:async (_id,input)=>input.limit===1
      ? {ok:false,code:'EVOLUTION_LEDGER_VERIFY_LIMIT_EXCEEDED',count:2}
      : {ok:false,code:'ENTRY_HASH_MISMATCH',count:2,verified:2},
  };
  const report=await auditRuntimeCapabilities({bus},{deep:true});
  const row=report.capabilities[0];
  assert.equal(row.tested_now,true);
  assert.equal(row.truth_status,'EXISTANT_MAIS_ECHEC_RUNTIME');
  assert.equal(row.execution.code,'CAPABILITY_RETURNED_NOT_OK');
});

test('one-entry corrupted ledger cannot be hidden by dynamic sample selection', async () => {
  const calls=[];
  const record={id:'evolution.ledger.verify',name:'Ledger verify',category:'test',
    provider:'core',risk:'LOW',enabled:true,health:'HEALTHY'};
  const bus={list:()=>[record],contract:()=>({valid:true}),
    execute:async (_id,input)=>{
      calls.push(input.limit);
      return {ok:false,code:'ENTRY_HASH_MISMATCH',count:1,verified:1};
    },
  };
  const report=await auditRuntimeCapabilities({bus},{deep:true});
  assert.deepEqual(calls,[1,1]);
  assert.equal(report.capabilities[0].truth_status,'EXISTANT_MAIS_ECHEC_RUNTIME');
  assert.equal(report.capabilities[0].execution.ok,false);
  assert.equal(report.capabilities[0].auto_execution_blocked,null);
});

test('strict audit attempts cost-sensitive samples with explicit zero-cost proof, but refuses missing LOW-read fixtures and high risk', async () => {
  const calls = [];
  const records = [
    { id:'web.research', name:'Web', category:'research', provider:'external', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'local.diagnostic', name:'Local', category:'test', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'files.delete', name:'Delete', category:'files', provider:'test', risk:'LOW', enabled:true, health:'HEALTHY' },
    { id:'high', name:'High', category:'test', provider:'test', risk:'HIGH', enabled:true, health:'HEALTHY' },
  ];
  const fake = {
    bus: {
      list: () => records,
      execute: async (id) => {
        calls.push(id);
        if (id === 'web.research') throw Object.assign(new Error('NO_ZERO_COST_PROVIDER_AVAILABLE'), { code: 'NO_ZERO_COST_PROVIDER_AVAILABLE' });
        return { ok: true };
      },
    },
  };
  const report = await auditRuntimeCapabilities(fake, { deep: true, strict: true, zeroCostCapabilityIds: ['web.research'], samples: { 'web.research': { query: 'doc' } } });
  assert.deepEqual(calls, ['web.research']);
  assert.equal(report.ok, false);
  assert.equal(report.strict, true);
  assert.deepEqual(report.strict_verdict.failed, ['web.research']);
  assert.equal(report.capabilities.find(row => row.id === 'files.delete').auto_execution_blocked, 'STRICT_MUTATION_REFUSED');
  assert.equal(report.capabilities.find(row => row.id === 'high').auto_execution_blocked, 'RISK_NOT_LOW');
  assert.equal(report.capabilities.find(row => row.id === 'local.diagnostic').truth_status, 'REFUSEE');
  assert.equal(report.capabilities.find(row => row.id === 'local.diagnostic').auto_execution_blocked, 'NO_BOUNDED_SAMPLE');
  assert.equal(report.capabilities.find(row => row.id === 'web.research').execution.code, 'NO_ZERO_COST_PROVIDER_AVAILABLE');
});

test('a strict audit never supplies evidence of zero cost by itself', async () => {
  const rows = ['web.research','augmentio.fanout','gmail.messages.read','conversation.list'].map(id => ({
    id, category:'test', name:id, provider:'external', risk:'LOW', health:'HEALTHY', enabled:true,
  }));
  const calls = [];
  const bus = {
    list: () => rows,
    execute: async id => calls.push(id),
    refreshHealth: async id => { calls.push(id); return { id, health:'HEALTHY' }; },
  };
  const samples = Object.fromEntries(rows.map(({ id }) => [id, () => { calls.push(id); return {}; }]));
  const report = await auditRuntimeCapabilities({ bus }, { samples, deep:true, strict:true });
  assert.deepEqual(calls, []);
  for (const row of report.capabilities) {
    assert.equal(row.tested_now, false);
    assert.equal(row.auto_execution_blocked, 'UNKNOWN_OR_EXTERNAL_COST');
  }
});

test('audit checks indirect costs before refreshing health or building dynamic samples', async () => {
  const calls = [];
  const ids = ['self.state', 'conversation.get', 'conversation.messages.list', 'gmail.messages.read',
    'tasks.tasks.read', 'files.read', 'drive.files.read', 'mail.messages.read'];
  const records = ids.map(id => ({ id, risk:'LOW', enabled:true, health:'HEALTHY' }));
  const bus = {
    list: () => records,
    refreshHealth: async id => { calls.push('health:' + id); return records.find(r => r.id === id); },
    execute: async id => { calls.push(id); return id === 'conversation.list' ? [{ id:'known' }] : { ok:true }; },
  };
  const denied = await auditRuntimeCapabilities({ bus }, { deep:true, strict:true, zeroCostCapabilityIds:ids });
  assert.deepEqual(calls, []);
  assert.ok(denied.capabilities.every(row => row.auto_execution_blocked === 'UNKNOWN_OR_EXTERNAL_COST'));
  const approved = await auditRuntimeCapabilities({ bus }, {
    deep:true, strict:true, zeroCostCapabilityIds:['conversation.list', 'code.integrity'],
  });
  assert.deepEqual(calls, ['health:conversation.get', 'health:conversation.messages.list',
    'conversation.list', 'conversation.get', 'conversation.list', 'conversation.messages.list']);
  assert.equal(approved.capabilities[0].tested_now, false, 'self.state also needs autonomy.status');
});

test('an explicitly empty target selection cannot silently become the full registry', async () => {
  const calls = [];
  const bus = {
    list: () => [{ id:'echo', risk:'LOW', enabled:true, health:'HEALTHY' }],
    refreshHealth: async id => calls.push(id),
    execute: async id => calls.push(id),
  };
  const report = await auditRuntimeCapabilities({ bus }, { recordIds:[], deep:true, strict:true });
  assert.equal(report.total, 0);
  assert.deepEqual(report.capabilities, []);
  assert.deepEqual(calls, []);
});
