import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COLD_STANDBY_SCHEMA,
  COLD_STANDBY_STATE,
  createColdStandbyController,
  createColdStandbyPlan,
  evaluateColdStandby,
  normalizeColdStandby,
} from '../../src/resilience/cold-standby.js';

const manifest = 'a'.repeat(64);

const ready = {
  standby_id: 'standby-eu-1',
  recovery: {
    bundle_id: 'bundle-42',
    source_commit: 'abc123',
    manifest_sha256: manifest,
    verified: true,
  },
  destination: {
    id: 'cold-store-1',
    provider: 'provider-neutral',
    location_hint: 'authorized cold storage',
    authorized: true,
    encrypted: true,
  },
  readiness: {
    snapshot_present: true,
    config_present: true,
    identity_present: true,
    restore_tested: true,
    integrity_verified: true,
    checked_at: '2026-09-15T18:00:00Z',
  },
};

const approvedActivation = {
  ...ready,
  activation: {
    requested: true,
    mode: 'MANUAL',
    approval: {
      approved: true,
      action: 'ACTIVATE_COLD_STANDBY',
      standby_id: ready.standby_id,
      manifest_sha256: manifest,
    },
  },
};

test('MEL-RES-04 reports a verified standby READY without activating it', () => {
  const result = evaluateColdStandby(ready);
  assert.equal(result.state, COLD_STANDBY_STATE.READY);
  assert.equal(result.ready, true);
  assert.equal(result.activation_allowed, false);
  assert.deepEqual(result.failures, []);
});

test('MEL-RES-04 fails closed when readiness prerequisites are missing', () => {
  const result = evaluateColdStandby({
    ...ready,
    recovery: { ...ready.recovery, verified: false },
    destination: { ...ready.destination, encrypted: false },
    readiness: { ...ready.readiness, restore_tested: false, integrity_verified: false },
  });
  assert.equal(result.state, COLD_STANDBY_STATE.NOT_READY);
  assert.equal(result.ready, false);
  assert.ok(result.failures.includes('RECOVERY_BUNDLE_VERIFICATION_REQUIRED'));
  assert.ok(result.failures.includes('ENCRYPTED_DESTINATION_REQUIRED'));
  assert.ok(result.failures.includes('RESTORE_TEST_REQUIRED'));
  assert.ok(result.failures.includes('INTEGRITY_VERIFICATION_REQUIRED'));
});

test('MEL-RES-04 owner halt always denies preparation or activation', () => {
  const result = evaluateColdStandby({ ...approvedActivation, owner_halt: true });
  assert.equal(result.state, COLD_STANDBY_STATE.DENIED);
  assert.equal(result.activation_allowed, false);
  assert.deepEqual(result.failures, ['OWNER_HALT_ACTIVE']);
});

test('MEL-RES-04 forbids automatic activation even when otherwise ready', () => {
  const result = evaluateColdStandby({
    ...approvedActivation,
    activation: { ...approvedActivation.activation, mode: 'AUTO' },
  });
  assert.equal(result.state, COLD_STANDBY_STATE.DENIED);
  assert.deepEqual(result.failures, ['AUTOMATIC_ACTIVATION_FORBIDDEN']);
});

test('MEL-RES-04 requires approval scoped to exact standby and manifest', () => {
  const noApproval = evaluateColdStandby({
    ...ready,
    activation: { requested: true, mode: 'MANUAL' },
  });
  assert.equal(noApproval.state, COLD_STANDBY_STATE.DENIED);
  assert.deepEqual(noApproval.failures, ['EXACT_ACTIVATION_APPROVAL_REQUIRED']);

  const wrongManifest = evaluateColdStandby({
    ...approvedActivation,
    activation: {
      ...approvedActivation.activation,
      approval: { ...approvedActivation.activation.approval, manifest_sha256: 'b'.repeat(64) },
    },
  });
  assert.equal(wrongManifest.state, COLD_STANDBY_STATE.DENIED);

  const allowed = evaluateColdStandby(approvedActivation);
  assert.equal(allowed.state, COLD_STANDBY_STATE.ACTIVATION_AUTHORIZED);
  assert.equal(allowed.activation_allowed, true);
});

test('MEL-RES-04 normalization keeps a deterministic provider-neutral contract', () => {
  const normalized = normalizeColdStandby({
    ...ready,
    standby_id: ' standby-eu-1 ',
    recovery: { ...ready.recovery, manifest_sha256: manifest.toUpperCase() },
  });
  assert.equal(normalized.schema, COLD_STANDBY_SCHEMA);
  assert.equal(normalized.standby_id, 'standby-eu-1');
  assert.equal(normalized.recovery.manifest_sha256, manifest);
  assert.equal(normalized.activation.mode, 'MANUAL');
});

test('MEL-RES-04 plan explicitly preserves manual-only activation policy', () => {
  const plan = createColdStandbyPlan(ready);
  assert.equal(plan.schema, COLD_STANDBY_SCHEMA);
  assert.equal(plan.state, COLD_STANDBY_STATE.READY);
  assert.equal(plan.activation_mode, 'MANUAL');
  assert.equal(plan.policy.automatic_activation, false);
  assert.equal(plan.policy.owner_halt_always_wins, true);
  assert.equal(plan.policy.exact_manifest_approval_required, true);
});

test('MEL-RES-04 controller prepares through an injected adapter only after permission', async () => {
  const prepared = [];
  const audits = [];
  const controller = createColdStandbyController({
    adapter: {
      async prepare(plan) {
        prepared.push(plan);
        return { copied: true };
      },
      async activate() {
        assert.fail('activate must not run while preparing');
      },
    },
    authorize: async permission => permission === 'resilience:standby:prepare',
    audit: async row => audits.push(row),
  });

  const result = await controller.prepare(ready);
  assert.equal(result.ok, true);
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0].state, COLD_STANDBY_STATE.READY);
  assert.equal(audits.at(-1).status, 'PREPARED');

  const denied = createColdStandbyController({
    adapter: {
      async prepare() { assert.fail('adapter must not run'); },
      async activate() { assert.fail('adapter must not run'); },
    },
    authorize: async () => false,
    audit: async row => audits.push(row),
  });
  await assert.rejects(
    denied.prepare(ready),
    error => error.code === 'GLOBAL_PERMISSION_DENIED',
  );
  assert.equal(audits.at(-1).status, 'PREPARE_DENIED');
});

test('MEL-RES-04 controller activation requires both exact request approval and global permission', async () => {
  const activated = [];
  const audits = [];
  const controller = createColdStandbyController({
    adapter: {
      async prepare() { assert.fail('prepare must not run'); },
      async activate(plan) {
        activated.push(plan);
        return { restored: true };
      },
    },
    authorize: async permission => permission === 'resilience:standby:activate',
    audit: async row => audits.push(row),
  });

  const result = await controller.activate(approvedActivation);
  assert.equal(result.ok, true);
  assert.equal(activated.length, 1);
  assert.equal(activated[0].state, COLD_STANDBY_STATE.ACTIVATION_AUTHORIZED);
  assert.equal(audits.at(-1).status, 'ACTIVATED');

  await assert.rejects(
    controller.activate({ ...ready, activation: { requested: true, mode: 'MANUAL' } }),
    error => error.code === 'EXACT_ACTIVATION_APPROVAL_REQUIRED',
  );
  assert.equal(audits.at(-1).status, 'ACTIVATION_DENIED');
});


test('MEL-RES-04 allows unattended EMERGENCY_MAX activation only with all emergency gates', () => {
  const allowed = evaluateColdStandby({
    ...ready,
    activation: {
      requested: true,
      mode: 'EMERGENCY_MAX',
      max_autonomy: true,
      emergency: true,
      target_prevalidated: true,
      owner_reachable: false,
    },
  });
  assert.equal(allowed.state, COLD_STANDBY_STATE.ACTIVATION_AUTHORIZED);
  assert.equal(allowed.activation_allowed, true);

  for (const activation of [
    { requested:true, mode:'EMERGENCY_MAX', max_autonomy:false, emergency:true, target_prevalidated:true, owner_reachable:false },
    { requested:true, mode:'EMERGENCY_MAX', max_autonomy:true, emergency:false, target_prevalidated:true, owner_reachable:false },
    { requested:true, mode:'EMERGENCY_MAX', max_autonomy:true, emergency:true, target_prevalidated:false, owner_reachable:false },
    { requested:true, mode:'EMERGENCY_MAX', max_autonomy:true, emergency:true, target_prevalidated:true, owner_reachable:true },
  ]) {
    const denied=evaluateColdStandby({...ready,activation});
    assert.equal(denied.state,COLD_STANDBY_STATE.DENIED);
    assert.deepEqual(denied.failures,['EMERGENCY_MAX_GATE_REQUIRED']);
  }
});

test('MEL-RES-04 emergency plan advertises automatic activation only for EMERGENCY_MAX', () => {
  const plan=createColdStandbyPlan({
    ...ready,
    activation:{
      requested:true,
      mode:'EMERGENCY_MAX',
      max_autonomy:true,
      emergency:true,
      target_prevalidated:true,
      owner_reachable:false,
    },
  });
  assert.equal(plan.activation_mode,'EMERGENCY_MAX');
  assert.equal(plan.policy.automatic_activation,true);
  assert.equal(plan.policy.emergency_autonomous_activation_only,true);
  assert.equal(plan.policy.owner_halt_always_wins,true);
});

test('standby approvals and destinations are compared without clipping identities',()=>{
  const approval=approvedActivation.activation.approval;
  for(const input of [
    {...approvedActivation,activation:{...approvedActivation.activation,approval:{...approval,manifest_sha256:manifest+'a'}}},
    {...approvedActivation,recovery:{...ready.recovery,manifest_sha256:manifest+'a'}},
    {...approvedActivation,standby_id:'x'.repeat(241),activation:{...approvedActivation.activation,approval:{...approval,standby_id:'x'.repeat(240)+'y'}}},
    {...approvedActivation,destination:{...ready.destination,id:'x'.repeat(241)}},
    {...approvedActivation,owner_halt:'true'},
  ])assert.equal(evaluateColdStandby(input).activation_allowed,false);
});

test('standby checks actual permission and a halt arriving while permission is pending',async()=>{
  for(const action of ['prepare','activate']){
    for(const permission of [{approved:false},'false',1,true]){
      let calls=0;
      const request=structuredClone(approvedActivation);
      const effect=async()=>{calls++;return {ok:true};};
      const controller=createColdStandbyController({
        adapter:{prepare:effect,activate:effect},
        authorize:async()=>{if(permission===true)request.owner_halt=true;return permission;},
      });
      await assert.rejects(controller[action](request),{code:permission===true?'OWNER_HALT_ACTIVE':'GLOBAL_PERMISSION_DENIED'});
      assert.equal(calls,0);
    }
  }
});

test('standby audit never upgrades an unconfirmed adapter result or a failed transport',async()=>{
  for(const action of ['prepare','activate'])for(const receipt of [
    undefined,null,{},false,{ok:true},{ok:false,copied:true,restored:true},
    {ok:true,queued:true,copied:true,restored:true},{ok:true,status:'PENDING',copied:true,restored:true},
    {ok:true,activation_performed:false,restored:true},new Error('storage unavailable'),
  ]){
    const rows=[];
    const effect=async()=>{if(receipt instanceof Error)throw receipt;return receipt;};
    const controller=createColdStandbyController({adapter:{prepare:effect,activate:effect},authorize:async()=>true,audit:async row=>rows.push(row)});
    await assert.rejects(controller[action](approvedActivation),error=>error===receipt||error.code==='COLD_STANDBY_RECEIPT_UNCONFIRMED');
    assert.deepEqual(rows.map(r=>r.status),[action==='prepare'?'PREPARE_UNCONFIRMED':'ACTIVATION_UNCONFIRMED']);
    assert.equal(JSON.stringify(rows).includes('storage unavailable'),false);
  }
});

test('a change of destination during authorization cannot redirect the verified plan',async()=>{
  for(const action of ['prepare','activate']){
    const request=structuredClone(approvedActivation),logs=[];
    const refuse=async()=>assert.fail('changed request must not reach the adapter');
    const controller=createColdStandbyController({
      adapter:{prepare:refuse,activate:refuse},audit:async row=>logs.push(row),
      authorize:async()=>{request.destination.id='other';return true;},
    });
    await assert.rejects(controller[action](request),{code:'COLD_STANDBY_REQUEST_CHANGED'});
    assert.equal(logs.at(-1).destination_id,ready.destination.id);
  }
});

test('contradictory standby receipts cannot assert preparation or activation',async()=>{
  for(const [action,receipt] of [
    ['prepare',{copied:true,readback_verified:false}],
    ['prepare',{ok:true,readback_verified:true,copied:false}],
    ['prepare',{copied:true,activation_performed:'false'}],
    ['activate',{ok:true,activation_performed:true,restored:false}],
    ['activate',{ok:true,activation_performed:false,restore_material_ready:true,traffic_switched:false,restored:true}],
  ]){
    const effect=async()=>receipt;
    const controller=createColdStandbyController({adapter:{prepare:effect,activate:effect},authorize:async()=>true});
    await assert.rejects(controller[action](approvedActivation),{code:'COLD_STANDBY_RECEIPT_UNCONFIRMED'});
  }
});
