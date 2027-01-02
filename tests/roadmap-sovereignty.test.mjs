import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompleteEvidenceLedger } from '../scripts/roadmap-complete-evidence-ledger.mjs';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { computeRoadmapTruth, ROADMAP_TRUTH_WINDOW_MS } from '../src/roadmap/roadmap-truth.js';
import { PREVALIDATED_ALTERNATIVE_LAYERS } from '../src/portability/prevalidated-alternative-registry.js';

const now = Date.parse('2027-01-02T03:23:55Z');
const sha = 'a'.repeat(40);
const iso = ms => new Date(ms).toISOString();
const id = 'MEL-SOV-01';
const expired = ['runtime', 'database', 'source_control', 'ci_cd', 'backup_restore'];
const alternatives = () => PREVALIDATED_ALTERNATIVE_LAYERS.map(layer => ({
  layer, id: 'alternate-' + layer, provider: 'fixture', added_cost_eur: 0,
  low_refusal: layer === 'ai', credential_ref: 'private-fixture',
  proof: { source_sha: sha, verified_at: iso(now-1000), expires_at: iso(now+1000),
    evidence_ref: 'fixture://private', isolated_test: true, smoke: true, rollback: true,
    export: true, import: true, activate: true },
}));

async function snapshot(t, rows, { deployedSha = sha, failed = false } = {}) {
  const db = sqliteD1();
  t.after(() => db.close());
  await db.prepare('CREATE TABLE audit_logs(action TEXT,details_json TEXT,created_at INTEGER)').run();
  const log = status => JSON.stringify({capability:'sovereignty.regeneration.verify', status});
  await db.prepare("INSERT INTO audit_logs VALUES ('capability_bus',?,?)").bind(log('SUCCEEDED'),now-500).run();
  if (failed) await db.prepare("INSERT INTO audit_logs VALUES ('capability_bus',?,?)").bind(log('FAILED'),now).run();
  if (rows !== undefined) {
    await db.prepare('CREATE TABLE mel_alternative_registry(id TEXT PRIMARY KEY,registry_json TEXT,updated_at INTEGER)').run();
    await db.prepare('INSERT INTO mel_alternative_registry VALUES (?,?,?)')
      .bind('technical-sovereignty-alternatives', typeof rows === 'string' ? rows : JSON.stringify({all:rows}), now-100).run();
  }
  const sql = [];
  const readOnly = { prepare(query) { sql.push(query); return db.prepare(query); } };
  const result = await computeRoadmapTruth(readOnly, [{items:[{id}]}], {now, deployedSha});
  assert.ok(sql.every(query => /^\s*SELECT/i.test(query)));
  assert.doesNotMatch(JSON.stringify(result), /private-fixture|fixture:\/\/private/);
  const ledger = createCompleteEvidenceLedger([{id}], undefined, result);
  assert.equal(ledger.items[0].verified_live, result.items[id].truth === 'VERIFIED_LIVE');
  return result.items[id];
}

test('a passing bundle cannot certify five expired alternatives', async t => {
  const rows = alternatives();
  for (const row of rows) if (expired.includes(row.layer)) row.proof.expires_at = iso(now);
  const item = await snapshot(t, rows);
  assert.equal(item.truth, 'PARTIAL_LIVE');
  assert.equal(item.proofs[0].ok, 1);
  assert.deepEqual(item.proofs[1].missing_layers, expired);
});

test('missing or malformed registry and missing deployment identity fail closed', async t => {
  for (const rows of [undefined, '{', [], [{layer:'invalid'}]]) {
    assert.equal((await snapshot(t, rows)).truth, 'PARTIAL_LIVE');
  }
  assert.equal((await snapshot(t, alternatives(), {deployedSha:''})).truth, 'PARTIAL_LIVE');
});

test('ten live independent layers must be current, free and on this SHA', async t => {
  const item = await snapshot(t, alternatives());
  assert.equal(item.truth, 'VERIFIED_LIVE');
  assert.equal(item.proofs[1].deployed_sha, sha);
  assert.equal(item.proofs[1].last_ok, now-1000);
  for (const patch of [
    {proof:{source_sha:'b'.repeat(40)}}, {proof:{verified_at:iso(now+1)}},
    {proof:{verified_at:iso(now-ROADMAP_TRUTH_WINDOW_MS)}}, {proof:{rollback:false}},
    {added_cost_eur:1}, {added_cost_eur:null}, {provider:'local-companion-ai'}, {low_refusal:false},
  ]) {
    const rows = alternatives();
    const ai = rows.find(row=>row.layer==='ai');
    Object.assign(ai, patch, {proof:{...ai.proof,...patch.proof}});
    assert.equal((await snapshot(t, rows)).truth, 'PARTIAL_LIVE', JSON.stringify(patch));
  }
  const rows = alternatives();
  rows.find(row=>row.layer==='database').proof.source_sha = 'b'.repeat(40);
  assert.equal((await snapshot(t,rows)).truth, 'PARTIAL_LIVE');
  assert.notEqual((await snapshot(t,alternatives(),{failed:true})).truth, 'VERIFIED_LIVE');
});

test('the ledger rejects a bundle alone, five layers, stale receipts and another deployment', async t => {
  const item = await snapshot(t, alternatives());
  const build = receipt => createCompleteEvidenceLedger([{id}], undefined, {
    available:true, total:1, computed_at:iso(now), deployed_sha:sha,
    items:{[id]:{...item, proofs:[item.proofs[0], ...receipt]}},
  });
  assert.throws(() => build([]), /REGISTRY_RECEIPT_INVALID/);
  for (const patch of [{ready_layer_count:5}, {deployed_sha:'c'.repeat(40)},
    {last_ok:now+1}, {last_ok:now-ROADMAP_TRUTH_WINDOW_MS}]) {
    assert.throws(() => build([{...item.proofs[1],...patch}]), /REGISTRY_RECEIPT_INVALID/);
  }
});

test('v1 snapshot keeps a bundle partial without a registry and does not create one', async t => {
  const router = (await import('../src/router.js')).default;
  const db = sqliteD1();
  t.after(() => db.close());
  await db.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY, action TEXT, details_json TEXT, created_at INTEGER, timestamp INTEGER, path TEXT, client_ip TEXT, user_agent TEXT, request_method TEXT, response_status INTEGER, error_message TEXT, duration_ms INTEGER)').run();
  await db.prepare("INSERT INTO audit_logs(action,details_json,created_at) VALUES ('capability_bus',?,?)")
    .bind(JSON.stringify({capability:'sovereignty.regeneration.verify', status:'SUCCEEDED'}), Date.now()-500).run();
  const response = await router.fetch(new Request('https://mel.test/api/v1/roadmap?snapshot=1',
    {headers:{authorization:'Bearer fixture'}}),
    {DB:db, MELITURGOS_USER:'owner', MELITURGOS_PASSWORD:'fixture', MEL_DEPLOYED_GIT_SHA:sha}, {});
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const {truth,source} = await response.json();
  assert.equal(truth.deployed_sha, source.deployed_sha);
  assert.equal(truth.items[id].truth, 'PARTIAL_LIVE');
  assert.equal(truth.items[id].proofs[1].error, 'SOVEREIGNTY_REGISTRY_UNAVAILABLE');
  assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='mel_alternative_registry'").first(), null);
});
