import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the MAX button waits for the launch preparation instead of aborting at 45 s', async () => {
  const page = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
  const fn = page.slice(page.indexOf('function requestTimeoutMs'), page.indexOf('function apiErrorMessage'));
  const requestTimeoutMs = new Function(fn + '\nreturn requestTimeoutMs;')();
  assert.equal(requestTimeoutMs('/api/gen2/autonomy/max', 'POST'), 240000);
  assert.equal(requestTimeoutMs('/api/gen2/autonomy/pause', 'POST'), 45000);
  assert.equal(requestTimeoutMs('/api/gen2/autonomy/resume', 'POST'), 240000);
  assert.equal(requestTimeoutMs('/api/gen2/autonomy/launch-prepare', 'POST'), 240000);
  assert.match(page, /préparation du lancement \(sauvegarde et synchronisation, jusqu’à 4 min\)/);
});

test('MAX refusal explains actual bounded launch blockers without displaying arbitrary messages', async () => {
  const page=await readFile(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');
  const fn=page.slice(page.indexOf('function apiErrorMessage'),page.indexOf('function rawFetch'));
  const apiErrorMessage=new Function(fn+'\nreturn apiErrorMessage;')();
  const message=apiErrorMessage({code:'AUTONOMY_LAUNCH_GATE_BLOCKED',preparation_status:'LAUNCH_BACKUP_PREP_FAILED',readiness:{blockers:['SYSTEM_BACKUP_DEPLOYED_SHA_MISMATCH','private arbitrary message']}},409);
  assert.match(message,/SYSTEM_BACKUP_DEPLOYED_SHA_MISMATCH/);
  assert.match(message,/LAUNCH_BACKUP_PREP_FAILED/);
  assert.doesNotMatch(message,/private arbitrary message/);
  assert.equal(apiErrorMessage({code:'AUTONOMY_LAUNCH_GATE_BLOCKED'},409),'Activation refusée');
});

test('MAX2 local readiness errors explain the exact known blocker and never echo unknown detail',async()=>{
  const page=await readFile(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');
  const fn=page.slice(page.indexOf('function apiErrorMessage'),page.indexOf('function rawFetch'));
  const apiErrorMessage=new Function(fn+'\nreturn apiErrorMessage;')();
  const explain=reason_detail=>apiErrorMessage({code:'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',reason_detail},409);
  assert.match(explain('CPU_AT_OR_ABOVE_TARGET'),/strictement inférieure à 15 %/);
  assert.match(explain('OWNER_PROFILE_NOT_LIGHT'),/Sélectionner le profil léger/);
  assert.match(explain('EFFECTIVE_PROFILE_NOT_LIGHT'),/profil effectif/);
  assert.match(explain('CPU_SAMPLE_INVALID'),/Mesure CPU absente ou invalide/);
  assert.match(explain('IDLE_SLOT_NOT_CONFIRMED'),/créneau local inactif/);
  assert.match(explain('unexpected-sensitive-value'),/Aucun repli distant/);
  assert.doesNotMatch(explain('unexpected-sensitive-value'),/unexpected-sensitive-value/);
});
