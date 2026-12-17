import test from 'node:test';
import assert from 'node:assert/strict';
import { allScenarios, currentContingency, buildReconstructionKit, placeReconstructionCopies } from '../src/continuity/contingency-plan.js';
import { allLifeEvents } from '../src/continuity/life-contingency.js';
import { contingencyHandlers, runContingencyCycle } from '../src/continuity/contingency-cycle.js';
import { REPLACEMENT_CATALOG, replacementAttestationPayload } from '../src/continuity/replacement-catalog.js';
import { webcrypto } from 'node:crypto';

test('every outage countermeasure has a handler and a quiet tick changes nothing', async () => {
  const codes = new Set(allScenarios().flatMap(row => row.countermeasure));
  const handlers = contingencyHandlers();
  for (const code of codes) assert.equal(typeof handlers[code], 'string', code);
  const quiet = await runContingencyCycle({ observed: { cloudflareUp: true }, actions: { note: async () => { throw new Error('should not note'); } } });
  assert.equal(quiet.scenario.kind, 'NONE');
  assert.equal(quiet.ran.length, 0);
  assert.equal(quiet.activation_performed, false);
});

test('a fallen brick is recorded and an unproven model is not switched', async () => {
  const notes = [];
  const cycle = await runContingencyCycle({
    observed: { cloudflareUp: true, githubUp: false, modelUp: false },
    actions: { note: async (code) => { notes.push(code); return { ok: true }; } },
    replacements: [{ part: 'model', research: { kind: 'DOCUMENTARY', sources: [{ url: 'https://example.com/m', title: 'Doc' }] } }],
  });
  assert.ok(notes.includes('DO_NOT_DEPLOY'));
  assert.equal(cycle.ran.find(row => row.code === 'USE_OTHER_PROVEN_MODEL').reason, 'NO_PROVEN_REPLACEMENT');
  assert.equal(cycle.activation_performed, false);
  assert.equal(cycle.replacements[0].replacement_ready, false);
});

test('life countermeasures still run inside the same cycle', async () => {
  const calls = [];
  const cycle = await runContingencyCycle({
    observed: { cloudflareUp: true },
    life: Object.fromEntries(allLifeEvents().map(row => [row.id, false])),
    actions: { requeueReview: async () => { calls.push('requeue'); return { ok: true }; } },
  });
  assert.equal(cycle.life.length, 0);
  const stalled = await runContingencyCycle({
    observed: { cloudflareUp: true },
    life: { stalled: true },
    actions: { requeueReview: async () => { calls.push('requeue'); return { ok: true }; } },
  });
  assert.equal(stalled.life[0].applied, true);
  assert.deepEqual(calls, ['requeue']);
});

test('unexecuted failovers never count as applied or activated', async () => {
  const cases = [
    { observed: { cloudflareUp: false, githubUp: true, companionOnline: false }, code: 'RUN_CODE_ON_GITHUB_ACTIONS' },
    { observed: { cloudflareUp: false, githubUp: true, pcUp: true, companionOnline: true, localGit: true, localDb: true, localModel: true }, code: 'MOVE_MAX_TO_PC' },
    { observed: { cloudflareUp: true, modelUp: false }, code: 'USE_OTHER_PROVEN_MODEL' },
  ];
  for (const row of cases) {
    const result = await runContingencyCycle({ observed: row.observed, actions: { note: async () => ({ ok: true }) } });
    const action = result.ran.find(action => action.code === row.code);
    assert.ok(action, row.code);
    assert.equal(action.applied, false, row.code);
    assert.equal(action.activation_performed, false, row.code);
    assert.equal(result.activation_performed, false, row.code);
  }
});

test('failed recording is isolated and subsequent life repair still runs', async () => {
  const repaired = [];
  const cycle = await runContingencyCycle({
    observed: { cloudflareUp: true, githubUp: false, modelUp: false },
    life: { stalled: true },
    actions: {
      note: async () => { const error = new Error('storage failure'); error.code = 'D1_WRITE_FAILED'; throw error; },
      requeueReview: async () => { repaired.push('requeue'); return { ok: true }; },
    },
  });
  assert.equal(cycle.ran.find(row => row.code === 'DO_NOT_DEPLOY')?.reason, 'D1_WRITE_FAILED');
  assert.equal(cycle.ran.find(row => row.code === 'DO_NOT_DEPLOY')?.applied, false);
  assert.equal(cycle.life.find(row => row.id === 'MAX_STALLED')?.applied, true);
  assert.deepEqual(repaired, ['requeue']);
});

test('exhaustive 127 outage combinations have executable mappings or explicit blocked decisions', async () => {
  const scenarios = allScenarios();
  assert.equal(scenarios.length, 127);
  const mapping = { cloudflare: 'cloudflareUp', pc: 'pcUp', github: 'githubUp', model: 'modelUp', gmail: 'gmailUp', onedrive: 'onedriveUp', shards: 'shardsUp' };
  const seen = new Set();
  for (const scenario of scenarios) {
    const observed = Object.fromEntries(Object.values(mapping).map(key => [key, true]));
    for (const part of scenario.down) observed[mapping[part]] = false;
    observed.companionOnline = observed.pcUp === true;
    observed.localGit = false;
    observed.localDb = false;
    observed.localModel = false;
    const cycle = await runContingencyCycle({ observed, actions: { note: async () => ({ ok: true }) } });
    assert.deepEqual(new Set(cycle.scenario.down), new Set(scenario.down));
    assert.equal(cycle.scenario.kind, scenario.kind);
    for (const action of cycle.ran) {
      assert.equal(typeof contingencyHandlers()[action.code], 'string', action.code);
      assert.notEqual(action.reason, 'NO_HANDLER', action.code);
      assert.equal(action.activation_performed, false, action.code);
    }
    assert.equal(cycle.activation_performed, false);
    seen.add([...scenario.down].sort().join(','));
  }
  assert.equal(seen.size, 127);
});

test('offline optional Companion does not create an outage without a failed probe', async () => {
  assert.equal(currentContingency({ cloudflareUp: true, companionOnline: false }).kind, 'NONE');
  assert.deepEqual(currentContingency({ cloudflareUp: true, pcUp: false }).down, ['pc']);
});

test('public shards have no private backup key and private reconstruction copies retain one', () => {
  const kit = buildReconstructionKit({
    sourceSha: 'a'.repeat(40),
    encryptedBackup: 'ENCRYPTED_FIXTURE',
    keyId: 'test-key',
    keyB64: 'TEST_ONLY_SECRET',
    index: { format: 'MEL-ShardVault-DiscoveryIndex', shards: [] },
  });
  const copies = placeReconstructionCopies(kit);
  assert.equal(copies.gmail.sufficient_alone, true);
  assert.equal(copies.onedrive.sufficient_alone, true);
  assert.equal(copies.shards.sufficient_alone, false);
  assert.equal(JSON.stringify(copies.shards).includes('TEST_ONLY_SECRET'), false);
  assert.equal(copies.shards.body.backup.key_b64, undefined);
});

test('a failed PC probe overrides contradictory online standby claims', async () => {
  const scenario = currentContingency({
    cloudflareUp: false, githubUp: true, pcUp: false,
    companionOnline: true, localGit: true, localDb: true, localModel: true,
  });
  assert.ok(scenario.down.includes('pc'));
  assert.notEqual(scenario.max, 'STANDBY_READY');
  assert.equal(scenario.countermeasure.includes('MOVE_MAX_TO_PC'), false);
  assert.equal(scenario.countermeasure.includes('RUN_CODE_ON_GITHUB_ACTIONS'), true);
});
test('proven PC standby is selectable only with Cloudflare down and a live PC', async () => {
  const scenario = currentContingency({
    cloudflareUp: false, githubUp: true, pcUp: true,
    companionOnline: true, localGit: true, localDb: true, localModel: true,
  });
  assert.equal(scenario.max, 'STANDBY_READY');
  const cycle = await runContingencyCycle({ observed: {
    cloudflareUp: false, githubUp: true, pcUp: true,
    companionOnline: true, localGit: true, localDb: true, localModel: true,
  }, actions: { note: async () => ({ok:true}) } });
  assert.equal(cycle.ran.find(row => row.code === 'MOVE_MAX_TO_PC').applied, false);
});

test('untrusted pre-proven flags cannot certify a replacement', async () => {
  const forged = {
    part: 'model', replacement_ready: true,
    judgement: { status: 'BETTER_PROVEN', better: true },
    activation_allowed: true,
    research: { kind: 'DOCUMENTARY', sources: [{ url: 'https://example.com/model' }] },
  };
  const cycle = await runContingencyCycle({
    observed: { cloudflareUp: true, modelUp: false },
    replacements: [forged],
    actions: { note: async () => ({ ok: true }) },
  });
  assert.equal(cycle.replacements[0].replacement_ready, false);
  assert.equal(cycle.replacements[0].activation_allowed, false);
  assert.equal(cycle.ran.find(row => row.code === 'USE_OTHER_PROVEN_MODEL').reason, 'NO_PROVEN_REPLACEMENT');
  assert.equal(cycle.activation_performed, false);
});

test('corrupt candidate observations do not suppress independent life repair', async () => {
  const calls = [];
  const cycle = await runContingencyCycle({
    observed: { cloudflareUp: true, modelUp: false },
    life: { stalled: true },
    replacements: [null, 12, { part: 'model', research: null }, { part: 'model', research: { kind: 'DOCUMENTARY', sources: [] } }],
    actions: {
      note: async () => ({ ok: true }),
      requeueReview: async () => { calls.push('requeue'); return { ok: true }; },
    },
  });
  assert.equal(cycle.replacements.length, 4);
  assert.equal(cycle.replacements.every(row => row.activation_allowed === false), true);
  assert.equal(cycle.ran.find(row => row.code === 'USE_OTHER_PROVEN_MODEL').reason, 'NO_PROVEN_REPLACEMENT');
  assert.equal(cycle.life.find(row => row.id === 'MAX_STALLED').applied, true);
  assert.deepEqual(calls, ['requeue']);
});

test('all private backup providers unknown means disaster rebuild cannot start', async () => {
  let rebuilt = false;
  const cycle = await runContingencyCycle({
    observed: { cloudflareUp: false, githubUp: false, pcUp: false },
    actions: {
      rebuild: async () => { rebuilt = true; return { ok: true }; },
      note: async () => ({ ok: true }),
    },
  });
  assert.equal(cycle.scenario.rebirth, 'PRIVATE_KIT_UNVERIFIED');
  assert.equal(cycle.ran.some(row => row.code === 'STOP_AND_REBUILD_FROM_PRIVATE_KIT'), false);
  assert.equal(rebuilt, false);
  assert.equal(cycle.activation_performed, false);
});

test('a verified private kit is still not permission to rebuild without owner approval', async () => {
  const observed = {
    cloudflareUp: false, githubUp: false, pcUp: false,
    gmailUp: true, gmailKitVerified: true,
  };
  let calls = 0;
  const actions = {
    rebuild: async () => {
      calls++;
      return { ok: true, restored: true, integrity_verified: true, code: 'FULL_REBUILD_VERIFIED' };
    },
    note: async () => ({ ok: true }),
  };
  const blocked = await runContingencyCycle({ observed, actions });
  const denied = blocked.ran.find(row => row.code === 'STOP_AND_REBUILD_FROM_PRIVATE_KIT');
  assert.equal(blocked.scenario.rebirth, 'FROM_PRIVATE_KIT');
  assert.equal(denied.reason, 'OWNER_APPROVAL_REQUIRED');
  assert.equal(denied.activation_performed, false);
  assert.equal(calls, 0);
  const permitted = await runContingencyCycle({ observed, actions, ownerApprovedRecovery: true });
  assert.equal(permitted.ran.find(row => row.code === 'STOP_AND_REBUILD_FROM_PRIVATE_KIT').applied, true);
  assert.equal(permitted.activation_performed, true);
  assert.equal(calls, 1);
});

test('an owner-approved rebuild still needs an actual integrity-verified restoration', async () => {
  const observed = {
    cloudflareUp: false, githubUp: false, pcUp: false,
    onedriveUp: true, onedriveKitVerified: true,
  };
  for (const outcome of [
    { ok: true }, { ok: true, restored: true },
    { ok: true, restored: true, integrity_verified: false },
  ]) {
    const cycle = await runContingencyCycle({
      observed, ownerApprovedRecovery: true,
      actions: { rebuild: async () => outcome, note: async () => ({ok:true}) },
    });
    const rebuilt = cycle.ran.find(row => row.code === 'STOP_AND_REBUILD_FROM_PRIVATE_KIT');
    assert.equal(rebuilt.applied, false);
    assert.equal(rebuilt.activation_performed, false);
    assert.equal(cycle.activation_performed, false);
  }
});

test('signed independent model evidence is visible but never triggers model switch', async () => {
  const secret = 'test-independent-signature-secret-0123456789';
  const sourceSha = 'c'.repeat(40), now = Date.parse('2026-11-03T20:00:00Z');
  const candidate = REPLACEMENT_CATALOG.model.candidates[0];
  const key = await webcrypto.subtle.importKey('raw',new TextEncoder().encode(secret),
    {name:'HMAC',hash:'SHA-256'},false,['sign']);
  const reports = await Promise.all(REPLACEMENT_CATALOG.model.probes.map(async (probe,i) => {
    const row = {part:'model',candidate,probe,passed:true,observer:'external-attestor',
      evidence_id:'independent-'+i, observed_at:'2026-11-03T19:59:00Z',source_sha:sourceSha};
    const bytes = new Uint8Array(await webcrypto.subtle.sign('HMAC',key,
      new TextEncoder().encode(replacementAttestationPayload(row))));
    return {...row,signature:[...bytes].map(v=>v.toString(16).padStart(2,'0')).join('')};
  }));
  const base = { observed:{cloudflareUp:true,modelUp:false},actions:{note:async()=>({ok:true})},
    replacementAttestations:reports,
    replacementAttestationConfig:{secret,expectedSourceSha:sourceSha,
      trustedObserver:'external-attestor',now,cryptoImpl:webcrypto}};
  const verified = await runContingencyCycle(base);
  assert.equal(verified.replacement_certifications[0].ready,true);
  assert.equal(verified.ran.find(x=>x.code==='USE_OTHER_PROVEN_MODEL').reason,'PROVEN_MODEL_NOT_SWITCHED');
  assert.equal(verified.activation_performed,false);
  const unsigned = await runContingencyCycle({...base,replacementAttestationConfig:{...base.replacementAttestationConfig,secret:'wrong-key-but-long-enough-0123456789'}});
  assert.equal(unsigned.replacement_certifications[0].ready,false);
  assert.equal(unsigned.ran.find(x=>x.code==='USE_OTHER_PROVEN_MODEL').reason,'NO_PROVEN_REPLACEMENT');
  const olderSha = await runContingencyCycle({...base,replacementAttestationConfig:{...base.replacementAttestationConfig,expectedSourceSha:'d'.repeat(40)}});
  assert.equal(olderSha.replacement_certifications[0].ready,false);
  const forged = await runContingencyCycle({...base,replacementAttestations:reports.map(row=>({...row,passed:true,observer:'untrusted'}))});
  assert.equal(forged.replacement_certifications[0].ready,false);
});

test('a life signal cannot grant itself approval to rebuild or overwrite live memory',async()=>{
  let calls=0;
  const recovery=async()=>{calls++;return {ok:true,restored:true,integrity_verified:true};};
  const cycle=await runContingencyCycle({
    life:{ownerApprovedRecovery:true,migrationSourceDied:true,memoryCorrupt:true},
    actions:{rebuild:recovery,restoreBackup:recovery},
  });
  assert.equal(calls,0);
  assert.equal(cycle.life.length,2);
  assert.ok(cycle.life.every(row=>!row.applied && row.reason==='OWNER_APPROVAL_REQUIRED'));
  const unknown=await runContingencyCycle({
    life:{migrationSourceDied:true},ownerApprovedRecovery:true,actions:{rebuild:recovery},
  });
  assert.equal(unknown.life[0].applied,false);
  assert.equal(calls,0);
});

test('outage plan and simultaneous migration failure share one verified recovery, including interrupted rebuilds',async()=>{
  const observed={cloudflareUp:false,githubUp:false,pcUp:false,gmailUp:true,gmailKitVerified:true};
  for (const mode of ['complete','pending','missing-integrity','interrupted']) {
    let calls=0;
    const cycle=await runContingencyCycle({
      observed,ownerApprovedRecovery:true,life:{migrationSourceDied:true,memoryCorrupt:true},
      actions:{
        rebuild:async()=>{
          calls++;
          if (mode==='interrupted') throw Error('interrupted');
          return {ok:true,pending:mode==='pending',restored:true,integrity_verified:mode!=='missing-integrity'};
        },
        restoreBackup:async()=>{calls++;return {ok:true,restored:true,integrity_verified:true};},
      },
    });
    assert.equal(calls,1);
    assert.equal(cycle.activation_performed,mode==='complete');
    assert.equal([...cycle.ran,...cycle.life].filter(row=>row.activation_performed).length,Number(mode==='complete'));
    assert.equal(cycle.life.find(row=>row.id==='MEMORY_CORRUPT').applied,false);
  }
});

test('standalone recovery still verifies actual restored bytes and preserves separate owner control',async()=>{
  for (const [flag,action] of [['migrationSourceDied','rebuild'],['memoryCorrupt','restoreBackup']]) {
    for(const verified of [false,true]) {
      let calls=0;
      const cycle=await runContingencyCycle({
        observed:{onedriveUp:true,onedriveKitVerified:true},ownerApprovedRecovery:true,life:{[flag]:true},
        actions:{[action]:async()=>{calls++;return {ok:true,restored:true,integrity_verified:verified};}},
      });
      assert.equal(calls,1);
      assert.equal(cycle.life[0].applied,verified);
      assert.equal(cycle.activation_performed,verified);
    }
  }
});

test('127 outage combinations crossed with 21 life events preserve safety pause and recovery authority',async()=>{
  const flags={cloudflare:'cloudflareUp',pc:'pcUp',github:'githubUp',model:'modelUp',
    gmail:'gmailUp',onedrive:'onedriveUp',shards:'shardsUp'};
  const calls=[];
  const guarded=['ensureNextJob','requeue','requeueReview','rebuildHead','restoreMax','keepMax','restoreBackup','rebuild'];
  const actions=Object.fromEntries(guarded.map(name=>[name,async()=>{calls.push(name);return {ok:true};}]));
  actions.note=async()=>({ok:true});
  let checked=0;
  for (const scenario of allScenarios()) {
    const observed=Object.fromEntries(Object.entries(flags).map(([part,key])=>[key,!scenario.down.includes(part)]));
    for (const event of allLifeEvents()) {
      const row=await runContingencyCycle({
        observed:{...observed,gmailKitVerified:true,onedriveKitVerified:true},
        life:{detected:[event.id,'MAX_PAUSED_BY_SAFETY'],ownerApprovedRecovery:true},actions,
      });
      assert.equal(row.activation_performed,false);
      assert.equal(row.life.find(item=>item.id==='MAX_PAUSED_BY_SAFETY').applied,true);
      assert.ok(row.life.some(item=>item.id===event.id));
      assert.equal(calls.length,0);
      checked++;
    }
  }
  assert.equal(checked,2667);
});
